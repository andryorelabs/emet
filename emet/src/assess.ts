/**
 * Deterministic diff risk classifier behind review routing.
 *
 * Usage:
 *   emet assess --base <ref> --head <ref> [--risk-line <text>] [--quick]
 *
 * `--quick` adds `quickRejected` (true when the tier is `high`) to the JSON and exits 1 when it
 * is true. Without `--quick` the output and exit codes are unchanged.
 *
 * `--risk-line` takes the worker report's `Risk:` line. `Risk: none` changes
 * nothing; any other text (a `Risk: item N (reason)`, or anything unparseable)
 * raises the tier one step (passive -> medium, medium -> high). It can never
 * lower a tier.
 *
 * Reasons are grouped by label with a count and up to three sample paths. Prints `{tier, reasons, reviewer:{model,effort}|null, browserVerify:{run,reason},
 * dualReview:{run,reason}}` as JSON. `dualReview.run` is true only at tier `high` on the `claude`
 * host with `review.dual` set to `auto` (the default is `off`), `codex` on PATH, the Codex
 * home's `auth.json` present and the `reviewerHigh` Codex model resolving. Tier
 * is `passive` (reviewer null: no review) for docs-only or generated-only diffs (`linguist-generated`
 * paths; a lockfile change stays `high`), `high` when a changed path matches a
 * high-risk token (built-in or `review.highRiskPaths`) or an added line
 * matches a dangerous-sink pattern, and `medium` otherwise.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { matchesAnyGlob } from "./afterspec";
import { resolveCodexModel } from "./codex-models";
import {
  ForgeConfigError,
  loadForgeConfigWithDefaults,
  resolveRepoRoot,
  resolveAgentHostName,
  type ForgeConfig,
  type ModelChoice,
} from "./config";
import { resolveBinaryOnPath } from "./dependencies";
import { readEnv } from "./env";
import { LOCKFILE_PATTERN, findGeneratedPaths } from "./reviewpackage";

type AssessTier = "passive" | "medium" | "high";

/** Whether a reviewer should drive the app in a browser, and why or why not. */
export interface BrowserVerify {
  readonly run: boolean;
  readonly reason: string;
}

/** Whether a second, Codex reviewer runs beside the Claude one, and why or why not. */
export interface DualReview {
  readonly run: boolean;
  readonly reason: string;
}

export interface AssessResult {
  readonly tier: AssessTier;
  readonly reasons: readonly string[];
  readonly reviewer: ModelChoice | null;
  readonly browserVerify: BrowserVerify;
  readonly dualReview: DualReview;
}

/** Facts about the host that `classifyDiff` cannot derive from the diff or config. */
export interface AssessEnvironment {
  readonly agentBrowserOnPath: boolean;
  readonly codexOnPath: boolean;
  /** Whether the Codex home holds `auth.json` (Codex is signed in). */
  readonly codexAuthPresent: boolean;
  /** The Codex models caches `reviewerHigh` is resolved against, first readable wins. */
  readonly codexModelsCachePaths: readonly string[];
}

interface AssessContext {
  readonly input: DiffInput;
  readonly environment: AssessEnvironment;
}

const DEFAULT_ENVIRONMENT: AssessEnvironment = {
  agentBrowserOnPath: false,
  codexOnPath: false,
  codexAuthPresent: false,
  codexModelsCachePaths: [],
};

/** The user's Codex home: `$CODEX_HOME`, else `~/.codex`. Only ever read. */
function defaultCodexHome(): string {
  const codexHome = readEnv("CODEX_HOME");
  return codexHome !== undefined && codexHome.length > 0 ? codexHome : join(homedir(), ".codex");
}

/**
 * Probes the host for the facts `classifyDiff` needs: the `agent-browser`
 * and `codex` binaries on PATH, `auth.json` in `codexHome` and its models
 * cache. Nothing is written.
 */
export async function detectAssessEnvironment(
  codexHome: string = defaultCodexHome(),
): Promise<AssessEnvironment> {
  return {
    agentBrowserOnPath: await resolveBinaryOnPath("agent-browser"),
    codexOnPath: await resolveBinaryOnPath("codex"),
    codexAuthPresent: existsSync(join(codexHome, "auth.json")),
    codexModelsCachePaths: [join(codexHome, "models_cache.json")],
  };
}

export interface DiffInput {
  readonly paths: readonly string[];
  readonly addedLines: readonly { readonly path: string; readonly line: string }[];
  /** Changed paths marked `linguist-generated`; they never raise the tier, except lockfiles. */
  readonly generatedPaths?: readonly string[];
}

const USAGE = "usage: emet assess --base <ref> --head <ref> [--risk-line <text>] [--quick]";

const DOC_EXTENSIONS = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const DOC_DIRECTORIES = /(^|\/)(docs?|documentation)\//i;
const DOC_FILES = /(^|\/)(LICENSE|CHANGELOG|CONTRIBUTING|AUTHORS)(\.[a-z]+)?$/i;

const HIGH_RISK_PATH_RULES: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: "auth",
    pattern: /(^|[^a-z])(auth|oauth|authn|authz|authenticat\w*|authoriz\w*)([^a-z]|$)/i,
  },
  { label: "security", pattern: /(^|[^a-z])security([^a-z]|$)/i },
  { label: "payments", pattern: /(^|[^a-z])payments?([^a-z]|$)/i },
  { label: "webhook", pattern: /(^|[^a-z])webhooks?([^a-z]|$)/i },
  {
    label: "CI workflow",
    pattern: /(^|\/)\.github\/workflows\/|(^|\/)\.gitlab-ci\.ya?ml$|(^|\/)\.circleci\//,
  },
  { label: "installer", pattern: /(^|[^a-z])install(er)?([^a-z]|$)/i },
  { label: "lockfile", pattern: LOCKFILE_PATTERN },
  { label: "migration", pattern: /(^|[^a-z])migrations?([^a-z]|$)/i },
];

const DANGEROUS_SINKS: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "eval()", pattern: /\beval\s*\(/ },
  { label: "new Function()", pattern: /\bnew\s+Function\s*\(/ },
  { label: "child_process exec", pattern: /\b(exec|execSync|spawnSync)\s*\(|child_process/ },
  { label: "innerHTML", pattern: /\binnerHTML\b|dangerouslySetInnerHTML/ },
  { label: "rm -rf", pattern: /\brm\s+-[a-z]*r[a-z]*f|\brm\s+-[a-z]*f[a-z]*r/ },
  { label: "pipe to shell", pattern: /\b(curl|wget)\b[^\n|]*\|\s*(sudo\s+)?(ba|z)?sh\b/ },
  { label: "unsafe raw SQL", pattern: /\$queryRawUnsafe|\bexecuteRawUnsafe\b/ },
];

function isDocPath(filePath: string): boolean {
  return (
    DOC_EXTENSIONS.test(filePath) || DOC_DIRECTORIES.test(filePath) || DOC_FILES.test(filePath)
  );
}

function evaluateBrowserVerify(
  input: DiffInput,
  config: ForgeConfig,
  reviewer: ModelChoice | null,
  environment: AssessEnvironment,
): BrowserVerify {
  const browser = config.verify?.browser;
  if (reviewer === null) {
    return { run: false, reason: "the tier has no reviewer, so no browser verification runs" };
  }
  if (browser === undefined) {
    return { run: false, reason: "verify.browser is not configured" };
  }
  if (!environment.agentBrowserOnPath) {
    return { run: false, reason: "the agent-browser binary is not on PATH" };
  }
  if (
    browser.paths !== undefined &&
    !input.paths.some((changed) => matchesAnyGlob(browser.paths ?? [], changed))
  ) {
    return {
      run: false,
      reason: "no changed path matches the verify.browser.paths globs",
    };
  }
  return {
    run: true,
    reason: "reviewer present, verify.browser configured and agent-browser found",
  };
}

function evaluateDualReview(
  tier: AssessTier,
  config: ForgeConfig,
  environment: AssessEnvironment,
): DualReview {
  if (config.review.dual === "off") return { run: false, reason: "review.dual is off" };
  if (resolveAgentHostName(config) !== "claude")
    return { run: false, reason: "agentHost is not claude" };
  if (tier !== "high") return { run: false, reason: `the tier is ${tier}, not high` };
  if (!environment.codexOnPath) return { run: false, reason: "the codex binary is not on PATH" };
  if (!environment.codexAuthPresent)
    return { run: false, reason: "Codex is not signed in (no auth.json in the Codex home)" };
  const resolved = resolveCodexModel("reviewerHigh", config, environment.codexModelsCachePaths);
  if (resolved.model === undefined)
    return {
      run: false,
      reason: `the reviewerHigh Codex model does not resolve (${resolved.substituted?.reason ?? "unusable"})`,
    };
  return {
    run: true,
    reason: "high tier, claude host, review.dual auto, codex signed in and reviewerHigh resolves",
  };
}

const SAMPLE_PATHS = 3;

/** Groups `label -> paths` into one reason per label: a count and up to three sample paths. */
function groupReasons(groups: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  return [...groups].map(([label, paths]) => {
    const samples = [...paths].slice(0, SAMPLE_PATHS).join(", ");
    const more = paths.size > SAMPLE_PATHS ? ", ..." : "";
    return `${label}: ${paths.size} ${paths.size === 1 ? "path" : "paths"} (${samples}${more})`;
  });
}

function addToGroup(groups: Map<string, Set<string>>, label: string, filePath: string): void {
  const existing = groups.get(label);
  if (existing) existing.add(filePath);
  else groups.set(label, new Set([filePath]));
}

export function classifyDiff(
  input: DiffInput,
  config: ForgeConfig,
  environment: AssessEnvironment = DEFAULT_ENVIRONMENT,
): AssessResult {
  const { models, review } = config;

  const generated = new Set(input.generatedPaths ?? []);
  const reviewable = input.paths.filter(
    (filePath) => !generated.has(filePath) || LOCKFILE_PATTERN.test(filePath),
  );
  if (reviewable.every(isDocPath)) {
    const reason =
      input.paths.length === 0
        ? "empty diff"
        : reviewable.length === 0
          ? "generated-only diff"
          : "docs-only diff";
    return {
      tier: "passive",
      reasons: [reason],
      reviewer: null,
      browserVerify: evaluateBrowserVerify(input, config, null, environment),
      dualReview: evaluateDualReview("passive", config, environment),
    };
  }

  const groups = new Map<string, Set<string>>();
  const extraTokens = review.highRiskPaths.map((token) => token.toLowerCase());
  for (const filePath of reviewable) {
    const rule = HIGH_RISK_PATH_RULES.find((candidate) => candidate.pattern.test(filePath));
    if (rule) {
      addToGroup(groups, `high-risk path (${rule.label})`, filePath);
      continue;
    }
    const lowered = filePath.toLowerCase();
    const extra = extraTokens.find((token) => lowered.includes(token));
    if (extra) addToGroup(groups, `high-risk path (review.highRiskPaths "${extra}")`, filePath);
  }

  for (const { path: filePath, line } of input.addedLines) {
    if (generated.has(filePath)) continue;
    const sink = DANGEROUS_SINKS.find((candidate) => candidate.pattern.test(line));
    if (sink) addToGroup(groups, `dangerous sink (${sink.label})`, filePath);
  }

  if (groups.size > 0) {
    return {
      tier: "high",
      reasons: groupReasons(groups),
      reviewer: models.reviewer.high,
      browserVerify: evaluateBrowserVerify(input, config, models.reviewer.high, environment),
      dualReview: evaluateDualReview("high", config, environment),
    };
  }
  return {
    tier: "medium",
    reasons: ["source change with no high-risk signals"],
    reviewer: models.reviewer.medium,
    browserVerify: evaluateBrowserVerify(input, config, models.reviewer.medium, environment),
    dualReview: evaluateDualReview("medium", config, environment),
  };
}

export type RiskLine =
  | { readonly kind: "none" }
  | { readonly kind: "item"; readonly reason: string };

export function parseRiskLine(text: string): RiskLine {
  const body = text.trim().replace(/^risk:\s*/i, "");
  if (/^none\.?$/i.test(body)) return { kind: "none" };
  return { kind: "item", reason: body || "empty risk line" };
}

export function applyRiskLine(
  result: AssessResult,
  riskLineText: string,
  config: ForgeConfig,
  context?: AssessContext,
): AssessResult {
  const risk = parseRiskLine(riskLineText);
  if (risk.kind === "none" || result.tier === "high") return result;
  const reasons = [...result.reasons, `risk line: ${risk.reason}`];
  const tier = result.tier === "passive" ? "medium" : "high";
  const reviewer = config.models.reviewer[tier];
  const browserVerify = context
    ? evaluateBrowserVerify(context.input, config, reviewer, context.environment)
    : result.browserVerify;
  const dualReview = evaluateDualReview(tier, config, context?.environment ?? DEFAULT_ENVIRONMENT);
  return { tier, reasons, reviewer, browserVerify, dualReview };
}

export function parseDiffInput(
  nameOnlyOutput: string,
  patch: string,
  generatedPaths: readonly string[] = [],
): DiffInput {
  const paths = nameOnlyOutput.split("\0").filter((entry) => entry.length > 0);
  const addedLines: { path: string; line: string }[] = [];
  let currentPath = "";
  for (const line of patch.split("\n")) {
    if (line.startsWith("+++ ")) {
      currentPath = line.startsWith("+++ b/") ? line.slice("+++ b/".length) : "";
    } else if (line.startsWith("+") && currentPath) {
      addedLines.push({ path: currentPath, line: line.slice(1) });
    }
  }
  return { paths, addedLines, ...(generatedPaths.length > 0 ? { generatedPaths } : {}) };
}

function readFlagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value === undefined || value.startsWith("--") ? undefined : value;
}

async function gitDiff(repoRoot: string, args: readonly string[]): Promise<string> {
  const output = await Bun.$`git -C ${repoRoot} diff --no-color --no-ext-diff ${args}`
    .nothrow()
    .quiet();
  if (output.exitCode !== 0) {
    throw new ForgeConfigError(`emet assess: git diff failed: ${output.stderr.toString().trim()}`);
  }
  return output.stdout.toString();
}

export async function run(argv: string[]): Promise<void> {
  try {
    const base = readFlagValue(argv, "--base");
    const head = readFlagValue(argv, "--head");
    if (!base || !head) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    const repoRoot = await resolveRepoRoot();
    if (!repoRoot) throw new ForgeConfigError("emet assess: not inside a git repository");

    const { config } = await loadForgeConfigWithDefaults(repoRoot);
    const nameOnly = await gitDiff(repoRoot, ["-z", "--name-only", base, head, "--"]);
    const patch = await gitDiff(repoRoot, ["-U0", base, head, "--"]);
    const changedPaths = nameOnly.split("\0").filter((entry) => entry.length > 0);
    const generatedPaths = await findGeneratedPaths(changedPaths, repoRoot);
    const input = parseDiffInput(nameOnly, patch, generatedPaths);
    const environment = await detectAssessEnvironment();
    const classified = classifyDiff(input, config, environment);
    const riskLine = readFlagValue(argv, "--risk-line");
    const result =
      riskLine === undefined
        ? classified
        : applyRiskLine(classified, riskLine, config, { input, environment });
    if (argv.includes("--quick")) {
      const quickRejected = result.tier === "high";
      console.log(JSON.stringify({ ...result, quickRejected }, null, 2));
      if (quickRejected) process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error: unknown) {
    if (error instanceof ForgeConfigError) {
      console.error(error.message);
      process.exitCode = 2;
      return;
    }
    console.error(error);
    process.exitCode = 3;
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
