import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { run } from "./assess";
import { currentExitCode } from "./exit-code";

let repo: string;
let previousDirectory: string;

async function commitFile(name: string, content: string): Promise<void> {
  await Bun.write(path.join(repo, name), content);
  await Bun.$`git -C ${repo} add -A`.quiet();
  await Bun.$`git -C ${repo} commit -q -m change`.quiet();
}

beforeEach(async () => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "assess-run-")));
  await Bun.$`git init -q -b main ${repo}`.quiet();
  await Bun.$`git -C ${repo} config user.email t@t.t`.quiet();
  await Bun.$`git -C ${repo} config user.name t`.quiet();
  await commitFile("README.md", "hi\n");
  previousDirectory = process.cwd();
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(previousDirectory);
  process.exitCode = 0;
  rmSync(repo, { recursive: true, force: true });
});

async function runAssess(
  argv: string[],
): Promise<{ logs: string[]; errors: string[]; code: number }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (line: string) => void logs.push(line);
  console.error = (line: unknown) => void errors.push(String(line));
  process.exitCode = 0;
  try {
    await run(argv);
    return { logs, errors, code: currentExitCode() };
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = 0;
  }
}

async function assessLast(...extra: string[]): Promise<unknown> {
  const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD", ...extra]);
  return JSON.parse(result.logs[0] ?? "");
}

async function commitPackage(value: unknown): Promise<void> {
  await commitFile("package.json", JSON.stringify(value));
}

async function commitConfig(value: unknown): Promise<void> {
  await commitFile("emet.config.json", JSON.stringify(value));
}

const recordPath = (): string => path.join(repo, ".git/.emet/runs/run-1/assess.json");

describe("assess run()", () => {
  test("missing --base or --head prints usage and exits 2", async () => {
    const result = await runAssess(["--base", "HEAD"]);
    expect(result.code).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.logs).toEqual([]);
  });

  test("a flag value that is another flag counts as missing", async () => {
    const result = await runAssess(["--base", "--head", "HEAD"]);
    expect(result.code).toBe(2);
  });

  test("a docs-only diff classifies as passive", async () => {
    await commitFile("README.md", "changed\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ tier: "passive", reviewer: null });
  });

  test("a source diff classifies as medium and --risk-line raises it to high", async () => {
    await commitFile("src/app.ts", "export const a = 1\n");
    const plain = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(JSON.parse(plain.logs[0] ?? "")).toMatchObject({ tier: "medium" });
    const raised = await runAssess([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--risk-line",
      "Risk: item 1 (shared caller)",
    ]);
    expect(JSON.parse(raised.logs[0] ?? "")).toMatchObject({ tier: "high" });
  });

  test("Risk: none leaves the tier unchanged", async () => {
    await commitFile("src/app.ts", "export const a = 1\n");
    const result = await runAssess([
      "--base",
      "HEAD~1",
      "--head",
      "HEAD",
      "--risk-line",
      "Risk: none",
    ]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ tier: "medium" });
  });

  test("an unknown ref reports the git failure and exits 2", async () => {
    const result = await runAssess(["--base", "no-such-ref", "--head", "HEAD"]);
    expect(result.code).toBe(2);
    expect(result.errors[0]).toContain("emet assess: git diff failed");
  });

  test("outside a git repository it exits 2", async () => {
    const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), "assess-outside-")));
    process.chdir(outside);
    try {
      const result = await runAssess(["--base", "a", "--head", "b"]);
      expect(result.code).toBe(2);
      expect(result.errors[0]).toContain("not inside a git repository");
    } finally {
      process.chdir(repo);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("prints browserVerify with run false when verify.browser is absent", async () => {
    await commitFile("src/app.ts", "export const a = 1\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      browserVerify: { run: false, reason: "verify.browser is not configured" },
    });
  });

  test("--quick on a docs-only diff reports quickRejected false and exits 0", async () => {
    await commitFile("README.md", "changed\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD", "--quick"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      tier: "passive",
      quickRejected: false,
    });
  });

  test("--quick on a workflow diff reports quickRejected true and exits 1", async () => {
    await commitFile(".github/workflows/ci.yml", "name: ci\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD", "--quick"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ tier: "high", quickRejected: true });
  });

  test("without --quick the output has no quickRejected field", async () => {
    await commitFile(".github/workflows/ci.yml", "name: ci\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.logs[0] ?? "")).not.toHaveProperty("quickRejected");
  });

  test("prints dualReview and finds codex on PATH", async () => {
    await commitFile(".github/workflows/ci.yml", "name: ci\n");
    const binDirectory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "assess-bin-")));
    const codexPath = path.join(binDirectory, "codex");
    await Bun.write(codexPath, "#!/bin/sh\n");
    await Bun.$`chmod +x ${codexPath}`.quiet();
    const codexHome = realpathSync(mkdtempSync(path.join(os.tmpdir(), "assess-codex-home-")));
    await Bun.write(path.join(codexHome, "auth.json"), "{}\n");
    await Bun.write(
      path.join(repo, "emet.config.json"),
      JSON.stringify({ version: 1, review: { dual: "auto" } }),
    );
    const previousPath = process.env.PATH;
    const previousCodexHome = process.env.CODEX_HOME;
    process.env.PATH = `${binDirectory}:${previousPath ?? ""}`;
    process.env.CODEX_HOME = codexHome;
    try {
      const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
      expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
        tier: "high",
        dualReview: { run: true },
      });
    } finally {
      process.env.PATH = previousPath;
      if (previousCodexHome === undefined) delete process.env.CODEX_HOME;
      else process.env.CODEX_HOME = previousCodexHome;
      rmSync(binDirectory, { recursive: true, force: true });
      rmSync(codexHome, { recursive: true, force: true });
    }
  });

  test("dualReview stays off by default even with codex on PATH", async () => {
    await commitFile(".github/workflows/ci.yml", "name: ci\n");
    const binDirectory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "assess-bin-")));
    const codexPath = path.join(binDirectory, "codex");
    await Bun.write(codexPath, "#!/bin/sh\n");
    await Bun.$`chmod +x ${codexPath}`.quiet();
    const previousPath = process.env.PATH;
    process.env.PATH = `${binDirectory}:${previousPath ?? ""}`;
    try {
      const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
      expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
        tier: "high",
        dualReview: { run: false, reason: "review.dual is off" },
      });
    } finally {
      process.env.PATH = previousPath;
      rmSync(binDirectory, { recursive: true, force: true });
    }
  });

  test("dualReview is false for a medium tier", async () => {
    await commitConfig({ version: 1, review: { dual: "auto" } });
    await commitFile("src/app.ts", "export const a = 1\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      dualReview: { run: false, reason: expect.stringContaining("tier") as unknown },
    });
  });

  test("dualReview names review.dual is off for a medium tier by default", async () => {
    await commitFile("src/app.ts", "export const a = 1\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      dualReview: { run: false, reason: "review.dual is off" },
    });
  });

  test("a diff touching only linguist-generated files is passive", async () => {
    await commitFile(".gitattributes", "gen/** linguist-generated\n");
    await commitFile("gen/out.ts", "export const generated = 1\n");
    const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      tier: "passive",
      reasons: ["generated-only diff"],
    });
  });

  test("a diff that adds test.skip( is high and the reason names it", async () => {
    await commitFile("src/a.test.ts", 'test("a", run);\n');
    await commitFile("src/a.test.ts", 'test.skip("a", run);\n');
    expect(await assessLast()).toMatchObject({
      tier: "high",
      reasons: ["added skip or only marker: 1 path (src/a.test.ts)"],
    });
  });

  test("a deleted test is high and a renamed one is not", async () => {
    await commitFile("src/a.test.ts", 'test("a", () => {\n  expect(1).toBe(1);\n});\n');
    await Bun.$`git -C ${repo} config diff.renames false`.quiet();
    await Bun.$`git -C ${repo} mv src/a.test.ts src/b.test.ts`.quiet();
    await Bun.$`git -C ${repo} commit -q -m rename`.quiet();
    expect(await assessLast()).toMatchObject({ tier: "medium" });
    await Bun.$`git -C ${repo} rm -q src/b.test.ts`.quiet();
    await Bun.$`git -C ${repo} commit -q -m delete`.quiet();
    expect(await assessLast()).toMatchObject({
      tier: "high",
      reasons: expect.arrayContaining(["deleted test: 1 path (src/b.test.ts)"]) as unknown,
    });
  });

  test("the user's diff prefix and path quoting settings hide nothing", async () => {
    await Bun.$`git -C ${repo} config diff.noprefix true`.quiet();
    await commitFile("src/ñandú.test.ts", 'test.only("a", run);\n');
    expect(await assessLast()).toMatchObject({ tier: "high" });
  });

  test("package.json is high for scripts and check settings, not for dependencies", async () => {
    await commitPackage({ scripts: { test: "bun test" } });
    await commitPackage({ scripts: { test: "bun test" }, dependencies: { a: "1.0.0" } });
    expect(await assessLast()).toMatchObject({ tier: "medium" });
    await commitPackage({ scripts: { test: "true" }, dependencies: { a: "1.0.0" } });
    expect(await assessLast()).toMatchObject({ tier: "high" });
    await commitPackage({ scripts: { test: "true" }, jest: { bail: 1 } });
    expect(await assessLast()).toMatchObject({ tier: "high" });
    await commitFile("package.json", "{ not json");
    expect(await assessLast()).toMatchObject({ tier: "high" });
  });

  describe("trusted base", () => {
    test("trunk's config decides, not the one the wave edited", async () => {
      await commitConfig({ version: 1, review: { highRiskPaths: ["billing"] } });
      await Bun.$`git -C ${repo} checkout -q -b wave`.quiet();
      await commitConfig({ version: 1, review: { highRiskPaths: [] } });
      await commitFile("src/billing.ts", "export const a = 1\n");
      const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
      expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ tier: "high" });
      expect(result.errors.join("\n")).toContain("differs from main");
    });

    test("in merge mode local trunk decides over the remote one", async () => {
      await commitConfig({ version: 1, landing: { mode: "merge" } });
      await Bun.$`git -C ${repo} update-ref refs/remotes/origin/main HEAD`.quiet();
      await commitConfig({
        version: 1,
        landing: { mode: "merge" },
        review: { highRiskPaths: ["billing"] },
      });
      await Bun.$`git -C ${repo} checkout -q -b wave`.quiet();
      await commitFile("src/billing.ts", "export const a = 1\n");
      expect(await assessLast()).toMatchObject({ tier: "high" });
    });

    test("an invalid config on trunk is an error, not the checkout's say", async () => {
      await commitFile("emet.config.json", "{ not json");
      await Bun.$`git -C ${repo} checkout -q -b wave`.quiet();
      await commitConfig({ version: 1 });
      const result = await runAssess(["--base", "HEAD~1", "--head", "HEAD"]);
      expect(result.code).toBe(2);
      expect(result.logs).toEqual([]);
    });
  });

  describe("--run", () => {
    test("records the final tier with the resolved commits", async () => {
      await commitFile("src/app.ts", "export const a = 1\n");
      const shas = await Bun.$`git -C ${repo} rev-parse HEAD HEAD~1`.quiet().text();
      const [head, base] = shas.trim().split("\n");
      await assessLast("--run", "run-1", "--risk-line", "Risk: item 1 (shared caller)");
      expect(await Bun.file(recordPath()).json()).toEqual({
        tier: "high",
        head,
        base,
        irreversible: [],
      });
    });

    test("a rejected quick run is recorded too", async () => {
      await commitFile(".github/workflows/ci.yml", "name: ci\n");
      await assessLast("--quick", "--run", "run-1");
      expect(await Bun.file(recordPath()).json()).toMatchObject({ tier: "high" });
    });

    test("without --run nothing is written", async () => {
      await commitFile("src/app.ts", "export const a = 1\n");
      await assessLast();
      expect(await Bun.file(recordPath()).exists()).toBe(false);
    });

    test("a missing or unsafe run id fails before any output", async () => {
      const missing = await runAssess(["--base", "HEAD", "--head", "HEAD", "--run"]);
      expect(missing.code).toBe(2);
      const unsafe = await runAssess(["--base", "HEAD", "--head", "HEAD", "--run", "../x"]);
      expect(unsafe.code).not.toBe(0);
      expect([...missing.logs, ...unsafe.logs]).toEqual([]);
    });
  });
});
