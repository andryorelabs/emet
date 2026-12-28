import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LITERAL_JOBS, ROUTED_JOBS, workflowViolations } from "./workflow-rules.ts";

const REPOSITORY_ROOT = join(import.meta.dir, "..");
const WORKFLOW_DIRECTORY = join(REPOSITORY_ROOT, ".github", "workflows");
const STALE_SCRIPT_CALL_PATTERN = /bun run format(?![:\w-])/;
const SCRIPT_CALLER_FILES = [
  "package.json",
  "AGENTS.md",
  "CONTRIBUTING.md",
  "docs/development.md",
  ".husky/commit-msg",
  ".husky/pre-commit",
  ".husky/pre-push",
  ".github/workflows/ci.yml",
  ".github/workflows/release.yml",
];
const CHANGELOG_GATE_STEP = "Require a CHANGELOG section for the tag";
const CHANGELOG_FIXTURE = `# Changelog

## [Unreleased]

## [1.2.0] - 2026-01-03

### Added

- A real entry.

## [1.1.0] - 2026-01-02

## [1.0.0] - 2026-01-01

[1.2.0]: https://github.com/andryorelabs/emet/compare/v1.1.0...v1.2.0
`;
const FULL_SHA_PATTERN = /^[0-9a-f]{40}$/;
const USES_LINE_PATTERN = /^\s*-?\s*uses:\s*(\S+?)(?:\s+#\s*(.*))?$/;

interface WorkflowStep {
  readonly name?: string;
  readonly if?: string;
  readonly uses?: string;
  readonly run?: string;
  readonly with?: Record<string, unknown>;
  readonly env?: Record<string, unknown>;
}

interface WorkflowJob {
  readonly name?: string;
  readonly "runs-on"?: unknown;
  readonly uses?: string;
  readonly "timeout-minutes"?: number;
  readonly needs?: string | readonly string[];
  readonly if?: string;
  readonly steps?: readonly WorkflowStep[];
  readonly permissions?: unknown;
  readonly strategy?: { readonly matrix?: Record<string, unknown> };
}

interface Workflow {
  readonly on?: unknown;
  readonly permissions?: unknown;
  readonly concurrency?: { readonly group?: string; readonly "cancel-in-progress"?: unknown };
  readonly jobs: Record<string, WorkflowJob>;
}

interface WorkflowFile {
  readonly fileName: string;
  readonly raw: string;
  readonly workflow: Workflow;
}

/**
 * Whether `value` is a parsed workflow document with a `jobs` mapping.
 */
function isWorkflow(value: unknown): value is Workflow {
  return (
    typeof value === "object" &&
    value !== null &&
    "jobs" in value &&
    typeof value.jobs === "object" &&
    value.jobs !== null
  );
}

/**
 * Parses one workflow file, failing when it has no `jobs` mapping.
 */
function parseWorkflow(raw: string): Workflow {
  const parsed: unknown = Bun.YAML.parse(raw);
  if (!isWorkflow(parsed)) {
    throw new Error("workflow has no jobs mapping");
  }
  return parsed;
}

/**
 * Parses every `.github/workflows/*.yml` file with `Bun.YAML.parse`.
 */
function readWorkflows(): WorkflowFile[] {
  return readdirSync(WORKFLOW_DIRECTORY)
    .filter((fileName) => fileName.endsWith(".yml"))
    .toSorted()
    .map((fileName) => {
      const raw = readFileSync(join(WORKFLOW_DIRECTORY, fileName), "utf8");
      return { fileName, raw, workflow: parseWorkflow(raw) };
    });
}

/**
 * Lists every external `uses:` reference of a workflow, local `./` actions excluded.
 */
function externalUses(raw: string): { reference: string; comment: string | undefined }[] {
  return raw
    .split("\n")
    .map((line) => USES_LINE_PATTERN.exec(line))
    .filter((match): match is RegExpExecArray => match !== null)
    .map((match) => ({ reference: match[1] ?? "", comment: match[2] }))
    .filter(({ reference }) => !reference.startsWith("./"));
}

/**
 * Normalizes a job's `needs` field to a sorted list of job names.
 */
function neededJobs(job: WorkflowJob | undefined): string[] {
  const needs = job?.needs;
  if (needs === undefined) {
    return [];
  }
  return (typeof needs === "string" ? [needs] : needs).toSorted();
}

/**
 * Whether a top-level `permissions` value is `{}` or grants nothing beyond `contents: read`.
 */
function isReadOnlyPermissions(permissions: unknown): boolean {
  if (typeof permissions !== "object" || permissions === null) {
    return false;
  }
  return Object.entries(permissions).every(
    ([scope, level]) => level === "none" || (scope === "contents" && level === "read"),
  );
}

/**
 * Extracts the text of every `run:` block, single-line and multi-line, from raw workflow text.
 */
function runBlocks(raw: string): string[] {
  const lines = raw.split("\n");
  const blocks: string[] = [];
  for (const [index, line] of lines.entries()) {
    const match = /^(\s*)(?:-\s+)?run:\s*(.*)$/.exec(line);
    if (match === null) {
      continue;
    }
    const indent = (match[1] ?? "").length;
    const inline = match[2] ?? "";
    if (!/^[|>][+-]?\d*$/.test(inline)) {
      blocks.push(inline);
      continue;
    }
    const body: string[] = [];
    for (const next of lines.slice(index + 1)) {
      const nextIndent = next.length - next.trimStart().length;
      if (next.trim() !== "" && nextIndent <= indent) {
        break;
      }
      body.push(next);
    }
    blocks.push(body.join("\n"));
  }
  return blocks;
}

/**
 * Lists the trigger names under a workflow's `on:` mapping.
 */
function triggerNames(workflow: Workflow | undefined): string[] {
  const triggers = workflow?.on;
  return typeof triggers === "object" && triggers !== null ? Object.keys(triggers) : [];
}

const workflows = readWorkflows();

test("there is at least one workflow", () => {
  expect(workflows.length).toBeGreaterThan(0);
});

describe.each(workflows)("$fileName", ({ raw, workflow }) => {
  test("declares top-level permissions", () => {
    expect(workflow.permissions).toBeDefined();
  });

  test("every job has timeout-minutes unless it calls a reusable workflow", () => {
    const missing = Object.entries(workflow.jobs)
      .filter(([, job]) => job.uses === undefined && typeof job["timeout-minutes"] !== "number")
      .map(([name]) => name);
    expect(missing).toEqual([]);
  });

  test("every external action is pinned to a full SHA with a version comment", () => {
    const violations = externalUses(raw)
      .filter(({ reference, comment }) => {
        const ref = reference.split("@")[1] ?? "";
        return !FULL_SHA_PATTERN.test(ref) || !/^v\d/.test(comment ?? "");
      })
      .map(({ reference }) => reference);
    expect(violations).toEqual([]);
  });

  test("never uses pull_request_target", () => {
    expect(JSON.stringify(workflow.on ?? {})).not.toContain("pull_request_target");
  });

  test("has no expression interpolation inside run blocks", () => {
    const offenders = runBlocks(raw).filter((block) => block.includes("${{"));
    expect(offenders).toEqual([]);
  });

  test("top-level permissions are contents: read or stricter", () => {
    expect(isReadOnlyPermissions(workflow.permissions)).toBe(true);
  });

  test("every actions/checkout step sets persist-credentials: false", () => {
    const offenders = Object.values(workflow.jobs)
      .flatMap((job) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith("actions/checkout@") === true)
      .filter((step) => step.with?.["persist-credentials"] !== false);
    expect(offenders).toEqual([]);
  });
});

describe("ci.yml", () => {
  const ci = workflows.find(({ fileName }) => fileName === "ci.yml")?.workflow;

  test("has read-only contents permissions", () => {
    expect(ci?.permissions).toEqual({ contents: "read" });
  });

  test("groups concurrency by workflow and ref and spares main", () => {
    expect(ci?.concurrency?.group).toContain("github.workflow");
    expect(ci?.concurrency?.group).toContain("github.ref");
    expect(String(ci?.concurrency?.["cancel-in-progress"])).toContain("refs/heads/main");
  });

  test("has separate check and test jobs", () => {
    expect(Object.keys(ci?.jobs ?? {})).toContain("check");
    expect(Object.keys(ci?.jobs ?? {})).toContain("test");
  });

  test("ci-passed needs every other job but the non-required Bun canary, and always runs", () => {
    const jobs = ci?.jobs ?? {};
    const others = Object.keys(jobs)
      .filter((name) => name !== "ci-passed" && name !== "bun-canary")
      .toSorted();
    expect(neededJobs(jobs["ci-passed"])).toEqual(others);
    expect(jobs["ci-passed"]?.if).toContain("always()");
  });
});

describe("ci.yml macOS job", () => {
  const ci = workflows.find(({ fileName }) => fileName === "ci.yml")?.workflow;

  test("exists and is gated by ci-passed", () => {
    expect(Object.keys(ci?.jobs ?? {})).toContain("test-macos");
    expect(neededJobs(ci?.jobs["ci-passed"])).toContain("test-macos");
  });

  test("smoke-runs the emet-darwin-arm64 binary", () => {
    const raw = workflows.find(({ fileName }) => fileName === "ci.yml")?.raw ?? "";
    expect(raw).toContain("./dist/emet-darwin-arm64 --version");
    expect(raw).not.toContain("forge-darwin-arm64");
  });
});

describe("ci.yml commitlint and manual runs", () => {
  const ci = workflows.find(({ fileName }) => fileName === "ci.yml");

  test("has a Commitlint job on pull requests that ci-passed needs", () => {
    const job = ci?.workflow.jobs.commitlint;
    expect(job?.name).toBe("Commitlint");
    expect(job?.if).toContain("pull_request");
    expect(neededJobs(ci?.workflow.jobs["ci-passed"])).toContain("commitlint");
  });

  test("ci-passed fails only on failure or cancelled", () => {
    const raw = ci?.raw ?? "";
    expect(raw).toContain('[ "$result" = "failure" ]');
    expect(raw).toContain('[ "$result" = "cancelled" ]');
    expect(raw).not.toContain('!= "success"');
  });

  test("the Test job runs the coverage-gated test script", () => {
    const steps = ci?.workflow.jobs.test?.steps ?? [];
    expect(steps.map((step) => step.run)).toContain("bun run test");
  });

  test("test keeps the root suites behind turbo and gates emet on coverage", () => {
    const scripts = readRootScripts();
    expect(scripts.test).toBe("turbo run test test:root");
    expect(scripts["test:root"]).toEndWith(
      "&& bun test --cwd emet --coverage --coverage-reporter=text --coverage-reporter=lcov --coverage-dir ../coverage/emet && bun tools/coverage-gate.ts emet coverage/emet/lcov.info",
    );
    expect(scripts["test:coverage"]).toBe("bun run test");
    expect(scripts["test:coverage:root"]).toBeUndefined();
  });

  test("format:write replaces format, and fix calls it", () => {
    const scripts = readRootScripts();
    expect(scripts.format).toBeUndefined();
    expect(scripts["format:write"]).toBe("oxfmt");
    expect(scripts.fix).toStartWith("bun run format:write && ");
  });

  test("lint:commits lints the range from the merge base with origin/develop", () => {
    const lintCommits = readRootScripts()["lint:commits"] ?? "";
    expect(lintCommits).toContain("commitlint");
    expect(lintCommits).toContain("git merge-base origin/develop HEAD");
    expect(lintCommits).toContain("--to HEAD");
  });

  test("ci:local runs check, the gated test and lint:commits", () => {
    expect(readRootScripts()["ci:local"]).toEndWith(
      "&& bun run check && bun run test && bun run lint:commits",
    );
  });

  test("no caller references a renamed or removed script", () => {
    const staleCalls = SCRIPT_CALLER_FILES.flatMap((path) =>
      readFileSync(join(REPOSITORY_ROOT, path), "utf8")
        .split("\n")
        .filter((line) => STALE_SCRIPT_CALL_PATTERN.test(line))
        .map((line) => `${path}: ${line.trim()}`),
    );
    expect(staleCalls).toEqual([]);
  });

  test("macOS smoke writes the binary size to the job summary", () => {
    expect(ci?.raw).toContain("GITHUB_STEP_SUMMARY");
  });

  test("ci.yml, labels.yml, codeql.yml and lint-docs.yml allow workflow_dispatch", () => {
    for (const fileName of ["ci.yml", "labels.yml", "codeql.yml", "lint-docs.yml"]) {
      const file = workflows.find((entry) => entry.fileName === fileName);
      expect(triggerNames(file?.workflow)).toContain("workflow_dispatch");
    }
  });

  test("commitlint is skipped on the develop-to-main promotion PR", () => {
    const condition = ci?.workflow.jobs.commitlint?.if ?? "";
    expect(condition).toContain("github.base_ref == 'main'");
    expect(condition).toContain("github.head_ref == 'develop'");
    expect(condition).toMatch(/!\s*\(/);
  });

  test("the Test job uploads coverage only on failure", () => {
    const steps = ci?.workflow.jobs.test?.steps ?? [];
    const upload = steps.find((step) => step.uses?.startsWith("actions/upload-artifact@") === true);
    expect(upload?.if).toBe("failure()");
    expect(upload?.with?.path).toBe("coverage/");
  });

  test("a Bun canary job runs the tests on the latest Bun and is not required", () => {
    const canary = ci?.workflow.jobs["bun-canary"];
    const setup = canary?.steps?.find((step) => step.uses?.startsWith("oven-sh/setup-bun@"));
    expect(setup?.with?.["bun-version"]).toBe("latest");
    expect(canary?.steps?.map((step) => step.run)).toContain("bun run test");
    expect(neededJobs(ci?.workflow.jobs["ci-passed"])).not.toContain("bun-canary");
    expect(JSON.stringify(readRequiredContexts())).not.toContain(canary?.name ?? "bun-canary");
  });
});

describe("codeql.yml and scorecard.yml", () => {
  const codeql = workflows.find(({ fileName }) => fileName === "codeql.yml");
  const scorecard = workflows.find(({ fileName }) => fileName === "scorecard.yml");

  test("CodeQL job is named, private-guarded and scans both languages", () => {
    const job = codeql?.workflow.jobs.analyze;
    expect(job?.name).toBe("CodeQL");
    expect(job?.if).toContain("!github.event.repository.private");
    expect(job?.strategy?.matrix?.language).toEqual(["javascript-typescript", "actions"]);
  });

  test("CodeQL runs build-mode none on PRs and on develop push", () => {
    expect(triggerNames(codeql?.workflow)).toContain("pull_request");
    expect(field(field(codeql?.workflow.on, "push"), "branches")).toContain("develop");
    const init = codeql?.workflow.jobs.analyze?.steps?.find((step) =>
      step.uses?.startsWith("github/codeql-action/init@"),
    );
    expect(init?.with?.["build-mode"]).toBe("none");
  });

  test("Scorecard runs weekly with empty top-level permissions and a guarded job", () => {
    const job = scorecard?.workflow.jobs.analysis;
    expect(job?.name).toBe("Scorecard");
    expect(scorecard?.workflow.permissions).toEqual({});
    expect(job?.if).toContain("!github.event.repository.private");
    expect(job?.permissions).toMatchObject({ "security-events": "write" });
    expect(triggerNames(scorecard?.workflow)).toContain("schedule");
  });

  test("Scorecard runs on main push and branch_protection_rule and keeps the SARIF", () => {
    expect(triggerNames(scorecard?.workflow)).toContain("branch_protection_rule");
    expect(field(field(scorecard?.workflow.on, "push"), "branches")).toEqual(["main"]);
    const upload = scorecard?.workflow.jobs.analysis?.steps?.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(upload?.with?.path).toBe("results.sarif");
  });
});

describe("lint-workflows.yml", () => {
  test("runs actionlint and zizmor on trunk push", () => {
    const lint = workflows.find(({ fileName }) => fileName === "lint-workflows.yml");
    const branches = field(field(lint?.workflow.on, "push"), "branches");
    expect(branches).toEqual(["main", "develop"]);
  });
});

describe("lint-docs.yml", () => {
  test("explains the lychee flags", () => {
    const raw = workflows.find(({ fileName }) => fileName === "lint-docs.yml")?.raw ?? "";
    expect(raw).toContain("# --offline");
    expect(raw).toContain("# --include-fragments");
  });
});

describe("release.yml", () => {
  const release = workflows.find(({ fileName }) => fileName === "release.yml");

  test("checks the tag against plugin.json before building", () => {
    const raw = release?.raw ?? "";
    expect(raw).toContain(".claude-plugin/plugin.json");
    expect(raw.indexOf("plugin.json")).toBeLessThan(raw.indexOf("build-binaries.ts"));
  });

  test("uploads the four binaries and SHA256SUMS", () => {
    const raw = release?.raw ?? "";
    for (const asset of [
      "emet-linux-x64",
      "emet-linux-arm64",
      "emet-darwin-x64",
      "emet-darwin-arm64",
      "SHA256SUMS",
    ]) {
      expect(raw).toContain(asset);
    }
  });

  describe("CHANGELOG gate", () => {
    const steps = release?.workflow.jobs.release?.steps ?? [];
    const gateIndex = steps.findIndex((step) => step.name === CHANGELOG_GATE_STEP);
    const gateScript = steps[gateIndex]?.run ?? "exit 0";

    test("runs before the binaries are built and the release is created", () => {
      const buildIndex = steps.findIndex((step) => step.run?.includes("build-binaries.ts"));
      const publish = release?.workflow.jobs.publish;
      const publishIndex = (publish?.steps ?? []).findIndex((step) =>
        step.run?.includes("gh release create"),
      );
      expect(gateIndex).toBeGreaterThan(-1);
      expect(gateIndex).toBeLessThan(buildIndex);
      expect(publishIndex).toBeGreaterThan(-1);
      expect([publish?.needs ?? []].flat()).toContain("release");
    });

    test("fails when the CHANGELOG has no section for the tag", () => {
      const result = runChangelogGate(gateScript, "v9.9.9");
      expect(result.exitCode).not.toBe(0);
      expect(result.output).toContain("9.9.9");
    });

    test("fails when the section for the tag is empty", () => {
      expect(runChangelogGate(gateScript, "v1.1.0").exitCode).not.toBe(0);
      expect(runChangelogGate(gateScript, "v1.0.0").exitCode).not.toBe(0);
    });

    test("writes the section as the release notes when it has content", () => {
      const result = runChangelogGate(gateScript, "v1.2.0");
      expect(result.exitCode).toBe(0);
      expect(result.releaseNotes.trim()).toBe("### Added\n\n- A real entry.");
    });
  });
});

/**
 * Reads the `scripts` map of the root `package.json`.
 */
function readRootScripts(): Record<string, string | undefined> {
  const manifest: unknown = JSON.parse(readFileSync(join(REPOSITORY_ROOT, "package.json"), "utf8"));
  if (typeof manifest !== "object" || manifest === null || !("scripts" in manifest)) {
    throw new Error("package.json has no scripts");
  }
  return Object.fromEntries(
    Object.entries(manifest.scripts ?? {}).map(([name, command]) => [name, String(command)]),
  );
}

/**
 * Reads every `required_status_checks` entry of the committed rulesets.
 */
function readRequiredContexts(): unknown[] {
  const rulesetDirectory = join(REPOSITORY_ROOT, ".github", "rulesets");
  return readdirSync(rulesetDirectory)
    .filter((fileName) => fileName.endsWith(".json"))
    .flatMap((fileName) => {
      const ruleset: unknown = JSON.parse(readFileSync(join(rulesetDirectory, fileName), "utf8"));
      const rules = field(ruleset, "rules");
      return Array.isArray(rules) ? rules.map((rule: unknown) => rule) : [];
    })
    .filter((rule: unknown) => field(rule, "type") === "required_status_checks")
    .map((rule: unknown) => field(field(rule, "parameters"), "required_status_checks"));
}

/**
 * Runs the release workflow's CHANGELOG gate script for `tag` against the
 * fixture changelog, the way the runner does (`bash -e`), in a scratch directory.
 */
function runChangelogGate(
  script: string,
  tag: string,
): { exitCode: number | null; output: string; releaseNotes: string } {
  const directory = mkdtempSync(join(tmpdir(), "emet-changelog-gate-"));
  try {
    writeFileSync(join(directory, "CHANGELOG.md"), CHANGELOG_FIXTURE);
    const result = Bun.spawnSync(["bash", "-e", "-c", script], {
      cwd: directory,
      env: { PATH: process.env.PATH ?? "", GITHUB_REF_NAME: tag },
    });
    const notesPath = join(directory, "release-notes.md");
    return {
      exitCode: result.exitCode,
      output: `${result.stdout.toString()}${result.stderr.toString()}`,
      releaseNotes: existsSync(notesPath) ? readFileSync(notesPath, "utf8") : "",
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

describe("runner routing and workflow rules", () => {
  const jobs = workflows.flatMap(({ fileName, workflow }) =>
    Object.entries(workflow.jobs).map(([name, job]) => ({ key: `${fileName}:${name}`, job })),
  );
  const routedKeys = ROUTED_JOBS.map(({ key }) => key);

  test("every workflow passes workflowViolations", () => {
    const violations = workflows.flatMap(({ fileName, workflow }) =>
      workflowViolations(fileName, workflow),
    );
    expect(violations).toEqual([]);
  });

  test("every routed and literal job exists in a workflow", () => {
    const keys = new Set(jobs.map(({ key }) => key));
    const stale = [...routedKeys, ...LITERAL_JOBS.map(({ key }) => key)].filter(
      (key) => !keys.has(key),
    );
    expect(stale).toEqual([]);
  });

  test("no workflow reads BLACKSMITH_RUNNER outside the routed jobs or names a self-hosted runner", () => {
    const readers = jobs
      .filter(({ job }) => String(job["runs-on"]).includes("BLACKSMITH_RUNNER"))
      .map(({ key }) => key);
    expect(readers.toSorted()).toEqual(routedKeys.toSorted());
    for (const { raw } of workflows) {
      expect(raw).not.toMatch(/vps-|self-hosted|CI_RUNNER/);
    }
  });
});

const DEPLOY_SCRIPT = join(import.meta.dir, "..", ".github", "scripts", "deploy-coolify.sh");
const DEPLOY_PATHS = [
  "apps/site/**",
  "docs/**",
  "CHANGELOG.md",
  "emet/schema/**",
  ".github/scripts/deploy-coolify.sh",
  ".github/workflows/deploy-site.yml",
];

/**
 * Reads one key of a mapping, or `undefined` when the value is not a mapping.
 */
function field(value: unknown, key: string): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  return Object.entries(value).find(([name]) => name === key)?.[1];
}

describe("deploy-site.yml", () => {
  const deploy = workflows.find(({ fileName }) => fileName === "deploy-site.yml");
  const jobs = Object.values(deploy?.workflow.jobs ?? {});
  const steps = jobs.flatMap((job) => job.steps ?? []);

  test("exists", () => {
    expect(deploy).toBeDefined();
    expect(jobs.length).toBeGreaterThan(0);
  });

  test("runs on push to main, path-filtered, and on workflow_dispatch", () => {
    const push = field(deploy?.workflow.on, "push");
    expect(triggerNames(deploy?.workflow).toSorted()).toEqual(["push", "workflow_dispatch"]);
    expect(field(push, "branches")).toEqual(["main"]);
    expect(field(push, "paths")).toEqual(DEPLOY_PATHS);
  });

  test("has contents: read permissions at the top and on every job", () => {
    expect(deploy?.workflow.permissions).toEqual({ contents: "read" });
    for (const job of jobs) {
      expect(job.permissions).toEqual({ contents: "read" });
    }
  });

  test("never cancels a deploy in progress", () => {
    expect(deploy?.workflow.concurrency?.["cancel-in-progress"]).toBe(false);
  });

  test("smoke-tests the image before deploying it", () => {
    const runs = steps.map((step) => step.run ?? "");
    const smoke = runs.findIndex((run) => run.includes("apps/site/docker/smoke.sh"));
    const ship = runs.findIndex((run) => run.includes(".github/scripts/deploy-coolify.sh"));
    expect(smoke).toBeGreaterThanOrEqual(0);
    expect(ship).toBeGreaterThan(smoke);
  });

  test("hands the token and app UUID only to the deploy step, through env", () => {
    const withSecret = steps.filter((step) => JSON.stringify(step).includes("secrets."));
    expect(withSecret).toHaveLength(1);
    expect(withSecret[0]?.run).toContain(".github/scripts/deploy-coolify.sh");
    expect(withSecret[0]?.env).toEqual({
      COOLIFY_API_TOKEN: "${{ secrets.COOLIFY_API_TOKEN }}",
      COOLIFY_APP_UUID: "${{ vars.SITE_COOLIFY_APP_UUID }}",
    });
  });
});

const SITE_QUALITY_JOBS = ["image", "smoke", "audit", "e2e", "lighthouse", "summary"];

describe("site-quality.yml", () => {
  const siteQuality = workflows.find(({ fileName }) => fileName === "site-quality.yml");
  const jobs = siteQuality?.workflow.jobs ?? {};

  /**
   * Joins the `run:` text of every step of one job.
   */
  function jobRuns(name: string): string {
    return (jobs[name]?.steps ?? []).map((step) => step.run ?? "").join("\n");
  }

  test("runs on pull requests that touch apps/site, and on workflow_dispatch", () => {
    const pullRequest = field(siteQuality?.workflow.on, "pull_request");
    expect(triggerNames(siteQuality?.workflow).toSorted()).toEqual([
      "pull_request",
      "workflow_dispatch",
    ]);
    expect(field(pullRequest, "paths")).toContain("apps/site/**");
  });

  test("has the image, smoke, audit, e2e, lighthouse and summary jobs, all routed", () => {
    expect(Object.keys(jobs).toSorted()).toEqual(SITE_QUALITY_JOBS.toSorted());
    const routed = new Set(ROUTED_JOBS.map(({ key }) => key));
    const unrouted = SITE_QUALITY_JOBS.map((name) => `site-quality.yml:${name}`).filter(
      (key) => !routed.has(key),
    );
    expect(unrouted).toEqual([]);
  });

  test("builds the image first and gates every check on it", () => {
    expect(jobRuns("image")).toContain("docker build -f apps/site/Dockerfile");
    for (const name of ["smoke", "audit", "e2e", "lighthouse"]) {
      expect(neededJobs(jobs[name])).toEqual(["image"]);
    }
  });

  test("runs the nginx smoke, the dist audit, Playwright + axe and the Lighthouse budget", () => {
    expect(jobRuns("smoke")).toContain("bash apps/site/docker/smoke.sh");
    expect(jobRuns("audit")).toContain("bun --filter @emet/site test:dist");
    expect(jobRuns("e2e")).toContain("bun --filter @emet/site test:e2e");
    expect(jobRuns("lighthouse")).toContain("bash apps/site/scripts/lighthouse-budget.sh");
  });

  test("prints a flaky-on-retry summary even when the spec fails", () => {
    const step = jobs.e2e?.steps?.find((candidate) => candidate.run?.includes('"flaky"'));
    expect(step?.if).toBe("always()");
    expect(step?.run).toContain("GITHUB_STEP_SUMMARY");
  });

  test("uploads reports only on failure", () => {
    const reportUploads = Object.entries(jobs)
      .filter(([name]) => name !== "image")
      .flatMap(([, job]) => job.steps ?? [])
      .filter((step) => step.uses?.startsWith("actions/upload-artifact@") === true);
    expect(reportUploads.length).toBeGreaterThan(0);
    for (const step of reportUploads) {
      expect(step.if).toBe("failure()");
    }
  });

  test("summary needs every other job, always runs and has no checkout", () => {
    const others = SITE_QUALITY_JOBS.filter((name) => name !== "summary").toSorted();
    expect(neededJobs(jobs.summary)).toEqual(others);
    expect(jobs.summary?.if).toBe("always()");
    expect(JSON.stringify(jobs.summary)).not.toContain("actions/checkout");
  });

  test("has no visual regression", () => {
    const spec = readFileSync(
      join(REPOSITORY_ROOT, "apps", "site", "e2e", "accessibility.spec.ts"),
      "utf8",
    );
    expect(spec).not.toMatch(/toHaveScreenshot|toMatchSnapshot/);
    expect(siteQuality?.raw).not.toMatch(/update-snapshots|screenshot/i);
  });
});

describe("deploy-coolify.sh", () => {
  const script = readFileSync(DEPLOY_SCRIPT, "utf8");
  const fakeToken = "fake-token-never-printed-7f3a";

  /**
   * Runs the deploy script with a fake token and the given app UUID; it must exit before any request.
   */
  function runScript(appUuid: string): { exitCode: number | null; output: string } {
    const result = Bun.spawnSync(["bash", DEPLOY_SCRIPT], {
      env: {
        PATH: process.env.PATH ?? "",
        COOLIFY_API_TOKEN: fakeToken,
        COOLIFY_APP_UUID: appUuid,
      },
    });
    return {
      exitCode: result.exitCode,
      output: `${result.stdout.toString()}${result.stderr.toString()}`,
    };
  }

  test("runs in strict mode and never enables xtrace", () => {
    expect(script).toContain("set -euo pipefail");
    expect(script).not.toMatch(/set -[a-z]*x|set -o xtrace|bash -x/);
  });

  test("reads the token only to write curl's auth header, never into argv or output", () => {
    const tokenLines = script
      .split("\n")
      .filter(
        (line) => line.includes("${COOLIFY_API_TOKEN") || line.includes("$COOLIFY_API_TOKEN"),
      );
    const unexpected = tokenLines.filter(
      (line) =>
        !/^\s*if \[\[ -z "\$\{COOLIFY_API_TOKEN:-\}"/.test(line) &&
        !line.includes("printf 'Authorization: Bearer %s\\n' \"${COOLIFY_API_TOKEN}\""),
    );
    expect(unexpected).toEqual([]);
    expect(script).not.toMatch(/echo[^\n]*COOLIFY_API_TOKEN\}/);
  });

  test("fails without printing the token when the app UUID is missing", () => {
    const { exitCode, output } = runScript("");
    expect(exitCode).toBe(1);
    expect(output).toContain("::error::");
    expect(output).not.toContain(fakeToken);
  });

  test("rejects an app UUID that is not a plain identifier", () => {
    const { exitCode, output } = runScript("abc/../../teams");
    expect(exitCode).toBe(1);
    expect(output).toContain("::error::");
    expect(output).not.toContain(fakeToken);
  });
});
