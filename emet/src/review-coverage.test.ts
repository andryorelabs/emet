import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { appendEvent } from "./journal";
import { isObject } from "./narrow";
import { writePhase } from "./phase";
import { run } from "./review";

const finding = (over: Record<string, unknown> = {}) => ({
  id: "F1",
  file: "new.ts",
  line: 3,
  severity: "blocker",
  kind: "patch",
  claim: "bad",
  ...over,
});

const rule = (ticket: string, what: string, ...flags: string[]) =>
  run(["--ticket", ticket, "--rule", what, "--why", "w", "--cost", "c", ...flags]);

describe("review run in process with a base, coverage and merge", () => {
  const originalDirectory = process.cwd();
  const originalExitCode = process.exitCode;
  let repo = "";
  let state = "";
  const originalState = process.env.EMET_STATE_DIR;
  let logs: string[] = [];
  let errors: string[] = [];
  let originalLog: typeof console.log;
  let originalError: typeof console.error;

  const vcs = (...args: string[]) => {
    const result = Bun.spawnSync(
      ["git", "-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...args],
      { stdout: "pipe", stderr: "pipe" },
    );
    return result.stdout.toString().trim();
  };

  const writeInput = (name: string, content: unknown): string => {
    const file = path.join(repo, name);
    writeFileSync(file, JSON.stringify(content));
    return file;
  };

  const savedLedger = (): Record<string, unknown> => {
    const parsed: unknown = JSON.parse(
      readFileSync(path.join(repo, ".emet", "review", "T-1.json"), "utf8"),
    );
    if (!isObject(parsed)) throw new Error("ledger is not an object");
    return parsed;
  };

  const savedFindings = (): Record<string, unknown>[] => {
    const findings = savedLedger().findings;
    return Array.isArray(findings) ? findings.filter(isObject) : [];
  };

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-review-cov-")));
    state = mkdtempSync(path.join(os.tmpdir(), "emet-review-state-"));
    process.env.EMET_STATE_DIR = state;
    vcs("init", "-q", "-b", "main");
    writeFileSync(path.join(repo, "old.ts"), "a\nb\nc\nd\ne\n");
    vcs("add", ".");
    vcs("commit", "-q", "-m", "init");
    vcs("mv", "old.ts", "new.ts");
    writeFileSync(path.join(repo, "new.ts"), "a\nb\nCHANGED\nd\ne\n");
    vcs("add", ".");
    vcs("commit", "-q", "-m", "wave");
    process.chdir(repo);
    process.exitCode = 0;
    logs = [];
    errors = [];
    originalLog = console.log;
    originalError = console.error;
    console.log = (...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    };
    console.error = (...args: unknown[]) => {
      errors.push(args.map(String).join(" "));
    };
  });

  afterEach(() => {
    console.log = originalLog;
    console.error = originalError;
    process.chdir(originalDirectory);
    process.exitCode = originalExitCode ?? 0;
    rmSync(repo, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
    if (originalState === undefined) delete process.env.EMET_STATE_DIR;
    else process.env.EMET_STATE_DIR = originalState;
  });

  test("a finding off the changed lines is marked pre-existing and the base is stored", async () => {
    const file = writeInput("f.json", [
      finding({ id: "on", line: 3 }),
      finding({ id: "off", line: 5 }),
    ]);
    await run(["--ticket", "T-1", "--findings", file, "--base", "HEAD~1"]);
    expect(process.exitCode).toBe(1);
    expect(savedLedger().base).toBe(vcs("rev-parse", "HEAD~1"));
    const marked: Record<string, unknown> = Object.fromEntries(
      savedFindings().map((entry): [string, unknown] => [String(entry.id), entry.preexisting]),
    );
    expect(marked).toEqual({ on: undefined, off: true });
  });

  test("a later round repeating the stored base keeps it", async () => {
    const file = writeInput("f.json", [finding({ severity: "minor" })]);
    await run(["--ticket", "T-1", "--findings", file, "--base", "HEAD~1"]);
    const stored = vcs("rev-parse", "HEAD~1");
    await run(["--ticket", "T-1", "--findings", file, "--base", stored]);
    expect(savedLedger().base).toBe(stored);
  });

  test("a different base on a later round exits 2 naming the stored one", async () => {
    const file = writeInput("f.json", [finding({ severity: "minor" })]);
    await run(["--ticket", "T-1", "--findings", file, "--base", "HEAD~1"]);
    const stored = vcs("rev-parse", "HEAD~1");
    process.exitCode = 0;
    await run(["--ticket", "T-1", "--findings", file, "--base", "HEAD"]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain(stored);
  });

  test("an unresolvable base exits 2", async () => {
    const file = writeInput("f.json", [finding()]);
    await run(["--ticket", "T-1", "--findings", file, "--base", "nope"]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("does not resolve to a commit");
  });

  test("a coverage verdict proven by a file in the tree exits 0", async () => {
    const file = writeInput("c.json", [
      { s: "S1", verdict: "met", test: { file: "new.ts", name: "CHANGED" } },
    ]);
    await run(["--ticket", "T-1", "--coverage", file, "--expect", "S1"]);
    expect(process.exitCode).toBe(0);
    expect(logs).toEqual(["coverage met 1 partial 0 unmet 0 open 0"]);
  });

  test("a coverage verdict whose test name is missing from the file opens VG-S1", async () => {
    const file = writeInput("c.json", [
      { s: "S1", verdict: "met", test: { file: "new.ts", name: "absent" } },
    ]);
    await run(["--ticket", "T-1", "--coverage", file]);
    expect(process.exitCode).toBe(1);
    expect(savedFindings().map((entry) => entry.id)).toEqual(["VG-S1"]);
  });

  test("coverage test files outside the tree, or missing open VG findings", async () => {
    writeFileSync(path.join(path.dirname(repo), "outside.test.ts"), "parses x");
    const file = writeInput("c.json", [
      { s: "S1", verdict: "met", test: { file: "../outside.test.ts", name: "parses x" } },
      { s: "S2", verdict: "met", test: { file: path.join(repo, "new.ts"), name: "CHANGED" } },
      { s: "S3", verdict: "met", test: { file: "missing.ts", name: "x" } },
    ]);
    await run(["--ticket", "T-1", "--coverage", file]);
    rmSync(path.join(path.dirname(repo), "outside.test.ts"), { force: true });
    expect(process.exitCode).toBe(1);
    expect(savedFindings().map((entry) => entry.id)).toEqual(["VG-S1", "VG-S3"]);
  });

  test("a coverage test path that is a directory opens VG-S1", async () => {
    mkdirSync(path.join(repo, "dir"));
    const file = writeInput("c.json", [
      { s: "S1", verdict: "met", test: { file: "dir", name: "x" } },
    ]);
    await run(["--ticket", "T-1", "--coverage", file]);
    expect(process.exitCode).toBe(1);
    expect(savedFindings().map((entry) => entry.id)).toEqual(["VG-S1"]);
  });

  test("a coverage file that is not an array exits 2", async () => {
    const file = writeInput("c.json", { not: "an array" });
    await run(["--ticket", "T-1", "--coverage", file]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("JSON array");
  });

  test("a coverage entry that is not an object or has an empty s exits 2", async () => {
    await run(["--ticket", "T-1", "--coverage", writeInput("c.json", ["x"])]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("must be an object");
    errors = [];
    await run(["--ticket", "T-1", "--coverage", writeInput("c.json", [{ s: "", verdict: "met" }])]);
    expect(errors.join("\n")).toContain("non-empty string");
  });

  test("a findings file with a numeric userOption exits 2", async () => {
    const file = writeInput("f.json", [finding({ userOption: 3 })]);
    await run(["--ticket", "T-1", "--findings", file]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("userOption");
  });

  test("a recheck resolves one finding and leaves the other open", async () => {
    const file = writeInput("f.json", [finding({ id: "A" }), finding({ id: "B", line: 4 })]);
    await run(["--ticket", "T-1", "--findings", file]);
    const verdicts = writeInput("v.json", [
      { id: "A", resolved: true },
      { id: "B", resolved: false },
    ]);
    await run(["--ticket", "T-1", "--recheck", "--verdicts", verdicts]);
    expect(process.exitCode).toBe(1);
    const open = savedFindings().filter((entry) => entry.status === "open");
    expect(open.map((entry) => entry.id)).toEqual(["B"]);
  });

  const addTests = () => {
    writeFileSync(
      path.join(repo, "a.test.ts"),
      'describe("parser", () => {\n  describe("input", () => {\n    test("rejects empty", () => {});\n  });\n});\n',
    );
  };

  const coverage = async (entry: Record<string, unknown>, ...flags: string[]) => {
    process.exitCode = 0;
    const file = writeInput("c.json", [{ s: "S1", verdict: "met", ...entry }]);
    await run(["--ticket", "T-1", "--coverage", file, ...flags]);
    return process.exitCode;
  };

  test("a leaf title inside describe, plain or qualified, opens no VG finding", async () => {
    addTests();
    for (const name of [
      "rejects empty",
      "parser > input > rejects empty",
      "parser input rejects empty",
      "input \u203a rejects empty",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- cases share files and must run in order
      expect(await coverage({ test: { file: "a.test.ts", name } })).toBe(0);
    }
    for (const name of ["parser > absent", "other rejects empty", "parser rejects"]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- cases share files and must run in order
      expect(await coverage({ test: { file: "a.test.ts", name } })).toBe(1);
    }
  });

  test("empty test fields count as absent", async () => {
    expect(await coverage({ test: { file: "", name: "" } })).toBe(1);
    expect(savedFindings().map((entry) => entry.id)).toEqual(["VG-S1"]);
  });

  test("non-test evidence naming an existing file and line proves a met", async () => {
    const empty = { file: "", name: "" };
    expect(await coverage({ test: empty, evidence: "new.ts" })).toBe(0);
    expect(await coverage({ evidence: "new.ts:2-3" })).toBe(0);
    expect(await coverage({ evidence: "new.ts:99" })).toBe(1);
    expect(await coverage({ evidence: "missing.md" })).toBe(1);
    expect(await coverage({ evidence: "" })).toBe(1);
    expect(await coverage({ evidence: 3 })).toBe(2);
  });

  test("--head reads coverage evidence from that ref", async () => {
    vcs("checkout", "-q", "-b", "work");
    addTests();
    vcs("add", "a.test.ts");
    vcs("commit", "-q", "-m", "tests");
    vcs("checkout", "-q", "main");
    const leafTest = { file: "a.test.ts", name: "rejects empty" };
    expect(await coverage({ test: leafTest })).toBe(1);
    expect(await coverage({ test: leafTest }, "--head", "work")).toBe(0);
    expect(await coverage({ evidence: "a.test.ts:3" }, "--head", "work")).toBe(0);
    expect(await coverage({ test: leafTest }, "--head", "nope")).toBe(2);
  });

  test("--head bounds the added lines used to mark findings pre-existing", async () => {
    const file = writeInput("f.json", [finding({ line: 3 })]);
    await run(["--ticket", "T-1", "--findings", file, "--base", "HEAD~1", "--head", "HEAD~1"]);
    expect(savedFindings()[0]?.preexisting).toBe(true);
  });

  test("rechecking a closed finding is a no-op", async () => {
    await run(["--ticket", "T-1", "--findings", writeInput("f.json", [finding()])]);
    const verdicts = writeInput("v.json", [{ id: "F1", resolved: true }]);
    await run(["--ticket", "T-1", "--recheck", "--verdicts", verdicts]);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      process.exitCode = 0;
      // oxlint-disable-next-line eslint/no-await-in-loop -- cases share files and must run in order
      await run(["--ticket", "T-1", "--recheck", "--verdicts", verdicts]);
      expect(process.exitCode).toBe(0);
    }
    expect(savedLedger().fixRounds).toBe(1);
  });

  const commonLedger = () => path.join(repo, ".git", ".emet", "review", "T-1.json");
  const rulings = async (...scope: string[]) => {
    logs = [];
    process.exitCode = 0;
    await run(["--rulings", ...scope]);
    return logs.join("\n");
  };

  test("the ledger lives under the git common dir and linked worktrees share it", async () => {
    const linked = `${repo}-linked`;
    vcs("worktree", "add", "-q", linked);
    await rule("T-1", "one");
    expect(existsSync(commonLedger())).toBe(true);
    process.chdir(linked);
    expect(await rulings("--ticket", "T-1")).toContain("one");
    process.chdir(repo);
    rmSync(linked, { recursive: true, force: true });
  });

  test("a ledger at the old location is still read", async () => {
    mkdirSync(path.join(repo, ".emet", "review"), { recursive: true });
    writeInput(".emet/review/T-1.json", {
      ticket: "T-1",
      rounds: 0,
      findings: [],
      rulings: [{ what: "legacy", why: "w", cost: "c" }],
    });
    expect(await rulings("--ticket", "T-1")).toContain("legacy");
    await rule("T-1", "more");
    expect(readFileSync(commonLedger(), "utf8")).toContain("legacy");
  });

  test("--rulings --run aggregates recorded and dispatched tickets of that run", async () => {
    await rule("T-1", "one", "--run", "r1");
    await rule("T-2", "two");
    await rule("T-3", "three", "--run", "r2");
    mkdirSync(path.join(repo, ".emet", "runs", "r1", "dispatch"), { recursive: true });
    writeInput(".emet/runs/r1/dispatch/T-2.json", {});
    const out = await rulings("--run", "r1");
    expect(out).toContain("one");
    expect(out).toContain("two");
    expect(out).not.toContain("three");
  });

  test("--rulings --spec aggregates by stored spec, phase file and journal", async () => {
    await rule("T-1", "one", "--spec", "77");
    writePhase(repo, { phase: "dispatch", wave: 1, spec: "77", runId: null });
    await rule("T-2", "two");
    writePhase(repo, { phase: "dispatch", wave: 1, spec: null, runId: null });
    await rule("T-3", "three", "--run", "r3");
    await rule("T-4", "four", "--spec", "88");
    appendEvent({ kind: "command.end", repo, origin: "auto", runId: "r3", data: { spec: "77" } });
    const out = await rulings("--spec", "77");
    for (const what of ["one", "two", "three"]) expect(out).toContain(what);
    expect(out).not.toContain("four");
  });

  test("--rulings without a ticket, run or spec exits 2", async () => {
    await rulings();
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("--rulings (--ticket <ticket> | --run <id> | --spec <id>)");
  });

  test("--merge without two files prints usage and exits 2", async () => {
    await run(["--merge", "only.json"]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("--merge");
  });
});
