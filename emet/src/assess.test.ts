import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  applyRiskLine,
  classifyDiff,
  findIrreversibleLanding,
  irreversibleChanges,
  parseDiffInput,
  parseRiskLine,
  detectAssessEnvironment,
  type AssessEnvironment,
  type DiffInput,
} from "./assess";
import { DEFAULT_FORGE_CONFIG, type ForgeConfig } from "./config";
import { isObject } from "./narrow";

const NO_CODEX: AssessEnvironment = {
  agentBrowserOnPath: false,
  codexOnPath: false,
  codexAuthPresent: false,
  codexModelsCachePaths: [],
};

let dualDirectory: string;

beforeEach(() => {
  dualDirectory = mkdtempSync(path.join(os.tmpdir(), "assess-dual-test-"));
});

afterEach(() => {
  rmSync(dualDirectory, { recursive: true, force: true });
});

function diffOf(paths: string[], added: string[] = []): DiffInput {
  return {
    paths,
    addedLines: added.map((line) => ({ path: paths[0] ?? "", line })),
    removedLines: [],
    deletedPaths: [],
  };
}

function deleted(filePath: string): DiffInput {
  return { ...diffOf([filePath]), deletedPaths: [filePath] };
}

function rewriteOf(filePath: string, removed: string[], added: string[]): DiffInput {
  return {
    ...diffOf([filePath], added),
    removedLines: removed.map((line) => ({ path: filePath, line })),
  };
}

describe("classifyDiff", () => {
  test("docs-only diff is passive and dispatches no reviewer", () => {
    const result = classifyDiff(
      diffOf(["README.md", "docs/guide/setup.mdx", "LICENSE"]),
      DEFAULT_FORGE_CONFIG,
    );
    expect(result.tier).toBe("passive");
    expect(result.reviewer).toBeNull();
  });

  test("empty diff is passive", () => {
    expect(classifyDiff(diffOf([]), DEFAULT_FORGE_CONFIG).tier).toBe("passive");
  });

  test.each([
    ["CI workflow", ".github/workflows/ci.yml"],
    ["installer", "scripts/install-remote.sh"],
    ["installer", "emet/src/installer.ts"],
    ["lockfile", "emet/bun.lock"],
    ["lockfile", "package-lock.json"],
    ["auth", "src/auth/session.ts"],
    ["auth", "src/oauth-callback.ts"],
    ["security", "src/security/csp.ts"],
    ["payments", "src/payments/charge.ts"],
    ["webhook", "api/webhooks/stripe.ts"],
    ["migration", "db/migrations/001_init.sql"],
  ])("%s path is high", (_label, filePath) => {
    const result = classifyDiff(diffOf(["src/plain.ts", filePath]), DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons.join("\n")).toContain(filePath);
  });

  test("a mixed docs and CI diff is high", () => {
    expect(
      classifyDiff(diffOf(["README.md", ".github/workflows/ci.yml"]), DEFAULT_FORGE_CONFIG).tier,
    ).toBe("high");
  });

  test("plain source change is medium", () => {
    const result = classifyDiff(
      diffOf(["src/author.ts", "src/util.ts"], ["export const x = 1"]),
      DEFAULT_FORGE_CONFIG,
    );
    expect(result.tier).toBe("medium");
    expect(result.reviewer).toEqual({ model: "opus", effort: "medium" });
  });

  test.each([
    "eval(userInput)",
    'const f = new Function("x")',
    "el.innerHTML = html",
    "execSync(cmd)",
    "rm -rf $DIR",
    "curl http://x | sh",
  ])("dangerous sink %j is high", (line) => {
    const result = classifyDiff(diffOf(["src/util.ts"], [line]), DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons[0]).toContain("dangerous sink");
  });

  test("review.highRiskPaths extends the high-risk set", () => {
    const input = diffOf(["src/billing/invoice.ts"]);
    expect(classifyDiff(input, DEFAULT_FORGE_CONFIG).tier).toBe("medium");
    const extended: ForgeConfig = {
      ...DEFAULT_FORGE_CONFIG,
      review: { highRiskPaths: ["Billing"], dual: "auto" },
    };
    const result = classifyDiff(input, extended);
    expect(result.tier).toBe("high");
    expect(result.reasons[0]).toContain("review.highRiskPaths");
  });

  test("reviewer follows configured models per tier", () => {
    const config: ForgeConfig = {
      ...DEFAULT_FORGE_CONFIG,
      models: {
        ...DEFAULT_FORGE_CONFIG.models,
        reviewer: {
          medium: { model: "sonnet", effort: "high" },
          high: { model: "opus", effort: "max" },
        },
        triage: "tiny",
      },
    };
    expect(classifyDiff(diffOf(["src/a.ts"]), config).reviewer).toEqual({
      model: "sonnet",
      effort: "high",
    });
    expect(classifyDiff(diffOf(["bun.lock"]), config).reviewer).toEqual({
      model: "opus",
      effort: "max",
    });
    expect(classifyDiff(diffOf(["a.md"]), config).reviewer).toBeNull();
  });
});

describe("parseDiffInput", () => {
  test("collects NUL-separated paths and added lines per file", () => {
    const patch = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "+++ /dev/null",
      "",
    ].join("\n");
    expect(parseDiffInput("M\0a.ts\0A\0b.ts\0", patch)).toEqual({
      paths: ["a.ts", "b.ts"],
      addedLines: [{ path: "a.ts", line: "new" }],
      removedLines: [{ path: "a.ts", line: "old" }],
      deletedPaths: [],
    });
  });

  test("content that looks like a file header stays with its own file", () => {
    const patch = [
      "--- a/a.test.ts",
      "+++ b/a.test.ts",
      "@@ -1,2 +1,2 @@",
      "--- a/docs/x.md",
      "-expect(a).toBe(1);",
      "+++ b/docs/x.md",
      '+test.skip("a", run);',
      "",
    ].join("\n");
    expect(parseDiffInput("M\0a.test.ts\0", patch)).toMatchObject({
      addedLines: [
        { path: "a.test.ts", line: "++ b/docs/x.md" },
        { path: "a.test.ts", line: 'test.skip("a", run);' },
      ],
      removedLines: [
        { path: "a.test.ts", line: "-- a/docs/x.md" },
        { path: "a.test.ts", line: "expect(a).toBe(1);" },
      ],
    });
  });

  test("a deleted file is listed and its lines keep the old path", () => {
    const patch = ["--- a/a.test.ts", "+++ /dev/null", "@@ -1 +0,0 @@", "-expect(1);", ""].join(
      "\n",
    );
    expect(parseDiffInput("D\0a.test.ts\0", patch)).toEqual({
      paths: ["a.test.ts"],
      addedLines: [],
      removedLines: [{ path: "a.test.ts", line: "expect(1);" }],
      deletedPaths: ["a.test.ts"],
    });
  });

  test("a rename lists both paths and deletes neither", () => {
    expect(parseDiffInput("R100\0a.test.ts\0b.test.ts\0M\0c.ts\0", "")).toMatchObject({
      paths: ["a.test.ts", "b.test.ts", "c.ts"],
      deletedPaths: [],
    });
  });

  test("a test renamed to a path no runner collects counts as deleted", () => {
    expect(parseDiffInput("R100\0src/a.test.ts\0src/a.ts\0", "").deletedPaths).toEqual([
      "src/a.test.ts",
    ]);
  });

  test("a path with a space loses the tab git appends to it", () => {
    const patch = ["--- a/a b.ts\t", "+++ b/a b.ts\t", "@@ -0,0 +1 @@", "+new", ""].join("\n");
    expect(parseDiffInput("M\0a b.ts\0", patch).addedLines).toEqual([
      { path: "a b.ts", line: "new" },
    ]);
  });
});

describe("classifyDiff weakened checks", () => {
  test.each([
    ["emet config", "emet.config.json"],
    ["emet config", "forge.config.json"],
    [".gitattributes", ".gitattributes"],
    [".gitattributes", "packages/a/.gitattributes"],
    ["host settings or hooks", ".claude/settings.json"],
    ["host settings or hooks", ".claude/settings.local.json"],
    ["host settings or hooks", ".claude/hooks/rm-guard.ts"],
    ["host settings or hooks", ".codex/config.toml"],
    ["host settings or hooks", "hooks/hooks.json"],
    ["host settings or hooks", ".husky/pre-push"],
    ["agent standards", "AGENTS.md"],
    ["agent standards", "apps/site/CLAUDE.md"],
    ["agent standards", "docs/agents/emet.md"],
    ["agent standards", "CODING_STANDARDS.md"],
    ["agent standards", ".claude/skills/tdd/SKILL.md"],
    ["lint, type or test config", "eslint.config.ts"],
    ["lint, type or test config", ".oxlintrc.json"],
    ["lint, type or test config", "tsconfig.base.json"],
    ["lint, type or test config", "apps/web/vitest.config.mts"],
    ["lint, type or test config", "bunfig.toml"],
    ["lint, type or test config", "pytest.ini"],
  ])("%s: %s is high", (label, filePath) => {
    const result = classifyDiff(diffOf([filePath]), DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual([`protected file (${label}): 1 path (${filePath})`]);
  });

  test("a protected file marked generated is still high", () => {
    const input = { ...diffOf(["emet.config.json"]), generatedPaths: ["emet.config.json"] };
    expect(classifyDiff(input, DEFAULT_FORGE_CONFIG).tier).toBe("high");
  });

  test.each(["src/config.ts", "src/hooks/use-theme.ts", "src/settings.json", "package.json"])(
    "%s alone is medium",
    (filePath) => {
      expect(classifyDiff(diffOf([filePath]), DEFAULT_FORGE_CONFIG).tier).toBe("medium");
    },
  );

  test("the codebase map a run refreshes is not a standard", () => {
    const input = diffOf(["docs/agents/codebase.md"]);
    expect(classifyDiff(input, DEFAULT_FORGE_CONFIG).tier).toBe("passive");
  });

  test("changed package scripts are high", () => {
    const input = { ...diffOf(["package.json"]), packageCheckPaths: ["package.json"] };
    const result = classifyDiff(input, DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual([
      "protected file (package scripts or check settings): 1 path (package.json)",
    ]);
  });

  test("a deleted test is high, a deleted source or fixture is not", () => {
    const result = classifyDiff(deleted("src/a.test.ts"), DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual(["deleted test: 1 path (src/a.test.ts)"]);
    for (const filePath of ["tests/test_api.py", "pkg/api_test.go", "e2e/login.ts"]) {
      expect(classifyDiff(deleted(filePath), DEFAULT_FORGE_CONFIG).tier).toBe("high");
    }
    for (const filePath of ["src/a.ts", "tests/fixtures/a.json", "tests/README.md"]) {
      expect(classifyDiff(deleted(filePath), DEFAULT_FORGE_CONFIG).tier).not.toBe("high");
    }
  });

  test.each([
    'test.skip("adds", run);',
    '  it.only("adds", run);',
    'describe.skipIf(isCi)("api", run);',
    'test.concurrent.only("adds", run);',
    'test["skip"]("adds", run);',
    'setup(); test.skip("adds", run);',
    'xit("adds", run);',
    "  .skip(",
    "  t.Skip()",
    '@pytest.mark.skip(reason="slow")',
    "#[ignore]",
    'test("adds", { skip: true }, run);',
  ])("added marker %j is high", (line) => {
    const result = classifyDiff(diffOf(["src/a.test.ts"], [line]), DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual(["added skip or only marker: 1 path (src/a.test.ts)"]);
  });

  test.each([
    ["a string", "src/a.test.ts", `const line = 'test.skip("adds", run);';`],
    ["a template literal", "src/a.test.ts", "write(`it.only(1)`);"],
    ["a comment", "src/a.test.ts", 'run(); // test.skip("adds")'],
    ["a JSDoc line", "src/a.test.ts", " * test.skip( is not allowed"],
    ["a fixture", "tests/fixtures/a.test.ts", 'test.skip("adds", run);'],
    ["a query builder", "src/query.ts", "rows.skip(10).only(fields);"],
    ["a document", "docs/testing.md", 'test.skip("adds", run);'],
  ])("a marker inside %s does not count", (_where, filePath, line) => {
    const input = diffOf([filePath, "src/b.ts"], [line]);
    expect(classifyDiff(input, DEFAULT_FORGE_CONFIG).tier).toBe("medium");
  });

  test("removing a skip marker is not a signal", () => {
    const input = rewriteOf("src/a.test.ts", ['test.skip("a", run);'], ['test("a", run);']);
    expect(classifyDiff(input, DEFAULT_FORGE_CONFIG).tier).toBe("medium");
  });

  test("more assertions removed than added is high and says how many", () => {
    const input = rewriteOf(
      "src/a.test.ts",
      ["expect(a).toBe(1);", "assert.equal(b, 2);"],
      ["expect(a).toBeDefined();", "// expect(b).toBe(2);"],
    );
    const result = classifyDiff(input, DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual(["assertions: 2 removed, 1 added (src/a.test.ts)"]);
  });

  test("assertions rewritten or moved between tests are medium", () => {
    const rewritten = rewriteOf("src/a.test.ts", ["expect(a).toBe(1);"], ["expect(a).toBe(2);"]);
    expect(classifyDiff(rewritten, DEFAULT_FORGE_CONFIG).tier).toBe("medium");
    const moved: DiffInput = {
      paths: ["src/a.test.ts", "src/b.test.ts"],
      addedLines: [{ path: "src/b.test.ts", line: "expect(a).toBe(1);" }],
      removedLines: [{ path: "src/a.test.ts", line: "expect(a).toBe(1);" }],
      deletedPaths: [],
    };
    expect(classifyDiff(moved, DEFAULT_FORGE_CONFIG).tier).toBe("medium");
  });

  test("assertions outside tests are not counted", () => {
    const input = rewriteOf("src/a.ts", ["assert(ready);"], []);
    expect(classifyDiff(input, DEFAULT_FORGE_CONFIG).tier).toBe("medium");
  });
});

describe("emet assess (cli)", () => {
  let repo: string;

  beforeEach(async () => {
    repo = mkdtempSync(path.join(os.tmpdir(), "forge-assess-test-"));
    await Bun.$`git init -q -b main ${repo}`.quiet();
    await Bun.$`git -C ${repo} config user.email t@t.t`.quiet();
    await Bun.$`git -C ${repo} config user.name t`.quiet();
    await Bun.write(path.join(repo, "README.md"), "hi\n");
    await Bun.$`git -C ${repo} add -A`.quiet();
    await Bun.$`git -C ${repo} commit -q -m base`.quiet();
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  async function assessAfter(files: Record<string, string>): Promise<{ tier: string }> {
    await Promise.all(
      Object.entries(files).map(([name, content]) => Bun.write(path.join(repo, name), content)),
    );
    await Bun.$`git -C ${repo} add -A`.quiet();
    await Bun.$`git -C ${repo} commit -q -m change`.quiet();
    const binPath = new URL("../bin/emet.ts", import.meta.url).pathname;
    const output = await Bun.$`bun ${binPath} assess --base HEAD~1 --head HEAD`.cwd(repo).quiet();
    const parsed: unknown = JSON.parse(output.stdout.toString());
    if (!isObject(parsed) || typeof parsed.tier !== "string") {
      throw new Error("assess output has no string tier");
    }
    return { tier: parsed.tier };
  }

  test("docs fixture is passive", async () => {
    expect((await assessAfter({ "README.md": "changed\n" })).tier).toBe("passive");
  });

  test("CI fixture is high", async () => {
    expect((await assessAfter({ ".github/workflows/ci.yml": "on: push\n" })).tier).toBe("high");
  });

  test("plain source fixture is medium", async () => {
    expect((await assessAfter({ "src/app.ts": "export const a = 1\n" })).tier).toBe("medium");
  });

  test("--risk-line raises a medium diff to high", async () => {
    await Bun.write(path.join(repo, "src/app.ts"), "export const a = 1\n");
    await Bun.$`git -C ${repo} add -A`.quiet();
    await Bun.$`git -C ${repo} commit -q -m change`.quiet();
    const binPath = new URL("../bin/emet.ts", import.meta.url).pathname;
    const output =
      await Bun.$`bun ${binPath} assess --base HEAD~1 --head HEAD --risk-line ${"Risk: item 1 (shared caller)"}`
        .cwd(repo)
        .quiet();
    expect(JSON.parse(output.stdout.toString())).toMatchObject({ tier: "high" });
  });
});

describe("parseRiskLine", () => {
  test("Risk: none is recognised as no risk", () => {
    expect(parseRiskLine("Risk: none")).toEqual({ kind: "none" });
  });

  test("Risk: item N (reason) is recognised with its reason", () => {
    expect(parseRiskLine("Risk: item 3 (shared caller in guard.ts)")).toEqual({
      kind: "item",
      reason: "item 3 (shared caller in guard.ts)",
    });
  });

  test("unparseable text is treated as a risk item rather than silently ignored", () => {
    expect(parseRiskLine("looks fine?").kind).toBe("item");
    expect(parseRiskLine("").kind).toBe("item");
  });
});

describe("applyRiskLine", () => {
  const medium = classifyDiff(diffOf(["src/a.ts"]), DEFAULT_FORGE_CONFIG);
  const passive = classifyDiff(diffOf(["a.md"]), DEFAULT_FORGE_CONFIG);
  const high = classifyDiff(diffOf(["bun.lock"]), DEFAULT_FORGE_CONFIG);

  test("none never changes the tier, including never lowering high", () => {
    expect(applyRiskLine(high, "Risk: none", DEFAULT_FORGE_CONFIG)).toEqual(high);
    expect(applyRiskLine(medium, "Risk: none", DEFAULT_FORGE_CONFIG)).toEqual(medium);
    expect(applyRiskLine(passive, "Risk: none", DEFAULT_FORGE_CONFIG)).toEqual(passive);
  });

  test("a risk item raises medium to high with the high reviewer", () => {
    const raised = applyRiskLine(
      medium,
      "Risk: item 2 (touches shared parser)",
      DEFAULT_FORGE_CONFIG,
    );
    expect(raised.tier).toBe("high");
    expect(raised.reviewer).toEqual(DEFAULT_FORGE_CONFIG.models.reviewer.high);
    expect(raised.reasons.join("\n")).toContain("risk line");
  });

  test("a risk item raises passive to medium", () => {
    const raised = applyRiskLine(
      passive,
      "Risk: item 1 (docs change ships a script)",
      DEFAULT_FORGE_CONFIG,
    );
    expect(raised.tier).toBe("medium");
    expect(raised.reviewer).toEqual(DEFAULT_FORGE_CONFIG.models.reviewer.medium);
  });

  test("a risk item leaves high unchanged", () => {
    expect(applyRiskLine(high, "Risk: item 1 (x)", DEFAULT_FORGE_CONFIG).tier).toBe("high");
  });
});

const browserConfig = (paths?: string[]): ForgeConfig => ({
  ...DEFAULT_FORGE_CONFIG,
  verify: {
    browser: {
      startCommand: "bun run dev",
      url: "http://localhost:4321",
      ...(paths === undefined ? {} : { paths }),
    },
  },
});

describe("classifyDiff browserVerify", () => {
  const onPath = { ...NO_CODEX, agentBrowserOnPath: true };

  test("runs when a changed path matches the configured globs", () => {
    const result = classifyDiff(
      diffOf(["apps/site/src/a.astro"]),
      browserConfig(["apps/site/**"]),
      onPath,
    );
    expect(result.browserVerify.run).toBe(true);
  });

  test("runs when paths is absent", () => {
    expect(classifyDiff(diffOf(["src/a.ts"]), browserConfig(), onPath).browserVerify.run).toBe(
      true,
    );
  });

  test("does not run when no changed path matches", () => {
    const { browserVerify } = classifyDiff(
      diffOf(["emet/src/x.ts"]),
      browserConfig(["apps/site/**"]),
      onPath,
    );
    expect(browserVerify.run).toBe(false);
    expect(browserVerify.reason).toContain("paths");
  });

  test("does not run when the binary is not on PATH", () => {
    const { browserVerify } = classifyDiff(diffOf(["src/a.ts"]), browserConfig(), NO_CODEX);
    expect(browserVerify.run).toBe(false);
    expect(browserVerify.reason).toContain("agent-browser");
  });

  test("the binary is assumed absent when no environment is given", () => {
    expect(classifyDiff(diffOf(["src/a.ts"]), browserConfig()).browserVerify.run).toBe(false);
  });

  test("does not run when verify.browser is absent", () => {
    const { browserVerify } = classifyDiff(diffOf(["src/a.ts"]), DEFAULT_FORGE_CONFIG, onPath);
    expect(browserVerify.run).toBe(false);
    expect(browserVerify.reason).toContain("verify.browser");
  });

  test("does not run for a docs-only passive diff", () => {
    const result = classifyDiff(diffOf(["README.md"]), browserConfig(), onPath);
    expect(result.tier).toBe("passive");
    expect(result.browserVerify.run).toBe(false);
    expect(result.browserVerify.reason).toContain("reviewer");
  });

  test("a risk line that raises passive to medium re-evaluates browserVerify", () => {
    const input = diffOf(["README.md"]);
    const config = browserConfig();
    const passive = classifyDiff(input, config, onPath);
    const raised = applyRiskLine(passive, "Risk: item 1 (x)", config, {
      input,
      environment: onPath,
    });
    expect(raised.browserVerify.run).toBe(true);
  });
});

describe("classifyDiff dualReview", () => {
  const withCodex: AssessEnvironment = {
    agentBrowserOnPath: false,
    codexOnPath: true,
    codexAuthPresent: true,
    codexModelsCachePaths: [],
  };
  const highDiff = diffOf([".github/workflows/ci.yml"]);
  const dualAuto: ForgeConfig = {
    ...DEFAULT_FORGE_CONFIG,
    review: { ...DEFAULT_FORGE_CONFIG.review, dual: "auto" },
  };

  test("is off by default even with codex installed and signed in", () => {
    const { dualReview } = classifyDiff(highDiff, DEFAULT_FORGE_CONFIG, withCodex);
    expect(dualReview).toEqual({ run: false, reason: "review.dual is off" });
  });

  test("runs for a high tier on the claude host with review.dual auto and codex ready", () => {
    const { dualReview } = classifyDiff(highDiff, dualAuto, withCodex);
    expect(dualReview.run).toBe(true);
  });

  test("names the tier when it is not high", () => {
    const { dualReview } = classifyDiff(diffOf(["src/a.ts"]), dualAuto, withCodex);
    expect(dualReview.run).toBe(false);
    expect(dualReview.reason).toContain("tier");
  });

  test("names agentHost when the host is codex", () => {
    const config: ForgeConfig = { ...dualAuto, agentHost: "codex" };
    const { dualReview } = classifyDiff(highDiff, config, withCodex);
    expect(dualReview.run).toBe(false);
    expect(dualReview.reason).toContain("agentHost");
  });

  test("names review.dual when it is off", () => {
    const config: ForgeConfig = {
      ...DEFAULT_FORGE_CONFIG,
      review: { highRiskPaths: [], dual: "off" },
    };
    const { dualReview } = classifyDiff(highDiff, config, withCodex);
    expect(dualReview.run).toBe(false);
    expect(dualReview.reason).toContain("review.dual");
  });

  test("names codex when the binary is missing, and when no environment is given", () => {
    const missing = { ...withCodex, codexOnPath: false };
    expect(classifyDiff(highDiff, dualAuto, missing).dualReview.reason).toContain("codex");
    const byDefault = classifyDiff(highDiff, dualAuto).dualReview;
    expect(byDefault.run).toBe(false);
  });

  test("names auth.json when Codex is not signed in", () => {
    const signedOut = { ...withCodex, codexAuthPresent: false };
    const { dualReview } = classifyDiff(highDiff, dualAuto, signedOut);
    expect(dualReview.run).toBe(false);
    expect(dualReview.reason).toContain("auth.json");
  });

  test("names the reviewerHigh model when the models cache resolves nothing", () => {
    const cachePath = path.join(dualDirectory, "models_cache.json");
    writeFileSync(
      cachePath,
      JSON.stringify({
        models: [{ slug: "unrelated", visibility: "list", supported_reasoning_levels: ["high"] }],
      }),
    );
    const { dualReview } = classifyDiff(highDiff, dualAuto, {
      ...withCodex,
      codexModelsCachePaths: [cachePath],
    });
    expect(dualReview.run).toBe(false);
    expect(dualReview.reason).toContain("reviewerHigh");
  });

  test("runs when the models cache resolves the reviewerHigh model", () => {
    const cachePath = path.join(dualDirectory, "models_cache.json");
    writeFileSync(
      cachePath,
      JSON.stringify({
        models: [{ slug: "gpt-6-luna", visibility: "list", supported_reasoning_levels: ["high"] }],
      }),
    );
    const { dualReview } = classifyDiff(highDiff, dualAuto, {
      ...withCodex,
      codexModelsCachePaths: [cachePath],
    });
    expect(dualReview.run).toBe(true);
  });

  test("a risk line that raises medium to high re-evaluates dualReview", () => {
    const input = diffOf(["src/a.ts"]);
    const medium = classifyDiff(input, dualAuto, withCodex);
    const raised = applyRiskLine(medium, "Risk: item 1 (x)", dualAuto, {
      input,
      environment: withCodex,
    });
    expect(raised.tier).toBe("high");
    expect(raised.dualReview.run).toBe(true);
  });
});

describe("detectAssessEnvironment", () => {
  test("reads auth.json and the models cache from the given Codex home", async () => {
    const signedOut = await detectAssessEnvironment(dualDirectory);
    expect(signedOut.codexAuthPresent).toBe(false);
    expect(signedOut.codexModelsCachePaths).toEqual([
      path.join(dualDirectory, "models_cache.json"),
    ]);
    writeFileSync(path.join(dualDirectory, "auth.json"), "{}");
    expect((await detectAssessEnvironment(dualDirectory)).codexAuthPresent).toBe(true);
  });
});

describe("classifyDiff generated paths and grouped reasons", () => {
  const generated = ["codex/skills/a.md", "emet/src/embedded-tree.generated.ts"];

  test("a diff touching only generated files is passive", () => {
    const result = classifyDiff(
      { ...diffOf(generated), generatedPaths: generated },
      DEFAULT_FORGE_CONFIG,
    );
    expect(result.tier).toBe("passive");
    expect(result.reviewer).toBeNull();
    expect(result.reasons).toEqual(["generated-only diff"]);
  });

  test("a bun.lock change stays high even though it is generated", () => {
    const paths = ["bun.lock", ...generated];
    const result = classifyDiff({ ...diffOf(paths), generatedPaths: paths }, DEFAULT_FORGE_CONFIG);
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual(["high-risk path (lockfile): 1 path (bun.lock)"]);
  });

  test("generated files never add sink or path reasons", () => {
    const result = classifyDiff(
      {
        ...diffOf(["emet/src/a.ts", "codex/install.md"]),
        addedLines: [{ path: "codex/install.md", line: "eval(x)" }],
        generatedPaths: ["codex/install.md"],
      },
      DEFAULT_FORGE_CONFIG,
    );
    expect(result.tier).toBe("medium");
  });

  test("paths containing install still count as high", () => {
    expect(classifyDiff(diffOf(["scripts/install-remote.ts"]), DEFAULT_FORGE_CONFIG).tier).toBe(
      "high",
    );
  });

  test("reasons group by label with a count and three sample paths", () => {
    const paths = ["a/auth/1.ts", "a/auth/2.ts", "a/auth/3.ts", "a/auth/4.ts", "b/security/x.ts"];
    const result = classifyDiff(diffOf(paths), DEFAULT_FORGE_CONFIG);
    expect(result.reasons).toEqual([
      "high-risk path (auth): 4 paths (a/auth/1.ts, a/auth/2.ts, a/auth/3.ts, ...)",
      "high-risk path (security): 1 path (b/security/x.ts)",
    ]);
  });

  test("dualReview reports review.dual is off for a non-high tier", () => {
    const { dualReview } = classifyDiff(diffOf(["src/a.ts"]), DEFAULT_FORGE_CONFIG, {
      ...NO_CODEX,
      codexOnPath: true,
    });
    expect(dualReview).toEqual({ run: false, reason: "review.dual is off" });
  });
});

describe("irreversibleChanges", () => {
  test.each([
    "supabase/migrations/20260101_users.sql",
    "db/migrate/20260101_add_users.rb",
    "alembic/versions/1a2b_users.py",
    "drizzle/0001_users.sql",
    "sql/V2__users.sql",
    "scripts/run-migration.ts",
    "db/migrations/0004_add_test.ts",
  ])("names the migration path %s", (filePath) => {
    expect(irreversibleChanges(diffOf([filePath]))).toEqual([filePath]);
  });

  test.each([
    "docs/how-to/migration.md",
    "src/migration.test.ts",
    "tests/fixtures/migrations/1.sql",
    "src/app.ts",
  ])("leaves out %s", (filePath) => {
    expect(irreversibleChanges(diffOf([filePath]))).toEqual([]);
  });

  test("a generated or deleted migration still counts", () => {
    const filePath = "prisma/migrations/1/migration.sql";
    const input = { ...deleted(filePath), generatedPaths: [filePath] };
    expect(irreversibleChanges(input)).toEqual([filePath]);
  });

  test.each([
    ["src/db.ts", ["await sql`drop table users`;"]],
    ["src/db.ts", ["ALTER TABLE users", "  DROP COLUMN email;"]],
    ["src/db.ts", ["ALTER TABLE users DROP email;"]],
    ["src/db.ts", ['run("TRUNCATE users");']],
    ["src/db.ts", ['run("DELETE FROM users");']],
    ["scripts/reset.sh", ['  --command "DROP DATABASE app"']],
    ["schema.sql", ["truncate users;"]],
    ["schema.sql", ["delete from users;"]],
  ])("finds data-destroying SQL in %s: %j", (filePath, added) => {
    expect(irreversibleChanges(diffOf([filePath], added))).toEqual([filePath]);
  });

  test.each([
    ["src/db.ts", ['run("DELETE FROM users WHERE id = 1");']],
    ["src/db.ts", ["ALTER TABLE users DROP CONSTRAINT users_key;"]],
    ["src/card.tsx", ['<p className="truncate text-sm">Delete from library</p>']],
    ["src/db.ts", ["/**", " * DROP TABLE users is refused", " */"]],
    ["schema.sql", ["-- DROP TABLE users;", "CREATE TABLE users (id int);"]],
    ["src/db.test.ts", ['run("DROP TABLE users");']],
    ["README.md", ["DROP TABLE users;"]],
  ])("ignores what destroys nothing in %s: %j", (filePath, added) => {
    expect(irreversibleChanges(diffOf([filePath], added))).toEqual([]);
  });

  test("removing destructive SQL is not a destructive change", () => {
    expect(irreversibleChanges(rewriteOf("src/db.ts", ["DROP TABLE users;"], []))).toEqual([]);
  });

  test("names each file once", () => {
    const filePath = "db/migrations/1.sql";
    expect(irreversibleChanges(diffOf([filePath], ["DROP TABLE users;"]))).toEqual([filePath]);
  });
});

describe("findIrreversibleLanding", () => {
  let repo = "";

  function git(...args: string[]): void {
    const result = Bun.spawnSync(["git", "-C", repo, ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  }

  function commitFile(name: string, content: string): void {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    writeFileSync(path.join(repo, name), content);
    git("add", name);
    git("commit", "-q", "-m", `add ${name}`);
  }

  beforeEach(() => {
    repo = mkdtempSync(path.join(os.tmpdir(), "assess-landing-"));
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
    commitFile("README.md", "start\n");
    git("checkout", "-q", "-b", "wave");
    commitFile("db/migrations/1.sql", "CREATE TABLE a (id int);\n");
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  test("names what the branch brings, not what only trunk has", async () => {
    git("checkout", "-q", "main");
    commitFile("db/migrations/0.sql", "CREATE TABLE b (id int);\n");
    expect(await findIrreversibleLanding(repo, "main", "wave")).toEqual(["db/migrations/1.sql"]);
  });

  test("is empty once trunk has the work squashed", async () => {
    git("checkout", "-q", "main");
    git("merge", "-q", "--squash", "wave");
    git("commit", "-q", "-m", "squashed");
    expect(await findIrreversibleLanding(repo, "main", "wave")).toEqual([]);
  });

  test("still answers when the branch conflicts with trunk", async () => {
    commitFile("README.md", "wave\n");
    git("checkout", "-q", "main");
    commitFile("README.md", "trunk\n");
    expect(await findIrreversibleLanding(repo, "main", "wave")).toEqual(["db/migrations/1.sql"]);
  });
});
