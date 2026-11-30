import { afterEach, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import {
  CONFIG_SCHEMA_URL,
  buildForgeConfig,
  buildTrackerConfig,
  deriveIdPrefix,
  defaultBootstrap,
  detectAfterSpec,
  defaultSelfCheck,
  detectGoSelfCheck,
  detectJsSelfCheck,
  detectOwnedPaths,
  detectPackageManager,
  detectTrackerKind,
  detectTrunk,
  emetSectionOf,
  hasLinearMcpServer,
  InitUsageError,
  keepFilledSections,
  parseInitArguments,
  run,
  type InitHost,
  substituteTemplate,
  upsertEmetSection,
  type DetectedRepoInfo,
} from "./init";

describe("deriveIdPrefix", () => {
  test("takes the first three letters, uppercased", () => {
    expect(deriveIdPrefix("nfkit")).toBe("NFK");
    expect(deriveIdPrefix("le-petit-prince")).toBe("LEP");
  });

  test("strips non-letters before taking the prefix", () => {
    expect(deriveIdPrefix("a-1-b")).toBe("AB");
  });

  test("falls back to TICKET for a basename with no letters", () => {
    expect(deriveIdPrefix("1234")).toBe("TICKET");
    expect(deriveIdPrefix("")).toBe("TICKET");
  });
});

describe("substituteTemplate", () => {
  test("replaces every known placeholder", () => {
    expect(substituteTemplate("hello {{NAME}}, you are {{ROLE}}", { NAME: "x", ROLE: "y" })).toBe(
      "hello x, you are y",
    );
  });

  test("throws on an unresolved placeholder", () => {
    expect(() => substituteTemplate("hello {{MISSING}}", {})).toThrow(
      /unknown placeholder \{\{MISSING\}\}/,
    );
  });
});

describe("parseInitArguments", () => {
  test("defaults to force: false, no tracker override", () => {
    expect(parseInitArguments([])).toEqual({
      force: false,
      trackerOverride: null,
      afterSpecOverride: null,
      linearTeamOverride: null,
      linearProjectOverride: null,
      trunkOverride: null,
      checkCommandsOverride: null,
      schemaPathsOverride: null,
      dryRun: false,
    });
  });

  test("parses --force", () => {
    expect(parseInitArguments(["--force"])).toEqual({
      force: true,
      trackerOverride: null,
      afterSpecOverride: null,
      linearTeamOverride: null,
      linearProjectOverride: null,
      trunkOverride: null,
      checkCommandsOverride: null,
      schemaPathsOverride: null,
      dryRun: false,
    });
  });

  test("parses --tracker <kind>", () => {
    expect(parseInitArguments(["--tracker", "github"])).toEqual({
      force: false,
      trackerOverride: "github",
      afterSpecOverride: null,
      linearTeamOverride: null,
      linearProjectOverride: null,
      trunkOverride: null,
      checkCommandsOverride: null,
      schemaPathsOverride: null,
      dryRun: false,
    });
  });

  test("parses --after-spec <mode>", () => {
    expect(parseInitArguments(["--after-spec", "release"]).afterSpecOverride).toBe("release");
  });

  test("rejects an unknown --after-spec value", () => {
    expect(() => parseInitArguments(["--after-spec", "ship"])).toThrow(
      /--after-spec must be one of release\|promote\|none/,
    );
  });

  test("parses the per-question flags", () => {
    const options = parseInitArguments([
      "--linear-team",
      "ENG",
      "--linear-project",
      "Platform",
      "--trunk",
      "develop",
      "--check-cmd",
      "bun run check",
      "--check-cmd",
      "bun run test",
      "--schema-paths",
      "prisma/schema.prisma,migrations/",
      "--dry-run",
    ]);
    expect(options).toMatchObject({
      linearTeamOverride: "ENG",
      linearProjectOverride: "Platform",
      trunkOverride: "develop",
      checkCommandsOverride: ["bun run check", "bun run test"],
      schemaPathsOverride: ["prisma/schema.prisma", "migrations/"],
      dryRun: true,
    });
  });

  test("a value flag with an empty value is a usage error", () => {
    expect(() => parseInitArguments(["--trunk", " "])).toThrow(InitUsageError);
  });

  test("rejects an unknown --tracker value", () => {
    expect(() => parseInitArguments(["--tracker", "jira"])).toThrow(
      /--tracker must be one of linear\|github\|local/,
    );
  });
});

describe("buildForgeConfig", () => {
  test("materializes every field from the detected info", () => {
    const detected: DetectedRepoInfo = {
      repoName: "nfkit",
      packageManager: "bun",
      trunk: "main",
      trunkWasDetected: true,
      tracker: "local",
      idPrefix: "NFK",
      selfCheck: ["bun run check"],
    };
    const config = buildForgeConfig(detected);
    expect(config.repo).toEqual({ trunk: "main", remote: "origin" });
    expect(config.ticket).toEqual({
      idPattern: String.raw`^[a-z0-9-]+-\d{2,}$`,
      branchPrefix: "emet",
    });
    expect(config.landing.mode).toBe("pr");
    expect(config.version).toBe(1);
    expect(config.concurrency.waveSize).toBeGreaterThan(0);
    expect(config.tracker).toEqual({ kind: "local" });
    expect(config.preflight.requiredCommands).toEqual([]);
    expect(config.language).toEqual({ conversation: "en", artifacts: "en" });
    expect(config.handoff.afterSpec).toBe("none");
    expect(config.interview).toEqual({ research: true });
    expect(buildForgeConfig({ ...detected, afterSpec: "promote" }).handoff.afterSpec).toBe(
      "promote",
    );
  });

  test("local with no remote defaults landing.mode to merge", () => {
    const detected: DetectedRepoInfo = {
      repoName: "nfkit",
      packageManager: "bun",
      trunk: "main",
      trunkWasDetected: true,
      tracker: "local",
      idPrefix: "NFK",
      selfCheck: [],
      hasRemote: false,
    };
    expect(buildForgeConfig(detected).landing.mode).toBe("merge");
    expect(buildForgeConfig({ ...detected, hasRemote: true }).landing.mode).toBe("pr");
    expect(buildForgeConfig({ ...detected, tracker: "github" }).landing.mode).toBe("pr");
  });

  test("seeds preflight.requiredCommands with gh for a github tracker", () => {
    const detected: DetectedRepoInfo = {
      repoName: "nfkit",
      packageManager: "bun",
      trunk: "main",
      trunkWasDetected: true,
      tracker: "github",
      idPrefix: "NFK",
      selfCheck: [],
    };
    expect(buildForgeConfig(detected).preflight.requiredCommands).toEqual(["gh"]);
  });
});

describe("buildTrackerConfig", () => {
  const base: DetectedRepoInfo = {
    repoName: "nfkit",
    packageManager: "bun",
    trunk: "main",
    trunkWasDetected: true,
    tracker: "local",
    idPrefix: "NFK",
    selfCheck: [],
  };

  test("linear: onPrOpen/onPrMerge automatic, no per-kind sub-object", () => {
    const tracker = buildTrackerConfig({ ...base, tracker: "linear" });
    expect(tracker.kind).toBe("linear");
    expect(tracker.transitions).toEqual({
      onStart: "worker",
      onPrOpen: "automatic",
      onPrMerge: "automatic",
    });
    expect(tracker.github).toBeUndefined();
    expect(tracker.local).toBeUndefined();
  });

  test("github: onPrOpen coordinator (label swap), onPrMerge automatic (closing keyword), stateLabels match emet init's own label creation", () => {
    const tracker = buildTrackerConfig({ ...base, tracker: "github" });
    expect(tracker.kind).toBe("github");
    expect(tracker.transitions).toEqual({
      onStart: "worker",
      onPrOpen: "coordinator",
      onPrMerge: "automatic",
    });
    expect(tracker.github).toEqual({
      priorityLabels: {},
      stateLabels: {
        todo: "status:todo",
        "in-progress": "status:in-progress",
        "in-review": "status:in-review",
      },
    });
  });

  test("local: every transition is coordinator and no local.idPrefix is written", () => {
    const tracker = buildTrackerConfig({ ...base, tracker: "local", idPrefix: "NFK" });
    expect(tracker.kind).toBe("local");
    expect(tracker.transitions).toEqual({
      onStart: "coordinator",
      onPrOpen: "coordinator",
      onPrMerge: "coordinator",
    });
    expect(tracker.local).toBeUndefined();
  });

  test("no kind writes the deprecated readyLabel, triageLabels or prReference", () => {
    for (const tracker of ["linear", "github", "local"] as const) {
      const config = buildTrackerConfig({ ...base, tracker });
      expect(config).not.toHaveProperty("readyLabel");
      expect(config).not.toHaveProperty("triageLabels");
      expect(config).not.toHaveProperty("prReference");
    }
  });
});

describe("filesystem-based detection", () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "emet-init-test-"));
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  test("detectPackageManager: bun.lock wins", async () => {
    await Bun.write(path.join(repoRoot, "bun.lock"), "");
    expect(await detectPackageManager(repoRoot)).toBe("bun");
  });

  test("detectPackageManager: pnpm-lock.yaml -> pnpm", async () => {
    await Bun.write(path.join(repoRoot, "pnpm-lock.yaml"), "");
    expect(await detectPackageManager(repoRoot)).toBe("pnpm");
  });

  test("detectPackageManager: package-lock.json -> npm", async () => {
    await Bun.write(path.join(repoRoot, "package-lock.json"), "");
    expect(await detectPackageManager(repoRoot)).toBe("npm");
  });

  test("detectPackageManager: bare package.json -> npm", async () => {
    await Bun.write(path.join(repoRoot, "package.json"), "{}");
    expect(await detectPackageManager(repoRoot)).toBe("npm");
  });

  test("detectPackageManager: packageManager field when no lockfile", async () => {
    await Bun.write(path.join(repoRoot, "package.json"), '{"packageManager":"pnpm@9.1.0"}');
    expect(await detectPackageManager(repoRoot)).toBe("pnpm");
  });

  test("detectPackageManager: yarn.lock -> yarn", async () => {
    await Bun.write(path.join(repoRoot, "yarn.lock"), "");
    expect(await detectPackageManager(repoRoot)).toBe("yarn");
  });

  test("detectPackageManager: uv.lock -> uv, poetry.lock -> poetry", async () => {
    await Bun.write(path.join(repoRoot, "pyproject.toml"), "[project]\n");
    await Bun.write(path.join(repoRoot, "uv.lock"), "");
    expect(await detectPackageManager(repoRoot)).toBe("uv");
    rmSync(path.join(repoRoot, "uv.lock"));
    await Bun.write(path.join(repoRoot, "poetry.lock"), "");
    expect(await detectPackageManager(repoRoot)).toBe("poetry");
  });

  test("detectPackageManager: requirements.txt and setup.py -> pip", async () => {
    await Bun.write(path.join(repoRoot, "requirements.txt"), "");
    expect(await detectPackageManager(repoRoot)).toBe("pip");
    rmSync(path.join(repoRoot, "requirements.txt"));
    await Bun.write(path.join(repoRoot, "setup.py"), "");
    expect(await detectPackageManager(repoRoot)).toBe("pip");
  });

  test("detectPackageManager: go.mod with no package.json -> go", async () => {
    await Bun.write(path.join(repoRoot, "go.mod"), "module example.com/x\n");
    expect(await detectPackageManager(repoRoot)).toBe("go");
  });

  test("detectPackageManager: Cargo.toml -> cargo", async () => {
    await Bun.write(path.join(repoRoot, "Cargo.toml"), "[package]\n");
    expect(await detectPackageManager(repoRoot)).toBe("cargo");
  });

  test("detectPackageManager: pyproject.toml -> pip", async () => {
    await Bun.write(path.join(repoRoot, "pyproject.toml"), "[project]\n");
    expect(await detectPackageManager(repoRoot)).toBe("pip");
  });

  test("detectPackageManager: nothing recognizable -> unknown", async () => {
    expect(await detectPackageManager(repoRoot)).toBe("unknown");
  });

  test("hasLinearMcpServer: true when a server key mentions linear", async () => {
    await Bun.write(
      path.join(repoRoot, ".mcp.json"),
      JSON.stringify({ mcpServers: { "linear-server": { command: "npx", args: ["mcp-remote"] } } }),
    );
    expect(await hasLinearMcpServer(repoRoot)).toBe(true);
  });

  test("hasLinearMcpServer: true when only the args mention linear", async () => {
    await Bun.write(
      path.join(repoRoot, ".mcp.json"),
      JSON.stringify({
        mcpServers: {
          issues: { command: "npx", args: ["mcp-remote", "https://mcp.linear.app/sse"] },
        },
      }),
    );
    expect(await hasLinearMcpServer(repoRoot)).toBe(true);
  });

  test("hasLinearMcpServer: false with no .mcp.json", async () => {
    expect(await hasLinearMcpServer(repoRoot)).toBe(false);
  });

  test("hasLinearMcpServer: false when present but unrelated", async () => {
    await Bun.write(
      path.join(repoRoot, ".mcp.json"),
      JSON.stringify({ mcpServers: { supabase: { command: "bun", args: ["run", "mcp.ts"] } } }),
    );
    expect(await hasLinearMcpServer(repoRoot)).toBe(false);
  });

  test("hasLinearMcpServer: false on malformed JSON, never throws", async () => {
    await Bun.write(path.join(repoRoot, ".mcp.json"), "{not json");
    expect(await hasLinearMcpServer(repoRoot)).toBe(false);
  });

  async function initRepoWithCommit(): Promise<void> {
    await Bun.$`git -C ${repoRoot} init --quiet --initial-branch=main`.quiet();
    await Bun.$`git -C ${repoRoot} config user.email test@example.com`.quiet();
    await Bun.$`git -C ${repoRoot} config user.name test`.quiet();
    await Bun.$`git -C ${repoRoot} commit --quiet --allow-empty -m init`.quiet();
  }

  test("detectAfterSpec: release with a v tag and a release workflow", async () => {
    await initRepoWithCommit();
    await Bun.$`git -C ${repoRoot} tag -m release v1.2.0`.quiet();
    await Bun.write(path.join(repoRoot, ".github", "workflows", "release.yml"), "name: r\n");
    expect(await detectAfterSpec(repoRoot)).toBe("release");
  });

  test("detectAfterSpec: none with a v tag but no release workflow", async () => {
    await initRepoWithCommit();
    await Bun.$`git -C ${repoRoot} tag -m release v1.2.0`.quiet();
    expect(await detectAfterSpec(repoRoot)).toBe("none");
  });

  test("detectAfterSpec: promote with develop, no tag and no release workflow", async () => {
    await initRepoWithCommit();
    await Bun.$`git -C ${repoRoot} branch develop`.quiet();
    expect(await detectAfterSpec(repoRoot)).toBe("promote");
  });

  test("detectAfterSpec: none without develop or tags, and outside a repo", async () => {
    expect(await detectAfterSpec(repoRoot)).toBe("none");
    await initRepoWithCommit();
    expect(await detectAfterSpec(repoRoot)).toBe("none");
  });

  test("detectTrunk: null outside a git repository", async () => {
    expect(await detectTrunk(repoRoot)).toBeNull();
  });

  test("detectTrunk: null when origin/HEAD symref is unset, even inside a repo", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    expect(await detectTrunk(repoRoot)).toBeNull();
  });

  test("detectTrunk: resolves the trunk from a real origin/HEAD symref, regardless of the current branch", async () => {
    const remoteRoot = mkdtempSync(path.join(os.tmpdir(), "emet-init-remote-"));
    try {
      await Bun.$`git -C ${remoteRoot} init --quiet --bare --initial-branch=main`.quiet();
      await Bun.$`git -C ${repoRoot} init --quiet --initial-branch=main`.quiet();
      await Bun.$`git -C ${repoRoot} config user.email test@example.com`.quiet();
      await Bun.$`git -C ${repoRoot} config user.name test`.quiet();
      await Bun.$`git -C ${repoRoot} commit --quiet --allow-empty -m init`.quiet();
      await Bun.$`git -C ${repoRoot} remote add origin ${remoteRoot}`.quiet();
      await Bun.$`git -C ${repoRoot} push --quiet origin main`.quiet();
      await Bun.$`git -C ${repoRoot} remote set-head origin main`.quiet();
      await Bun.$`git -C ${repoRoot} checkout --quiet -b some-feature-branch`.quiet();

      expect(await detectTrunk(repoRoot)).toBe("main");
    } finally {
      rmSync(remoteRoot, { recursive: true, force: true });
    }
  });

  test('detectJsSelfCheck: prefers a single "check" script', async () => {
    await Bun.write(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { check: "x", lint: "y", typecheck: "z" } }),
    );
    expect(await detectJsSelfCheck(repoRoot, "bun")).toEqual(["bun run check"]);
  });

  test('detectJsSelfCheck: falls back to lint+typecheck when no "check" script', async () => {
    await Bun.write(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { lint: "y", typecheck: "z" } }),
    );
    expect(await detectJsSelfCheck(repoRoot, "pnpm")).toEqual([
      "pnpm run lint",
      "pnpm run typecheck",
    ]);
  });

  test('detectJsSelfCheck: npm uses "npm run", not "npm run run"', async () => {
    await Bun.write(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { check: "x" } }),
    );
    expect(await detectJsSelfCheck(repoRoot, "npm")).toEqual(["npm run check"]);
  });

  test("detectJsSelfCheck: empty when neither script exists", async () => {
    await Bun.write(path.join(repoRoot, "package.json"), JSON.stringify({ scripts: {} }));
    expect(await detectJsSelfCheck(repoRoot, "bun")).toEqual([]);
  });

  test("detectJsSelfCheck: empty with no package.json at all", async () => {
    expect(await detectJsSelfCheck(repoRoot, "bun")).toEqual([]);
  });

  test("detectGoSelfCheck: the fixed pair with no Makefile", async () => {
    expect(await detectGoSelfCheck(repoRoot)).toEqual(["go build ./...", "go test ./..."]);
  });

  test('detectGoSelfCheck: adds "make lint" only if the Makefile declares that target', async () => {
    await Bun.write(path.join(repoRoot, "Makefile"), "lint:\n\tgolangci-lint run\n");
    expect(await detectGoSelfCheck(repoRoot)).toEqual([
      "go build ./...",
      "go test ./...",
      "make lint",
    ]);
  });

  test("detectGoSelfCheck: a Makefile without a lint target does not add it", async () => {
    await Bun.write(path.join(repoRoot, "Makefile"), "build:\n\tgo build ./...\n");
    expect(await detectGoSelfCheck(repoRoot)).toEqual(["go build ./...", "go test ./..."]);
  });

  test("detectTrackerKind: null when there is no Linear MCP server, issue usage or .scratch/", async () => {
    expect(await detectTrackerKind(repoRoot)).toBeNull();
  });

  test("detectTrackerKind: local when .scratch/ exists", async () => {
    await Bun.$`mkdir -p ${path.join(repoRoot, ".scratch", "feature")}`.quiet();
    expect(await detectTrackerKind(repoRoot)).toBe("local");
  });

  test("detectTrackerKind: linear takes priority over any GitHub signal", async () => {
    await Bun.write(
      path.join(repoRoot, ".mcp.json"),
      JSON.stringify({ mcpServers: { "linear-server": { command: "npx", args: [] } } }),
    );
    expect(await detectTrackerKind(repoRoot)).toBe("linear");
  });
});

describe("issue-tracker templates carry the v2 spec and ticket blocks", () => {
  const templatesDirectory = path.resolve(import.meta.dir, "..", "templates");

  for (const kind of ["github", "linear", "local"] as const) {
    test(`${kind}: documents Global Constraints, Review Focus and Interfaces`, async () => {
      const content = await Bun.file(
        path.join(templatesDirectory, `issue-tracker-${kind}.md.tpl`),
      ).text();
      expect(content).toContain("## Global Constraints");
      expect(content).toContain("## Review Focus");
      expect(content).toContain("## Interfaces");
      expect(content).toContain("Covers:");
    });
  }
});

describe("ecosystem defaults", () => {
  test("defaultSelfCheck is non-empty per ecosystem", () => {
    expect(defaultSelfCheck("cargo")).toEqual(["cargo test", "cargo clippy -- -D warnings"]);
    expect(defaultSelfCheck("uv")).toEqual(["uv run pytest"]);
    expect(defaultSelfCheck("poetry")).toEqual(["poetry run pytest"]);
    expect(defaultSelfCheck("pip")).toEqual(["pytest"]);
    expect(defaultSelfCheck("go")).toEqual(["go build ./...", "go test ./..."]);
    expect(defaultSelfCheck("unknown")).toEqual([]);
  });

  test("defaultBootstrap matches the spec per ecosystem", () => {
    expect(defaultBootstrap("bun")).toEqual(["bun install --frozen-lockfile"]);
    expect(defaultBootstrap("pnpm")).toEqual(["pnpm install --frozen-lockfile"]);
    expect(defaultBootstrap("yarn")).toEqual(["yarn install --immutable"]);
    expect(defaultBootstrap("npm")).toEqual(["npm ci"]);
    expect(defaultBootstrap("uv")).toEqual(["uv sync"]);
    expect(defaultBootstrap("poetry")).toEqual(["poetry install"]);
    expect(defaultBootstrap("go")).toEqual(["go mod download"]);
    expect(defaultBootstrap("cargo")).toEqual(["cargo fetch"]);
    expect(defaultBootstrap("pip")).not.toEqual([]);
  });
});

describe("upsertEmetSection", () => {
  test("appends to existing content without touching it", () => {
    const result = upsertEmetSection("# Mine\n\nuser text\n", "emet body");
    expect(result.startsWith("# Mine\n\nuser text\n")).toBe(true);
    expect(result).toContain("<!-- emet:begin -->\nemet body\n<!-- emet:end -->");
  });

  test("is idempotent and replaces a previous section, keeping surrounding text", () => {
    const once = upsertEmetSection("before\n", "v1");
    const twice = upsertEmetSection(once, "v1");
    expect(twice).toBe(once);
    const replaced = upsertEmetSection(`${once}\nafter\n`, "v2");
    expect(replaced.match(/emet:begin/g)).toHaveLength(1);
    expect(replaced).toContain("v2");
    expect(replaced).not.toContain("v1");
    expect(replaced.startsWith("before\n")).toBe(true);
    expect(replaced.endsWith("\nafter\n")).toBe(true);
  });

  test("creates the section in an empty file", () => {
    expect(upsertEmetSection("", "x")).toBe("<!-- emet:begin -->\nx\n<!-- emet:end -->\n");
  });
});

function readIfPresent(file: string): string {
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}

describe("detectOwnedPaths", () => {
  let repoRoot = "";

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "emet-init-owned-"));
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  test("empty when nothing is detected", () => {
    expect(detectOwnedPaths(repoRoot)).toEqual([]);
  });

  test("prisma/schema.prisma file", () => {
    mkdirSync(path.join(repoRoot, "prisma"));
    writeFileSync(path.join(repoRoot, "prisma", "schema.prisma"), "");
    expect(detectOwnedPaths(repoRoot)).toEqual(["prisma/schema.prisma"]);
  });

  test("prisma/schema/ folder when the file is absent", () => {
    mkdirSync(path.join(repoRoot, "prisma", "schema"), { recursive: true });
    expect(detectOwnedPaths(repoRoot)).toEqual(["prisma/schema/"]);
  });

  test("the file wins over the folder", () => {
    mkdirSync(path.join(repoRoot, "prisma", "schema"), { recursive: true });
    writeFileSync(path.join(repoRoot, "prisma", "schema.prisma"), "");
    expect(detectOwnedPaths(repoRoot)).toEqual(["prisma/schema.prisma"]);
  });

  test("drizzle/ needs both a drizzle config and the folder", () => {
    mkdirSync(path.join(repoRoot, "drizzle"));
    expect(detectOwnedPaths(repoRoot)).toEqual([]);
    writeFileSync(path.join(repoRoot, "drizzle.config.mjs"), "");
    expect(detectOwnedPaths(repoRoot)).toEqual(["drizzle/"]);
  });

  test("a drizzle config without the folder adds nothing", () => {
    writeFileSync(path.join(repoRoot, "drizzle.config.ts"), "");
    expect(detectOwnedPaths(repoRoot)).toEqual([]);
  });

  test("prisma and drizzle combine", () => {
    mkdirSync(path.join(repoRoot, "prisma"));
    writeFileSync(path.join(repoRoot, "prisma", "schema.prisma"), "");
    mkdirSync(path.join(repoRoot, "drizzle"));
    writeFileSync(path.join(repoRoot, "drizzle.config.cjs"), "");
    expect(detectOwnedPaths(repoRoot)).toEqual(["prisma/schema.prisma", "drizzle/"]);
  });
});

describe("emet init --tracker local end to end", () => {
  let repoRoot = "";
  const entry = path.resolve(import.meta.dir, "init.ts");

  setDefaultTimeout(30_000);

  beforeEach(async () => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "emet-init-local-"));
    await Bun.$`git init -q -b main ${repoRoot}`.quiet();
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  async function runInit(extra: readonly string[] = []): Promise<void> {
    const result = await Bun.$`bun ${entry} --tracker local ${extra}`
      .cwd(repoRoot)
      .nothrow()
      .quiet();
    expect(result.exitCode).toBe(0);
  }

  test("no remote: merge landing, local id pattern, .scratch/ ignored, no tickets un-ignore", async () => {
    await runInit();
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({
      landing: { mode: "merge" },
      ticket: { idPattern: String.raw`^[a-z0-9-]+-\d{2,}$`, branchPrefix: "emet" },
      tracker: { kind: "local" },
      specs: { dir: "docs/specs", enabled: false },
    });
    expect(config).not.toHaveProperty("tracker.local");
    expect(config).not.toHaveProperty("review.dual");
    const gitignore = await Bun.file(path.join(repoRoot, ".gitignore")).text();
    expect(gitignore).toContain(".scratch/");
    expect(gitignore).not.toContain("!.emet/tickets/");
    const doc = await Bun.file(path.join(repoRoot, "docs", "agents", "issue-tracker.md")).text();
    expect(doc).toContain("emet tracker create-ticket --spec");
  });

  test("a Prisma schema writes schema.ownedPaths and drops the schema TODO marker", async () => {
    await Bun.$`mkdir -p ${path.join(repoRoot, "prisma")}`.quiet();
    await Bun.write(path.join(repoRoot, "prisma", "schema.prisma"), "");
    await runInit();
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({ schema: { ownedPaths: ["prisma/schema.prisma"] } });
    const doc = await Bun.file(path.join(repoRoot, "docs", "agents", "emet.md")).text();
    expect(doc).not.toContain("Schema / migration ownership\n\nTODO(emet)");
    expect(doc).toContain("`prisma/schema.prisma`");
  });

  test("no schema detected: no schema key and the TODO marker stays", async () => {
    await runInit();
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).not.toHaveProperty("schema");
    const doc = await Bun.file(path.join(repoRoot, "docs", "agents", "emet.md")).text();
    expect(doc).toContain("Schema / migration ownership\n\nTODO(emet)");
  });

  test("writes only new names: no file contains the legacy product name", async () => {
    await runInit();
    const written = [
      "emet.config.json",
      ".gitignore",
      ...readdirSync(path.join(repoRoot, "docs", "agents")).map((name) => `docs/agents/${name}`),
    ];
    expect(existsSync(path.join(repoRoot, "docs", "agents", "emet.md"))).toBe(true);
    for (const relative of written) {
      const content = readFileSync(path.join(repoRoot, relative), "utf8");
      expect(content.toLowerCase()).not.toContain("forge");
    }
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({
      $schema: CONFIG_SCHEMA_URL,
    });
  });

  test("a legacy forge.config.json blocks init without --force", async () => {
    await Bun.write(path.join(repoRoot, "forge.config.json"), "{}");
    const result = await Bun.$`bun ${entry} --tracker local`.cwd(repoRoot).nothrow().quiet();
    expect(result.exitCode).toBe(2);
    expect(result.stderr.toString()).toContain("forge.config.json already exists");
  });

  test("a legacy forge:begin section in a shared doc is replaced, not duplicated", async () => {
    const docPath = path.join(repoRoot, "docs", "agents", "domain.md");
    await Bun.write(docPath, "mine\n<!-- forge:begin -->\nold\n<!-- forge:end -->\n");
    await runInit();
    const doc = await Bun.file(docPath).text();
    expect(doc).not.toContain("forge:begin");
    expect(doc.match(/emet:begin/g)).toHaveLength(1);
    expect(doc.startsWith("mine\n")).toBe(true);
  });

  test("a legacy .forge/ ignore rule is kept and .emet/ is still ignored", async () => {
    await Bun.write(path.join(repoRoot, ".gitignore"), ".forge/\n");
    await runInit();
    const gitignore = await Bun.file(path.join(repoRoot, ".gitignore")).text();
    expect(gitignore).toContain(".forge/");
    expect(gitignore).toContain(".emet/");
  });

  test("with a remote: pr landing", async () => {
    await Bun.$`git -C ${repoRoot} remote add origin https://example.invalid/x.git`.quiet();
    await runInit();
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({ landing: { mode: "pr" } });
  });

  async function runInitWithFakeHosts(
    agentHost: "codex" | "claude",
  ): Promise<{ stdout: string; claudeCalls: string; codexCalls: string }> {
    const fakeBin = mkdtempSync(path.join(os.tmpdir(), "emet-init-fakebin-"));
    const claudeLog = path.join(fakeBin, "claude.log");
    const codexLog = path.join(fakeBin, "codex.log");
    for (const [name, log] of [
      ["claude", claudeLog],
      ["codex", codexLog],
    ] as const) {
      const script = path.join(fakeBin, name);
      writeFileSync(script, `#!/bin/sh\necho "$@" >> "${log}"\nexit 0\n`);
      chmodSync(script, 0o755);
    }
    writeFileSync(
      path.join(repoRoot, "emet.config.json"),
      `${JSON.stringify({ version: 1, agentHost })}\n`,
    );
    try {
      const result = await Bun.$`bun ${entry} --tracker local --force`
        .cwd(repoRoot)
        .env({ ...process.env, PATH: `${fakeBin}:${process.env.PATH ?? ""}` })
        .nothrow()
        .quiet();
      expect(result.exitCode).toBe(0);
      return {
        stdout: result.stdout.toString(),
        claudeCalls: readIfPresent(claudeLog),
        codexCalls: readIfPresent(codexLog),
      };
    } finally {
      rmSync(fakeBin, { recursive: true, force: true });
    }
  }

  test("an existing Codex config probes codex and never calls or names claude", async () => {
    const { stdout, claudeCalls, codexCalls } = await runInitWithFakeHosts("codex");
    expect(claudeCalls).toBe("");
    expect(codexCalls).toContain("plugin list");
    expect(stdout.toLowerCase()).not.toContain("claude plugin");
  });

  test("--force keeps agentHost and the codex section of an existing Codex config", async () => {
    writeFileSync(
      path.join(repoRoot, "emet.config.json"),
      `${JSON.stringify({ version: 1, agentHost: "codex", codex: { sandbox: "read-only" } })}\n`,
    );
    const result = await Bun.$`bun ${entry} --tracker local --force`
      .cwd(repoRoot)
      .nothrow()
      .quiet();
    expect(result.exitCode).toBe(0);
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({ agentHost: "codex", codex: { sandbox: "read-only" } });
  });

  test("--force on a Claude config writes no agentHost key", async () => {
    writeFileSync(path.join(repoRoot, "emet.config.json"), `${JSON.stringify({ version: 1 })}\n`);
    await Bun.$`bun ${entry} --tracker local --force`.cwd(repoRoot).nothrow().quiet();
    const text = await Bun.file(path.join(repoRoot, "emet.config.json")).text();
    expect(text).not.toContain('"agentHost"');
  });

  test("an existing Claude config still probes claude plugin list", async () => {
    const { claudeCalls, codexCalls } = await runInitWithFakeHosts("claude");
    expect(claudeCalls).toContain("plugin list");
    expect(codexCalls).toBe("");
  });

  test("re-running does not duplicate .scratch/ in .gitignore", async () => {
    await runInit();
    await runInit(["--force"]);
    const gitignore = await Bun.file(path.join(repoRoot, ".gitignore")).text();
    expect(gitignore.match(/\.scratch\//g)).toHaveLength(1);
  });
});

describe("emet init without a terminal", () => {
  let repoRoot = "";
  const entry = path.resolve(import.meta.dir, "init.ts");

  setDefaultTimeout(30_000);

  beforeEach(async () => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "emet-init-notty-"));
    await Bun.$`git init -q -b main ${repoRoot}`.quiet();
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const runInit = (...args: string[]) =>
    Bun.$`bun ${entry} ${args}`.cwd(repoRoot).nothrow().quiet();

  test("an undetected tracker without --tracker exits 2 naming the flag and writes nothing", async () => {
    const result = await runInit();
    expect(result.exitCode).toBe(2);
    const stderr = result.stderr.toString();
    expect(stderr).toContain("--tracker");
    expect(stderr).toContain("linear|github|local");
    expect(existsSync(path.join(repoRoot, "emet.config.json"))).toBe(false);
    expect(existsSync(path.join(repoRoot, "docs"))).toBe(false);
  });

  test("--no-input outranks --yes and refuses an undetected tracker", async () => {
    const result = await runInit("--yes", "--no-input");
    expect(result.exitCode).toBe(2);
  });

  test("--yes accepts the detected values and defaults the tracker to github", async () => {
    const result = await runInit("--yes");
    expect(result.exitCode).toBe(0);
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({ tracker: { kind: "github" } });
  });

  test("--dry-run prints the diff and writes nothing", async () => {
    const result = await runInit("--tracker", "local", "--dry-run");
    expect(result.exitCode).toBe(0);
    const stdout = result.stdout.toString();
    expect(stdout).toContain("Dry run: nothing was written.");
    expect(stdout).toContain('+   "tracker"');
    expect(stdout).toContain("docs/agents/emet.md: written");
    expect(existsSync(path.join(repoRoot, "emet.config.json"))).toBe(false);
    expect(existsSync(path.join(repoRoot, "docs"))).toBe(false);
  });

  test("--force --dry-run diffs against the existing config and writes nothing", async () => {
    await runInit("--tracker", "local");
    const before = await Bun.file(path.join(repoRoot, "emet.config.json")).text();
    const result = await runInit("--force", "--dry-run", "--trunk", "develop");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain('+     "trunk": "develop"');
    expect(await Bun.file(path.join(repoRoot, "emet.config.json")).text()).toBe(before);
  });

  test("the per-question flags land in the config and the Linear doc", async () => {
    const result = await runInit(
      "--tracker",
      "linear",
      "--linear-team",
      "ENG",
      "--linear-project",
      "Platform",
      "--trunk",
      "develop",
      "--check-cmd",
      "make check",
      "--after-spec",
      "promote",
      "--schema-paths",
      "db/schema.sql",
    );
    expect(result.exitCode).toBe(0);
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({
      repo: { trunk: "develop" },
      ticket: { idPattern: String.raw`^ENG-\d+$` },
      commands: { selfCheck: ["make check"] },
      handoff: { afterSpec: "promote" },
      schema: { ownedPaths: ["db/schema.sql"] },
    });
    const doc = await Bun.file(path.join(repoRoot, "docs", "agents", "issue-tracker.md")).text();
    expect(doc).toContain("- Team: `ENG`.");
    expect(doc).toContain("- Project: `Platform`.");
    expect(doc).not.toContain("fill in this workspace's team key");
  });

  test("--force keeps answers in the config and filled doc sections", async () => {
    await runInit("--tracker", "local", "--trunk", "develop", "--check-cmd", "make check");
    const docPath = path.join(repoRoot, "docs", "agents", "emet.md");
    const original = await Bun.file(docPath).text();
    const filled = original.replace(
      /## Shared\/singleton resources\n\nTODO\(emet\)[\s\S]*?(?=\n## )/,
      "## Shared/singleton resources\n\nOne database, filled by hand.\n",
    );
    expect(filled).not.toBe(original);
    await Bun.write(docPath, filled);
    const result = await runInit("--force", "--tracker", "local");
    expect(result.exitCode).toBe(0);
    const config: unknown = await Bun.file(path.join(repoRoot, "emet.config.json")).json();
    expect(config).toMatchObject({
      repo: { trunk: "develop" },
      commands: { selfCheck: ["make check"] },
    });
    const after = await Bun.file(docPath).text();
    expect(after).toContain("One database, filled by hand.");
    expect(after).toContain("Schema / migration ownership\n\nTODO(emet)");
  });

  test("--force twice on a filled shared doc keeps one marker pair and one trailing note", async () => {
    await runInit("--tracker", "github", "--trunk", "develop");
    const docPath = path.join(repoRoot, "docs", "agents", "triage-labels.md");
    const original = await Bun.file(docPath).text();
    const filled = original.replace(/TODO\(emet\)[^\n]*\n?/g, "Labels filled by hand.\n");
    await Bun.write(docPath, `${filled}\nTrailing note outside the block.\n`);
    await runInit("--force", "--tracker", "github");
    await runInit("--force", "--tracker", "github");
    const after = await Bun.file(docPath).text();
    expect(after.match(/<!-- emet:end -->/g)).toHaveLength(1);
    expect(after.match(/<!-- emet:begin -->/g)).toHaveLength(1);
    expect(after.match(/Trailing note outside the block\./g)).toHaveLength(1);
    expect(after).toContain("Labels filled by hand.");
  });

  test("--force keeps the filled priority labels and the worktree bootstrap of the config", async () => {
    await runInit("--tracker", "github", "--trunk", "develop");
    const configPath = path.join(repoRoot, "emet.config.json");
    const written = readFileSync(configPath, "utf8")
      .replace('"priorityLabels": {}', '"priorityLabels": { "1": "P0" }')
      .replace(/"worktree": \{[\s\S]*?\n {2}\}/, '"worktree": { "bootstrap": ["make setup"] }');
    writeFileSync(configPath, written);
    await runInit("--force", "--tracker", "github");
    const config: unknown = JSON.parse(readFileSync(configPath, "utf8"));
    expect(config).toMatchObject({
      tracker: { kind: "github", github: { priorityLabels: { "1": "P0" } } },
      worktree: { bootstrap: ["make setup"] },
    });
  });

  test("--force --dry-run over an empty config finishes and prints the added lines", async () => {
    writeFileSync(path.join(repoRoot, "emet.config.json"), "{}");
    const result = await runInit("--force", "--dry-run", "--yes", "--tracker", "github");
    expect(result.exitCode).toBe(0);
    expect(result.stdout.toString()).toContain('+   "tracker": {');
    expect(readFileSync(path.join(repoRoot, "emet.config.json"), "utf8")).toBe("{}");
  });
});

describe("emetSectionOf", () => {
  test("returns the text between the markers, or the whole text without them", () => {
    const block = "<!-- emet:begin -->\n# A\n\nbody\n<!-- emet:end -->";
    expect(emetSectionOf(`before\n${block}\nafter\n`)).toBe("# A\n\nbody");
    expect(emetSectionOf("plain text")).toBe("plain text");
  });
});

describe("keepFilledSections", () => {
  test("keeps an existing section once its TODO is gone and regenerates the rest", () => {
    const rendered = "# A\n\nTODO(emet): fill\n\n## B\n\nTODO(emet): fill\n\n## C\n\nfresh\n";
    const existing = "# A\n\nfilled\n\n## B\n\nTODO(emet): still\n\n## C\n\nold\n";
    expect(keepFilledSections(rendered, existing)).toBe(
      "# A\n\nfilled\n\n## B\n\nTODO(emet): fill\n\n## C\n\nfresh\n",
    );
  });

  test("a heading inside a code fence does not split a section", () => {
    const rendered = "# A\n\n```\n# not a heading\n```\n";
    expect(keepFilledSections(rendered, rendered)).toBe(rendered);
  });
});

function terminal(lines: readonly string[], closeInput = false): InitHost {
  const stdin = Object.assign(new PassThrough(), { isTTY: true });
  const stderr = Object.assign(new PassThrough(), { isTTY: true });
  stderr.resume();
  for (const line of lines) stdin.write(`${line}\n`);
  if (closeInput) stdin.end();
  return { stdin, stdout: { isTTY: true }, stderr, env: { ACCESSIBLE: "1" } };
}

describe("emet init on a terminal", () => {
  let repoRoot = "";
  let originalCwd = "";
  let originalExitCode: typeof process.exitCode = undefined;
  let logLines: string[] = [];
  let errorLines: string[] = [];
  let logSpy: ReturnType<typeof spyOn<Console, "log">>;
  let errorSpy: ReturnType<typeof spyOn<Console, "error">>;

  setDefaultTimeout(30_000);

  beforeEach(async () => {
    originalCwd = process.cwd();
    originalExitCode = process.exitCode;
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "emet-init-tty-"));
    await Bun.$`git init -q -b main ${repoRoot}`.quiet();
    process.chdir(repoRoot);
    logLines = [];
    errorLines = [];
    logSpy = spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      logLines.push(parts.join(" "));
    });
    errorSpy = spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
      errorLines.push(parts.map(String).join(" "));
    });
  });

  afterEach(() => {
    logSpy.mockRestore();
    errorSpy.mockRestore();
    process.chdir(originalCwd);
    process.exitCode = originalExitCode ?? 0;
    rmSync(repoRoot, { recursive: true, force: true });
  });

  const configPath = (): string => path.join(repoRoot, "emet.config.json");

  test("asks every question, confirms, prints the equivalent command and writes", async () => {
    const host = terminal([
      "1",
      "ENG",
      "Platform",
      "develop",
      "make check; make lint",
      "2",
      "y",
      "db/schema.sql",
      "y",
    ]);
    await run([], host);
    expect(process.exitCode).toBe(originalExitCode);
    const config: unknown = JSON.parse(readFileSync(configPath(), "utf8"));
    expect(config).toMatchObject({
      tracker: { kind: "linear" },
      repo: { trunk: "develop" },
      ticket: { idPattern: String.raw`^ENG-\d+$` },
      commands: { selfCheck: ["make check", "make lint"] },
      handoff: { afterSpec: "promote" },
      schema: { ownedPaths: ["db/schema.sql"] },
    });
    const text = logLines.join("\n");
    expect(text).toContain("Run this again without prompts:");
    expect(text).toContain(
      "emet init --tracker linear --linear-team ENG --linear-project Platform --trunk develop --check-cmd 'make check' --check-cmd 'make lint' --after-spec promote --schema-paths db/schema.sql --yes",
    );
  });

  test("a flag answer is not asked again", async () => {
    const host = terminal(["", "", "n", "y"]);
    await run(["--tracker", "local", "--trunk", "develop"], host);
    const config: unknown = JSON.parse(readFileSync(configPath(), "utf8"));
    expect(config).toMatchObject({ tracker: { kind: "local" }, repo: { trunk: "develop" } });
  });

  test("declining the confirmation exits 130 and writes nothing", async () => {
    await run(["--tracker", "local"], terminal(["", "", "", "n", "n"]));
    expect(process.exitCode).toBe(130);
    expect(existsSync(configPath())).toBe(false);
    expect(existsSync(path.join(repoRoot, "docs"))).toBe(false);
  });

  test("closed input is a cancel: exit 130 and nothing written", async () => {
    await run([], terminal([], true));
    expect(process.exitCode).toBe(130);
    expect(existsSync(configPath())).toBe(false);
  });

  test("--dry-run asks, does not confirm and writes nothing", async () => {
    await run(["--tracker", "local", "--dry-run"], terminal(["", "", "", "n"]));
    expect(process.exitCode).toBe(originalExitCode);
    expect(existsSync(configPath())).toBe(false);
    expect(logLines.join("\n")).toContain("Dry run: nothing was written.");
  });

  test("an agent in the environment turns the prompts off", async () => {
    const host = { ...terminal([]), env: { CLAUDECODE: "1" } };
    await run([], host);
    expect(process.exitCode).toBe(2);
    expect(errorLines.join("\n")).toContain("--tracker");
  });
});
