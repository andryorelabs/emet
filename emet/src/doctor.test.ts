import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { claudeHost } from "./agenthost";
import { codexHost } from "./agenthost-codex";
import { DEFAULT_FORGE_CONFIG, type ForgeConfig } from "./config";
import { classifyEngram, type DependencyProbes } from "./dependencies";
import {
  formatGlobalDependencyFinding,
  auditRepo,
  checkExternalCliFlags,
  checkTrackerTarget,
  createEnvironmentProbes,
  checkWorktreeForkBase,
  findCodexRoleWarnings,
  run,
  findMergeCommitWarnings,
  parseAllowedMergeMethods,
  findSpecsWarnings,
  findMissingFlags,
  normalizeGithubSlug,
  type EnvironmentProbes,
  checkSelfCheckCommand,
  checkSettingsAdvisories,
  findDeprecatedConfigFields,
  deadGuardHookFix,
  findDeadGuardHooks,
  findDoubleInstall,
  findEmbeddedTreeDrift,
  findStandaloneCodexTrustWarnings,
  findUpdateWarnings,
  findCodexHookTrustWarnings,
  codexConfigTomlPath,
  findGlossaryWarnings,
  findHostWarnings,
  formatHostWarnings,
  findInstallDrift,
  findLegacyNameWarnings,
  filesystemTypeOf,
  findJournalFilesystemFindings,
  formatJournalFindings,
  readMountsText,
  findLegacyStateDirFindings,
  findMissingDocs,
  isReportClean,
  parseDoctorArguments,
  type RepoDoctorReport,
  userSettingsFile,
} from "./doctor";

const cleanReport: RepoDoctorReport = {
  path: "/repo",
  isGitRepo: true,
  hasConfig: true,
  configError: null,
  missingDocs: [],
  todoMarkers: [],
  selfCheckIssues: [],
  trackerKind: null,
  dependencyFindings: [],
  maxLiveWorkersNote: null,
  environmentFindings: [],
  warnings: [],
};

const healthyProbes: DependencyProbes = {
  claudePlugin: () => Promise.resolve({ kind: "listed", status: "installed" }),
  githubCli: () => Promise.resolve({ kind: "authenticated" }),
  linearMcpServer: () => Promise.resolve({ kind: "declared", source: "mcp-json" }),
  forgeAgents: () => Promise.resolve({ kind: "present" }),
};

const healthyEnvironment: EnvironmentProbes = {
  helpText: (command) => {
    const joined = command.join(" ");
    if (joined.startsWith("gh issue view"))
      return Promise.resolve("      --json fields   Output JSON");
    if (joined.startsWith("gh issue edit"))
      return Promise.resolve("      --add-label name\n      --remove-label name");
    if (joined.startsWith("gh repo view")) return Promise.resolve("      --json fields");
    if (joined === "claude agents --help")
      return Promise.resolve("  --json   Print active sessions");
    return Promise.resolve("  --bg, --background   Start in background");
  },
  ghRepoNameWithOwner: () => Promise.resolve("Owner/repo"),
  remoteUrl: () => Promise.resolve("git@github.com:owner/repo.git"),
  resolveRef: () => Promise.resolve("a".repeat(40)),
  worktreeBaseRef: () => Promise.resolve("head"),
};

type BunFileHandle = ReturnType<typeof Bun.file>;
const originalBunFile = Bun.file.bind(Bun);

function realFile(target: string): BunFileHandle {
  return originalBunFile(target);
}

describe("isReportClean", () => {
  test("clean when every check is empty", () => {
    expect(isReportClean(cleanReport)).toBe(true);
  });

  test("not clean when not a git repo", () => {
    expect(isReportClean({ ...cleanReport, isGitRepo: false })).toBe(false);
  });

  test("not clean when config is missing", () => {
    expect(isReportClean({ ...cleanReport, hasConfig: false })).toBe(false);
  });

  test("not clean when config is malformed", () => {
    expect(isReportClean({ ...cleanReport, configError: "bad json" })).toBe(false);
  });

  test("not clean with a missing doc", () => {
    expect(isReportClean({ ...cleanReport, missingDocs: ["domain.md"] })).toBe(false);
  });

  test("not clean with a TODO marker", () => {
    expect(isReportClean({ ...cleanReport, todoMarkers: ["forge.md:1: TODO(forge): x"] })).toBe(
      false,
    );
  });

  test("not clean with a selfCheck issue", () => {
    expect(isReportClean({ ...cleanReport, selfCheckIssues: ["bad command"] })).toBe(false);
  });

  test("not clean with an unsatisfied dependency finding", () => {
    expect(
      isReportClean({
        ...cleanReport,
        dependencyFindings: [
          {
            dependency: "github-cli",
            status: "unsatisfied",
            summary: "gh not on PATH",
            remedy: [],
            limitation: null,
          },
        ],
      }),
    ).toBe(false);
  });

  test("an indeterminate dependency finding does not dirty the repo", () => {
    expect(
      isReportClean({
        ...cleanReport,
        dependencyFindings: [
          {
            dependency: "github-cli",
            status: "indeterminate",
            summary: "gh auth status timed out",
            remedy: [],
            limitation: null,
          },
        ],
      }),
    ).toBe(true);
  });
});

describe("findMissingDocs", () => {
  test("reports every doc absent from the given set, in canonical order", () => {
    expect(findMissingDocs(new Set(["forge.md"]))).toEqual([
      "issue-tracker.md",
      "triage-labels.md",
      "domain.md",
    ]);
  });

  test("empty when all four are present", () => {
    expect(
      findMissingDocs(new Set(["forge.md", "issue-tracker.md", "triage-labels.md", "domain.md"])),
    ).toEqual([]);
  });
});

describe("parseDoctorArguments", () => {
  test("strips --all, keeps positional paths", () => {
    expect(parseDoctorArguments(["--all", "/a", "/b"])).toEqual(["/a", "/b"]);
  });

  test("no paths at all", () => {
    expect(parseDoctorArguments(["--all"])).toEqual([]);
  });
});

describe("checkSelfCheckCommand", () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "forge-doctor-test-"));
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  test('resolves a "<pm> run <script>" command whose script exists', async () => {
    const scripts = new Set(["check"]);
    expect(await checkSelfCheckCommand(repoRoot, "bun run check", scripts)).toBeNull();
  });

  test('flags a "<pm> run <script>" command whose script does not exist', async () => {
    const scripts = new Set(["check"]);
    const issue = await checkSelfCheckCommand(repoRoot, "bun run lint", scripts);
    expect(issue).toContain("lint");
    expect(issue).toContain("doesn't exist");
  });

  test("flags a package-manager run command when there is no package.json at all", async () => {
    const issue = await checkSelfCheckCommand(repoRoot, "pnpm run check", null);
    expect(issue).toContain("no readable package.json");
  });

  describe("with a package manager directory option", () => {
    beforeEach(() => {
      mkdirSync(path.join(repoRoot, "sub"));
      writeFileSync(
        path.join(repoRoot, "sub", "package.json"),
        JSON.stringify({ scripts: { check: "true" } }),
      );
    });

    test.each([
      "bun run --cwd sub check",
      "bun run --cwd=sub check",
      "npm --prefix sub run check",
      "pnpm -C sub run check",
      "pnpm --dir sub run check",
    ])('resolves "%s" against the subdirectory package.json', async (command) => {
      expect(await checkSelfCheckCommand(repoRoot, command, null)).toBeNull();
    });

    test("flags a script missing from the subdirectory package.json", async () => {
      const issue = await checkSelfCheckCommand(repoRoot, "bun run --cwd sub lint", null);
      expect(issue).toContain('script "lint", which doesn\'t exist');
    });

    test("flags a directory with no package.json", async () => {
      const issue = await checkSelfCheckCommand(repoRoot, "bun run --cwd missing check", null);
      expect(issue).toContain('"missing" has no readable package.json');
    });
  });

  test("resolves a bare command whose binary is on PATH", async () => {
    expect(await checkSelfCheckCommand(repoRoot, "git status --short", null)).toBeNull();
  });

  test("flags a bare command whose binary is not on PATH", async () => {
    const issue = await checkSelfCheckCommand(
      repoRoot,
      "definitely-not-a-real-binary-xyz --flag",
      null,
    );
    expect(issue).toContain("not on PATH");
  });
});

async function writeBrowserRepo(repoRoot: string, withBrowser: boolean): Promise<void> {
  await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
  await Bun.write(
    path.join(repoRoot, "forge.config.json"),
    JSON.stringify({
      version: 1,
      repo: { trunk: "main", remote: "origin" },
      ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
      tracker: { kind: "github" },
      ...(withBrowser
        ? { verify: { browser: { startCommand: "bun run dev", url: "http://localhost:1" } } }
        : {}),
    }),
  );
}

describe("auditRepo", () => {
  let repoRoot: string;

  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "forge-doctor-test-"));
  });

  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  test("reports isGitRepo: false for a plain directory", async () => {
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.isGitRepo).toBe(false);
  });

  test("reports hasConfig: false for a git repo with no emet.config.json", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.isGitRepo).toBe(true);
    expect(report.hasConfig).toBe(false);
    expect(report.configError).toBeNull();
    expect(isReportClean(report)).toBe(false);
  });

  test("reports a configError for malformed JSON, without crashing", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(path.join(repoRoot, "forge.config.json"), "{not json");
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.hasConfig).toBe(false);
    expect(report.configError).toContain("not valid JSON");
  });

  test("a fully-initialized repo with no TODO markers and a resolvable selfCheck is clean", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        commands: { selfCheck: ["bun run check"] },
      }),
    );
    await Bun.write(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { check: "x" } }),
    );
    const docsAgentsDirectory = path.join(repoRoot, "docs", "agents");
    await Bun.$`mkdir -p ${docsAgentsDirectory}`.quiet();
    await Promise.all(
      ["forge.md", "issue-tracker.md", "triage-labels.md", "domain.md"].map((doc) =>
        Bun.write(path.join(docsAgentsDirectory, doc), "# all set, no markers here\n"),
      ),
    );

    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.isGitRepo).toBe(true);
    expect(report.hasConfig).toBe(true);
    expect(report.missingDocs).toEqual([]);
    expect(report.todoMarkers).toEqual([]);
    expect(report.selfCheckIssues).toEqual([]);
    expect(isReportClean(report)).toBe(true);
  });

  test("a config that becomes unreadable after validation degrades instead of throwing", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        tracker: { kind: "linear" },
        commands: { selfCheck: ["bun run check"] },
      }),
    );
    let configReads = 0;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the stub serves string paths only, narrower than Bun.file's overloads
    const spy = spyOn(Bun, "file").mockImplementation(((target: string) => {
      const file = realFile(target);
      if (!target.endsWith("forge.config.json")) return file;
      return new Proxy(file, {
        get(source, key) {
          if (key === "json") {
            return () => {
              configReads += 1;
              if (configReads === 1) {
                const parsed: Promise<unknown> = source.json();
                return parsed;
              }
              return Promise.reject(new Error("read race"));
            };
          }
          const value: unknown = Reflect.get(source, key);
          if (typeof value !== "function") return value;
          const bound: unknown = value.bind(source);
          return bound;
        },
      });
    }) as typeof Bun.file);
    try {
      const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
      expect(report.hasConfig).toBe(true);
      expect(report.selfCheckIssues).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  });

  test("helpText yields null when the command cannot be spawned", async () => {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Bun.$ carries static members a throwing stub cannot satisfy
    const shell = spyOn(Bun, "$").mockImplementation((() => {
      throw new Error("spawn failed");
    }) as unknown as typeof Bun.$);
    try {
      expect(await createEnvironmentProbes().helpText(["bun", "--help"])).toBeNull();
    } finally {
      shell.mockRestore();
    }
  });

  test("surfaces glossary and deprecated-field warnings without dirtying a clean repo", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        tracker: { kind: "github", readyLabel: "ready" },
        commands: { selfCheck: ["bun run check"] },
      }),
    );
    await Bun.write(
      path.join(repoRoot, "package.json"),
      JSON.stringify({ scripts: { check: "x" } }),
    );
    await Bun.write(path.join(repoRoot, "CONTEXT.md"), "# context\n");
    const docsAgentsDirectory = path.join(repoRoot, "docs", "agents");
    await Bun.$`mkdir -p ${docsAgentsDirectory}`.quiet();
    await Promise.all(
      ["forge.md", "issue-tracker.md", "triage-labels.md", "domain.md"].map((doc) =>
        Bun.write(path.join(docsAgentsDirectory, doc), "# all set, no markers here\n"),
      ),
    );

    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.warnings).toContain("rename CONTEXT.md to GLOSSARY.md");
    expect(report.warnings.some((warning) => warning.includes("tracker.readyLabel"))).toBe(true);
    expect(isReportClean(report)).toBe(true);
  });

  test("flags a leftover TODO(forge) marker and a missing doc together", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
      }),
    );
    const docsAgentsDirectory = path.join(repoRoot, "docs", "agents");
    await Bun.$`mkdir -p ${docsAgentsDirectory}`.quiet();
    await Bun.write(path.join(docsAgentsDirectory, "forge.md"), "TODO(forge): fill this in\n");

    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.hasConfig).toBe(true);
    expect(report.missingDocs).toEqual(["issue-tracker.md", "triage-labels.md", "domain.md"]);
    expect(report.todoMarkers).toEqual(["docs/agents/forge.md:1: TODO(forge): fill this in"]);
    expect(isReportClean(report)).toBe(false);
  });

  test("reads tracker.kind from the config and reports it", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        tracker: { kind: "github" },
      }),
    );
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.trackerKind).toBe("github");
  });

  test("a github tracker with gh unauthenticated produces a dependency finding", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        tracker: { kind: "github" },
      }),
    );
    const probes: DependencyProbes = {
      ...healthyProbes,
      githubCli: () => Promise.resolve({ kind: "unauthenticated" }),
    };
    const report = await auditRepo(repoRoot, probes, healthyEnvironment);
    expect(report.dependencyFindings.map((check) => check.dependency)).toEqual(["github-cli"]);
    expect(isReportClean(report)).toBe(false);
  });

  describe("verify.browser agent-browser finding", () => {
    test("a missing binary is an optional line and keeps the report as clean as without it", async () => {
      await writeBrowserRepo(repoRoot, true);
      const probes: DependencyProbes = {
        ...healthyProbes,
        agentBrowser: () => Promise.resolve({ binary: false, doctor: { kind: "skipped" } }),
      };
      const withFinding = await auditRepo(repoRoot, probes, healthyEnvironment);
      const without = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
      expect(withFinding.optionalFindings?.join("\n")).toContain("optional:");
      expect(withFinding.optionalFindings?.join("\n")).toContain("agent-browser");
      expect(isReportClean(withFinding)).toBe(isReportClean(without));
    });

    test("a failing agent-browser doctor is a warning line and never dirties the report", async () => {
      await writeBrowserRepo(repoRoot, true);
      const probes: DependencyProbes = {
        ...healthyProbes,
        agentBrowser: () =>
          Promise.resolve({ binary: true, doctor: { kind: "failed", detail: "exit code 1" } }),
      };
      const report = await auditRepo(repoRoot, probes, healthyEnvironment);
      expect(report.optionalFindings?.[0]).toStartWith("warning:");
      expect(isReportClean(report)).toBe(
        isReportClean(await auditRepo(repoRoot, healthyProbes, healthyEnvironment)),
      );
    });

    test("a healthy agent-browser prints nothing", async () => {
      await writeBrowserRepo(repoRoot, true);
      const probes: DependencyProbes = {
        ...healthyProbes,
        agentBrowser: () => Promise.resolve({ binary: true, doctor: { kind: "ok" } }),
      };
      const report = await auditRepo(repoRoot, probes, healthyEnvironment);
      expect(report.optionalFindings).toBeUndefined();
    });

    test("a repo without verify.browser never probes or prints agent-browser", async () => {
      await writeBrowserRepo(repoRoot, false);
      let probed = false;
      const probes: DependencyProbes = {
        ...healthyProbes,
        agentBrowser: () => {
          probed = true;
          return Promise.resolve({ binary: false, doctor: { kind: "skipped" } });
        },
      };
      const report = await auditRepo(repoRoot, probes, healthyEnvironment);
      expect(probed).toBe(false);
      expect(report.optionalFindings).toBeUndefined();
    });
  });

  test("a linear tracker with no server declared produces a dependency finding", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        tracker: { kind: "linear" },
      }),
    );
    const probes: DependencyProbes = {
      ...healthyProbes,
      linearMcpServer: () => Promise.resolve({ kind: "not-declared", searchedAllScopes: true }),
    };
    const report = await auditRepo(repoRoot, probes, healthyEnvironment);
    expect(report.dependencyFindings.map((check) => check.dependency)).toEqual([
      "github-cli",
      "linear-mcp-server",
    ]);
    expect(isReportClean(report)).toBe(false);
  });

  test("no tracker.kind declared produces no tracker-scoped dependency findings", async () => {
    await Bun.$`git -C ${repoRoot} init --quiet`.quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
      }),
    );
    const probes: DependencyProbes = {
      ...healthyProbes,
      githubCli: () => Promise.resolve({ kind: "unauthenticated" }),
    };
    const report = await auditRepo(repoRoot, probes, healthyEnvironment);
    expect(report.trackerKind).toBeNull();
    expect(report.dependencyFindings).toEqual([]);
  });
});

const readySettings = {
  model: "opusplan",
  permissions: {
    defaultMode: "auto",
    deny: ["Bash(git push * main)", "Bash(git push --force *)"],
  },
};

describe("findMissingFlags", () => {
  test("matches a whole flag, not a longer flag sharing its prefix", () => {
    expect(findMissingFlags("  --json-extra  x", ["--json"])).toEqual(["--json"]);
    expect(findMissingFlags("  --bg, --background  x", ["--bg"])).toEqual([]);
  });
});

describe("checkExternalCliFlags", () => {
  test("clean when every required flag is documented", async () => {
    expect(await checkExternalCliFlags(healthyEnvironment)).toEqual([]);
  });

  test("reports a command whose --help lost a flag", async () => {
    const findings = await checkExternalCliFlags({
      ...healthyEnvironment,
      helpText: async (command) =>
        command.join(" ") === "claude agents --help"
          ? "nothing here"
          : healthyEnvironment.helpText(command),
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain("claude agents");
    expect(findings[0]).toContain("--json");
  });

  test("reports a command that cannot be run", async () => {
    const findings = await checkExternalCliFlags({
      ...healthyEnvironment,
      helpText: () => Promise.resolve(null),
    });
    expect(findings.length).toBeGreaterThan(0);
    expect(findings[0]).toContain("could not be run");
  });
});

describe("normalizeGithubSlug", () => {
  test("handles ssh and https remotes", () => {
    expect(normalizeGithubSlug("git@github.com:Owner/Repo.git")).toBe("owner/repo");
    expect(normalizeGithubSlug("https://github.com/Owner/Repo")).toBe("owner/repo");
  });
  test("null for a non-github remote", () => {
    expect(normalizeGithubSlug("git@gitlab.com:a/b.git")).toBeNull();
  });
});

describe("checkTrackerTarget", () => {
  const noLinear = { linearTeam: undefined };
  test("github: matching repo is fine, case-insensitively", () => {
    expect(
      checkTrackerTarget({
        kind: "github",
        ghRepo: "Owner/Repo",
        remoteUrl: "git@github.com:owner/repo.git",
        ...noLinear,
      }),
    ).toEqual([]);
  });
  test("github: mismatch is reported with both slugs", () => {
    const findings = checkTrackerTarget({
      kind: "github",
      ghRepo: "other/fork",
      remoteUrl: "git@github.com:owner/repo.git",
      ...noLinear,
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain("other/fork");
    expect(findings[0]).toContain("owner/repo");
  });
  test("github: undeterminable repo is not a finding", () => {
    expect(
      checkTrackerTarget({ kind: "github", ghRepo: null, remoteUrl: "x", ...noLinear }),
    ).toEqual([]);
  });
  test("linear: missing or blank team is reported", () => {
    expect(
      checkTrackerTarget({ kind: "linear", ghRepo: null, remoteUrl: null, ...noLinear }),
    ).toHaveLength(1);
    expect(
      checkTrackerTarget({ kind: "linear", ghRepo: null, remoteUrl: null, linearTeam: " " }),
    ).toHaveLength(1);
  });
  test("linear: declared team is fine; local tracker has no target", () => {
    expect(
      checkTrackerTarget({ kind: "linear", ghRepo: null, remoteUrl: null, linearTeam: "ENG" }),
    ).toEqual([]);
    expect(
      checkTrackerTarget({ kind: "local", ghRepo: null, remoteUrl: null, ...noLinear }),
    ).toEqual([]);
  });
});

describe("checkWorktreeForkBase", () => {
  const base = {
    coordinatorHead: "a".repeat(40),
    harnessBase: "b".repeat(40),
    baseRefSetting: null,
    harnessBaseRef: "origin/main",
  };
  test("equal SHAs are fine", () => {
    expect(checkWorktreeForkBase({ ...base, harnessBase: base.coordinatorHead })).toEqual([]);
  });
  test("divergence reports the worktree.baseRef fix", () => {
    const findings = checkWorktreeForkBase(base);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain("baseRef");
  });
  test("spec mode requires baseRef head even when the SHAs are equal", () => {
    const findings = checkWorktreeForkBase({
      ...base,
      harnessBase: base.coordinatorHead,
      landingUnit: "spec",
    });
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain('"baseRef": "head"');
    expect(checkWorktreeForkBase({ ...base, landingUnit: "spec", baseRefSetting: "head" })).toEqual(
      [],
    );
  });
  test("baseRef: head makes divergence irrelevant", () => {
    expect(checkWorktreeForkBase({ ...base, baseRefSetting: "head" })).toEqual([]);
  });
  test("unresolvable refs are not a finding", () => {
    expect(checkWorktreeForkBase({ ...base, harnessBase: null })).toEqual([]);
  });
  test("the Codex host never gets the Claude baseRef advice", () => {
    expect(checkWorktreeForkBase({ ...base, host: codexHost })).toEqual([]);
  });
  test("the Claude host still reports divergence when named explicitly", () => {
    expect(checkWorktreeForkBase({ ...base, host: claudeHost })).toHaveLength(1);
  });
});

const withProbe = (probe: (() => Promise<boolean | undefined>) | undefined): EnvironmentProbes => ({
  ...healthyEnvironment,
  ...(probe === undefined ? {} : { repoMergeCommitAllowed: probe }),
});

describe("findMergeCommitWarnings", () => {
  test("warns in spec/pr mode when merge commits are disallowed", async () => {
    const warnings = await findMergeCommitWarnings(
      { mode: "pr", unit: "spec" },
      withProbe(() => Promise.resolve(false)),
    );
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("merge commits");
  });
  test("warns when the trunk ruleset does not allow the configured method", async () => {
    const probes: EnvironmentProbes = {
      ...healthyEnvironment,
      trunkAllowedMergeMethods: () => Promise.resolve(["squash"]),
    };
    const merge = await findMergeCommitWarnings(
      { mode: "pr", unit: "spec", specMergeMethod: "merge" },
      probes,
      "/repo",
      "develop",
    );
    expect(merge).toHaveLength(1);
    expect(merge[0]).toContain("develop ruleset only allows squash");
    expect(
      await findMergeCommitWarnings(
        { mode: "pr", unit: "spec", specMergeMethod: "squash" },
        probes,
        "/repo",
        "develop",
      ),
    ).toEqual([]);
  });
  test("a squash method ignores the repository merge-commit setting", async () => {
    const probes = withProbe(() => Promise.resolve(false));
    expect(
      await findMergeCommitWarnings(
        { mode: "pr", unit: "spec", specMergeMethod: "squash" },
        probes,
      ),
    ).toEqual([]);
  });
  test.each([
    ["unknown", () => Promise.resolve(undefined)],
    ["failing", () => Promise.reject(new Error("x"))],
  ])("a %s ruleset probe gives no finding", async (_label, probe) => {
    expect(
      await findMergeCommitWarnings(
        { mode: "pr", unit: "spec", specMergeMethod: "merge" },
        { ...healthyEnvironment, trunkAllowedMergeMethods: probe },
        "/repo",
        "develop",
      ),
    ).toEqual([]);
  });
  test("parseAllowedMergeMethods reads the gh answer", () => {
    expect(parseAllowedMergeMethods('["squash","rebase"]')).toEqual(["squash", "rebase"]);
    for (const raw of [null, "", "null", "[]", "nope", '{"a":1}']) {
      expect(parseAllowedMergeMethods(raw)).toBeUndefined();
    }
  });
  test("no finding when allowed, unknown, failing, or not spec/pr", async () => {
    const allowed = withProbe(() => Promise.resolve(true));
    expect(await findMergeCommitWarnings({ mode: "pr", unit: "spec" }, allowed)).toEqual([]);
    expect(
      await findMergeCommitWarnings(
        { mode: "pr", unit: "spec" },
        withProbe(() => Promise.resolve(undefined)),
      ),
    ).toEqual([]);
    expect(
      await findMergeCommitWarnings(
        { mode: "pr", unit: "spec" },
        withProbe(() => Promise.reject(new Error("boom"))),
      ),
    ).toEqual([]);
    expect(
      await findMergeCommitWarnings({ mode: "pr", unit: "spec" }, withProbe(undefined)),
    ).toEqual([]);
    const disallowed = withProbe(() => Promise.resolve(false));
    expect(await findMergeCommitWarnings({ mode: "merge", unit: "spec" }, disallowed)).toEqual([]);
    expect(await findMergeCommitWarnings({ mode: "pr", unit: "wave" }, disallowed)).toEqual([]);
  });
});

const withSpecs = (enabled: boolean): ForgeConfig => ({
  ...DEFAULT_FORGE_CONFIG,
  specs: { dir: "docs/specs", enabled },
});

describe("findSpecsWarnings", () => {
  let repoRoot: string;
  beforeEach(async () => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "forge-doctor-specs-"));
    await Bun.$`git init --quiet`.cwd(repoRoot).quiet();
  });
  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  test("warns naming specs.dir when enabled and gitignored", async () => {
    await Bun.write(path.join(repoRoot, ".gitignore"), "docs/specs\n");
    const warnings = findSpecsWarnings(withSpecs(true), repoRoot);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("specs.dir");
  });
  test("no warning when disabled, even if gitignored", async () => {
    await Bun.write(path.join(repoRoot, ".gitignore"), "docs/specs\n");
    expect(findSpecsWarnings(withSpecs(false), repoRoot)).toEqual([]);
  });
  test("warns when specs.dir is a file; a missing dir is fine", async () => {
    expect(findSpecsWarnings(withSpecs(true), repoRoot)).toEqual([]);
    mkdirSync(path.join(repoRoot, "docs"));
    await Bun.write(path.join(repoRoot, "docs", "specs"), "x");
    expect(findSpecsWarnings(withSpecs(true), repoRoot)[0]).toContain("not a directory");
  });
});

describe("auditRepo environment findings", () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "forge-doctor-env-"));
  });
  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  async function initRepo(tracker: object | undefined): Promise<void> {
    await Bun.$`git init --quiet`.cwd(repoRoot).quiet();
    await Bun.write(
      path.join(repoRoot, "forge.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
        ...(tracker ? { tracker } : {}),
      }),
    );
  }

  test("a linear repo without tracker.team is dirty", async () => {
    await initRepo({ kind: "linear" });
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.environmentFindings.join("\n")).toContain("tracker.team");
    expect(isReportClean(report)).toBe(false);
  });

  test("a diverged fork base is dirty", async () => {
    await initRepo(undefined);
    const report = await auditRepo(repoRoot, healthyProbes, {
      ...healthyEnvironment,
      worktreeBaseRef: () => Promise.resolve(null),
      resolveRef: (_root, ref) => Promise.resolve(ref === "HEAD" ? "a".repeat(40) : "b".repeat(40)),
    });
    expect(report.environmentFindings.join("\n")).toContain("baseRef");
    expect(isReportClean(report)).toBe(false);
  });

  test("spec mode without baseRef head is dirty even when the SHAs match", async () => {
    await initRepo(undefined);
    const report = await auditRepo(repoRoot, healthyProbes, {
      ...healthyEnvironment,
      worktreeBaseRef: () => Promise.resolve(null),
    });
    expect(report.environmentFindings.join("\n")).toContain('"baseRef": "head"');
    expect(isReportClean(report)).toBe(false);
  });

  test("the merge-commit probe receives the audited repo path", async () => {
    await initRepo(undefined);
    const probed: string[] = [];
    await auditRepo(repoRoot, healthyProbes, {
      ...healthyEnvironment,
      repoMergeCommitAllowed: (root) => {
        probed.push(root);
        return Promise.resolve(true);
      },
    });
    expect(probed).toEqual([repoRoot]);
  });

  test("spec mode warns when merge commits are disallowed", async () => {
    await initRepo(undefined);
    const report = await auditRepo(repoRoot, healthyProbes, {
      ...healthyEnvironment,
      repoMergeCommitAllowed: () => Promise.resolve(false),
    });
    expect(report.warnings.join("\n")).toContain("merge commits");
  });
});

describe("doctor with a local tracker and merge landing", () => {
  let repoRoot: string;
  beforeEach(() => {
    repoRoot = mkdtempSync(path.join(os.tmpdir(), "forge-doctor-local-"));
  });
  afterEach(() => {
    rmSync(repoRoot, { recursive: true, force: true });
  });

  async function initLocalRepo(
    overrides: { landing?: object; tracker?: object } = {},
  ): Promise<void> {
    await Bun.$`git init --quiet`.cwd(repoRoot).quiet();
    await Bun.write(
      path.join(repoRoot, "emet.config.json"),
      JSON.stringify({
        version: 1,
        repo: { trunk: "main", remote: "origin" },
        ticket: { idPattern: "^[a-z0-9-]+-\\d{2,}$", branchPrefix: "forge" },
        landing: overrides.landing ?? { mode: "merge" },
        tracker: { kind: "local", ...overrides.tracker },
      }),
    );
  }

  const ghAbsentProbes: DependencyProbes = {
    ...healthyProbes,
    githubCli: () => Promise.resolve({ kind: "not-on-path" }),
  };

  test("reports no gh finding when gh is absent", async () => {
    await initLocalRepo();
    const report = await auditRepo(repoRoot, ghAbsentProbes, healthyEnvironment);
    expect(report.dependencyFindings.filter((check) => check.dependency === "github-cli")).toEqual(
      [],
    );
  });

  test("still reports gh when landing is pr", async () => {
    await initLocalRepo({ landing: { mode: "pr" } });
    const report = await auditRepo(repoRoot, ghAbsentProbes, healthyEnvironment);
    expect(report.dependencyFindings.some((check) => check.dependency === "github-cli")).toBe(true);
  });

  test("skips gh CLI flag probes only when asked", async () => {
    const probed: string[] = [];
    const environment: EnvironmentProbes = {
      ...healthyEnvironment,
      helpText: async (command) => {
        probed.push(command[0] ?? "");
        return healthyEnvironment.helpText(command);
      },
    };
    expect(await checkExternalCliFlags(environment, { requireGh: false })).toEqual([]);
    expect(probed).not.toContain("gh");
    await checkExternalCliFlags(environment);
    expect(probed).toContain("gh");
  });

  test("fork base compares against local trunk in merge mode", async () => {
    await initLocalRepo();
    const refs: string[] = [];
    await auditRepo(repoRoot, healthyProbes, {
      ...healthyEnvironment,
      resolveRef: (_root, ref) => {
        refs.push(ref);
        return Promise.resolve("a".repeat(40));
      },
    });
    expect(refs).toContain("main");
    expect(refs).not.toContain("origin/main");
  });

  test("warns when .scratch is tracked and when idPrefix is set", async () => {
    await initLocalRepo({ tracker: { local: { idPrefix: "X" } } });
    await Bun.$`mkdir -p .scratch/a`.cwd(repoRoot).quiet();
    await Bun.write(path.join(repoRoot, ".scratch", "a", "spec.md"), "x");
    await Bun.$`git add .scratch`.cwd(repoRoot).quiet();
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    const warnings = report.warnings.join("\n");
    expect(warnings).toContain("`.scratch/` is tracked by git");
    expect(warnings).toContain("`tracker.local.idPrefix` is deprecated");
  });

  test("no warnings when .scratch is untracked", async () => {
    await initLocalRepo();
    await Bun.$`mkdir -p .scratch/a`.cwd(repoRoot).quiet();
    await Bun.write(path.join(repoRoot, ".scratch", "a", "spec.md"), "x");
    const report = await auditRepo(repoRoot, healthyProbes, healthyEnvironment);
    expect(report.warnings).toEqual([]);
  });
});

describe("checkSettingsAdvisories", () => {
  test("no advisories when every forge-relevant key is already set", () => {
    expect(checkSettingsAdvisories(readySettings)).toEqual([]);
  });

  test("no settings.json at all produces no advisories to act on", () => {
    expect(checkSettingsAdvisories(null)).toEqual([]);
  });

  test("flags a model other than opusplan", () => {
    const advisories = checkSettingsAdvisories({ ...readySettings, model: "sonnet" });
    expect(advisories.some((advisory) => advisory.includes("opusplan"))).toBe(true);
  });

  test("flags a permissions.defaultMode that cannot run unattended", () => {
    const advisories = checkSettingsAdvisories({
      ...readySettings,
      permissions: { ...readySettings.permissions, defaultMode: "default" },
    });
    expect(advisories.some((advisory) => advisory.includes("permission prompt"))).toBe(true);
  });

  test("flags a missing deny rule for pushing to main/master", () => {
    const advisories = checkSettingsAdvisories({
      ...readySettings,
      permissions: { ...readySettings.permissions, deny: ["Bash(git push --force *)"] },
    });
    expect(advisories.some((advisory) => advisory.includes("main|master"))).toBe(true);
  });

  test("flags a missing deny rule for force-pushing", () => {
    const advisories = checkSettingsAdvisories({
      ...readySettings,
      permissions: { ...readySettings.permissions, deny: ["Bash(git push * main)"] },
    });
    expect(advisories.some((advisory) => advisory.includes("--force"))).toBe(true);
  });
});

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

describe("findInstallDrift", () => {
  let home: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "forge-drift-"));
    mkdirSync(path.join(home, ".claude/forge"), { recursive: true });
    mkdirSync(path.join(home, ".claude/agents"), { recursive: true });
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function writeManifest(entries: Record<string, string>) {
    writeFileSync(path.join(home, ".claude/forge/.install-manifest.json"), JSON.stringify(entries));
  }

  test("no manifest means no findings", async () => {
    expect(await findInstallDrift(home)).toEqual([]);
  });

  test("unchanged files are not drift", async () => {
    writeFileSync(path.join(home, ".claude/agents/a.md"), "original");
    writeManifest({ ".claude/agents/a.md": sha("original") });
    expect(await findInstallDrift(home)).toEqual([]);
  });

  test("reports an edited file and a pending .new", async () => {
    writeFileSync(path.join(home, ".claude/agents/a.md"), "edited");
    writeFileSync(path.join(home, ".claude/agents/a.md.new"), "upstream");
    writeManifest({ ".claude/agents/a.md": sha("original") });
    const findings = await findInstallDrift(home);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain(".claude/agents/a.md was edited");
    expect(findings[0]).toContain("a.md.new");
  });

  test("reports a missing file", async () => {
    writeManifest({ ".claude/agents/gone.md": sha("x") });
    expect((await findInstallDrift(home))[0]).toContain("missing");
  });
});

describe("createEnvironmentProbes", () => {
  test("helpText reports a missing binary as unrunnable, not as help text", async () => {
    const probes = createEnvironmentProbes();
    expect(await probes.helpText(["forge-no-such-binary-xyz", "--help"])).toBeNull();
  });
});

describe("findGlossaryWarnings", () => {
  test("warns when only CONTEXT.md exists", () => {
    expect(findGlossaryWarnings(new Set(["CONTEXT.md"]))).toEqual([
      "rename CONTEXT.md to GLOSSARY.md",
    ]);
  });

  test("is silent with GLOSSARY.md or neither", () => {
    expect(findGlossaryWarnings(new Set(["CONTEXT.md", "GLOSSARY.md"]))).toEqual([]);
    expect(findGlossaryWarnings(new Set())).toEqual([]);
  });
});

describe("findDeprecatedConfigFields", () => {
  test("names each deprecated field that is set", () => {
    const findings = findDeprecatedConfigFields({
      tracker: { kind: "github", readyLabel: "ready" },
      commands: { fullSuite: { reset: "x" } },
    });
    expect(findings).toHaveLength(2);
    expect(findings[0]).toContain("tracker.readyLabel");
    expect(findings[1]).toContain("commands.fullSuite.reset");
  });

  test("is silent for a config without deprecated fields or a non-object", () => {
    expect(findDeprecatedConfigFields({ tracker: { kind: "github" } })).toEqual([]);
    expect(findDeprecatedConfigFields(null)).toEqual([]);
  });
});

function settingsWith(command: string, event = "Stop"): unknown {
  return { hooks: { [event]: [{ matcher: "", hooks: [{ type: "command", command }] }] } };
}

describe("findDeadGuardHooks", () => {
  test("reports a hook whose path does not exist", () => {
    const command = "/Users/x/.local/bin/forge guard";
    expect(findDeadGuardHooks(settingsWith(command), () => false)).toEqual([
      { event: "Stop", command },
    ]);
  });

  test("is silent when the binary exists", () => {
    expect(findDeadGuardHooks(settingsWith("/a/b/emet guard"), () => true)).toEqual([]);
  });

  test("looks a bare name up by name", () => {
    const seen: string[] = [];
    const found = findDeadGuardHooks(settingsWith("emet guard --x"), (binary) => {
      seen.push(binary);
      return true;
    });
    expect(found).toEqual([]);
    expect(seen).toEqual(["emet"]);
  });

  test("skips commands with other variables but keeps $HOME", () => {
    expect(findDeadGuardHooks(settingsWith("$FOO/bin/forge guard"), () => false)).toEqual([]);
    expect(findDeadGuardHooks(settingsWith("$HOME/bin/forge guard"), () => false)).toHaveLength(1);
  });

  test("ignores other commands, missing hooks and non-objects", () => {
    expect(findDeadGuardHooks(settingsWith("/a/forge guardian"), () => false)).toEqual([]);
    expect(findDeadGuardHooks({}, () => false)).toEqual([]);
    expect(findDeadGuardHooks(null, () => false)).toEqual([]);
  });

  test("fix removes only the dead hooks, drops emptied groups and stays valid JSON", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "emet-dead-hooks-"));
    try {
      mkdirSync(path.join(home, ".claude"));
      const deadCommand = "/Users/x/it's/forge guard";
      const settingsPath = path.join(home, ".claude", "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          model: "opusplan",
          hooks: {
            Stop: [
              { matcher: "", hooks: [{ type: "command", command: deadCommand }] },
              {
                matcher: "",
                hooks: [
                  { type: "command", command: deadCommand },
                  { type: "command", command: "echo keep" },
                ],
              },
            ],
            Start: [{ matcher: "", hooks: [] }],
          },
        }),
      );
      const fix = deadGuardHookFix([{ event: "Stop", command: deadCommand }]);
      const result = Bun.spawnSync(["sh", "-c", fix], { env: { ...process.env, HOME: home } });
      expect(result.exitCode).toBe(0);
      expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
        model: "opusplan",
        hooks: {
          Stop: [{ matcher: "", hooks: [{ type: "command", command: "echo keep" }] }],
          Start: [{ matcher: "", hooks: [] }],
        },
      });
      expect(
        readdirSync(path.join(home, ".claude")).some((name) =>
          name.startsWith("settings.json.bak-"),
        ),
      ).toBe(true);
      expect(existsSync(`${settingsPath}.tmp`)).toBe(false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("fix keeps a symlinked settings.json and an earlier backup intact", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "emet-dead-hooks-link-"));
    try {
      mkdirSync(path.join(home, ".claude"));
      const realSettings = path.join(home, "dotfiles-settings.json");
      const linkedSettings = path.join(home, ".claude", "settings.json");
      const earlierBackup = path.join(home, ".claude", "settings.json.bak");
      writeFileSync(earlierBackup, "earlier");
      writeFileSync(realSettings, JSON.stringify(settingsWith("/gone/forge guard")));
      symlinkSync(realSettings, linkedSettings);
      const fix = deadGuardHookFix([{ event: "Stop", command: "/gone/forge guard" }]);
      const result = Bun.spawnSync(["sh", "-c", fix], { env: { ...process.env, HOME: home } });
      expect(result.exitCode).toBe(0);
      expect(lstatSync(linkedSettings).isSymbolicLink()).toBe(true);
      expect(JSON.parse(readFileSync(realSettings, "utf8"))).toEqual({ hooks: { Stop: [] } });
      expect(readFileSync(earlierBackup, "utf8")).toBe("earlier");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("doctor prints the dead hook warning, keeps its exit code and never writes settings.json", () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "emet-dead-hooks-run-"));
    try {
      mkdirSync(path.join(home, ".claude"));
      const settingsPath = path.join(home, ".claude", "settings.json");
      const deadCommand = "/Users/x/.local/bin/forge guard";
      /**
       * `PATH` names only the empty fake home, so doctor never runs the real
       * `gh`/`claude` `--help` and plugin probes: they cost seconds per run and
       * made this two-run test time out under `bun run test`'s turbo load.
       * Both runs share that environment, so the exit codes still compare.
       */
      const runDoctor = (): { exitCode: number | null; stdout: string } => {
        const result = Bun.spawnSync(
          [process.execPath, path.join(import.meta.dir, "doctor.ts"), home],
          {
            env: { ...process.env, PATH: home, HOME: home, EMET_SKIP_DEPENDENCY_CHECKS: "1" },
          },
        );
        return { exitCode: result.exitCode, stdout: result.stdout.toString() };
      };
      const without = runDoctor();
      writeFileSync(settingsPath, JSON.stringify(settingsWith(deadCommand)));
      const before = readFileSync(settingsPath, "utf8");
      const withHook = runDoctor();
      expect(withHook.exitCode).toBe(without.exitCode);
      expect(withHook.stdout).toContain("Stop");
      expect(withHook.stdout).toContain(deadCommand);
      expect(withHook.stdout).toContain("jq");
      expect(without.stdout).not.toContain(deadCommand);
      expect(readFileSync(settingsPath, "utf8")).toBe(before);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("userSettingsFile", () => {
  test("is the Claude user settings.json on the Claude host", () => {
    expect(userSettingsFile(claudeHost, "/h")).toBe(path.join("/h", ".claude", "settings.json"));
  });

  test("is absent on the Codex host, which declares no settings files", () => {
    expect(userSettingsFile(codexHost, "/h")).toBeUndefined();
  });
});

describe("findDoubleInstall", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "forge-double-"));
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  const forgePlugin: Parameters<typeof findDoubleInstall>[1] = [
    { id: "forge@marketplace", version: "1.0.0", enabled: true, installPath: "/x" },
  ];

  const writeManifest = (): void => {
    mkdirSync(path.join(home, ".claude", "forge"), { recursive: true });
    writeFileSync(path.join(home, ".claude", "forge", ".install-manifest.json"), "{}");
  };

  test("warns when the plugin and the install manifest both exist", () => {
    writeManifest();
    const [message] = findDoubleInstall(home, forgePlugin);
    expect(message).toContain("emet uninstall");
    expect(message).not.toMatch(/install\.sh/);
  });

  test("is silent on the Codex host even with the plugin and the install manifest", () => {
    writeManifest();
    expect(findDoubleInstall(home, forgePlugin, codexHost)).toEqual([]);
  });

  test("still warns on the Claude host when named explicitly", () => {
    writeManifest();
    expect(findDoubleInstall(home, forgePlugin, claudeHost)).toHaveLength(1);
  });

  test("is silent with only one install route", () => {
    expect(findDoubleInstall(home, forgePlugin)).toEqual([]);
    writeManifest();
    expect(findDoubleInstall(home, [])).toEqual([]);
  });
});

describe("standalone install findings", () => {
  let home: string;
  let stateDirectory: string;

  beforeEach(() => {
    home = mkdtempSync(path.join(os.tmpdir(), "emet-standalone-"));
    stateDirectory = path.join(home, "state");
    mkdirSync(stateDirectory);
  });
  afterEach(() => {
    rmSync(home, { recursive: true, force: true });
  });

  function writeHomeFile(relativePath: string, content: string): void {
    const file = path.join(home, relativePath);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
  }

  function writeInstallState(hosts: readonly string[]): void {
    writeHomeFile(
      ".local/share/emet/install.json",
      JSON.stringify({
        version: "1.0.0",
        installedAt: "2026-11-23T00:00:00.000Z",
        hosts,
        binary: "/x/emet",
        mode: "standalone",
      }),
    );
  }

  const fakeTree = {
    list: () => ["agents/emet-worker.md", "hooks/hooks.json"],
    read: (relativePath: string) =>
      relativePath === "agents/emet-worker.md" ? "use emet:emet-worker" : "{}",
  };

  test("a clean standalone install raises no warning", () => {
    writeInstallState(["claude"]);
    writeHomeFile(".claude/agents/emet-worker.md", "use emet-worker");
    expect(findEmbeddedTreeDrift(home, fakeTree)).toEqual([]);
    expect(findUpdateWarnings(home, stateDirectory, {})).toEqual([]);
    expect(findStandaloneCodexTrustWarnings(home, null)).toEqual([]);
    expect(findDoubleInstall(home, [])).toEqual([]);
  });

  test("the plugin next to a standalone install warns with the removal commands", () => {
    writeInstallState(["claude"]);
    const [message] = findDoubleInstall(home, [
      { id: "emet@marketplace", version: "1.0.0", enabled: true, installPath: "/x" },
    ]);
    expect(message).toContain("claude plugin uninstall emet@emet-marketplace");
    expect(message).toContain("emet uninstall");
  });

  test("an installed file that differs from the embedded tree names the remedy", () => {
    writeInstallState(["claude"]);
    writeHomeFile(".claude/agents/emet-worker.md", "stale");
    const [finding] = findEmbeddedTreeDrift(home, fakeTree);
    expect(finding).toContain("~/.claude/agents/emet-worker.md");
    expect(finding).toContain("emet self install");
  });

  test("an installed prompt edited since install is left to the edit finding", () => {
    writeInstallState(["claude"]);
    writeHomeFile(".claude/agents/emet-worker.md", "my edit");
    const installedHash = createHash("sha256").update("use emet-worker").digest("hex");
    writeHomeFile(
      ".claude/emet/.install-manifest.json",
      JSON.stringify({ ".claude/agents/emet-worker.md": installedHash }),
    );
    expect(findEmbeddedTreeDrift(home, fakeTree)).toEqual([]);
  });

  test("an unedited install that predates this emet still names the remedy", () => {
    writeInstallState(["claude"]);
    writeHomeFile(".claude/agents/emet-worker.md", "older release");
    const installedHash = createHash("sha256").update("older release").digest("hex");
    writeHomeFile(
      ".claude/emet/.install-manifest.json",
      JSON.stringify({ ".claude/agents/emet-worker.md": installedHash }),
    );
    const [finding] = findEmbeddedTreeDrift(home, fakeTree);
    expect(finding).toContain("emet self install");
  });

  test("drift is not checked without a standalone install", () => {
    writeHomeFile(".claude/agents/emet-worker.md", "stale");
    expect(findEmbeddedTreeDrift(home, fakeTree)).toEqual([]);
  });

  function writeCodexHooks(): string {
    const foreign = { type: "command", command: "my-linter --check" };
    const emetGuard = { type: "command", command: 'EMET_AGENT_HOST=codex "/x/bin/emet" guard' };
    writeHomeFile(
      ".codex/hooks.json",
      JSON.stringify({ hooks: { PreToolUse: [{ hooks: [foreign] }, { hooks: [emetGuard] }] } }),
    );
    return path.join(home, ".codex", "hooks.json");
  }

  test("a Codex hook without a trusted_hash key prints the /hooks step", () => {
    writeInstallState(["claude", "codex"]);
    const hooksPath = writeCodexHooks();
    const untrusted = `[hooks.state."${hooksPath}:pre_tool_use:1:0"]\nenabled = true\n`;
    const [warning] = findStandaloneCodexTrustWarnings(home, untrusted);
    expect(warning).toContain("/hooks");
    expect(findStandaloneCodexTrustWarnings(home, null)).toHaveLength(1);
    const trusted = `[hooks.state."${hooksPath}:pre_tool_use:1:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect(findStandaloneCodexTrustWarnings(home, trusted)).toEqual([]);
  });

  test("a trusted foreign hook in the same hooks.json does not count as trusting emet", () => {
    writeInstallState(["claude", "codex"]);
    const hooksPath = writeCodexHooks();
    const foreignTrusted = `[hooks.state."${hooksPath}:pre_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`;
    const pluginTrusted = `[hooks.state."emet@emet-marketplace:./codex/hooks.json:pre_tool_use:1:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect(findStandaloneCodexTrustWarnings(home, foreignTrusted)[0]).toContain("/hooks");
    expect(findStandaloneCodexTrustWarnings(home, pluginTrusted)[0]).toContain("/hooks");
  });

  test("the Codex trust check reads hooks.json from the given Codex home", () => {
    writeInstallState(["claude", "codex"]);
    const hooksPath = writeCodexHooks();
    expect(findStandaloneCodexTrustWarnings(home, null, path.join(home, "elsewhere"))).toEqual([]);
    expect(findStandaloneCodexTrustWarnings(home, null, path.dirname(hooksPath))).toHaveLength(1);
  });

  test("the Codex trust check is silent when the install does not cover Codex", () => {
    writeInstallState(["claude"]);
    expect(findStandaloneCodexTrustWarnings(home, null)).toEqual([]);
  });

  test("a staged update prints how to apply it", () => {
    writeInstallState(["claude"]);
    writeHomeFile(".local/share/emet/pending-update.json", JSON.stringify({ version: "1.2.3" }));
    const [warning] = findUpdateWarnings(home, stateDirectory, {});
    expect(warning).toContain("1.2.3");
    expect(warning).toContain("emet self update");
  });

  test("EMET_AUTO_UPDATE=0 reports auto-update as off", () => {
    writeInstallState(["claude"]);
    const [warning] = findUpdateWarnings(home, stateDirectory, { EMET_AUTO_UPDATE: "0" });
    expect(warning).toContain("auto-update is off");
    expect(warning).toContain("EMET_AUTO_UPDATE=0");
  });

  test("auto-update off prints how to turn it on", () => {
    writeInstallState(["claude"]);
    writeFileSync(path.join(stateDirectory, "self-update.json"), JSON.stringify({ auto: "off" }));
    const [warning] = findUpdateWarnings(home, stateDirectory, {});
    expect(warning).toContain("emet self update --auto on");
  });
});

describe("Engram note", () => {
  test("a missing binary and plugin print one note with the README install commands", () => {
    const line = formatGlobalDependencyFinding(
      classifyEngram({ binary: false, plugin: { kind: "listed", status: "missing" } }),
    );
    expect(line).toContain("note:");
    expect(line).toContain("brew install gentleman-programming/tap/engram");
    expect(line).toContain("engram setup claude-code");
  });

  test("a present binary and plugin print nothing", () => {
    const line = formatGlobalDependencyFinding(
      classifyEngram({ binary: true, plugin: { kind: "listed", status: "installed" } }),
    );
    expect(line).toBeNull();
  });
});

describe("checkSelfCheckCommand ecosystems", () => {
  test("resolves yarn run against package.json scripts", async () => {
    expect(await checkSelfCheckCommand("/nowhere", "yarn run test", new Set(["test"]))).toBeNull();
    expect(await checkSelfCheckCommand("/nowhere", "yarn run lint", new Set(["test"]))).toContain(
      "lint",
    );
  });
});

describe("legacy name findings", () => {
  test("names each legacy config, agents doc and run dir present", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "emet-legacy-names-"));
    try {
      writeFileSync(path.join(root, "forge.config.json"), "{}");
      mkdirSync(path.join(root, "docs/agents"), { recursive: true });
      writeFileSync(path.join(root, "docs/agents/forge.md"), "");
      mkdirSync(path.join(root, ".forge"));
      expect(findLegacyNameWarnings(root)).toEqual([
        "legacy name forge.config.json in use; run `emet migrate`",
        "legacy name docs/agents/forge.md in use; run `emet migrate`",
        "legacy name .forge/ in use; run `emet migrate`",
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a repo with only new names has no legacy findings", () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "emet-legacy-names-"));
    try {
      writeFileSync(path.join(root, "emet.config.json"), "{}");
      expect(findLegacyNameWarnings(root)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("reports a leftover legacy state dir, and nothing once it is gone", () => {
    const xdg = mkdtempSync(path.join(os.tmpdir(), "emet-legacy-state-"));
    try {
      const env = { XDG_STATE_HOME: xdg };
      expect(findLegacyStateDirFindings(env)).toEqual([]);
      mkdirSync(path.join(xdg, "forge"));
      expect(findLegacyStateDirFindings(env)).toHaveLength(1);
      expect(findLegacyStateDirFindings(env)[0]).toContain(path.join(xdg, "forge"));
    } finally {
      rmSync(xdg, { recursive: true, force: true });
    }
  });

  test("a state dir on NFS yields a warning, a local one does not", () => {
    const mounts = [
      "/dev/sda1 / ext4 rw 0 0",
      "server:/export /mnt/shared nfs4 rw 0 0",
      "tmpfs /run tmpfs rw 0 0",
    ].join("\n");
    const nfs = { EMET_STATE_DIR: "/mnt/shared/emet" };
    const findings = findJournalFilesystemFindings(nfs, mounts);
    expect(findings).toHaveLength(1);
    expect(findings[0]).toContain("nfs4");
    expect(findJournalFilesystemFindings({ EMET_STATE_DIR: "/home/x/state" }, mounts)).toEqual([]);
    expect(findJournalFilesystemFindings(nfs, null)).toEqual([]);
  });

  test("filesystemTypeOf picks the longest mount and decodes spaces", () => {
    const mounts = "a / ext4 rw\nb /mnt/my\\040disk cifs rw\nbroken\n";
    expect(filesystemTypeOf("/mnt/my disk/state", mounts)).toBe("cifs");
    expect(filesystemTypeOf("/mnt/my diskette", mounts)).toBe("ext4");
    expect(filesystemTypeOf("/x", "")).toBeNull();
  });

  test("the journal block is empty without findings and lists each one otherwise", () => {
    expect(formatJournalFindings([])).toBe("");
    expect(formatJournalFindings(["a", "b"])).toBe("\nJournal (warning only):\n  - a\n  - b");
  });

  test("a missing mount table reads as null", () => {
    expect(readMountsText("/nonexistent/mounts")).toBeNull();
  });

  test("the real /proc/mounts read does not throw", () => {
    expect(Array.isArray(findJournalFilesystemFindings())).toBe(true);
  });

  test("a legacy-only repo audits with a legacy warning and no missing agents doc", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "emet-legacy-audit-"));
    try {
      await Bun.$`git -C ${root} init --quiet`.quiet();
      await Bun.write(path.join(root, "forge.config.json"), "{}");
      const report = await auditRepo(root, healthyProbes, healthyEnvironment);
      expect(report.hasConfig).toBe(true);
      expect(report.warnings).toContain("legacy name forge.config.json in use; run `emet migrate`");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("findCodexHookTrustWarnings", () => {
  const trustWarning =
    'Codex has not trusted the emet plugin hooks, so the emet guard does not run. In Codex, open /hooks and press t to trust them, or approve the "Hooks need review" prompt at startup. Codex asks again after every emet update.';
  const enabledPlugin = '[plugins."emet@emet-marketplace"]\nenabled = true\n';

  test("warns when the emet plugin is enabled and no emet hook is trusted", () => {
    const config = `${enabledPlugin}\n[hooks.state."/home/me/.codex/hooks.json:pre_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect(findCodexHookTrustWarnings(config)).toEqual([trustWarning]);
  });

  test("stays quiet once an emet plugin hook has a trusted_hash", () => {
    const config = `${enabledPlugin}\n[hooks.state."emet@emet-marketplace:./codex/hooks.json:pre_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect(findCodexHookTrustWarnings(config)).toEqual([]);
  });

  test("stays quiet when the trusted plugin key carries a path prefix", () => {
    const config = `${enabledPlugin}\n[hooks.state."/home/me/.codex/plugins/cache/emet@emet-marketplace:./codex/hooks.json:stop:0:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect(findCodexHookTrustWarnings(config)).toEqual([]);
  });

  test("warns when the emet hook entry exists but carries no trusted_hash", () => {
    const config = `${enabledPlugin}\n[hooks.state."emet@emet-marketplace:./codex/hooks.json:pre_tool_use:0:0"]\nenabled = true\n`;
    expect(findCodexHookTrustWarnings(config)).toEqual([trustWarning]);
  });

  test("skips silently when the config is missing, unparsable, or the plugin is not enabled", () => {
    expect(findCodexHookTrustWarnings(null)).toEqual([]);
    expect(findCodexHookTrustWarnings('[plugins."emet@emet-marketplace"\nenabled = ')).toEqual([]);
    expect(findCodexHookTrustWarnings("")).toEqual([]);
    expect(
      findCodexHookTrustWarnings('[plugins."emet@emet-marketplace"]\nenabled = false\n'),
    ).toEqual([]);
    expect(findCodexHookTrustWarnings('[plugins."other@market"]\nenabled = true\n')).toEqual([]);
  });

  test("reads hooks.state written as inline tables and keys in literal quotes", () => {
    const trusted = `[plugins.'emet@emet-marketplace']\nenabled = true\n\n[hooks]\nstate = { 'emet@emet-marketplace:./codex/hooks.json:stop:0:0' = { trusted_hash = "sha256:x" } }\n`;
    expect(findCodexHookTrustWarnings(trusted)).toEqual([]);
    const untrusted = `plugins = { "emet@emet-marketplace" = { enabled = true } }\nhooks = { state = "not a table" }\n`;
    expect(findCodexHookTrustWarnings(untrusted)).toEqual([trustWarning]);
  });

  test("matches the hook key to the enabled plugin's own marketplace", () => {
    const config = `[plugins."emet@local"]\nenabled = true\n\n[hooks.state."emet@emet-marketplace:./codex/hooks.json:pre_tool_use:0:0"]\ntrusted_hash = "sha256:abc"\n`;
    expect(findCodexHookTrustWarnings(config)).toEqual([trustWarning]);
  });
});

describe("codexConfigTomlPath", () => {
  test("uses CODEX_HOME when set, else ~/.codex", () => {
    expect(codexConfigTomlPath({ CODEX_HOME: "/x/codex" }, "/home/me")).toBe(
      "/x/codex/config.toml",
    );
    expect(codexConfigTomlPath({}, "/home/me")).toBe("/home/me/.codex/config.toml");
  });
});

function cacheWith(slugs: readonly string[]): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "doctor-codex-"));
  const file = path.join(dir, "models_cache.json");
  const models = slugs.map((slug) => ({
    slug,
    visibility: "list",
    supported_reasoning_levels: ["low", "medium", "high", "xhigh"].map((effort) => ({ effort })),
  }));
  writeFileSync(file, JSON.stringify({ models }));
  return file;
}

describe("doctor on a Codex host", () => {
  test("prints the Codex models warning when no role resolves against the cache", async () => {
    const repo = mkdtempSync(path.join(os.tmpdir(), "emet-doctor-codex-repo-"));
    const codexHome = mkdtempSync(path.join(os.tmpdir(), "emet-doctor-codex-home-"));
    const saved = {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      CODEX_HOME: process.env.CODEX_HOME,
      SKIP: process.env.EMET_SKIP_DEPENDENCY_CHECKS,
      exitCode: process.exitCode,
    };
    const lines: string[] = [];
    const log = spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      lines.push(parts.join(" "));
    });
    try {
      writeFileSync(
        path.join(repo, "emet.config.json"),
        JSON.stringify({ version: 1, agentHost: "codex" }),
      );
      writeFileSync(
        path.join(codexHome, "models_cache.json"),
        JSON.stringify({
          models: [
            { slug: "gpt-4o", visibility: "list", supported_reasoning_levels: [{ effort: "low" }] },
          ],
        }),
      );
      process.env.PATH = codexHome;
      process.env.HOME = codexHome;
      process.env.CODEX_HOME = codexHome;
      process.env.EMET_SKIP_DEPENDENCY_CHECKS = "1";
      await run([repo]);
      const output = lines.join("\n");
      expect(output).toContain("Codex models:");
      expect(output).toContain("reviewerHigh");
    } finally {
      log.mockRestore();
      for (const [key, value] of [
        ["PATH", saved.PATH],
        ["HOME", saved.HOME],
        ["CODEX_HOME", saved.CODEX_HOME],
        ["EMET_SKIP_DEPENDENCY_CHECKS", saved.SKIP],
      ] as const) {
        if (value === undefined) Reflect.deleteProperty(process.env, key);
        else process.env[key] = value;
      }
      process.exitCode = saved.exitCode ?? 0;
      rmSync(repo, { recursive: true, force: true });
      rmSync(codexHome, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("findCodexRoleWarnings", () => {
  test("is silent when every role resolves", () => {
    expect(findCodexRoleWarnings(DEFAULT_FORGE_CONFIG, cacheWith(["gpt-6-luna"]))).toEqual([]);
  });

  test("names each role that resolves to nothing", () => {
    const warnings = findCodexRoleWarnings(DEFAULT_FORGE_CONFIG, cacheWith(["gpt-4o"]));
    expect(warnings).toHaveLength(6);
    expect(warnings.join("\n")).toContain("reviewerHigh");
    expect(warnings.join("\n")).toContain("gpt-4o");
  });

  test("is silent when no models cache exists", () => {
    expect(findCodexRoleWarnings(DEFAULT_FORGE_CONFIG, "/nonexistent/models_cache.json")).toEqual(
      [],
    );
  });
});

describe("host warnings", () => {
  const gib = 1024 ** 3;
  const healthy = {
    meminfoText: "MemTotal:       16777216 kB\nSwapTotal:       2097148 kB\n",
    vmstatText: "oom_kill 0\n",
    mountsText: "tmpfs /tmp tmpfs rw 0 0\n",
    filesystemBytes: () => gib,
  };

  test("a healthy host has no warnings", () => {
    expect(findHostWarnings(healthy)).toEqual([]);
  });

  test("no swap warns", () => {
    const warnings = findHostWarnings({
      ...healthy,
      meminfoText: "MemTotal: 16777216 kB\nSwapTotal: 0 kB\n",
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain("no swap");
  });

  test("a tmpfs of 40% of RAM or more warns once per mount point, /dev/shm excepted", () => {
    const sizes: Record<string, number> = {
      "/tmp": 8 * gib,
      "/run": 1.6 * gib,
      "/dev/shm": 8 * gib,
      "/mnt/my disk": 6.4 * gib,
    };
    const warnings = findHostWarnings({
      ...healthy,
      mountsText: [
        "tmpfs /tmp tmpfs rw 0 0",
        "tmpfs /tmp tmpfs rw 0 0",
        "tmpfs /run tmpfs rw 0 0",
        "tmpfs /dev/shm tmpfs rw 0 0",
        "tmpfs /mnt/my\\040disk tmpfs rw 0 0",
        "/dev/sda1 / ext4 rw 0 0",
      ].join("\n"),
      filesystemBytes: (mountPoint) => sizes[mountPoint] ?? null,
    });
    expect(warnings).toEqual([
      "tmpfs /tmp can grow to 8.0 GiB of 16.0 GiB RAM; files written there take memory from workers",
      "tmpfs /mnt/my disk can grow to 6.4 GiB of 16.0 GiB RAM; files written there take memory from workers",
    ]);
  });

  test("kernel OOM kills since boot warn with their count", () => {
    const warnings = findHostWarnings({ ...healthy, vmstatText: "pgfault 9\noom_kill 17\n" });
    expect(warnings).toEqual(["the kernel OOM killer has killed 17 process(es) since boot"]);
  });

  test("unreadable sources, as on macOS, and an unsizable tmpfs warn about nothing", () => {
    const unreadable = { meminfoText: null, vmstatText: null, mountsText: null };
    expect(findHostWarnings({ ...healthy, ...unreadable })).toEqual([]);
    expect(findHostWarnings({ ...healthy, filesystemBytes: () => null })).toEqual([]);
  });

  test("the host block is empty without warnings and lists each one otherwise", () => {
    expect(formatHostWarnings([])).toBe("");
    expect(formatHostWarnings(["a", "b"])).toBe("\nHost (warning only):\n  - a\n  - b");
  });

  test("the real host is readable without root", () => {
    expect(Array.isArray(findHostWarnings())).toBe(true);
  });
});
