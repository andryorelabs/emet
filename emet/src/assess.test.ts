import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  applyRiskLine,
  classifyDiff,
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
  return { paths, addedLines: added.map((line) => ({ path: paths[0] ?? "", line })) };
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
    expect(parseDiffInput("a.ts\0b.ts\0", patch)).toEqual({
      paths: ["a.ts", "b.ts"],
      addedLines: [{ path: "a.ts", line: "new" }],
    });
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
      { paths: generated, addedLines: [], generatedPaths: generated },
      DEFAULT_FORGE_CONFIG,
    );
    expect(result.tier).toBe("passive");
    expect(result.reviewer).toBeNull();
    expect(result.reasons).toEqual(["generated-only diff"]);
  });

  test("a bun.lock change stays high even though it is generated", () => {
    const paths = ["bun.lock", ...generated];
    const result = classifyDiff(
      { paths, addedLines: [], generatedPaths: paths },
      DEFAULT_FORGE_CONFIG,
    );
    expect(result.tier).toBe("high");
    expect(result.reasons).toEqual(["high-risk path (lockfile): 1 path (bun.lock)"]);
  });

  test("generated files never add sink or path reasons", () => {
    const result = classifyDiff(
      {
        paths: ["emet/src/a.ts", "codex/install.md"],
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
