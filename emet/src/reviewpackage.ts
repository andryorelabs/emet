/**
 * `emet review-package <base> <head> [--out <file>]` — bundles the commit
 * list, `--stat`, a `--numstat` section and a diff (`-U<review.contextLines>`,
 * default 3) for a ticket's range into one file the reviewer reads by path.
 * Generated files (`linguist-generated` per `git check-attr`) and lockfiles
 * are left out of the diff and appear only in the numstat section; a changed
 * lockfile also lists its changed package names. Exits 3 when the range is
 * empty, `head` is not a descendant of `base`, or the package exceeds
 * `review.maxPackageBytes` after exclusions (problem `oversized`), so a
 * reviewer is never handed a package that cannot be the worker's actual
 * output or that is too large to read. It also exits 3 naming every
 * `file:line` whose added line starts with a merge conflict marker (problem
 * `conflict-markers`). A deleted file shows its header only,
 * never its body. `--per-ticket` writes one package per `Refs:` ticket.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { loadForgeConfigWithDefaults, resolveRepoRoot } from "./config";
import { commandOutcomes } from "./exit-codes";
import { resolveRunDir } from "./names";
import { optionalProperty } from "./optional";
import { present } from "./present";

const USAGE = `usage: emet review-package <base> <head> [--out <file>]\n       emet review-package <base> <head> --per-ticket [--out <directory>]`;

const EXIT_BAD_RANGE = commandOutcomes["review-package"].badRange;

type RangeProblem = "unresolvable" | "not-descendant" | "empty" | "oversized" | "conflict-markers";

/** Matches the lockfiles whose diff body never reaches a reviewer. */
export const LOCKFILE_PATTERN =
  /(^|\/)(bun\.lockb?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/;

const DEFAULT_CONTEXT_LINES = 3;
const DEFAULT_MAX_PACKAGE_BYTES = 204_800;
const MAX_LISTED_PACKAGE_NAMES = 50;

/** The rule `git diff --check` applies: seven marker characters, then space or end of line. */
const CONFLICT_MARKER_PATTERN = /^(<{7}|={7}|>{7}|\|{7})(\s|$)/;

/** Size and context knobs, from `review.contextLines` and `review.maxPackageBytes`. */
export interface ReviewPackageOptions {
  readonly contextLines?: number;
  readonly maxPackageBytes?: number;
}

export type ReviewPackage =
  | { readonly ok: true; readonly content: string; readonly commitCount: number }
  | { readonly ok: false; readonly problem: RangeProblem; readonly detail: string };

interface GitResult {
  readonly exitCode: number;
  readonly stdout: string;
}

async function runGit(args: readonly string[], cwd: string): Promise<GitResult> {
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { exitCode, stdout };
}

async function runGitWithInput(
  args: readonly string[],
  cwd: string,
  input: string,
): Promise<GitResult> {
  const proc = Bun.spawn(["git", ...args], {
    cwd,
    stdin: Buffer.from(input),
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, exitCode] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  return { exitCode, stdout };
}

/**
 * The subset of `paths` whose `linguist-generated` attribute is set, read with
 * `git check-attr` so `.gitattributes` stays the single source of truth.
 */
export async function findGeneratedPaths(
  paths: readonly string[],
  cwd: string = process.cwd(),
): Promise<readonly string[]> {
  if (paths.length === 0) return [];
  const result = await runGitWithInput(
    ["check-attr", "-z", "--stdin", "linguist-generated"],
    cwd,
    `${paths.join("\0")}\0`,
  );
  if (result.exitCode !== 0) return [];
  const fields = result.stdout.split("\0");
  const generated: string[] = [];
  for (let index = 0; index + 2 < fields.length; index += 3) {
    const value = fields[index + 2];
    if (value === "set" || value === "true") generated.push(present(fields[index]));
  }
  return generated;
}

function pathspecs(paths: readonly string[], magic: string): string[] {
  return paths.map((entry) => `:(${magic})${entry}`);
}

/** Changed package names read off a lockfile's `-U0` diff; a best-effort heuristic. */
export function extractLockfilePackageNames(diff: string): readonly string[] {
  const names = new Set<string>();
  const patterns = [
    /\["((?:@[^/"@\s]+\/)?[^/"@\s]+)@/,
    /"node_modules\/((?:@[^/"]+\/)?[^/"]+)"/,
    /^[+-]\s*['"]?\/?((?:@[\w.-]+\/)?[\w.-]+)@/,
  ];
  for (const line of diff.split("\n")) {
    if (!/^[+-]/.test(line) || /^(\+\+\+|---)/.test(line)) continue;
    for (const pattern of patterns) {
      const name = pattern.exec(line)?.[1];
      if (name !== undefined) {
        names.add(name);
        break;
      }
    }
  }
  return [...names].toSorted();
}

interface Range {
  readonly cwd: string;
  readonly range: string;
  readonly commits: readonly Commit[];
}

interface Commit {
  readonly sha: string;
  readonly line: string;
  readonly tickets: readonly string[];
  readonly isMerge: boolean;
}

type Failure = Extract<ReviewPackage, { ok: false }>;

/** `file:line` of every added line in `range` that starts with a conflict marker. */
async function findConflictMarkers(cwd: string, range: string): Promise<string[]> {
  const diff = await runGit(
    [
      "-c",
      "core.quotePath=false",
      "diff",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      "--inter-hunk-context=0",
      "-U0",
      range,
    ],
    cwd,
  );
  const found: string[] = [];
  let file = "";
  let lineNumber = 0;
  let inHeader = true;
  for (const line of diff.stdout.split("\n")) {
    const hunkStart = /^@@ -\S+ \+(\d+)/.exec(line)?.[1];
    if (line.startsWith("diff --git ")) {
      inHeader = true;
    } else if (hunkStart !== undefined) {
      inHeader = false;
      lineNumber = Number(hunkStart);
    } else if (inHeader) {
      if (line.startsWith("+++ b/")) file = line.slice("+++ b/".length).replace(/\t$/, "");
    } else if (line.startsWith("+")) {
      if (CONFLICT_MARKER_PATTERN.test(line.slice(1))) found.push(`${file}:${lineNumber}`);
      lineNumber++;
    }
  }
  return found;
}

async function resolveRange(
  base: string,
  head: string,
  startDirectory: string,
): Promise<Range | Failure> {
  const toplevel = await runGit(["rev-parse", "--show-toplevel"], startDirectory);
  const cwd = toplevel.exitCode === 0 ? toplevel.stdout.trim() || startDirectory : startDirectory;
  const range = `${base}..${head}`;
  for (const ref of [base, head]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- git and gh calls stay sequential to keep output and side effects ordered
    const resolved = await runGit(["rev-parse", "--verify", "--quiet", `${ref}^{commit}`], cwd);
    if (resolved.exitCode !== 0) {
      return { ok: false, problem: "unresolvable", detail: `cannot resolve "${ref}" to a commit` };
    }
  }
  const ancestry = await runGit(["merge-base", "--is-ancestor", base, head], cwd);
  if (ancestry.exitCode !== 0) {
    return {
      ok: false,
      problem: "not-descendant",
      detail: `${head} is not a descendant of ${base}`,
    };
  }
  const log = await runGit(
    ["log", "--reverse", "--format=%H%x1f%P%x1f%h %s%x1f%B%x1e", range],
    cwd,
  );
  const commits = log.stdout
    .split("\u001E")
    .map((record) => record.replace(/^\n/, ""))
    .filter((record) => record.length > 0)
    .map(parseCommit);
  if (commits.length === 0) {
    return { ok: false, problem: "empty", detail: `no commits in ${range}` };
  }
  const markers = await findConflictMarkers(cwd, range);
  if (markers.length > 0) {
    return {
      ok: false,
      problem: "conflict-markers",
      detail: `merge conflict markers added at ${markers.join(", ")}`,
    };
  }
  return { cwd, range, commits };
}

function parseCommit(record: string): Commit {
  const [sha = "", parents = "", line = "", body = ""] = record.split("\u001F");
  const tickets = [...body.matchAll(/^Refs:(.+)$/gm)]
    .flatMap((match) => present(match[1]).split(/[\s,]+/))
    .map((ticket) => ticket.replace(/^#/, ""))
    .filter((ticket) => ticket.length > 0);
  return { sha, line, tickets: [...new Set(tickets)], isMerge: parents.includes(" ") };
}

/** The stdout of one git call per source, empty ones dropped, in source order. */
async function collect(
  cwd: string,
  sources: readonly (readonly string[])[],
  flags: readonly string[],
  paths: readonly string[],
): Promise<string[]> {
  const outputs: string[] = [];
  for (const source of sources) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- git calls stay sequential to keep the output in commit order
    const result = await runGit([...source, ...flags, ...paths], cwd);
    const output = result.stdout.replace(/^\n+/, "");
    if (output.length > 0) outputs.push(output);
  }
  return outputs;
}

async function renderPackage(
  cwd: string,
  title: string,
  commitLines: readonly string[],
  sources: readonly (readonly string[])[],
  options: ReviewPackageOptions,
): Promise<ReviewPackage> {
  const contextLines = options.contextLines ?? DEFAULT_CONTEXT_LINES;
  const maxPackageBytes = options.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES;
  const changed = await collect(cwd, sources, ["-z", "--name-only"], []);
  const changedPaths = [
    ...new Set(changed.flatMap((output) => output.split("\0")).filter((entry) => entry.length > 0)),
  ];
  const generated = new Set(await findGeneratedPaths(changedPaths, cwd));
  const excluded = changedPaths.filter(
    (entry) => generated.has(entry) || LOCKFILE_PATTERN.test(entry),
  );
  const keep = ["--", ".", ...pathspecs(excluded, "exclude,literal")];
  const stat = await collect(cwd, sources, ["--stat"], keep);
  const diff = await collect(cwd, sources, ["--irreversible-delete", `-U${contextLines}`], keep);
  const numstat =
    excluded.length === 0
      ? []
      : await collect(cwd, sources, ["--numstat"], ["--", ...pathspecs(excluded, "literal")]);
  const lockfiles = excluded.filter((entry) => LOCKFILE_PATTERN.test(entry));
  const lockfileDiff =
    lockfiles.length === 0
      ? []
      : await collect(cwd, sources, ["-U0"], ["--", ...pathspecs(lockfiles, "literal")]);
  const packageNames = extractLockfilePackageNames(lockfileDiff.join("\n"));
  const numstatSection =
    excluded.length === 0
      ? []
      : [
          "",
          "## Numstat (generated files and lockfiles, no diff body)",
          numstat.join("").trimEnd(),
        ];
  const packageSection =
    packageNames.length === 0
      ? []
      : [
          "",
          "## Changed lockfile packages",
          packageNames.slice(0, MAX_LISTED_PACKAGE_NAMES).join(", ") +
            (packageNames.length > MAX_LISTED_PACKAGE_NAMES
              ? ` (+${packageNames.length - MAX_LISTED_PACKAGE_NAMES} more)`
              : ""),
        ];
  const content = [
    `# Review package ${title}`,
    "",
    "## Commits",
    commitLines.join("\n"),
    "",
    "## Stat",
    stat.join("").trimEnd(),
    ...numstatSection,
    ...packageSection,
    "",
    `## Diff (-U${contextLines})`,
    diff.join(""),
  ].join("\n");
  const size = Buffer.byteLength(content);
  if (size > maxPackageBytes) {
    return {
      ok: false,
      problem: "oversized",
      detail: `package ${title} is ${size} bytes after exclusions, over review.maxPackageBytes ${maxPackageBytes}; try --per-ticket or a narrower range`,
    };
  }
  return { ok: true, content, commitCount: commitLines.length };
}

export async function buildReviewPackage(
  base: string,
  head: string,
  startDirectory: string = process.cwd(),
  options: ReviewPackageOptions = {},
): Promise<ReviewPackage> {
  const resolved = await resolveRange(base, head, startDirectory);
  if ("ok" in resolved) return resolved;
  const { cwd, range, commits } = resolved;
  return renderPackage(
    cwd,
    range,
    commits.map((commit) => commit.line),
    [["diff", range]],
    options,
  );
}

export type TicketPackages =
  | {
      readonly ok: true;
      readonly packages: readonly { readonly ticket: string; readonly content: string }[];
    }
  | Failure;

const UNREFERENCED = "unreferenced";

/** Merges that add nothing of their own would only repeat other commits. */
async function authoredCommits(cwd: string, commits: readonly Commit[]): Promise<Commit[]> {
  const authored: Commit[] = [];
  for (const commit of commits) {
    const own = commit.isMerge
      ? // oxlint-disable-next-line eslint/no-await-in-loop -- git calls stay sequential to keep commit order
        await collect(cwd, [["show", "--format=", commit.sha]], [], [])
      : [commit.sha];
    if (own.length > 0) authored.push(commit);
  }
  return authored;
}

/**
 * One package per ticket named by a `Refs:` line in the range's commit bodies,
 * built from that ticket's commits only; commits naming none are grouped as
 * `unreferenced`, so nothing in the range goes unreviewed.
 */
export async function buildTicketPackages(
  base: string,
  head: string,
  startDirectory: string = process.cwd(),
  options: ReviewPackageOptions = {},
): Promise<TicketPackages> {
  const resolved = await resolveRange(base, head, startDirectory);
  if ("ok" in resolved) return resolved;
  const { cwd, range, commits } = resolved;
  const groups = new Map<string, Commit[]>();
  for (const commit of await authoredCommits(cwd, commits)) {
    for (const ticket of commit.tickets.length > 0 ? commit.tickets : [UNREFERENCED]) {
      groups.set(ticket, [...(groups.get(ticket) ?? []), commit]);
    }
  }
  const packages: { ticket: string; content: string }[] = [];
  for (const [ticket, group] of groups) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- git calls stay sequential to keep output ordered
    const built = await renderPackage(
      cwd,
      `${ticket} (${range})`,
      group.map((commit) => commit.line),
      group.map((commit) => ["show", "--format=", commit.sha]),
      options,
    );
    if (!built.ok) return built;
    packages.push({ ticket, content: built.content });
  }
  return { ok: true, packages };
}

function parseArguments(argv: readonly string[]): {
  base?: string;
  head?: string;
  out?: string;
  perTicket: boolean;
  bad: boolean;
} {
  const positional: string[] = [];
  let out: string | undefined;
  let perTicket = false;
  let bad = false;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === "--out") {
      out = argv[++index];
      if (!out) bad = true;
    } else if (argv[index] === "--per-ticket") {
      perTicket = true;
    } else {
      positional.push(present(argv[index]));
    }
  }
  return {
    ...optionalProperty("base", positional[0]),
    ...optionalProperty("head", positional[1]),
    ...optionalProperty("out", out),
    perTicket,
    bad,
  };
}

function fileSafe(name: string): string {
  return name.replace(/[^\w.-]/g, "_");
}

function refuse(failure: Failure): void {
  console.error(`emet review-package: ${failure.problem} — ${failure.detail}`);
  process.exitCode = EXIT_BAD_RANGE;
}

function writePackage(target: string, content: string): void {
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, content);
  console.log(target);
}

export async function run(argv: string[]): Promise<void> {
  const { base, head, out, perTicket, bad } = parseArguments(argv);
  if (!base || !head || bad) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const repoRoot = (await resolveRepoRoot()) ?? process.cwd();
  const { config } = await loadForgeConfigWithDefaults(repoRoot);
  const options = {
    contextLines: config.review.contextLines ?? DEFAULT_CONTEXT_LINES,
    maxPackageBytes: config.review.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES,
  };
  if (perTicket) {
    const result = await buildTicketPackages(base, head, process.cwd(), options);
    if (!result.ok) {
      refuse(result);
      return;
    }
    const directory = path.resolve(out ?? resolveRunDir(process.cwd()).path);
    for (const { ticket, content } of result.packages) {
      writePackage(path.join(directory, `review-package-${fileSafe(ticket)}.md`), content);
    }
    return;
  }
  const result = await buildReviewPackage(base, head, process.cwd(), options);
  if (!result.ok) {
    refuse(result);
    return;
  }
  const target = path.resolve(
    out ?? `${resolveRunDir(process.cwd()).path}/review-package-${fileSafe(head)}.md`,
  );
  writePackage(target, result.content);
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
