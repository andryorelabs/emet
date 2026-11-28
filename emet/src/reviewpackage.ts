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
 * output or that is too large to read.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { loadForgeConfigWithDefaults, resolveRepoRoot } from "./config";
import { commandOutcomes } from "./exit-codes";
import { resolveRunDir } from "./names";
import { optionalProperty } from "./optional";
import { present } from "./present";

const USAGE = `usage: emet review-package <base> <head> [--out <file>]`;

const EXIT_BAD_RANGE = commandOutcomes["review-package"].badRange;

type RangeProblem = "unresolvable" | "not-descendant" | "empty" | "oversized";

/** Matches the lockfiles whose diff body never reaches a reviewer. */
export const LOCKFILE_PATTERN =
  /(^|\/)(bun\.lockb?|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|Cargo\.lock|poetry\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/;

const DEFAULT_CONTEXT_LINES = 3;
const DEFAULT_MAX_PACKAGE_BYTES = 204_800;
const MAX_LISTED_PACKAGE_NAMES = 50;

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

export async function buildReviewPackage(
  base: string,
  head: string,
  startDirectory: string = process.cwd(),
  options: ReviewPackageOptions = {},
): Promise<ReviewPackage> {
  const toplevel = await runGit(["rev-parse", "--show-toplevel"], startDirectory);
  const cwd = toplevel.exitCode === 0 ? toplevel.stdout.trim() || startDirectory : startDirectory;
  const contextLines = options.contextLines ?? DEFAULT_CONTEXT_LINES;
  const maxPackageBytes = options.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES;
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
  const commits = await runGit(["log", "--reverse", "--format=%h %s", range], cwd);
  const commitLines = commits.stdout.split("\n").filter((line) => line.length > 0);
  if (commitLines.length === 0) {
    return { ok: false, problem: "empty", detail: `no commits in ${range}` };
  }
  const changed = await runGit(["diff", "-z", "--name-only", range], cwd);
  const changedPaths = changed.stdout.split("\0").filter((entry) => entry.length > 0);
  const generated = new Set(await findGeneratedPaths(changedPaths, cwd));
  const excluded = changedPaths.filter(
    (entry) => generated.has(entry) || LOCKFILE_PATTERN.test(entry),
  );
  const keep = ["--", ".", ...pathspecs(excluded, "exclude,literal")];
  const stat = await runGit(["diff", "--stat", range, ...keep], cwd);
  const diff = await runGit(["diff", `-U${contextLines}`, range, ...keep], cwd);
  const numstat =
    excluded.length === 0
      ? { exitCode: 0, stdout: "" }
      : await runGit(["diff", "--numstat", range, "--", ...pathspecs(excluded, "literal")], cwd);
  const lockfiles = excluded.filter((entry) => LOCKFILE_PATTERN.test(entry));
  const lockfileDiff =
    lockfiles.length === 0
      ? { exitCode: 0, stdout: "" }
      : await runGit(["diff", "-U0", range, "--", ...pathspecs(lockfiles, "literal")], cwd);
  const packageNames = extractLockfilePackageNames(lockfileDiff.stdout);
  const numstatSection =
    excluded.length === 0
      ? []
      : ["", "## Numstat (generated files and lockfiles, no diff body)", numstat.stdout.trimEnd()];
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
    `# Review package ${range}`,
    "",
    "## Commits",
    commitLines.join("\n"),
    "",
    "## Stat",
    stat.stdout.trimEnd(),
    ...numstatSection,
    ...packageSection,
    "",
    `## Diff (-U${contextLines})`,
    diff.stdout,
  ].join("\n");
  const size = Buffer.byteLength(content);
  if (size > maxPackageBytes) {
    return {
      ok: false,
      problem: "oversized",
      detail: `package is ${size} bytes after exclusions, over review.maxPackageBytes ${maxPackageBytes}; build one package per ticket commit range`,
    };
  }
  return { ok: true, content, commitCount: commitLines.length };
}

function parseArguments(argv: readonly string[]): {
  base?: string;
  head?: string;
  out?: string;
  bad: boolean;
} {
  const positional: string[] = [];
  let out: string | undefined;
  let bad = false;
  for (let index = 0; index < argv.length; index++) {
    if (argv[index] === "--out") {
      out = argv[++index];
      if (!out) bad = true;
    } else {
      positional.push(present(argv[index]));
    }
  }
  return {
    ...optionalProperty("base", positional[0]),
    ...optionalProperty("head", positional[1]),
    ...optionalProperty("out", out),
    bad,
  };
}

export async function run(argv: string[]): Promise<void> {
  const { base, head, out, bad } = parseArguments(argv);
  if (!base || !head || bad) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const repoRoot = (await resolveRepoRoot()) ?? process.cwd();
  const { config } = await loadForgeConfigWithDefaults(repoRoot);
  const result = await buildReviewPackage(base, head, process.cwd(), {
    contextLines: config.review.contextLines ?? DEFAULT_CONTEXT_LINES,
    maxPackageBytes: config.review.maxPackageBytes ?? DEFAULT_MAX_PACKAGE_BYTES,
  });
  if (!result.ok) {
    console.error(`emet review-package: ${result.problem} — ${result.detail}`);
    process.exitCode = EXIT_BAD_RANGE;
    return;
  }
  const target = path.resolve(
    out ??
      `${resolveRunDir(process.cwd()).path}/review-package-${head.replace(/[^\w.-]/g, "_")}.md`,
  );
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, result.content);
  console.log(target);
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
