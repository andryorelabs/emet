import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { resolveAfterSpec } from "./afterspec";
import {
  DEFAULT_CODEX_CONFIG,
  DEFAULT_FORGE_CONFIG,
  ForgeConfigError,
  LANDING_UNITS,
  loadForgeConfig,
  loadForgeConfigWithDefaults,
  loadTrustedConfig,
  requireForgeConfig,
  resolveAgentHostName,
  resolveCodexConfig,
  resolveMemoryEnabled,
  resolveWorkerModel,
  type AfterSpecRule,
  type ForgeConfig,
  type LandingUnit,
} from "./config";
import { errorMessage } from "./narrow";

type LoadResult = Awaited<ReturnType<typeof loadForgeConfig>>;

function configOf(result: LoadResult): ForgeConfig {
  if (result.status !== "ok") throw new Error(`expected an ok config, got ${result.status}`);
  return result.config;
}

function reasonOf(result: LoadResult): string {
  if (result.status !== "malformed")
    throw new Error(`expected a malformed config, got ${result.status}`);
  return result.reason;
}

/**
 * `config.ts` gates whether `cleanup` (which force-deletes branches) and
 * `preflight`/`claims`/`slots` run at all — a wrong `repo.trunk` here doesn't
 * just warn, it deletes unmerged work (see `cleanup.ts`'s own file-level doc
 * comment). These tests exercise `validateAndMerge`'s two-tier absent/
 * malformed logic indirectly through `loadForgeConfig` (the only exported
 * entry point), since a repo's own `forge.config.json` is the only realistic
 * way this logic is ever invoked.
 */

let repoRoot: string;

beforeEach(() => {
  repoRoot = mkdtempSync(path.join(os.tmpdir(), "forge-config-test-"));
});

afterEach(() => {
  rmSync(repoRoot, { recursive: true, force: true });
});

async function writeConfig(value: unknown): Promise<void> {
  await Bun.write(
    path.join(repoRoot, "emet.config.json"),
    typeof value === "string" ? value : JSON.stringify(value),
  );
}

describe("loadForgeConfig", () => {
  test("absent when emet.config.json does not exist", async () => {
    expect(await loadForgeConfig(repoRoot)).toEqual({ status: "absent" });
  });

  test("reads a legacy forge.config.json when emet.config.json is absent", async () => {
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({ repo: { trunk: "legacy-trunk", remote: "origin" } }),
    );
    expect(configOf(await loadForgeConfig(repoRoot)).repo.trunk).toBe("legacy-trunk");
  });

  test("emet.config.json wins over forge.config.json", async () => {
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({ repo: { trunk: "legacy-trunk", remote: "origin" } }),
    );
    await writeConfig({ repo: { trunk: "new-trunk", remote: "origin" } });
    expect(configOf(await loadForgeConfig(repoRoot)).repo.trunk).toBe("new-trunk");
  });

  test("malformed on invalid JSON", async () => {
    await writeConfig("{not json");
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toMatch(/not valid JSON/);
  });

  test("malformed when the top-level value is not an object", async () => {
    await writeConfig(["not", "an", "object"]);
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toMatch(/top-level value must be a JSON object/);
  });

  test("an empty object merges cleanly onto every default", async () => {
    await writeConfig({});
    const result = await loadForgeConfig(repoRoot);
    expect(result).toEqual({ status: "ok", config: DEFAULT_FORGE_CONFIG });
  });

  test("a fully-specified config round-trips exactly", async () => {
    const full: ForgeConfig = {
      version: 1,
      repo: { trunk: "develop", remote: "upstream" },
      ticket: { idPattern: "^NFK-\\d+$", branchPrefix: "nfk" },
      concurrency: { waveSize: 2, maxLiveWorkers: 4, runIdleThresholdMs: 60_000 },
      tracker: { kind: "github" },
      preflight: {
        requiredFiles: [{ path: ".env.keys", why: "needed for tests" }],
        requiredCommands: ["gh"],
      },
      handoff: {
        maxLines: 30,
        maxChars: 4000,
        autoChain: true,
        launcher: "orca",
        permissionMode: "acceptEdits",
        afterSpec: "promote",
      },
      interview: { research: false },
      deploy: {
        check: { command: "curl -f x", retries: 3, intervalSeconds: 5, timeoutSeconds: 60 },
      },
      landing: {
        mode: "merge",
        unit: "wave",
        specMergeMethod: "merge",
        pushSpecBranch: false,
        holdIrreversible: false,
      },
      gate: { onHold: "stop" },
      language: { conversation: "es", artifacts: "fr" },
      pr: { autoMerge: false, mergeMethod: "merge", maxCiFixAttempts: 3 },
      usage: { oversizedReadLines: 200, stalledMinutes: 5 },
      attention: { alert: false },
      models: {
        worker: { model: "opus", effort: "high" },
        reviewer: {
          medium: { model: "sonnet", effort: "low" },
          high: { model: "opus", effort: "max" },
          recheck: { model: "haiku", effort: "low" },
        },
        triage: "sonnet",
        escalation: { sonnet: "opus", haiku: "sonnet" },
      },
      review: { highRiskPaths: ["billing"], dual: "auto", contextLines: 5, maxPackageBytes: 1000 },
      budgets: {
        workerAttempts: 3,
        reviewRounds: 4,
        stallNudgeCap: 9,
        askWaitMinutes: 12,
        fixRounds: 3,
      },
      sizing: { inlineMaxLines: 50 },
      map: { path: "docs/map.md" },
      specs: { dir: "docs/s", enabled: true },
    };
    await writeConfig(full);
    expect(await loadForgeConfig(repoRoot)).toEqual({ status: "ok", config: full });
  });

  test("a partial config merges only the provided sections onto defaults", async () => {
    await writeConfig({ repo: { trunk: "develop" } });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("ok");
    const config = configOf(result);
    expect(config.repo).toEqual({ trunk: "develop", remote: "origin" });
    expect(config.ticket).toEqual(DEFAULT_FORGE_CONFIG.ticket);
    expect(config.concurrency).toEqual(DEFAULT_FORGE_CONFIG.concurrency);
  });

  test("rejects an unsupported version", async () => {
    await writeConfig({ version: 2 });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toMatch(/unsupported "version"/);
  });

  test("rejects an empty repo.trunk", async () => {
    await writeConfig({ repo: { trunk: "" } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"repo.trunk" must be a non-empty string/);
  });

  test("rejects an empty repo.remote", async () => {
    await writeConfig({ repo: { remote: "" } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"repo.remote" must be a non-empty string/);
  });

  test("rejects an invalid ticket.idPattern regex", async () => {
    await writeConfig({ ticket: { idPattern: "(unterminated" } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"ticket.idPattern" is not a valid regular expression/);
  });

  test("rejects a ticket.branchPrefix with uppercase or invalid characters", async () => {
    await writeConfig({ ticket: { branchPrefix: "AO_1" } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"ticket.branchPrefix" must be a non-empty lowercase string/);
  });

  test.each([
    [
      "handoff.autoChain",
      { handoff: { autoChain: "yes" } },
      /"handoff.autoChain" must be a boolean/,
    ],
    ["attention.alert", { attention: { alert: "no" } }, /"attention.alert" must be a boolean/],
    ["handoff.launcher", { handoff: { launcher: "tmux" } }, /"handoff.launcher" must be one of/],
    [
      "handoff.permissionMode",
      { handoff: { permissionMode: "plan" } },
      /"handoff.permissionMode" must be one of/,
    ],
    [
      "handoff.afterSpec",
      { handoff: { afterSpec: "ship" } },
      /"handoff.afterSpec" must be one of release\|promote\|none/,
    ],
    [
      "interview.research",
      { interview: { research: "yes" } },
      /"interview.research" must be a boolean/,
    ],
    ["deploy.check", { deploy: { check: "x" } }, /"deploy.check" must be an object/],
    [
      "deploy.check.command",
      { deploy: { check: { command: "" } } },
      /"deploy.check.command" must be a non-empty string/,
    ],
    [
      "deploy.check.retries",
      { deploy: { check: { command: "x", retries: 0 } } },
      /"deploy.check.retries" must be a positive integer/,
    ],
    [
      "deploy.check.intervalSeconds",
      { deploy: { check: { command: "x", retries: 1, intervalSeconds: 0 } } },
      /"deploy.check.intervalSeconds" must be a positive integer/,
    ],
    [
      "deploy.check.timeoutSeconds",
      { deploy: { check: { command: "x", retries: 1, intervalSeconds: 1, timeoutSeconds: -1 } } },
      /"deploy.check.timeoutSeconds" must be a positive integer/,
    ],
    ["landing.mode", { landing: { mode: "push" } }, /"landing.mode" must be one of pr\|merge/],
    ["landing.unit", { landing: { unit: "banana" } }, /"landing.unit" must be one of spec\|wave/],
    [
      "landing.specMergeMethod",
      { landing: { specMergeMethod: "fast-forward" } },
      /"landing.specMergeMethod" must be one of squash\|merge\|rebase/,
    ],
    [
      "landing.pushSpecBranch",
      { landing: { pushSpecBranch: "yes" } },
      /"landing.pushSpecBranch" must be a boolean/,
    ],
    [
      "landing.holdIrreversible",
      { landing: { holdIrreversible: "no" } },
      /"landing.holdIrreversible" must be a boolean/,
    ],
    [
      "gate.onHold",
      { gate: { onHold: "continue" } },
      /"gate.onHold" must be one of fix-and-continue\|stop/,
    ],
    [
      "language.conversation",
      { language: { conversation: "" } },
      /"language.conversation" must be a non-empty string/,
    ],
    [
      "language.artifacts",
      { language: { artifacts: 3 } },
      /"language.artifacts" must be a non-empty string/,
    ],
    ["pr.autoMerge", { pr: { autoMerge: 1 } }, /"pr.autoMerge" must be a boolean/],
    ["pr.mergeMethod", { pr: { mergeMethod: "fast-forward" } }, /"pr.mergeMethod" must be one of/],
    [
      "pr.maxCiFixAttempts",
      { pr: { maxCiFixAttempts: -1 } },
      /"pr.maxCiFixAttempts" must be a non-negative integer/,
    ],
  ])("rejects an invalid %s", async (_field, patch, reason) => {
    await writeConfig(patch);
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toMatch(reason);
  });

  test.each(LANDING_UNITS)("landing.unit accepts %s", async (unit: LandingUnit) => {
    await writeConfig({ landing: { unit } });
    expect(configOf(await loadForgeConfig(repoRoot)).landing.unit).toBe(unit);
  });

  test("landing.mode defaults to pr and accepts merge", async () => {
    await writeConfig({});
    const defaults = {
      unit: "spec",
      specMergeMethod: "merge",
      pushSpecBranch: true,
      holdIrreversible: true,
    } as const;
    expect(configOf(await loadForgeConfig(repoRoot)).landing).toEqual({ mode: "pr", ...defaults });
    await writeConfig({ landing: { mode: "merge" } });
    expect(configOf(await loadForgeConfig(repoRoot)).landing).toEqual({
      mode: "merge",
      ...defaults,
    });
    await writeConfig({ landing: { unit: "wave", pushSpecBranch: false } });
    expect(configOf(await loadForgeConfig(repoRoot)).landing).toEqual({
      mode: "pr",
      unit: "wave",
      specMergeMethod: "merge",
      pushSpecBranch: false,
      holdIrreversible: true,
    });
    await writeConfig({ landing: { holdIrreversible: false } });
    expect(configOf(await loadForgeConfig(repoRoot)).landing.holdIrreversible).toBe(false);
  });

  test.each(["merge", "squash", "rebase"] as const)(
    "landing.specMergeMethod accepts %s",
    async (method) => {
      await writeConfig({ landing: { specMergeMethod: method } });
      expect(configOf(await loadForgeConfig(repoRoot)).landing.specMergeMethod).toBe(method);
    },
  );

  test("gate.onHold defaults to fix-and-continue and accepts stop", async () => {
    await writeConfig({});
    expect(configOf(await loadForgeConfig(repoRoot)).gate).toEqual({ onHold: "fix-and-continue" });
    await writeConfig({ gate: { onHold: "stop" } });
    expect(configOf(await loadForgeConfig(repoRoot)).gate).toEqual({ onHold: "stop" });
  });

  test("afterSpec defaults to none, interview.research to true, deploy to absent", async () => {
    await writeConfig({});
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.handoff.afterSpec).toBe("none");
    expect(config.interview).toEqual({ research: true });
    expect(config.deploy).toBeUndefined();
    await writeConfig({ deploy: {} });
    expect(configOf(await loadForgeConfig(repoRoot)).deploy).toBeUndefined();
  });

  test("afterSpec accepts a rule list with a fallback", async () => {
    const rules: AfterSpecRule[] = [
      { paths: ["apps/site/**", "docs/**"], mode: "promote" },
      { mode: "release" },
    ];
    await writeConfig({ handoff: { afterSpec: rules } });
    expect(configOf(await loadForgeConfig(repoRoot)).handoff.afterSpec).toEqual(rules);
  });

  test("afterSpec accepts the string form", async () => {
    await writeConfig({ handoff: { afterSpec: "promote" } });
    const { afterSpec } = configOf(await loadForgeConfig(repoRoot)).handoff;
    expect(resolveAfterSpec(afterSpec, ["emet/src/promote.ts"]).mode).toBe("promote");
  });

  test.each([
    [
      "a rule without paths that is not last",
      [{ mode: "release" }, { paths: ["a/**"], mode: "none" }],
    ],
    ["an empty paths list", [{ paths: [], mode: "promote" }]],
    ["an empty glob", [{ paths: [""], mode: "promote" }]],
    ["an empty rule list", []],
    ["an unknown mode", [{ mode: "ship" }]],
  ])("rejects an afterSpec rule list with %s", async (_label, afterSpec) => {
    await writeConfig({ handoff: { afterSpec } });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toContain('"handoff.afterSpec"');
  });

  test("deploy.check.paths loads when valid", async () => {
    const check = { command: "x", retries: 1, intervalSeconds: 1, timeoutSeconds: 1 };
    await writeConfig({ deploy: { check: { ...check, paths: ["apps/site/**"] } } });
    expect(configOf(await loadForgeConfig(repoRoot)).deploy?.check?.paths).toEqual([
      "apps/site/**",
    ]);
  });

  test.each([[[]], [[""]], ["apps/**"]])("rejects deploy.check.paths %p", async (paths) => {
    const check = { command: "x", retries: 1, intervalSeconds: 1, timeoutSeconds: 1, paths };
    await writeConfig({ deploy: { check } });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toContain('"deploy.check.paths"');
  });

  test("verify is absent by default", async () => {
    await writeConfig({});
    expect(configOf(await loadForgeConfig(repoRoot)).verify).toBeUndefined();
    await writeConfig({ verify: {} });
    expect(configOf(await loadForgeConfig(repoRoot)).verify).toBeUndefined();
  });

  test("verify.browser loads typed when valid", async () => {
    const browser = {
      startCommand: "bun run dev",
      url: "http://localhost:4321",
      paths: ["apps/site/**"],
    };
    await writeConfig({ verify: { browser } });
    expect(configOf(await loadForgeConfig(repoRoot)).verify?.browser).toEqual(browser);
    await writeConfig({ verify: { browser: { startCommand: "x", url: "http://x" } } });
    expect(configOf(await loadForgeConfig(repoRoot)).verify?.browser?.paths).toBeUndefined();
  });

  const validBrowser = { startCommand: "bun run dev", url: "http://localhost:4321" };

  test.each([
    ["verify", { verify: "x" }, '"verify" must be an object'],
    ["verify.browser", { verify: { browser: "x" } }, '"verify.browser" must be an object'],
    [
      "verify.browser.startCommand",
      { verify: { browser: { ...validBrowser, startCommand: "" } } },
      '"verify.browser.startCommand"',
    ],
    [
      "verify.browser.url",
      { verify: { browser: { ...validBrowser, url: 3 } } },
      '"verify.browser.url"',
    ],
    [
      "verify.browser.paths empty",
      { verify: { browser: { ...validBrowser, paths: [] } } },
      '"verify.browser.paths"',
    ],
    [
      "verify.browser.paths blank glob",
      { verify: { browser: { ...validBrowser, paths: [""] } } },
      '"verify.browser.paths"',
    ],
    [
      "verify.browser unknown key",
      { verify: { browser: { ...validBrowser, extra: true } } },
      '"verify.browser.extra"',
    ],
  ])("rejects %s", async (_name, raw, message) => {
    await writeConfig(raw);
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toContain(message);
  });

  test("validate is absent by default", async () => {
    await writeConfig({});
    expect(configOf(await loadForgeConfig(repoRoot)).validate).toBeUndefined();
    await writeConfig({ validate: {} });
    expect(configOf(await loadForgeConfig(repoRoot)).validate).toBeUndefined();
  });

  test("validate.coupledSurfaces loads typed when valid", async () => {
    const coupledSurfaces = [{ source: "docs/**/*.md", dependents: "apps/site/**" }];
    await writeConfig({ validate: { coupledSurfaces } });
    expect(configOf(await loadForgeConfig(repoRoot)).validate).toEqual({ coupledSurfaces });
  });

  const validPair = { source: "docs/**", dependents: "apps/**" };

  test.each([
    ["validate", { validate: "x" }, '"validate" must be an object'],
    ["validate unknown key", { validate: { extra: 1 } }, '"validate.extra"'],
    [
      "coupledSurfaces not a list",
      { validate: { coupledSurfaces: "x" } },
      "validate.coupledSurfaces",
    ],
    ["coupledSurfaces empty", { validate: { coupledSurfaces: [] } }, "validate.coupledSurfaces"],
    ["pair not an object", { validate: { coupledSurfaces: ["x"] } }, "validate.coupledSurfaces[0]"],
    [
      "pair unknown key",
      { validate: { coupledSurfaces: [{ ...validPair, extra: 1 }] } },
      "validate.coupledSurfaces[0].extra",
    ],
    [
      "source empty",
      { validate: { coupledSurfaces: [{ ...validPair, source: "" }] } },
      "validate.coupledSurfaces[0].source",
    ],
    [
      "dependents missing",
      { validate: { coupledSurfaces: [{ source: "docs/**" }] } },
      "validate.coupledSurfaces[0].dependents",
    ],
  ])("rejects validate %s", async (_name, raw, message) => {
    await writeConfig(raw);
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toContain(message);
  });

  test("this repo's own config promotes the Website and releases everything else", async () => {
    const ownRoot = path.resolve(import.meta.dir, "..", "..");
    const { afterSpec } = configOf(await loadForgeConfig(ownRoot)).handoff;
    const website = resolveAfterSpec(afterSpec, ["apps/site/a.astro", "docs/x.md"]);
    expect(website.mode).toBe("promote");
    expect(website.ruleIndex).toBe(0);
    const cli = resolveAfterSpec(afterSpec, ["emet/src/promote.ts"]);
    expect(cli.mode).toBe("release");
    expect(cli.ruleIndex).toBe(1);
    const mixed = resolveAfterSpec(afterSpec, ["apps/site/a.astro", "emet/src/promote.ts"]);
    expect(mixed.mode).toBe("release");
    expect(resolveAfterSpec(afterSpec, []).mode).toBe("release");
  });

  test("language defaults to en and accepts overrides", async () => {
    await writeConfig({});
    expect(configOf(await loadForgeConfig(repoRoot)).language).toEqual({
      conversation: "en",
      artifacts: "en",
    });
    await writeConfig({ language: { conversation: "es" } });
    expect(configOf(await loadForgeConfig(repoRoot)).language).toEqual({
      conversation: "es",
      artifacts: "en",
    });
  });

  test("accepts pr and handoff.autoChain overrides, including maxCiFixAttempts 0", async () => {
    await writeConfig({
      handoff: { autoChain: true },
      pr: { autoMerge: false, mergeMethod: "rebase", maxCiFixAttempts: 0 },
    });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("ok");
    const config = configOf(result);
    expect(config.handoff.autoChain).toBe(true);
    expect(config.pr).toEqual({ autoMerge: false, mergeMethod: "rebase", maxCiFixAttempts: 0 });
  });

  test.each([
    ["concurrency.waveSize", { concurrency: { waveSize: 0 } }],
    ["concurrency.maxLiveWorkers", { concurrency: { maxLiveWorkers: -1 } }],
    ["concurrency.runIdleThresholdMs", { concurrency: { runIdleThresholdMs: 1.5 } }],
    ["handoff.maxLines", { handoff: { maxLines: 0 } }],
    ["handoff.maxChars", { handoff: { maxChars: -100 } }],
    ["usage.oversizedReadLines", { usage: { oversizedReadLines: 0 } }],
    ["usage.stalledMinutes", { usage: { stalledMinutes: -5 } }],
  ])("rejects a non-positive-integer %s", async (field, patch) => {
    await writeConfig(patch);
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toContain(`"${field}"`);
  });

  test('accepts "auto" for concurrency.maxLiveWorkers', async () => {
    await writeConfig({ concurrency: { maxLiveWorkers: "auto" } });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("ok");
    expect(configOf(result).concurrency.maxLiveWorkers).toBe("auto");
  });

  test('rejects a concurrency.maxLiveWorkers string other than "auto"', async () => {
    await writeConfig({ concurrency: { maxLiveWorkers: "unlimited" } });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toMatch(
      /"concurrency.maxLiveWorkers" must be a positive integer, or the string "auto"/,
    );
  });

  test('defaults concurrency.maxLiveWorkers to "auto" when omitted', async () => {
    await writeConfig({});
    const result = await loadForgeConfig(repoRoot);
    expect(configOf(result).concurrency.maxLiveWorkers).toBe("auto");
  });

  test("rejects preflight.requiredFiles when not an array", async () => {
    await writeConfig({ preflight: { requiredFiles: "nope" } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"preflight.requiredFiles" must be an array/);
  });

  test('rejects a preflight.requiredFiles entry missing "why"', async () => {
    await writeConfig({ preflight: { requiredFiles: [{ path: ".env.keys" }] } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(
      /"preflight.requiredFiles\[0\]" must be \{"path": string, "why": string\}/,
    );
  });

  test("an unrecognized top-level key is never an error", async () => {
    await writeConfig({ tracker: { kind: "github" }, someFutureField: true });
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("ok");
  });

  test("reads tracker.kind", async () => {
    await writeConfig({ tracker: { kind: "github" } });
    const result = await loadForgeConfig(repoRoot);
    expect(configOf(result).tracker).toEqual({
      kind: "github",
    });
  });

  test("keeps the rest of the prose tracker section out of the way", async () => {
    await writeConfig({ tracker: { kind: "linear", readyLabel: "ready-for-agent" } });
    const result = await loadForgeConfig(repoRoot);
    expect(configOf(result).tracker).toEqual({
      kind: "linear",
    });
  });

  test("a config predating tracker.kind reads as null, never a guessed default", async () => {
    await writeConfig({ repo: { trunk: "main" } });
    const result = await loadForgeConfig(repoRoot);
    expect(configOf(result).tracker).toEqual({
      kind: null,
    });
  });

  test("rejects a tracker.kind outside the enum", async () => {
    await writeConfig({ tracker: { kind: "jira" } });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"tracker.kind" must be one of linear\|github\|local/);
  });

  test("rejects a non-object tracker", async () => {
    await writeConfig({ tracker: "github" });
    const result = await loadForgeConfig(repoRoot);
    expect(reasonOf(result)).toMatch(/"tracker" must be an object/);
  });

  test("reads preflight.requiredCommands, defaulting to empty", async () => {
    await writeConfig({ preflight: { requiredCommands: ["rg", "sg"] } });
    const result = await loadForgeConfig(repoRoot);
    expect(configOf(result).preflight.requiredCommands).toEqual(["rg", "sg"]);
  });

  test("rejects preflight.requiredCommands when not an array of non-empty strings", async () => {
    await writeConfig({ preflight: { requiredCommands: "rg" } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toMatch(
      /"preflight.requiredCommands" must be an array/,
    );
    await writeConfig({ preflight: { requiredCommands: [""] } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toMatch(
      /"preflight.requiredCommands\[0\]" must be a non-empty string/,
    );
  });
});

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    return error;
  }
}

describe("requireForgeConfig", () => {
  test("throws ForgeConfigError naming `emet init` when absent", async () => {
    const error = await captureRejection(requireForgeConfig(repoRoot));
    expect(error).toBeInstanceOf(ForgeConfigError);
    expect(errorMessage(error)).toMatch(/emet init/);
  });

  test("throws ForgeConfigError with the validation reason when malformed", async () => {
    await writeConfig({ version: 2 });
    const error = await captureRejection(requireForgeConfig(repoRoot));
    expect(errorMessage(error)).toMatch(/unsupported "version"/);
  });

  test("returns the merged config when valid", async () => {
    await writeConfig({ repo: { trunk: "develop", remote: "origin" } });
    const config = await requireForgeConfig(repoRoot);
    expect(config.repo.trunk).toBe("develop");
  });
});

describe("loadForgeConfigWithDefaults", () => {
  test("degrades to DEFAULT_FORGE_CONFIG with a note when absent", async () => {
    const result = await loadForgeConfigWithDefaults(repoRoot);
    expect(result.config).toEqual(DEFAULT_FORGE_CONFIG);
    expect(result.note).toMatch(/no emet.config.json/);
  });

  test("still throws ForgeConfigError when malformed — a typo is never mistaken for absent", async () => {
    await writeConfig("{not json");
    const error = await captureRejection(loadForgeConfigWithDefaults(repoRoot));
    expect(error).toBeInstanceOf(ForgeConfigError);
  });

  test("returns the real config with no note when valid", async () => {
    await writeConfig({ repo: { trunk: "develop", remote: "origin" } });
    const result = await loadForgeConfigWithDefaults(repoRoot);
    expect(result.config.repo.trunk).toBe("develop");
    expect(result.note).toBeUndefined();
  });
});

describe("resolveRepoRoot", () => {
  test("null outside a git repository", async () => {
    /**
     * resolveRepoRoot() shells `git rev-parse --show-toplevel` against
     * process.cwd() with no override, and this test file's own cwd (this
     * repo's own checkout) is itself a git repo — the only way to exercise
     * the null branch is a different cwd. A real `process.chdir()` would do
     * that, but `bun test` runs every file's tests in one shared process, so
     * mutating global cwd here can race a concurrently-running test in
     * another file that (correctly) assumes its own cwd is unchanged — a
     * separate `bun -e` subprocess, given the tmpdir as its own `cwd`, is
     * isolated instead.
     */
    const script = `import { resolveRepoRoot } from ${JSON.stringify(path.join(import.meta.dirname, "config.ts"))}; console.log(JSON.stringify(await resolveRepoRoot()))`;
    const proc = Bun.spawn(["bun", "-e", script], {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "inherit",
    });
    const output = await new Response(proc.stdout).text();
    await proc.exited;
    expect(JSON.parse(output.trim())).toBeNull();
  });
});

describe("models and review sections", () => {
  test("omitting models and review yields today's behavior", async () => {
    await writeConfig({});
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.models.worker).toEqual({ model: "sonnet", effort: "medium" });
    expect(config.models.reviewer.medium).toEqual({ model: "opus", effort: "medium" });
    expect(config.models.reviewer.high).toEqual({ model: "opus", effort: "medium" });
    expect(config.models.triage).toBe("haiku");
    expect(config.review.highRiskPaths).toEqual([]);
    expect(config.review.dual).toBe("off");
    expect(config.memory).toBeUndefined();
    expect(resolveMemoryEnabled(config)).toBe("auto");
  });

  test("a partial models section merges onto defaults", async () => {
    await writeConfig({ models: { reviewer: { high: { effort: "max" } } } });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.models.reviewer.high).toEqual({ model: "opus", effort: "max" });
    expect(config.models.reviewer.medium).toEqual(DEFAULT_FORGE_CONFIG.models.reviewer.medium);
    expect(config.models.worker).toEqual(DEFAULT_FORGE_CONFIG.models.worker);
  });

  test.each([
    [{ models: "x" }, /"models" must be an object/],
    [{ models: { worker: { effort: "turbo" } } }, /"models.worker.effort" must be one of/],
    [{ models: { worker: { model: "" } } }, /"models.worker.model"/],
    [{ models: { reviewer: { medium: 3 } } }, /"models.reviewer.medium" must be an object/],
    [{ models: { triage: "" } }, /"models.triage"/],
    [{ budgets: "x" }, /"budgets" must be an object/],
    [{ budgets: { workerAttempts: 0 } }, /"budgets.workerAttempts" must be a positive integer/],
    [{ budgets: { reviewRounds: 1.5 } }, /"budgets.reviewRounds" must be a positive integer/],
    [{ budgets: { fixRounds: 0 } }, /"budgets.fixRounds" must be a positive integer/],
    [{ budgets: { stallNudgeCap: -1 } }, /"budgets.stallNudgeCap" must be a positive integer/],
    [{ models: { escalation: [] } }, /"models.escalation" must be an object/],
    [
      { models: { escalation: { sonnet: "" } } },
      /"models.escalation.sonnet" must be a non-empty string/,
    ],
    [{ sizing: { inlineMaxLines: 0 } }, /"sizing.inlineMaxLines" must be a positive integer/],
    [{ map: { path: "" } }, /"map.path" must be a non-empty string/],
    [{ specs: { dir: 3 } }, /"specs.dir" must be a non-empty string/],
    [{ specs: { enabled: "yes" } }, /"specs.enabled" must be a boolean/],
    [{ review: { highRiskPaths: "auth" } }, /"review.highRiskPaths" must be an array/],
    [{ review: { highRiskPaths: [""] } }, /"review.highRiskPaths\[0\]"/],
    [{ review: { dual: "always" } }, /"review.dual" must be one of auto\|off/],
    [{ memory: { enabled: "on" } }, /"memory.enabled" must be one of auto\|off/],
  ])("malformed for %j", async (value, pattern) => {
    await writeConfig(value);
    const result = await loadForgeConfig(repoRoot);
    expect(result.status).toBe("malformed");
    expect(reasonOf(result)).toMatch(pattern);
  });

  test("review defaults: dual off, 3 context lines, 200 KiB package cap", async () => {
    await writeConfig({});
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.review.dual).toBe("off");
    expect(config.review.contextLines).toBe(3);
    expect(config.review.maxPackageBytes).toBe(204_800);
    expect(config.handoff.autoChain).toBe(true);
    expect(config.models.reviewer.recheck).toEqual({ model: "sonnet", effort: "medium" });
  });

  test("review.contextLines and review.maxPackageBytes are read and validated", async () => {
    await writeConfig({ review: { contextLines: 0, maxPackageBytes: 1024 } });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.review.contextLines).toBe(0);
    expect(config.review.maxPackageBytes).toBe(1024);
    await writeConfig({ review: { contextLines: -1 } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toMatch(/"review.contextLines"/);
    await writeConfig({ review: { maxPackageBytes: 0 } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toMatch(/"review.maxPackageBytes"/);
  });

  test("models.reviewer.recheck is read and validated", async () => {
    await writeConfig({ models: { reviewer: { recheck: { effort: "high" } } } });
    expect(configOf(await loadForgeConfig(repoRoot)).models.reviewer.recheck).toEqual({
      model: "sonnet",
      effort: "high",
    });
    await writeConfig({ models: { reviewer: { recheck: 3 } } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toMatch(/"models.reviewer.recheck"/);
  });

  test("review.dual is read", async () => {
    await writeConfig({ review: { dual: "off" } });
    expect(configOf(await loadForgeConfig(repoRoot)).review.dual).toBe("off");
  });

  test("memory.enabled is read", async () => {
    await writeConfig({ memory: { enabled: "off" } });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.memory).toEqual({ enabled: "off" });
    expect(resolveMemoryEnabled(config)).toBe("off");
  });

  test("review.highRiskPaths is read", async () => {
    await writeConfig({ review: { highRiskPaths: ["billing", "ledger"] } });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.review.highRiskPaths).toEqual(["billing", "ledger"]);
  });
});

describe("new scaffold defaults", () => {
  test("defaults match the spec", () => {
    expect(DEFAULT_FORGE_CONFIG.budgets).toEqual({
      workerAttempts: 2,
      reviewRounds: 2,
      stallNudgeCap: 6,
      askWaitMinutes: 30,
      fixRounds: 2,
    });
    expect(DEFAULT_FORGE_CONFIG.models.escalation).toEqual({ sonnet: "opus" });
    expect(DEFAULT_FORGE_CONFIG.sizing.inlineMaxLines).toBe(100);
    expect(DEFAULT_FORGE_CONFIG.map.path).toBe("docs/agents/codebase.md");
    expect(DEFAULT_FORGE_CONFIG.specs.dir).toBe("docs/specs");
  });

  test("a partial budgets section keeps the other defaults", async () => {
    await writeConfig({ budgets: { reviewRounds: 5 } });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.budgets).toEqual({
      workerAttempts: 2,
      reviewRounds: 5,
      stallNudgeCap: 6,
      askWaitMinutes: 30,
      fixRounds: 2,
    });
  });

  test("a user escalation map replaces the default map", async () => {
    await writeConfig({ models: { escalation: { haiku: "sonnet" } } });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.models.escalation).toEqual({ haiku: "sonnet" });
  });
});

describe("resolveWorkerModel", () => {
  test("falls back to models.worker when the ticket names no model", () => {
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG)).toEqual({ model: "sonnet", effort: "medium" });
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG, "  ")).toEqual({
      model: "sonnet",
      effort: "medium",
    });
  });

  test("a ticket Model: wins and keeps the configured effort", () => {
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG, " opus ")).toEqual({
      model: "opus",
      effort: "medium",
    });
  });

  test("a model/effort ticket value overrides both parts", () => {
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG, "opus/high")).toEqual({
      model: "opus",
      effort: "high",
    });
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG, " opus / xhigh ")).toEqual({
      model: "opus",
      effort: "xhigh",
    });
  });

  test("an unknown effort part is ignored and an empty model falls back to the config", () => {
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG, "opus/turbo")).toEqual({
      model: "opus",
      effort: "medium",
    });
    expect(resolveWorkerModel(DEFAULT_FORGE_CONFIG, "/high")).toEqual(
      DEFAULT_FORGE_CONFIG.models.worker,
    );
  });
});

describe("agentHost and codex section", () => {
  test("defaults to the claude host and the research codex defaults", async () => {
    await writeConfig({});
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(resolveAgentHostName(config)).toBe("claude");
    const codex = resolveCodexConfig(config);
    expect(codex).toEqual(DEFAULT_CODEX_CONFIG);
    expect(codex.minVersion).toBe("0.167.0");
    expect(codex.sandbox).toBe("danger-full-access");
    expect(codex.models.worker.model).toBe("gpt-5.6-terra");
    for (const choice of [
      codex.models.worker,
      codex.models.workerOverride,
      codex.models.reviewer.medium,
      codex.models.reviewer.high,
      codex.models.triage,
      codex.models.session,
    ]) {
      const lastFallback = choice.fallback.at(-1);
      expect(lastFallback).toBeDefined();
      expect(["gpt-5.6-terra", "gpt-5.6-luna", "gpt-6-luna"]).toContain(lastFallback ?? "");
    }
    expect(codex.models.session.planEffort).toBe("high");
    await writeConfig({ codex: {} });
    expect(configOf(await loadForgeConfig(repoRoot)).codex).toEqual(DEFAULT_CODEX_CONFIG);
  });

  test("accepts codex as the host and overrides single codex keys", async () => {
    await writeConfig({
      agentHost: "codex",
      codex: {
        sandbox: "workspace-write",
        models: { worker: { model: "gpt-x", fallback: ["gpt-y"] } },
      },
    });
    const config = configOf(await loadForgeConfig(repoRoot));
    expect(config.agentHost).toBe("codex");
    expect(config.codex?.sandbox).toBe("workspace-write");
    expect(config.codex?.models.worker).toEqual({
      model: "gpt-x",
      effort: "medium",
      fallback: ["gpt-y"],
    });
    expect(config.codex?.models.triage).toEqual(DEFAULT_CODEX_CONFIG.models.triage);
  });

  test("rejects ultra effort anywhere in the codex section", async () => {
    await writeConfig({ codex: { models: { worker: { effort: "ultra" } } } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toContain("codex.models.worker.effort");
    await writeConfig({ codex: { effort: "ultra" } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toContain("codex.effort");
    await writeConfig({ codex: { models: { session: { planEffort: "ultra" } } } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toContain("planEffort");
  });

  test("rejects an unknown host, sandbox and malformed minVersion", async () => {
    await writeConfig({ agentHost: "gemini" });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toContain("agentHost");
    await writeConfig({ codex: { sandbox: "none" } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toContain("codex.sandbox");
    await writeConfig({ codex: { minVersion: "latest" } });
    expect(reasonOf(await loadForgeConfig(repoRoot))).toContain("codex.minVersion");
  });
});

function git(...args: string[]): void {
  const result = Bun.spawnSync(["git", "-C", repoRoot, ...args], { stderr: "pipe" });
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
}

function commitAll(): void {
  git("add", "-A");
  git("commit", "-q", "--allow-empty", "-m", "commit");
}

async function rejectionOf(trunkRef: string): Promise<unknown> {
  try {
    await loadTrustedConfig(repoRoot, trunkRef);
  } catch (error: unknown) {
    return error;
  }
  return undefined;
}

describe("loadTrustedConfig", () => {
  beforeEach(() => {
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
  });

  test("the base decides over a loosened checkout, and the difference is reported", async () => {
    await writeConfig({ pr: { autoMerge: false } });
    commitAll();
    git("checkout", "-q", "-b", "spec/7");
    await writeConfig({ pr: { autoMerge: true } });
    commitAll();
    const { config, checkoutDiffers } = await loadTrustedConfig(repoRoot, "main");
    expect(config.pr.autoMerge).toBe(false);
    expect(checkoutDiffers).toBe(true);
  });

  test("a checkout that only spells the same values differently does not differ", async () => {
    await writeConfig({ version: 1, pr: { autoMerge: true } });
    commitAll();
    await writeConfig({ version: 1 });
    expect((await loadTrustedConfig(repoRoot, "main")).checkoutDiffers).toBe(false);
  });

  test("a deleted or invalid checkout config still yields the base's", async () => {
    await writeConfig({ pr: { autoMerge: false } });
    commitAll();
    const file = path.join(repoRoot, "emet.config.json");
    rmSync(file);
    const deleted = await loadTrustedConfig(repoRoot, "main");
    await Bun.write(file, "{ not json");
    const invalid = await loadTrustedConfig(repoRoot, "main");
    for (const loaded of [deleted, invalid]) {
      expect(loaded.config.pr.autoMerge).toBe(false);
      expect(loaded.checkoutDiffers).toBe(true);
    }
  });

  test("reads the legacy file name at the base", async () => {
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({ pr: { autoMerge: false } }),
    );
    commitAll();
    await writeConfig({ pr: { autoMerge: true } });
    const { config, checkoutDiffers } = await loadTrustedConfig(repoRoot, "main");
    expect(config.pr.autoMerge).toBe(false);
    expect(checkoutDiffers).toBe(true);
  });

  test("falls back to the checkout, then to the defaults, when the base has no config", async () => {
    commitAll();
    expect(await loadTrustedConfig(repoRoot, "main")).toEqual({
      config: DEFAULT_FORGE_CONFIG,
      checkoutDiffers: false,
    });
    await writeConfig({ pr: { autoMerge: false } });
    const { config, checkoutDiffers } = await loadTrustedConfig(repoRoot, "main");
    expect(config.pr.autoMerge).toBe(false);
    expect(checkoutDiffers).toBe(false);
  });

  test("an invalid config at the base is an error naming it, never the checkout's", async () => {
    await writeConfig({ pr: { autoMerge: "yes" } });
    commitAll();
    await writeConfig({ pr: { autoMerge: true } });
    const error = await rejectionOf("main");
    expect(error).toBeInstanceOf(ForgeConfigError);
    expect(errorMessage(error)).toContain("main:emet.config.json");
  });

  test("a base that does not exist is an error when the checkout has a config", async () => {
    commitAll();
    expect((await loadTrustedConfig(repoRoot, "nope")).config).toEqual(DEFAULT_FORGE_CONFIG);
    await writeConfig({ pr: { autoMerge: true } });
    const error = await rejectionOf("nope");
    expect(error).toBeInstanceOf(ForgeConfigError);
    expect(errorMessage(error)).toContain("nope");
  });
});
