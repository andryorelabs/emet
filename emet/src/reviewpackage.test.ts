import { afterAll, beforeAll, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { currentExitCode } from "./exit-code";
import { buildReviewPackage, run } from "./reviewpackage";

let repo: string;

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: repo });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function commitFile(name: string, content: string): string {
  writeFileSync(path.join(repo, name), content);
  git("add", "-A");
  git("commit", "-q", "-m", `add ${name}`);
  return git("rev-parse", "HEAD");
}

let base: string;
let head: string;
let sideBranchHead: string;

beforeAll(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), "forge-review-package-"));
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  base = commitFile("a.txt", "one\n");
  head = commitFile("b.txt", "two\n");
  git("checkout", "-q", "-b", "side", base);
  sideBranchHead = commitFile("c.txt", "three\n");
});

afterAll(() => {
  rmSync(repo, { recursive: true, force: true });
});

describe("buildReviewPackage", () => {
  test("packages commits, stat and diff for a descendant range", async () => {
    const result = await buildReviewPackage(base, head, repo);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.commitCount).toBe(1);
    expect(result.content).toContain("add b.txt");
    expect(result.content).toContain("b.txt | 1 +");
    expect(result.content).toContain("+two");
  });

  test("rejects an empty range", async () => {
    const result = await buildReviewPackage(head, head, repo);
    expect(result).toMatchObject({ ok: false, problem: "empty" });
  });

  test("rejects a head that is not a descendant of base", async () => {
    const result = await buildReviewPackage(head, sideBranchHead, repo);
    expect(result).toMatchObject({ ok: false, problem: "not-descendant" });
  });

  test("rejects an unresolvable ref", async () => {
    const result = await buildReviewPackage("nope", head, repo);
    expect(result).toMatchObject({ ok: false, problem: "unresolvable" });
  });
});

describe("emet review-package CLI", () => {
  const cli = path.join(import.meta.dir, "reviewpackage.ts");
  const runCli = (...args: string[]) => Bun.spawnSync(["bun", cli, ...args], { cwd: repo });

  test("writes the file and exits 0", () => {
    const out = path.join(repo, "pkg.md");
    const result = runCli(base, head, "--out", out);
    expect(result.exitCode).toBe(0);
    expect(readFileSync(out, "utf8")).toContain("## Diff (-U3)");
  });

  test("exits 3 on an empty range", () => {
    expect(runCli(head, head).exitCode).toBe(3);
  });

  test("exits 3 on a non-descendant range", () => {
    expect(runCli(head, sideBranchHead).exitCode).toBe(3);
  });

  test("exits 2 on missing arguments", () => {
    expect(runCli(base).exitCode).toBe(2);
  });
});

function gitIn(directory: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd: directory });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

describe("buildReviewPackage from a subdirectory", () => {
  test("a package built from a subdirectory matches the one from the root", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "forge-review-package-sub-"));
    try {
      gitIn(directory, "init", "-q", "-b", "main");
      gitIn(directory, "config", "user.email", "t@example.com");
      gitIn(directory, "config", "user.name", "t");
      mkdirSync(path.join(directory, "sub"));
      writeFileSync(path.join(directory, "sub", "inner.ts"), "a\n");
      writeFileSync(path.join(directory, "outer.ts"), "a\n");
      gitIn(directory, "add", "-A");
      gitIn(directory, "commit", "-q", "-m", "init");
      const rangeBase = gitIn(directory, "rev-parse", "HEAD");
      writeFileSync(path.join(directory, "sub", "inner.ts"), "a\nINNER_CHANGE\n");
      writeFileSync(path.join(directory, "outer.ts"), "a\nOUTER_CHANGE\n");
      writeFileSync(path.join(directory, ".gitattributes"), "outer.ts linguist-generated\n");
      gitIn(directory, "add", "-A");
      gitIn(directory, "commit", "-q", "-m", "change");
      const rangeHead = gitIn(directory, "rev-parse", "HEAD");
      const fromRoot = await buildReviewPackage(rangeBase, rangeHead, directory);
      const fromSub = await buildReviewPackage(rangeBase, rangeHead, path.join(directory, "sub"));
      expect(fromRoot.ok && fromSub.ok).toBe(true);
      if (!fromRoot.ok || !fromSub.ok) return;
      expect(fromSub.content).toBe(fromRoot.content);
      expect(fromSub.content).toContain("INNER_CHANGE");
      expect(fromSub.content).toContain(".gitattributes");
      expect(fromSub.content).not.toContain("OUTER_CHANGE");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("buildReviewPackage exclusions and size cap", () => {
  test("generated files and lockfiles appear only in the numstat section", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "forge-review-package-gen-"));
    try {
      gitIn(directory, "init", "-q", "-b", "main");
      gitIn(directory, "config", "user.email", "t@example.com");
      gitIn(directory, "config", "user.name", "t");
      writeFileSync(path.join(directory, ".gitattributes"), "gen.ts linguist-generated\n");
      writeFileSync(path.join(directory, "gen.ts"), "one\n");
      writeFileSync(path.join(directory, "bun.lock"), "{\n}\n");
      writeFileSync(path.join(directory, "src.ts"), "keep\n");
      gitIn(directory, "add", "-A");
      gitIn(directory, "commit", "-q", "-m", "init");
      const rangeBase = gitIn(directory, "rev-parse", "HEAD");
      writeFileSync(path.join(directory, "gen.ts"), "GENERATED_BODY\n");
      writeFileSync(
        path.join(directory, "bun.lock"),
        '{\n  "packages": {\n    "left-pad": ["left-pad@1.3.0", "", {}, "x"],\n  }\n}\n',
      );
      writeFileSync(path.join(directory, "src.ts"), "keep\nREAL_CHANGE\n");
      gitIn(directory, "add", "-A");
      gitIn(directory, "commit", "-q", "-m", "change");
      const rangeHead = gitIn(directory, "rev-parse", "HEAD");
      const result = await buildReviewPackage(rangeBase, rangeHead, directory);
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      const [beforeDiff = "", diffBody = ""] = result.content.split("## Diff (-U3)");
      expect(beforeDiff).toContain("## Numstat");
      expect(beforeDiff).toContain("gen.ts");
      expect(beforeDiff).toContain("bun.lock");
      expect(beforeDiff).toContain("left-pad");
      expect(diffBody).toContain("REAL_CHANGE");
      expect(diffBody).not.toContain("GENERATED_BODY");
      expect(diffBody).not.toContain("left-pad");
      const tiny = await buildReviewPackage(rangeBase, rangeHead, directory, {
        maxPackageBytes: 100,
      });
      expect(tiny).toMatchObject({ ok: false, problem: "oversized" });
      if (!tiny.ok) expect(tiny.detail).toContain("bytes");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("contextLines sets the diff context", async () => {
    const result = await buildReviewPackage(base, head, repo, { contextLines: 7 });
    expect(result.ok && result.content.includes("## Diff (-U7)")).toBe(true);
  });
});

function ticketCommit(name: string, content: string, ticket?: string): string {
  writeFileSync(path.join(repo, name), content);
  git("add", "-A");
  const body = ticket === undefined ? [] : ["-m", `Refs: ${ticket}`];
  git("commit", "-q", "-m", `change ${name}`, ...body);
  return git("rev-parse", "HEAD");
}

async function inRepo(argv: string[]): Promise<{ logs: string[]; errors: string[] }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const log = spyOn(console, "log").mockImplementation((line: unknown) => {
    logs.push(String(line));
  });
  const error = spyOn(console, "error").mockImplementation((line: unknown) => {
    errors.push(String(line));
  });
  const original = process.cwd();
  try {
    process.chdir(repo);
    await run(argv);
  } finally {
    process.chdir(original);
    log.mockRestore();
    error.mockRestore();
  }
  return { logs, errors };
}

describe("deleted files", () => {
  test("a deletion is listed without its body", async () => {
    git("checkout", "-q", "-B", "deletions", base);
    const before = ticketCommit("gone.txt", "DELETED_BODY\n");
    git("rm", "-q", "gone.txt");
    git("commit", "-q", "-m", "drop gone");
    const result = await buildReviewPackage(before, "HEAD", repo);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.content).toContain("deleted file mode");
    expect(result.content).toContain("gone.txt");
    expect(result.content).not.toContain("DELETED_BODY");
  });
});

describe("--per-ticket", () => {
  test("writes one package per Refs ticket, keeping unreferenced commits apart", async () => {
    git("checkout", "-q", "-B", "tickets", base);
    ticketCommit("one.txt", "FIRST_TICKET\n", "#1");
    ticketCommit("two.txt", "SECOND_TICKET\n", "CLA-2");
    ticketCommit("three.txt", "FIRST_AGAIN\n", "#1");
    ticketCommit("loose.txt", "NO_TICKET\n");
    const out = path.join(realpathSync(repo), ".git", "packages");
    const { logs } = await inRepo([base, "HEAD", "--per-ticket", "--out", out]);
    expect(readdirSync(out).toSorted()).toEqual([
      "review-package-1.md",
      "review-package-CLA-2.md",
      "review-package-unreferenced.md",
    ]);
    expect(logs).toHaveLength(3);
    const first = readFileSync(path.join(out, "review-package-1.md"), "utf8");
    expect(first).toContain("FIRST_TICKET");
    expect(first).toContain("FIRST_AGAIN");
    expect(first).not.toContain("SECOND_TICKET");
    expect(first).not.toContain("NO_TICKET");
    expect(readFileSync(path.join(out, "review-package-unreferenced.md"), "utf8")).toContain(
      "NO_TICKET",
    );
  });

  test("a bad range exits 3 and writes nothing", async () => {
    const out = path.join(realpathSync(repo), ".git", "none");
    const original = process.exitCode;
    const { errors } = await inRepo(["HEAD", "HEAD", "--per-ticket", "--out", out]);
    expect(errors[0]).toContain("empty");
    expect(currentExitCode()).toBe(3);
    expect(existsSync(out)).toBe(false);
    process.exitCode = original ?? 0;
  });
});

const marker = (character: string): string => character.repeat(7);

function rangeAdding(name: string, before: string, after: string): [string, string] {
  git("checkout", "-q", "-B", "conflicts", base);
  const from = commitFile(name, before);
  return [from, commitFile(name, after)];
}

describe("buildReviewPackage conflict markers", () => {
  test.each(["<", "=", ">", "|"])(
    "refuses an added %s marker, naming file and line",
    async (character) => {
      const [from, to] = rangeAdding(
        `m${character.charCodeAt(0)}.txt`,
        "one\ntwo\n",
        `one\ntwo\n${marker(character)}\n`,
      );
      const result = await buildReviewPackage(from, to, repo);
      expect(result).toMatchObject({ ok: false, problem: "conflict-markers" });
      if (result.ok) return;
      expect(result.detail).toContain(`m${character.charCodeAt(0)}.txt:3`);
    },
  );

  test("names every marker across hunks and files, generated ones included", async () => {
    git("checkout", "-q", "-B", "conflicts", base);
    const from = commitFile("many file.txt", "a\nb\nc\nd\ne\n");
    writeFileSync(path.join(repo, ".gitattributes"), "gen.txt linguist-generated\n");
    writeFileSync(path.join(repo, "gen.txt"), `${marker(">")} theirs\n`);
    const to = commitFile(
      "many file.txt",
      `${marker("<")} HEAD\na\nb\nc\nd\n++ x\n${marker("=")}\n`,
    );
    const result = await buildReviewPackage(from, to, repo);
    expect(result).toMatchObject({ ok: false, problem: "conflict-markers" });
    if (result.ok) return;
    expect(result.detail).toContain("many file.txt:1,");
    expect(result.detail).toContain("many file.txt:7");
    expect(result.detail).toContain("gen.txt:1");
  });

  test("accepts longer runs, mid-line markers, and markers that are only removed", async () => {
    const [from, to] = rangeAdding(
      "ok.txt",
      `${marker("<")} old\n`,
      `========\ntext ${marker(">")}\n${marker("=")}x\n`,
    );
    const result = await buildReviewPackage(from, to, repo);
    expect(result.ok).toBe(true);
  });

  test("the CLI exits 3 for both package modes", () => {
    const [from, to] = rangeAdding("cli.txt", "a\n", `${marker("<")} HEAD\n`);
    const cli = path.join(import.meta.dir, "reviewpackage.ts");
    for (const flags of [[], ["--per-ticket"]]) {
      const result = Bun.spawnSync(["bun", cli, from, to, ...flags], { cwd: repo });
      expect(result.exitCode).toBe(3);
      expect(result.stderr.toString()).toContain("cli.txt:1");
    }
  });
});
