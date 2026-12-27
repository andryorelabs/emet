/**
 * Deterministic diff risk classifier behind review routing.
 *
 * Usage:
 *   emet assess --base <ref> --head <ref> [--risk-line <text>] [--quick] [--run <id>]
 *
 * Policy comes from the Trusted base (trunk), never from the checkout under review.
 *
 * `--run` records `{tier, head, base, irreversible}` in the run's `assess.json`, with `head` and
 * `base` as full commit ids, for `emet gate` to read. Without it nothing is written.
 * `irreversible` lists the files a landing cannot undo by reverting: see `irreversibleChanges`.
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
 * matches a dangerous-sink pattern, and `medium` otherwise. A diff that can weaken the checks is
 * `high` even when it is docs-only or generated: a protected file (see `PROTECTED_PATH_RULES`), a
 * deleted test, an added skip or only marker, or more assertions removed than added.
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

import { matchesAnyGlob } from "./afterspec";
import { resolveCodexModel } from "./codex-models";
import {
  ForgeConfigError,
  resolveRepoRoot,
  resolveAgentHostName,
  type ForgeConfig,
  type ModelChoice,
} from "./config";
import { resolveBinaryOnPath } from "./dependencies";
import { readEnv } from "./env";
import { reportCaught } from "./errors";
import { isObject } from "./narrow";
import { present } from "./present";
import { LOCKFILE_PATTERN, findGeneratedPaths } from "./reviewpackage";
import { resolveRunDir, writeJsonAtomically } from "./runs";
import { loadTrustedRepoConfig } from "./specbranch";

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

/** What `--run` leaves in `.emet/runs/<run>/assess.json` for `emet gate`. */
interface AssessRecord {
  readonly tier: AssessTier;
  /** Full commit id of the assessed head, so the gate can tell that HEAD moved. */
  readonly head: string;
  readonly base: string;
  readonly irreversible: readonly string[];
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

interface DiffLine {
  readonly path: string;
  readonly line: string;
}

export interface DiffInput {
  /** Every changed path; a rename contributes both its old and its new path. */
  readonly paths: readonly string[];
  readonly addedLines: readonly DiffLine[];
  /** Removed lines, under the file's new path, or its old one when it was deleted. */
  readonly removedLines: readonly DiffLine[];
  /** Deleted files, plus tests renamed to a path that is not a test. A renamed test is not here. */
  readonly deletedPaths: readonly string[];
  /** `package.json` files whose scripts or embedded check settings changed. */
  readonly packageCheckPaths?: readonly string[];
  /** Changed paths marked `linguist-generated`; they never raise the tier, except lockfiles. */
  readonly generatedPaths?: readonly string[];
}

const USAGE =
  "usage: emet assess --base <ref> --head <ref> [--risk-line <text>] [--quick] [--run <id>]";

const DOC_EXTENSIONS = /\.(md|mdx|markdown|txt|rst|adoc)$/i;
const DOC_DIRECTORIES = /(^|\/)(docs?|documentation)\//i;
const DOC_FILES = /(^|\/)(LICENSE|CHANGELOG|CONTRIBUTING|AUTHORS)(\.[a-z]+)?$/i;

const MIGRATION_NAME = /(^|[^a-z])migrations?([^a-z]|$)/i;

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
  { label: "migration", pattern: MIGRATION_NAME },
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

/**
 * Files that decide what passes; a change to one is `high` even when it is docs or generated.
 * `docs/agents/codebase.md` is left out: it is a map every run may refresh, not a standard.
 */
const PROTECTED_PATH_RULES: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  { label: "emet config", pattern: /(^|\/)(emet|forge)\.config\.json$/ },
  { label: ".gitattributes", pattern: /(^|\/)\.gitattributes$/ },
  {
    label: "host settings or hooks",
    pattern:
      /(^|\/)\.claude\/(settings[^/]*\.json$|hooks\/)|(^|\/)\.codex\/|(^|\/)hooks\.json$|(^|\/)(\.husky|\.githooks)\/|(^|\/)(\.mcp\.json|\.?lefthook[^/]*\.ya?ml|\.pre-commit-config\.yaml|\.lintstagedrc[^/]*|lint-staged\.config\.\w+)$/,
  },
  {
    label: "agent standards",
    pattern:
      /(^|\/)(AGENTS|CLAUDE|GEMINI|CODING_STANDARDS|CONTRIBUTING)(\.\w+)?\.md$|(^|\/)(\.claude|\.agents)\/(agents|commands|rules|skills)\/|(^|\/)\.cursor\/rules\/|(^|\/)\.cursorrules$|(^|\/)copilot-instructions\.md$|(^|\/)docs\/agents\/(?!codebase\.md$)/,
  },
  {
    label: "lint, type or test config",
    pattern:
      /(^|\/)([jt]sconfig[^/]*\.json|(eslint|oxlint|oxfmt|prettier|stylelint|commitlint|knip|vite|vitest|jest|playwright|cypress|karma|ava)\.config\.\w+|vitest\.workspace\.\w+|\.(eslint|oxlint|oxfmt|prettier|stylelint|commitlint|mocha|nyc|c8)(rc|ignore)[^/]*|biome\.jsonc?|knip\.jsonc?|turbo\.json|bunfig\.toml|pyproject\.toml|setup\.cfg|tox\.ini|pytest\.ini|mypy\.ini|\.?ruff\.toml|\.flake8|\.coveragerc|\.?codecov\.ya?ml|\.golangci\.\w+|\.?clippy\.toml|\.rubocop\.yml|\.rspec|phpunit\.xml(\.dist)?|phpstan\.neon(\.dist)?)$/,
  },
];

/** `package.json` keys that decide what the checks run or accept. */
const PACKAGE_CHECK_KEYS = [
  "scripts",
  "eslintConfig",
  "prettier",
  "stylelint",
  "commitlint",
  "lint-staged",
  "husky",
  "simple-git-hooks",
  "jest",
  "vitest",
  "mocha",
  "ava",
  "nyc",
  "c8",
  "knip",
] as const;

/** A directory only migrations live in, or a file name only a migration tool gives. */
const MIGRATION_LOCATION =
  /(^|[^a-z])migrations?\/|(^|\/)db\/migrate\/|(^|\/)alembic\/versions\/|(^|\/)drizzle\/\d+_[^/]*\.sql$|(^|\/)[VUR][\d._]*__[^/]+\.sql$/i;

const DATA_DESTROYING_SQL: readonly RegExp[] = [
  /\bDROP\s+(?:TABLE|DATABASE|SCHEMA|COLUMN|TABLESPACE|MATERIALIZED\s+VIEW)\b/i,
  /\bALTER\s+TABLE\s[^;]*?\bDROP\s+(?!(?:CONSTRAINT|INDEX|KEY|PRIMARY|FOREIGN|CHECK|DEFAULT|NOT|IDENTITY|EXPRESSION|PARTITION)\b)["`[\w]/i,
  /\bTRUNCATE\s+TABLE\b/i,
  /\bTRUNCATE\s+["`[]?[A-Za-z_]/,
  /\bDELETE\s+FROM\s+[\w."`[\]${}]+\s*(?:[;"'`)]|$)/,
];
/** Outside a `.sql` file, lower case `truncate` is a CSS class and `delete from` a button label. */
const DATA_DESTROYING_SQL_FILE: readonly RegExp[] = DATA_DESTROYING_SQL.map(
  (pattern) => new RegExp(pattern.source, "i"),
);
const COMMENT_LINE = /^\s*(?:--(?:\s|$)|\/\/|#|\*(?!\/))/;

const FIXTURE_DIRECTORIES = /(^|\/)(__fixtures__|[\w-]*fixtures?|testdata)\//i;
const CODE_EXTENSIONS =
  /\.([cm]?[jt]sx?|vue|svelte|py|go|rs|rb|java|kts?|scala|cs|php|swift|exs?|dart|sh|bats)$/;
const TEST_FILE_NAMES =
  /[._-](test|spec)s?(-d)?\.\w+$|(^|\/)test_[^/]+\.py$|(^|\/)conftest\.py$|[a-z\d]Tests?\.\w+$|\.bats$/;
const TEST_DIRECTORIES = /(^|\/)(__tests__|tests?|spec|e2e)\//;

const RUNNER = String.raw`(?<![\w.$])(?:test|it|describe|suite|specify|bench)`;
const MARKER_NAMES = "(?:skip|only|todo|fixme|failing|fails|skipIf|runIf|todoIf|if)";

/** Markers unambiguous enough to count in any code file. */
const SKIP_MARKER = new RegExp(
  String.raw`${RUNNER}(?:\.\w+)*(?:\.${MARKER_NAMES}\b|\[""\])|@pytest\.mark\.(?:skip|skipif|xfail)\b|\bpytest\.skip\s*\(|@unittest\.skip|#\[ignore\b|^\s*@(?:Disabled|Ignore)\b`,
);

/** Markers that mean something else outside a test: `rows.skip(10)`, `fit(curve)`. */
const TEST_FILE_SKIP_MARKER =
  /(?<![\w.$])(?:xit|xtest|xdescribe|xcontext|fit|fdescribe|fcontext)\s*\(|^\s*\.(?:skip|only|todo|fixme|skipIf|failing|fails)\b|\b(?:t|b|ctx|context|this)\.(?:skip|Skip|Skipf|SkipNow|todo)\s*\(|\b(?:skip|only|todo)\s*:\s*(?:true\b|["'`])/;

const ASSERTION =
  /\b(?:expect|expectTypeOf|assert\w*(?:\.\w+)*!?)\s*\(|^\s*assert\s|\brequire\.[A-Z]\w*\s*\(|\bt\.(?:Error|Errorf|Fatal|Fatalf)\s*\(|\.should\b/g;

/** Whether a runner collects the file as a test; documents and fixtures are not tests. */
function isTestPath(filePath: string): boolean {
  if (FIXTURE_DIRECTORIES.test(filePath) || !CODE_EXTENSIONS.test(filePath)) return false;
  return TEST_FILE_NAMES.test(filePath) || TEST_DIRECTORIES.test(filePath);
}

/**
 * Empties single-line string literals and drops comments. It sees one line at a
 * time, so text inside a multi-line template literal still reads as code, which
 * can only raise the tier.
 */
function maskStringsAndComments(line: string): string {
  if (/^\s*(\*|\/\/)/.test(line)) return "";
  return line.replaceAll(
    /(["'`])(?:\\.|(?!\1)[^\\])*\1|\/\/.*$|\/\*.*?(?:\*\/|$)/g,
    (_match, quote: string | undefined) => (quote === undefined ? "" : '""'),
  );
}

function hasSkipMarker({ path: filePath, line }: DiffLine): boolean {
  if (!CODE_EXTENSIONS.test(filePath) || FIXTURE_DIRECTORIES.test(filePath)) return false;
  const code = maskStringsAndComments(line);
  return SKIP_MARKER.test(code) || (isTestPath(filePath) && TEST_FILE_SKIP_MARKER.test(code));
}

function countAssertions(lines: readonly DiffLine[]): number {
  return lines.reduce(
    (total, { line }) => total + [...maskStringsAndComments(line).matchAll(ASSERTION)].length,
    0,
  );
}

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

function samplePaths(paths: ReadonlySet<string>): string {
  const samples = [...paths].slice(0, SAMPLE_PATHS).join(", ");
  return paths.size > SAMPLE_PATHS ? `${samples}, ...` : samples;
}

/** Groups `label -> paths` into one reason per label: a count and up to three sample paths. */
function groupReasons(groups: ReadonlyMap<string, ReadonlySet<string>>): string[] {
  return [...groups].map(([label, paths]) => {
    return `${label}: ${paths.size} ${paths.size === 1 ? "path" : "paths"} (${samplePaths(paths)})`;
  });
}

function addToGroup(groups: Map<string, Set<string>>, label: string, filePath: string): void {
  const existing = groups.get(label);
  if (existing) existing.add(filePath);
  else groups.set(label, new Set([filePath]));
}

/** One reason per way the diff can weaken the checks that judge it; empty when there is none. */
function findWeakenedChecks(input: DiffInput, generated: ReadonlySet<string>): string[] {
  const groups = new Map<string, Set<string>>();
  for (const filePath of input.paths) {
    const rule = PROTECTED_PATH_RULES.find((candidate) => candidate.pattern.test(filePath));
    if (rule) addToGroup(groups, `protected file (${rule.label})`, filePath);
  }
  for (const filePath of input.packageCheckPaths ?? []) {
    addToGroup(groups, "protected file (package scripts or check settings)", filePath);
  }
  for (const filePath of input.deletedPaths) {
    if (!generated.has(filePath) && isTestPath(filePath)) {
      addToGroup(groups, "deleted test", filePath);
    }
  }
  for (const added of input.addedLines) {
    if (!generated.has(added.path) && hasSkipMarker(added)) {
      addToGroup(groups, "added skip or only marker", added.path);
    }
  }
  const inTests = ({ path: filePath }: DiffLine): boolean =>
    !generated.has(filePath) && isTestPath(filePath);
  const removedLines = input.removedLines.filter(inTests);
  const removed = countAssertions(removedLines);
  const added = countAssertions(input.addedLines.filter(inTests));
  const reasons = groupReasons(groups);
  if (removed > added) {
    const files = new Set(
      removedLines.filter((line) => countAssertions([line]) > 0).map((line) => line.path),
    );
    reasons.push(`assertions: ${removed} removed, ${added} added (${samplePaths(files)})`);
  }
  return reasons;
}

/** Whether a file can reach a real database: documents and fixtures cannot. */
function canRun(filePath: string): boolean {
  return !DOC_EXTENSIONS.test(filePath) && !FIXTURE_DIRECTORIES.test(filePath);
}

function isMigrationPath(filePath: string): boolean {
  if (MIGRATION_LOCATION.test(filePath)) return true;
  return MIGRATION_NAME.test(filePath) && !isTestPath(filePath);
}

function destroysData(filePath: string, sql: string): boolean {
  const patterns = /\.sql$/i.test(filePath) ? DATA_DESTROYING_SQL_FILE : DATA_DESTROYING_SQL;
  return patterns.some((pattern) => pattern.test(sql));
}

/**
 * The changed files whose effect a revert cannot undo: migration paths and
 * files that gain data-destroying SQL. Documents, fixtures and tests do not
 * count, but a file in a migrations directory does whatever its name looks
 * like. Generated files count too, since a generated migration still runs.
 */
export function irreversibleChanges(input: DiffInput): readonly string[] {
  const statements = new Map<string, string[]>();
  for (const { path: filePath, line } of input.addedLines) {
    if (!canRun(filePath) || isTestPath(filePath) || COMMENT_LINE.test(line)) continue;
    const lines = statements.get(filePath);
    if (lines) lines.push(line);
    else statements.set(filePath, [line]);
  }
  const destructive = [...statements]
    .filter(([filePath, lines]) => destroysData(filePath, lines.join("\n")))
    .map(([filePath]) => filePath);
  const migrations = input.paths.filter(
    (filePath) => canRun(filePath) && isMigrationPath(filePath),
  );
  return [...new Set([...migrations, ...destructive])];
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
  const weakenedChecks = findWeakenedChecks(input, generated);
  if (weakenedChecks.length === 0 && reviewable.every(isDocPath)) {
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

  if (weakenedChecks.length > 0 || groups.size > 0) {
    return {
      tier: "high",
      reasons: [...weakenedChecks, ...groupReasons(groups)],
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

function parseNameStatus(output: string): { paths: string[]; deletedPaths: string[] } {
  const fields = output.split("\0").filter((entry) => entry.length > 0);
  const paths: string[] = [];
  const deletedPaths: string[] = [];
  let index = 0;
  while (index < fields.length) {
    const status = present(fields[index]);
    const filePath = present(fields[index + 1]);
    paths.push(filePath);
    index += 2;
    if (status.startsWith("D")) deletedPaths.push(filePath);
    if (status.startsWith("R") || status.startsWith("C")) {
      const target = present(fields[index]);
      paths.push(target);
      index += 1;
      if (status.startsWith("R") && isTestPath(filePath) && !isTestPath(target)) {
        deletedPaths.push(filePath);
      }
    }
  }
  return { paths, deletedPaths };
}

/** The path of a `--- a/x` or `+++ b/x` header, without the tab git adds after a path with spaces. */
function headerPath(line: string): string {
  const name = line.slice("+++ ".length).replace(/\t$/, "");
  return name === "/dev/null" ? "" : name.slice("b/".length);
}

/**
 * Splits a unified diff into its added and removed lines. Hunk headers say how
 * many lines follow, so content that looks like a file header cannot move the
 * lines after it to another path.
 */
function parsePatch(patch: string): { addedLines: DiffLine[]; removedLines: DiffLine[] } {
  const addedLines: DiffLine[] = [];
  const removedLines: DiffLine[] = [];
  let currentPath = "";
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("+")) {
        addedLines.push({ path: currentPath, line: line.slice(1) });
        newLeft -= 1;
      } else if (line.startsWith("-")) {
        removedLines.push({ path: currentPath, line: line.slice(1) });
        oldLeft -= 1;
      } else if (!line.startsWith("\\")) {
        oldLeft -= 1;
        newLeft -= 1;
      }
      continue;
    }
    const hunk = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/.exec(line);
    if (hunk) {
      oldLeft = Number(hunk[1] ?? 1);
      newLeft = Number(hunk[2] ?? 1);
    } else if (line.startsWith("--- ")) {
      currentPath = headerPath(line);
    } else if (line.startsWith("+++ ")) {
      currentPath = headerPath(line) || currentPath;
    }
  }
  return { addedLines, removedLines };
}

/** Builds the input from `git diff -z --name-status` and `git diff -U0`. */
export function parseDiffInput(
  nameStatusOutput: string,
  patch: string,
  generatedPaths: readonly string[] = [],
): DiffInput {
  return {
    ...parseNameStatus(nameStatusOutput),
    ...parsePatch(patch),
    ...(generatedPaths.length > 0 ? { generatedPaths } : {}),
  };
}

function readFlagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value === undefined || value.startsWith("--") ? undefined : value;
}

/** Runs `git diff` with every user setting that would change its output overridden. */
async function gitDiff(repoRoot: string, args: readonly string[]): Promise<string> {
  const output =
    await Bun.$`git -C ${repoRoot} -c core.quotePath=false diff --no-color --no-ext-diff --no-textconv --src-prefix=a/ --dst-prefix=b/ -M ${args}`
      .nothrow()
      .quiet();
  if (output.exitCode !== 0) {
    throw new ForgeConfigError(`emet assess: git diff failed: ${output.stderr.toString().trim()}`);
  }
  return output.stdout.toString();
}

/** The full id `ref` names now, so the diff and the record describe the same commits. */
async function resolveCommit(repoRoot: string, ref: string): Promise<string> {
  const output =
    await Bun.$`git -C ${repoRoot} rev-parse --verify --quiet --end-of-options ${`${ref}^{}`}`
      .nothrow()
      .quiet();
  if (output.exitCode !== 0) {
    throw new ForgeConfigError(`emet assess: git diff failed: cannot resolve "${ref}"`);
  }
  return output.stdout.toString().trim();
}

/** The check settings of a `package.json` at a commit; null when it is not a JSON object. */
async function readPackageChecks(
  repoRoot: string,
  commit: string,
  filePath: string,
): Promise<Record<string, unknown> | null> {
  const shown = await Bun.$`git -C ${repoRoot} show ${`${commit}:${filePath}`}`.nothrow().quiet();
  if (shown.exitCode !== 0) return {};
  try {
    const parsed: unknown = JSON.parse(shown.stdout.toString());
    if (!isObject(parsed)) return null;
    return Object.fromEntries(
      PACKAGE_CHECK_KEYS.filter((key) => parsed[key] !== undefined).map((key) => [
        key,
        parsed[key],
      ]),
    );
  } catch {
    return null;
  }
}

/** The changed `package.json` files whose check settings differ, or cannot be read, across the range. */
async function findPackageCheckPaths(
  repoRoot: string,
  base: string,
  head: string,
  paths: readonly string[],
): Promise<string[]> {
  const manifests = paths.filter((filePath) => basename(filePath) === "package.json");
  const changed = await Promise.all(
    manifests.map(async (filePath) => {
      const before = await readPackageChecks(repoRoot, base, filePath);
      const after = await readPackageChecks(repoRoot, head, filePath);
      return before === null || after === null || !Bun.deepEquals(before, after);
    }),
  );
  return manifests.filter((_filePath, index) => changed[index]);
}

async function readDiffInput(repoRoot: string, base: string, head: string): Promise<DiffInput> {
  const nameStatus = await gitDiff(repoRoot, ["-z", "--name-status", base, head, "--"]);
  const patch = await gitDiff(repoRoot, ["-U0", base, head, "--"]);
  const { paths } = parseNameStatus(nameStatus);
  return {
    ...parseDiffInput(nameStatus, patch, await findGeneratedPaths(paths, repoRoot)),
    packageCheckPaths: await findPackageCheckPaths(repoRoot, base, head, paths),
  };
}

/**
 * The irreversible files that landing `head` would bring to `base`. It compares
 * `base` with the tree the merge would give, so work already on `base`, even
 * squashed, and changes only `base` has do not count. When the two conflict it
 * reads everything `head` changed since they diverged.
 */
export async function findIrreversibleLanding(
  repoRoot: string,
  base: string,
  head: string,
): Promise<readonly string[]> {
  const merged = await Bun.$`git -C ${repoRoot} merge-tree --write-tree ${base} ${head}`
    .nothrow()
    .quiet();
  const range =
    merged.exitCode === 0 ? [base, merged.stdout.toString().trim()] : ["--merge-base", base, head];
  return irreversibleChanges(
    parseDiffInput(
      await gitDiff(repoRoot, ["-z", "--name-status", ...range, "--"]),
      await gitDiff(repoRoot, ["-U0", ...range, "--"]),
    ),
  );
}

export async function run(argv: string[]): Promise<void> {
  try {
    const base = readFlagValue(argv, "--base");
    const head = readFlagValue(argv, "--head");
    const runId = readFlagValue(argv, "--run");
    if (!base || !head || (argv.includes("--run") && !runId)) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    const repoRoot = await resolveRepoRoot();
    if (!repoRoot) throw new ForgeConfigError("emet assess: not inside a git repository");

    const runDirectory = runId === undefined ? undefined : await resolveRunDir(repoRoot, runId);
    const { config, note } = await loadTrustedRepoConfig(repoRoot);
    if (note !== undefined) console.error(note);
    const baseCommit = await resolveCommit(repoRoot, base);
    const headCommit = await resolveCommit(repoRoot, head);
    const input = await readDiffInput(repoRoot, baseCommit, headCommit);
    const environment = await detectAssessEnvironment();
    const classified = classifyDiff(input, config, environment);
    const riskLine = readFlagValue(argv, "--risk-line");
    const result =
      riskLine === undefined
        ? classified
        : applyRiskLine(classified, riskLine, config, { input, environment });
    if (runDirectory !== undefined) {
      const record: AssessRecord = {
        tier: result.tier,
        head: headCommit,
        base: baseCommit,
        irreversible: await findIrreversibleLanding(repoRoot, baseCommit, headCommit),
      };
      writeJsonAtomically(join(runDirectory, "assess.json"), record);
    }
    if (argv.includes("--quick")) {
      const quickRejected = result.tier === "high";
      console.log(JSON.stringify({ ...result, quickRejected }, null, 2));
      if (quickRejected) process.exitCode = 1;
      return;
    }
    console.log(JSON.stringify(result, null, 2));
  } catch (error: unknown) {
    process.exitCode = reportCaught(error, 3);
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
