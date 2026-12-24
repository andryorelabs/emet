import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { execFileSync } from "node:child_process";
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

import { currentExitCode } from "./exit-code";
import { handoffTemplate } from "./handoff";
import { run } from "./results";

let root: string;

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "emet-results-run-"));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  process.exitCode = 0;
});

async function invoke(argv: string[]): Promise<{ out: string[]; err: string[]; code: number }> {
  const out: string[] = [];
  const err: string[] = [];
  const logSpy = spyOn(console, "log").mockImplementation(
    (...args) => void out.push(args.join(" ")),
  );
  const errorSpy = spyOn(console, "error").mockImplementation(
    (...args) => void err.push(args.join(" ")),
  );
  process.exitCode = 0;
  try {
    await run(argv);
    return { out, err, code: currentExitCode() };
  } finally {
    logSpy.mockRestore();
    errorSpy.mockRestore();
  }
}

const writeArgs = (status: string, risk = "Risk: none"): string[] => [
  "--run",
  "r1",
  "--root",
  root,
  "--write",
  "CLA-1",
  "--status",
  status,
  "--report",
  "report.md",
  "--risk",
  risk,
];

describe("emet results run", () => {
  test("prints usage and exits 2 without a run id", async () => {
    const result = await invoke([]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("usage: emet results");
  });

  test("rejects a run id containing a path separator", async () => {
    const result = await invoke(["--run", "a/b", "--root", root]);
    expect(result.code).toBe(2);
  });

  test("exits 2 with usage when neither --write nor --read is given", async () => {
    const result = await invoke(["--run", "r1", "--root", root]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("usage:");
  });

  test("writes a result then reads it back as JSON", async () => {
    const written = await invoke(writeArgs("DONE"));
    expect(written.code).toBe(0);
    const read = await invoke(["--run", "r1", "--root", root, "--read", "CLA-1"]);
    expect(read.code).toBe(0);
    expect(JSON.parse(read.out[0] ?? "")).toEqual({
      status: "DONE",
      reportPath: "report.md",
      risk: "Risk: none",
    });
  });

  test("writes the file under the run's results directory", async () => {
    await invoke(writeArgs("BLOCKED", "Risk: item 1 (x)"));
    const file = path.join(root, ".emet", "runs", "r1", "results", "CLA-1.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ status: "BLOCKED" });
  });

  test("write with a missing flag exits 2 with usage", async () => {
    const result = await invoke(["--run", "r1", "--root", root, "--write", "CLA-1"]);
    expect(result.code).toBe(2);
    expect(result.err.join("\n")).toContain("usage:");
  });

  test("write with an unknown status exits 1 naming the status", async () => {
    const result = await invoke(writeArgs("MAYBE"));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain('invalid status "MAYBE"');
  });

  test("write with a malformed risk line exits 1", async () => {
    const result = await invoke(writeArgs("DONE", "nope"));
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("risk line");
  });

  test("read of a missing result exits 1", async () => {
    const result = await invoke(["--run", "r1", "--root", root, "--read", "CLA-9"]);
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("no result for CLA-9");
  });

  test("without --root it stores results under the git common dir of the cwd", async () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), "emet-results-repo-"));
    const originalCwd = process.cwd();
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      process.chdir(repo);
      const args = writeArgs("DONE").filter((_, index) => index !== 2 && index !== 3);
      const written = await invoke(args);
      expect(written.code).toBe(0);
      const file = path.join(
        realpathSync(repo),
        ".git",
        ".emet",
        "runs",
        "r1",
        "results",
        "CLA-1.json",
      );
      expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ status: "DONE" });
    } finally {
      process.chdir(originalCwd);
      rmSync(repo, { recursive: true, force: true });
    }
  });

  test("without --root outside a repo it falls back to the cwd", async () => {
    const originalCwd = process.cwd();
    try {
      process.chdir(root);
      const args = writeArgs("DONE").filter((_, index) => index !== 2 && index !== 3);
      const written = await invoke(args);
      expect(written.code).toBe(0);
      const file = path.join(realpathSync(root), ".emet", "runs", "r1", "results", "CLA-1.json");
      expect(readFileSync(file, "utf8")).toContain('"DONE"');
    } finally {
      process.chdir(originalCwd);
    }
  });

  test("read with an invalid ticket id exits 1", async () => {
    const result = await invoke(["--run", "r1", "--root", root, "--read", "../x"]);
    expect(result.code).toBe(1);
    expect(result.err.join("\n")).toContain("invalid ticket id");
  });
});

function writeNote(content: string): void {
  writeFileSync(path.join(root, ".emet", "handoff-CLA-1.md"), content);
}

function resultFile(): string {
  return path.join(root, ".emet", "runs", "r1", "results", "CLA-1.json");
}

describe("emet results --write with a handoff note", () => {
  let originalCwd: string;

  beforeEach(() => {
    originalCwd = process.cwd();
    mkdirSync(path.join(root, ".emet"));
    process.chdir(root);
  });

  afterEach(() => {
    process.chdir(originalCwd);
  });

  test.each(["DONE", "DONE_WITH_CONCERNS"])(
    "refuses %s when the note is invalid",
    async (status) => {
      writeNote("state: bogus\n");
      const result = await invoke(writeArgs(status));
      expect(result.code).toBe(1);
      expect(result.err.join("\n")).toContain('"state: bogus"');
      expect(result.err.join("\n")).toContain(handoffTemplate());
      expect(existsSync(resultFile())).toBe(false);
    },
  );

  test("records BLOCKED even when the note is invalid", async () => {
    writeNote("state: bogus\n");
    const result = await invoke(writeArgs("BLOCKED"));
    expect(result.code).toBe(0);
  });

  test("records DONE when the note is valid", async () => {
    writeNote(handoffTemplate());
    const result = await invoke(writeArgs("DONE"));
    expect(result.code).toBe(0);
    expect(existsSync(resultFile())).toBe(true);
  });
});
