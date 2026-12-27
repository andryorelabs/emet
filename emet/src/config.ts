import { EmetError } from "./errors";
import { exitCodes } from "./exit-codes";
import { BINARY, CONFIG_FILE, LEGACY_CONFIG_FILE, resolveConfigPath } from "./names";
import { errorMessage, isOneOf } from "./narrow";

/**
 * `emet.config.json` — the per-repo config that makes `/emet`'s repo-side
 * machinery (this CLI) work in any git repo instead of only in the one it
 * was extracted from. Strict JSON, not JSONC or YAML frontmatter:
 * see the README for why (in
 * short — a networked-tracker adapter's docs live in prose the model
 * rewrites mid-run, and this repo has already been bitten once by Prettier
 * reflowing a block inside a markdown file and silently corrupting it).
 *
 * This module only types and validates the subset of the config this CLI's
 * scripts (`preflight`, `claims`, `slots`, `cleanup`, `usage`, `handoff`,
 * `doctor`) actually read at runtime — `repo`, `ticket`, `concurrency`,
 * `tracker.kind`, `preflight`, `handoff`, `usage`. The rest of the full schema
 * (the remainder of `tracker`, `commands`, `worktree.bootstrap`, `commit`,
 * `schema.ownedPaths`, `design`) is consumed by the `/emet` *command* itself
 * — read directly by the model as instructions to follow, never by this code
 * — so it is type-checked by the JSON Schema at
 * `../schema/emet.config.schema.json` (for editor completion) but not
 * re-validated here. An unrecognized top-level key is never an error: this
 * file only complains about the keys it actually uses.
 */

/**
 * Which issue tracker `/emet` talks to in a given repo. Lives here rather
 * than in `init.ts` (which is where it was first needed) because
 * `dependencies.ts` keys its tracker-specific checks off it and `init.ts`
 * already imports from this module — the other direction would be a cycle.
 */
export type TrackerKind = "linear" | "github" | "local";

const DEFAULT_AGENT_HOST: AgentHostName = "claude";

export const DEFAULT_CODEX_CONFIG: CodexConfig = {
  models: {
    worker: {
      model: "gpt-5.6-terra",
      effort: "medium",
      fallback: ["gpt-5.6-luna", "gpt-6-luna"],
    },
    workerOverride: {
      model: "gpt-5.6-terra",
      effort: "xhigh",
      fallback: ["gpt-5.6-luna", "gpt-6-luna"],
    },
    reviewer: {
      medium: {
        model: "gpt-5.6-terra",
        effort: "high",
        fallback: ["gpt-5.6-luna", "gpt-6-luna"],
      },
      high: {
        model: "gpt-5.6-terra",
        effort: "high",
        fallback: ["gpt-5.6-luna", "gpt-6-luna"],
      },
    },
    triage: { model: "gpt-6-luna", effort: "medium", fallback: ["gpt-5.6-luna"] },
    session: {
      model: "gpt-5.6-terra",
      effort: "medium",
      planEffort: "high",
      fallback: ["gpt-5.6-luna", "gpt-6-luna"],
    },
  },
  minVersion: "0.167.0",
  sandbox: "danger-full-access",
};

/** The Agent host a config selects; `claude` when `agentHost` is absent. */
export function resolveAgentHostName(config: ForgeConfig): AgentHostName {
  return config.agentHost ?? DEFAULT_AGENT_HOST;
}

/** The effective `memory.enabled`; `auto` when the `memory` section is absent. */
export function resolveMemoryEnabled(config: ForgeConfig): MemoryEnabledMode {
  return config.memory?.enabled ?? "auto";
}

/** The Codex section of a config; the research defaults when `codex` is absent. */
export function resolveCodexConfig(config: ForgeConfig): CodexConfig {
  return config.codex ?? DEFAULT_CODEX_CONFIG;
}

/** Default diff context lines in the review package. */
const DEFAULT_REVIEW_CONTEXT_LINES = 3;

/** Default cap on the review package size, in bytes. */
const DEFAULT_REVIEW_MAX_PACKAGE_BYTES = 204_800;

const DEFAULT_RECHECK_CHOICE: ModelChoice = { model: "sonnet", effort: "medium" };

export const DEFAULT_FORGE_CONFIG: ForgeConfig = {
  version: 1,
  repo: { trunk: "main", remote: "origin" },
  ticket: { idPattern: "^[A-Z][A-Z0-9]*-\\d+$", branchPrefix: "ticket" },
  concurrency: {
    waveSize: 4,
    maxLiveWorkers: "auto",
    runIdleThresholdMs: 90 * 60_000,
  },
  tracker: { kind: null },
  preflight: { requiredFiles: [], requiredCommands: [] },
  handoff: {
    maxLines: 60,
    maxChars: 8000,
    autoChain: true,
    launcher: "auto",
    permissionMode: "bypassPermissions",
    afterSpec: "none",
  },
  interview: { research: true },
  landing: {
    mode: "pr",
    unit: "spec",
    specMergeMethod: "merge",
    pushSpecBranch: true,
    holdIrreversible: true,
  },
  gate: { onHold: "fix-and-continue" },
  language: { conversation: "en", artifacts: "en" },
  pr: { autoMerge: true, mergeMethod: "squash", maxCiFixAttempts: 2 },
  usage: { oversizedReadLines: 400, stalledMinutes: 10 },
  attention: { alert: true },
  models: {
    worker: { model: "sonnet", effort: "medium" },
    reviewer: {
      medium: { model: "opus", effort: "medium" },
      high: { model: "opus", effort: "medium" },
      recheck: DEFAULT_RECHECK_CHOICE,
    },
    triage: "haiku",
    escalation: { sonnet: "opus" },
  },
  review: {
    highRiskPaths: [],
    dual: "off",
    contextLines: DEFAULT_REVIEW_CONTEXT_LINES,
    maxPackageBytes: DEFAULT_REVIEW_MAX_PACKAGE_BYTES,
  },
  budgets: {
    workerAttempts: 2,
    reviewRounds: 2,
    stallNudgeCap: 6,
    askWaitMinutes: 30,
    fixRounds: 2,
  },
  sizing: { inlineMaxLines: 100 },
  map: { path: "docs/agents/codebase.md" },
  specs: { dir: "docs/specs", enabled: false },
};

type ModelEffort = "low" | "medium" | "high" | "xhigh" | "max";

const MODEL_EFFORTS: readonly ModelEffort[] = ["low", "medium", "high", "xhigh", "max"];

export interface ModelChoice {
  readonly model: string;
  readonly effort: ModelEffort;
}

export interface CodexModelChoice extends ModelChoice {
  /** Slugs tried in order when `model` is unavailable in the models cache. */
  readonly fallback: readonly string[];
}

interface CodexSessionChoice extends CodexModelChoice {
  /** Effort used while the session plans, before the first approval. */
  readonly planEffort: ModelEffort;
}

export type AgentHostName = "claude" | "codex";

/** Whether `emet assess` may ask for a second, Codex reviewer on a high wave. */
type ReviewDualMode = "auto" | "off";

const REVIEW_DUAL_MODES: readonly ReviewDualMode[] = ["auto", "off"];

type MemoryEnabledMode = "auto" | "off";

const MEMORY_ENABLED_MODES: readonly MemoryEnabledMode[] = ["auto", "off"];
const AGENT_HOSTS: readonly AgentHostName[] = ["claude", "codex"];

type CodexSandbox = "workspace-write" | "danger-full-access";

const CODEX_SANDBOXES: readonly CodexSandbox[] = ["workspace-write", "danger-full-access"];

export interface CodexConfig {
  readonly models: {
    readonly worker: CodexModelChoice;
    /** Worker used when a ticket's `Model:` line asks for the override tier. */
    readonly workerOverride: CodexModelChoice;
    readonly reviewer: { readonly medium: CodexModelChoice; readonly high: CodexModelChoice };
    readonly triage: CodexModelChoice;
    readonly session: CodexSessionChoice;
  };
  /** When set, replaces the effort of every role. */
  readonly effort?: ModelEffort;
  /** Oldest `codex` CLI version `emet doctor` accepts. */
  readonly minVersion: string;
  readonly sandbox: CodexSandbox;
}

export type HandoffLauncher = "auto" | "orca" | "bg";

const HANDOFF_LAUNCHERS: readonly HandoffLauncher[] = ["auto", "orca", "bg"];

type HandoffPermissionMode = "bypassPermissions" | "auto" | "acceptEdits";

const HANDOFF_PERMISSION_MODES: readonly HandoffPermissionMode[] = [
  "bypassPermissions",
  "auto",
  "acceptEdits",
];

type MergeMethod = "squash" | "merge" | "rebase";

const MERGE_METHODS: readonly MergeMethod[] = ["squash", "merge", "rebase"];

export type AfterSpecMode = "release" | "promote" | "none";

const AFTER_SPEC_MODES: readonly AfterSpecMode[] = ["release", "promote", "none"];

/** One `handoff.afterSpec` rule: the mode applies when every changed path matches `paths`; a rule without `paths` is the fallback. */
export interface AfterSpecRule {
  readonly paths?: readonly string[];
  readonly mode: AfterSpecMode;
}

/** `handoff.afterSpec`: a single mode, or an ordered rule list resolved against the changed paths. */
export type AfterSpecSetting = AfterSpecMode | readonly AfterSpecRule[];

interface DeployCheckConfig {
  readonly paths?: readonly string[];
  readonly command: string;
  readonly retries: number;
  readonly intervalSeconds: number;
  readonly timeoutSeconds: number;
}

/** `verify.browser`: how a reviewer starts the app and which changed paths warrant a browser check. */
interface VerifyBrowserConfig {
  readonly startCommand: string;
  readonly url: string;
  readonly paths?: readonly string[];
}

/** One `validate.coupledSurfaces` pair: edits under `source` must ship in the same wave as edits under `dependents`. */
export interface CoupledSurfacePair {
  readonly source: string;
  readonly dependents: string;
}

export type LandingMode = "pr" | "merge";

export const LANDING_UNITS = ["spec", "wave"] as const;

/** What one landing carries to trunk: the whole spec or a single wave. */
export type LandingUnit = (typeof LANDING_UNITS)[number];

/** What `emet gate` does with open blocking findings. */
type GateOnHold = "fix-and-continue" | "stop";

const LANDING_MODES: readonly LandingMode[] = ["pr", "merge"];
const GATE_ON_HOLD_POLICIES: readonly GateOnHold[] = ["fix-and-continue", "stop"];

export interface ForgeConfig {
  readonly version: 1;
  readonly repo: {
    /** The branch every worker's changes ultimately merge toward, and every
     * `cleanup`/`preflight` git comparison is made against (e.g. `main`,
     * `master`). */
    readonly trunk: string;
    /** The git remote `trunk` lives on — almost always `origin`. */
    readonly remote: string;
  };
  readonly ticket: {
    /** Anchored regex *source* (no leading `^`/trailing `$` requirement
     * enforced, but every built-in default and `emet init` template
     * includes them) a ticket id must match — e.g. `^AO-\\d+$`,
     * `^#?\\d+$` for a `local`/`github`-numbered tracker. */
    readonly idPattern: string;
    /** Lowercase prefix used to build a worker's local branch name and the
     * glob `cleanup` sweeps for leftover worker branches — branches are
     * `<branchPrefix>-<number>-<slug>`, glob `<branchPrefix>-*`. */
    readonly branchPrefix: string;
  };
  readonly concurrency: {
    /** Max `Agent` calls dispatched together in one wave. */
    readonly waveSize: number;
    /** Global, host-wide cap shared by every concurrently running
     * coordinator on this machine, across every repo — the slot pool lives
     * under `~/.local/state/emet/slots` (see `slots.ts`), not under any one
     * repo's `--git-common-dir`. `"auto"` (the default) derives the cap from
     * this host's own cpu/RAM (`resources.ts`'s `computeAutoMaxLiveWorkers`)
     * instead of a fixed number nobody measured. `FORGE_MAX_LIVE_WORKERS` env
     * var overrides either form when set. */
    readonly maxLiveWorkers: number | "auto";
    /** How long a run with no live anchor still classifies `'idle'` (rather
     * than `'dead'`) based on transcript freshness alone —
     * `FORGE_RUN_IDLE_THRESHOLD_MS` env var overrides this when set. */
    readonly runIdleThresholdMs: number;
  };
  readonly tracker: {
    /** Which issue tracker this repo's `/emet` runs against. `null` when the
     * config predates this field: tracker-specific dependency checks (`gh`,
     * the Linear MCP server) are then skipped rather than guessed, since
     * defaulting to any one kind would silently hide the check a repo of
     * another kind actually needs. The rest of the `tracker` section stays
     * prose for the `/emet` command; only `kind` is read here. */
    readonly kind: TrackerKind | null;
  };
  readonly preflight: {
    /** Files `emet preflight` requires to exist at the repo root before a
     * wave dispatches, each with a `why` shown in the failure message.
     * Generalizes what used to be a hardcoded `.env.keys` check — empty
     * means no such check runs at all. */
    readonly requiredFiles: readonly {
      readonly path: string;
      readonly why: string;
    }[];
    /** Binaries that must resolve on `PATH` before a wave dispatches — the
     * repo's own list (`rg`, `sg`, a linter), separate from the dependency
     * checks that `tracker.kind` drives. Empty means no such check runs. */
    readonly requiredCommands: readonly string[];
  };
  readonly handoff: {
    readonly maxLines: number;
    readonly maxChars: number;
    /** When true, a wave that closes cleanly with a non-empty frontier
     * launches the next wave itself via `claude --bg` instead of printing
     * the `/emet:run --dispatch` command for a human to paste. */
    readonly autoChain: boolean;
    /** Where a chained wave becomes visible: `auto` opens an Orca tab when
     * the session runs inside Orca, `orca` always tries, `bg` never does. */
    readonly launcher: HandoffLauncher;
    /** Permission mode the chained wave's `claude --bg` session runs in. */
    readonly permissionMode: HandoffPermissionMode;
    /** What happens after a spec's last wave lands: `release` opens a release
     * pull request for a person, `promote` merges trunk into the release
     * branch, `none` does nothing. */
    readonly afterSpec: AfterSpecSetting;
  };
  readonly interview: {
    /** When true, Phase 1 looks the answer up before asking a technical
     * question that offers options. */
    readonly research: boolean;
  };
  readonly deploy?: {
    /** Command run after a promote until it exits 0; absent means no check. */
    readonly check?: DeployCheckConfig;
  };
  readonly verify?: {
    /** Optional browser verification of UI changes; absent means off. */
    readonly browser?: VerifyBrowserConfig;
  };
  readonly validate?: {
    /** Surface pairs that `emet validate` requires to land in the same wave. */
    readonly coupledSurfaces: readonly CoupledSurfacePair[];
  };
  readonly landing: {
    /** How a finished wave reaches trunk: `pr` opens a pull request, `merge`
     * merges the integration branch into local trunk. Independent of the
     * tracker. */
    readonly mode: LandingMode;
    /** What one landing carries to trunk: `spec` lands the whole spec branch
     * once, `wave` lands each wave. */
    readonly unit: LandingUnit;
    /** How the spec PR merges into trunk: `merge` keeps one merge commit per
     * wave; `squash` or `rebase` suit a trunk that disallows merge commits. */
    readonly specMergeMethod: MergeMethod;
    /** Whether the spec branch is pushed to the remote. */
    readonly pushSpecBranch: boolean;
    /** Whether a change with a migration path or data-destroying SQL leaves
     * the landing for a person. */
    readonly holdIrreversible: boolean;
  };
  readonly gate: {
    /** What `emet gate` does with open blocking findings: `fix-and-continue`
     * holds for a fix round while `budgets.fixRounds` has rounds left; `stop`
     * stops as soon as review rounds are exhausted. */
    readonly onHold: GateOnHold;
  };
  readonly language: {
    /** Language of the text addressed to the person (replies, questions, reports). */
    readonly conversation: string;
    /** Language of written artifacts: code, comments, docs, commit messages, PR text. */
    readonly artifacts: string;
  };
  readonly pr: {
    /** When true, Phase 8 waits for the wave PR's checks and merges it. */
    readonly autoMerge: boolean;
    readonly mergeMethod: MergeMethod;
    /** How many times the coordinator may try to fix a failing check before
     * leaving the PR open for a human. */
    readonly maxCiFixAttempts: number;
  };
  readonly usage: {
    /** A `Read` with no `offset`/`limit` against a file over this many lines
     * counts as "oversized" in `emet usage`'s report. */
    readonly oversizedReadLines: number;
    /** Default `--minutes` threshold for `emet usage --stalled`. */
    readonly stalledMinutes: number;
  };
  readonly attention?: {
    /** Raise one alert when a session enters `needs-decision`. */
    readonly alert: boolean;
  };
  readonly models: {
    readonly worker: ModelChoice;
    /** Reviewer model per risk tier `emet assess` can return. */
    readonly reviewer: {
      readonly medium: ModelChoice;
      readonly high: ModelChoice;
      /** Model that re-checks findings after a fix round. */
      readonly recheck?: ModelChoice;
    };
    /** Cheap model used for triage and passive-tier review. */
    readonly triage: string;
    /** Next model tier per model name, used when a ticket hits its fix cap. */
    readonly escalation: Readonly<Record<string, string>>;
  };
  /** The product a run executes in. */
  readonly agentHost?: AgentHostName;
  /** Absent means {@link DEFAULT_CODEX_CONFIG}; read it through {@link resolveCodexConfig}. */
  readonly codex?: CodexConfig;
  readonly review: {
    /** Extra path tokens (case-insensitive substrings) that force the `high`
     * tier in `emet assess`, on top of the built-in set. */
    readonly highRiskPaths: readonly string[];
    /** `auto` lets `emet assess` ask for a second Codex reviewer on a high wave; `off` (the default) never does. */
    readonly dual: ReviewDualMode;
    /** Lines of diff context in the review package (`-U<n>`). */
    readonly contextLines?: number;
    /** Largest review package, in bytes, before `emet review-package` fails as oversized. */
    readonly maxPackageBytes?: number;
  };
  /** Absent means `auto`; read it through {@link resolveMemoryEnabled}. */
  readonly memory?: {
    /** `off` stops `emet memory` from ever spawning `engram`. */
    readonly enabled: MemoryEnabledMode;
  };
  readonly budgets: {
    /** Worker attempts per ticket before it is deferred. */
    readonly workerAttempts: number;
    /** Review/fix rounds per ticket. */
    readonly reviewRounds: number;
    /** Stall nudges per worker; never refills. */
    readonly stallNudgeCap: number;
    /** Minutes a worker waits on an unanswered `emet ask` before it gives up. */
    readonly askWaitMinutes: number;
    /** Fix rounds (each ends with a recheck) per wave before the gate stops. */
    readonly fixRounds: number;
  };
  readonly sizing: {
    /** Largest ticket body (lines) kept inline in a worker prompt. */
    readonly inlineMaxLines: number;
  };
  readonly map: {
    /** Repo-relative path of the generated codebase map. */
    readonly path: string;
  };
  readonly specs: {
    /** Repo-relative directory of living specs. */
    readonly dir: string;
    /** Opt-in switch for the living-specs workflow. */
    readonly enabled: boolean;
  };
}

/**
 * The worker model for a ticket: its own `Model:` line wins over
 * `models.worker.model`. A `model/effort` value (e.g. `opus/high`) also
 * overrides the effort; a bare model keeps the configured one, and an
 * unrecognized effort part is ignored rather than passed through.
 */
export function resolveWorkerModel(config: ForgeConfig, ticketModel?: string): ModelChoice {
  const override = ticketModel?.trim();
  if (!override) return config.models.worker;
  const [modelPart = "", effortPart = ""] = override.split("/", 2).map((part) => part.trim());
  if (!modelPart) return config.models.worker;
  const effort = isOneOf(MODEL_EFFORTS, effortPart) ? effortPart : config.models.worker.effort;
  return { model: modelPart, effort };
}

/**
 * Thrown for a `emet.config.json` that is absent (when the caller requires
 * one) or malformed — never for an ordinary "no findings" result. Every
 * subcommand's `run()` catches this specifically to exit `2` (config/usage
 * error, the tool never actually ran) instead of `3` (internal error) or `1`
 * (findings to act on) — see `bin/emet.ts`'s exit-code table.
 */
export class EmetConfigError extends EmetError {
  constructor(message: string) {
    super("config-invalid", message, "fix or create emet.config.json", exitCodes.usage);
  }
}

/** @alias Kept for callers that still use the old name. */
export const ForgeConfigError = EmetConfigError;
export type ForgeConfigError = EmetConfigError;

type ConfigLoadResult =
  | { readonly status: "absent" }
  | { readonly status: "malformed"; readonly reason: string }
  | { readonly status: "ok"; readonly config: ForgeConfig };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function mergeModelChoice(
  raw: unknown,
  fallback: ModelChoice,
  field: string,
): { ok: true; value: ModelChoice } | { ok: false; reason: string } {
  if (raw === undefined) return { ok: true, value: fallback };
  if (!isRecord(raw)) return { ok: false, reason: `"${field}" must be an object` };
  const model = raw.model ?? fallback.model;
  const effort = raw.effort ?? fallback.effort;
  if (!isNonEmptyString(model)) {
    return { ok: false, reason: `"${field}.model" must be a non-empty string` };
  }
  if (!isOneOf(MODEL_EFFORTS, effort)) {
    return { ok: false, reason: `"${field}.effort" must be one of ${MODEL_EFFORTS.join("|")}` };
  }
  return { ok: true, value: { model, effort } };
}

function mergeCodexChoice(
  raw: unknown,
  fallback: CodexModelChoice,
  field: string,
): { ok: true; value: CodexModelChoice } | { ok: false; reason: string } {
  const base = mergeModelChoice(raw, fallback, field);
  if (!base.ok) return base;
  if (!isRecord(raw)) return { ok: true, value: fallback };
  const fallbackRaw = raw.fallback ?? fallback.fallback;
  if (!Array.isArray(fallbackRaw) || !fallbackRaw.every(isNonEmptyString)) {
    return { ok: false, reason: `"${field}.fallback" must be an array of non-empty strings` };
  }
  return { ok: true, value: { ...base.value, fallback: fallbackRaw } };
}

function mergeCodexSession(
  raw: unknown,
  fallback: CodexSessionChoice,
  field: string,
): { ok: true; value: CodexSessionChoice } | { ok: false; reason: string } {
  const base = mergeCodexChoice(raw, fallback, field);
  if (!base.ok) return base;
  if (!isRecord(raw)) return { ok: true, value: fallback };
  const planEffort = raw.planEffort ?? fallback.planEffort;
  if (!isOneOf(MODEL_EFFORTS, planEffort)) {
    return {
      ok: false,
      reason: `"${field}.planEffort" must be one of ${MODEL_EFFORTS.join("|")}`,
    };
  }
  return { ok: true, value: { ...base.value, planEffort } };
}

function mergeCodexSection(
  raw: unknown,
): { ok: true; value: CodexConfig } | { ok: false; reason: string } {
  if (raw !== undefined && !isRecord(raw)) {
    return { ok: false, reason: '"codex" must be an object' };
  }
  const section = raw ?? {};
  const defaults = DEFAULT_CODEX_CONFIG;
  const modelsRaw = section.models;
  if (modelsRaw !== undefined && !isRecord(modelsRaw)) {
    return { ok: false, reason: '"codex.models" must be an object' };
  }
  const models = modelsRaw ?? {};
  const reviewerRaw = models.reviewer;
  if (reviewerRaw !== undefined && !isRecord(reviewerRaw)) {
    return { ok: false, reason: '"codex.models.reviewer" must be an object' };
  }
  const reviewer = reviewerRaw ?? {};
  const worker = mergeCodexChoice(models.worker, defaults.models.worker, "codex.models.worker");
  if (!worker.ok) return worker;
  const workerOverride = mergeCodexChoice(
    models.workerOverride,
    defaults.models.workerOverride,
    "codex.models.workerOverride",
  );
  if (!workerOverride.ok) return workerOverride;
  const reviewerMedium = mergeCodexChoice(
    reviewer.medium,
    defaults.models.reviewer.medium,
    "codex.models.reviewer.medium",
  );
  if (!reviewerMedium.ok) return reviewerMedium;
  const reviewerHigh = mergeCodexChoice(
    reviewer.high,
    defaults.models.reviewer.high,
    "codex.models.reviewer.high",
  );
  if (!reviewerHigh.ok) return reviewerHigh;
  const triage = mergeCodexChoice(models.triage, defaults.models.triage, "codex.models.triage");
  if (!triage.ok) return triage;
  const session = mergeCodexSession(
    models.session,
    defaults.models.session,
    "codex.models.session",
  );
  if (!session.ok) return session;
  const effort = section.effort;
  if (effort !== undefined && !isOneOf(MODEL_EFFORTS, effort)) {
    return { ok: false, reason: `"codex.effort" must be one of ${MODEL_EFFORTS.join("|")}` };
  }
  const minVersion = section.minVersion ?? defaults.minVersion;
  if (typeof minVersion !== "string" || !/^\d+\.\d+\.\d+$/.test(minVersion)) {
    return { ok: false, reason: '"codex.minVersion" must be a version like 0.167.0' };
  }
  const sandbox = section.sandbox ?? defaults.sandbox;
  if (!isOneOf(CODEX_SANDBOXES, sandbox)) {
    return {
      ok: false,
      reason: '"codex.sandbox" must be one of workspace-write|danger-full-access',
    };
  }
  return {
    ok: true,
    value: {
      models: {
        worker: worker.value,
        workerOverride: workerOverride.value,
        reviewer: { medium: reviewerMedium.value, high: reviewerHigh.value },
        triage: triage.value,
        session: session.value,
      },
      ...(effort === undefined ? {} : { effort }),
      minVersion,
      sandbox,
    },
  };
}

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0;
}

function isGlobList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

const AFTER_SPEC_RULES_REASON =
  '"handoff.afterSpec" must be one of release|promote|none, or a non-empty list of rules { paths?, mode } where only the last rule may omit paths';

function validateAfterSpecRule(
  value: unknown,
  isLast: boolean,
): { ok: true; rule: AfterSpecRule } | { ok: false } {
  if (!isRecord(value) || !isOneOf(AFTER_SPEC_MODES, value.mode)) return { ok: false };
  if (value.paths === undefined) {
    return isLast ? { ok: true, rule: { mode: value.mode } } : { ok: false };
  }
  if (!isGlobList(value.paths)) return { ok: false };
  return { ok: true, rule: { paths: value.paths, mode: value.mode } };
}

function validateAfterSpecSetting(
  value: unknown,
): { ok: true; setting: AfterSpecSetting } | { ok: false; reason: string } {
  if (isOneOf(AFTER_SPEC_MODES, value)) return { ok: true, setting: value };
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, reason: AFTER_SPEC_RULES_REASON };
  }
  const rules: AfterSpecRule[] = [];
  for (const [index, entry] of value.entries()) {
    const result = validateAfterSpecRule(entry, index === value.length - 1);
    if (!result.ok) return { ok: false, reason: AFTER_SPEC_RULES_REASON };
    rules.push(result.rule);
  }
  return { ok: true, setting: rules };
}

function validateDeploySection(
  value: unknown,
): { ok: true; check: DeployCheckConfig | undefined } | { ok: false; reason: string } {
  const section = isRecord(value) ? value : {};
  if (section.check === undefined) return { ok: true, check: undefined };
  if (!isRecord(section.check)) {
    return { ok: false, reason: '"deploy.check" must be an object' };
  }
  const { command, retries, intervalSeconds, timeoutSeconds } = section.check;
  const checkPaths = section.check.paths;
  if (checkPaths !== undefined && !isGlobList(checkPaths)) {
    return {
      ok: false,
      reason: '"deploy.check.paths" must be a non-empty list of non-empty globs',
    };
  }
  if (!isNonEmptyString(command)) {
    return { ok: false, reason: '"deploy.check.command" must be a non-empty string' };
  }
  if (!isPositiveInteger(retries)) {
    return { ok: false, reason: '"deploy.check.retries" must be a positive integer' };
  }
  if (!isPositiveInteger(intervalSeconds)) {
    return { ok: false, reason: '"deploy.check.intervalSeconds" must be a positive integer' };
  }
  if (!isPositiveInteger(timeoutSeconds)) {
    return { ok: false, reason: '"deploy.check.timeoutSeconds" must be a positive integer' };
  }
  const check: DeployCheckConfig = {
    command,
    retries,
    intervalSeconds,
    timeoutSeconds,
    ...(checkPaths === undefined ? {} : { paths: checkPaths }),
  };
  return { ok: true, check };
}

const VERIFY_BROWSER_KEYS: ReadonlySet<string> = new Set(["startCommand", "url", "paths"]);

function validateVerifySection(
  value: unknown,
): { ok: true; browser: VerifyBrowserConfig | undefined } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, browser: undefined };
  if (!isRecord(value)) return { ok: false, reason: '"verify" must be an object' };
  const raw = value.browser;
  if (raw === undefined) return { ok: true, browser: undefined };
  if (!isRecord(raw)) return { ok: false, reason: '"verify.browser" must be an object' };
  const unknownKey = Object.keys(raw).find((key) => !VERIFY_BROWSER_KEYS.has(key));
  if (unknownKey !== undefined) {
    return { ok: false, reason: `"verify.browser.${unknownKey}" is not a known key` };
  }
  const { startCommand, url, paths } = raw;
  if (!isNonEmptyString(startCommand)) {
    return { ok: false, reason: '"verify.browser.startCommand" must be a non-empty string' };
  }
  if (!isNonEmptyString(url)) {
    return { ok: false, reason: '"verify.browser.url" must be a non-empty string' };
  }
  if (paths !== undefined && !isGlobList(paths)) {
    return {
      ok: false,
      reason: '"verify.browser.paths" must be a non-empty list of non-empty globs',
    };
  }
  return {
    ok: true,
    browser: { startCommand, url, ...(paths === undefined ? {} : { paths }) },
  };
}

const COUPLED_SURFACE_KEYS: ReadonlySet<string> = new Set(["source", "dependents"]);

function validateValidateSection(
  value: unknown,
): { ok: true; coupledSurfaces: CoupledSurfacePair[] | undefined } | { ok: false; reason: string } {
  if (value === undefined) return { ok: true, coupledSurfaces: undefined };
  if (!isRecord(value)) return { ok: false, reason: '"validate" must be an object' };
  const unknownSectionKey = Object.keys(value).find((key) => key !== "coupledSurfaces");
  if (unknownSectionKey !== undefined) {
    return { ok: false, reason: `"validate.${unknownSectionKey}" is not a known key` };
  }
  const raw = value.coupledSurfaces;
  if (raw === undefined) return { ok: true, coupledSurfaces: undefined };
  if (!Array.isArray(raw) || raw.length === 0) {
    return { ok: false, reason: '"validate.coupledSurfaces" must be a non-empty list' };
  }
  const pairs: CoupledSurfacePair[] = [];
  for (const [index, entry] of raw.entries()) {
    const label = `validate.coupledSurfaces[${index}]`;
    if (!isRecord(entry)) return { ok: false, reason: `"${label}" must be an object` };
    const unknownKey = Object.keys(entry).find((key) => !COUPLED_SURFACE_KEYS.has(key));
    if (unknownKey !== undefined) {
      return { ok: false, reason: `"${label}.${unknownKey}" is not a known key` };
    }
    const { source, dependents } = entry;
    if (!isNonEmptyString(source)) {
      return { ok: false, reason: `"${label}.source" must be a non-empty string` };
    }
    if (!isNonEmptyString(dependents)) {
      return { ok: false, reason: `"${label}.dependents" must be a non-empty string` };
    }
    pairs.push({ source, dependents });
  }
  return { ok: true, coupledSurfaces: pairs };
}

/**
 * Validates only the fields this CLI reads, merging anything absent from
 * `DEFAULT_FORGE_CONFIG` — a repo's `emet.config.json` need not repeat every
 * default (though `emet init` always writes the file fully materialized so
 * a human reading it never has to guess an implicit value). Returns a
 * `reason` string, never throws, so `loadForgeConfig` can turn it into an
 * exit-2 `ForgeConfigError` with full context in the caller-chosen tier.
 */
function validateAndMerge(
  raw: unknown,
): { ok: true; config: ForgeConfig } | { ok: false; reason: string } {
  if (!isRecord(raw)) {
    return { ok: false, reason: "top-level value must be a JSON object" };
  }
  if (raw.version !== undefined && raw.version !== 1) {
    return {
      ok: false,
      reason: `unsupported "version": ${JSON.stringify(raw.version)} (expected 1)`,
    };
  }

  const repo = isRecord(raw.repo) ? raw.repo : {};
  const trunk = repo.trunk ?? DEFAULT_FORGE_CONFIG.repo.trunk;
  const remote = repo.remote ?? DEFAULT_FORGE_CONFIG.repo.remote;
  if (!isNonEmptyString(trunk)) {
    return { ok: false, reason: '"repo.trunk" must be a non-empty string' };
  }
  if (!isNonEmptyString(remote)) {
    return { ok: false, reason: '"repo.remote" must be a non-empty string' };
  }

  const ticket = isRecord(raw.ticket) ? raw.ticket : {};
  const idPattern = ticket.idPattern ?? DEFAULT_FORGE_CONFIG.ticket.idPattern;
  const branchPrefix = ticket.branchPrefix ?? DEFAULT_FORGE_CONFIG.ticket.branchPrefix;
  if (!isNonEmptyString(idPattern)) {
    return { ok: false, reason: '"ticket.idPattern" must be a non-empty string' };
  }
  try {
    // oxlint-disable-next-line no-new -- constructing the RegExp only validates the pattern, the instance is discarded
    new RegExp(idPattern);
  } catch (error) {
    return {
      ok: false,
      reason: `"ticket.idPattern" is not a valid regular expression: ${errorMessage(error)}`,
    };
  }
  if (!isNonEmptyString(branchPrefix) || /[^a-z0-9-]/.test(branchPrefix)) {
    return {
      ok: false,
      reason:
        '"ticket.branchPrefix" must be a non-empty lowercase string of letters, digits, and hyphens',
    };
  }

  const concurrency = isRecord(raw.concurrency) ? raw.concurrency : {};
  const waveSize = concurrency.waveSize ?? DEFAULT_FORGE_CONFIG.concurrency.waveSize;
  const maxLiveWorkersRaw =
    concurrency.maxLiveWorkers ?? DEFAULT_FORGE_CONFIG.concurrency.maxLiveWorkers;
  const runIdleThresholdMs =
    concurrency.runIdleThresholdMs ?? DEFAULT_FORGE_CONFIG.concurrency.runIdleThresholdMs;
  if (!isPositiveInteger(waveSize)) {
    return { ok: false, reason: '"concurrency.waveSize" must be a positive integer' };
  }
  if (maxLiveWorkersRaw !== "auto" && !isPositiveInteger(maxLiveWorkersRaw)) {
    return {
      ok: false,
      reason: '"concurrency.maxLiveWorkers" must be a positive integer, or the string "auto"',
    };
  }
  /**
   * `maxLiveWorkersRaw` is validated but not narrowed by the guard above (a
   * compound `!== 'auto' && !isPositiveInteger(...)` check doesn't narrow a
   * value whose static type is `unknown`) — this ternary is the explicit,
   * TS-checkable equivalent instead of relying on control-flow narrowing.
   */
  const maxLiveWorkers: number | "auto" = maxLiveWorkersRaw === "auto" ? "auto" : maxLiveWorkersRaw;
  if (!isPositiveInteger(runIdleThresholdMs)) {
    return { ok: false, reason: '"concurrency.runIdleThresholdMs" must be a positive integer' };
  }

  const preflightSection = isRecord(raw.preflight) ? raw.preflight : {};
  const requiredFilesRaw = preflightSection.requiredFiles;
  const requiredFiles: { path: string; why: string }[] = [];
  if (requiredFilesRaw !== undefined) {
    if (!Array.isArray(requiredFilesRaw)) {
      return { ok: false, reason: '"preflight.requiredFiles" must be an array' };
    }
    for (const [index, entry] of requiredFilesRaw.entries()) {
      if (!isRecord(entry) || !isNonEmptyString(entry.path) || !isNonEmptyString(entry.why)) {
        return {
          ok: false,
          reason: `"preflight.requiredFiles[${index}]" must be {"path": string, "why": string}, both non-empty`,
        };
      }
      requiredFiles.push({ path: entry.path, why: entry.why });
    }
  }

  const requiredCommandsRaw = preflightSection.requiredCommands;
  const requiredCommands: string[] = [];
  if (requiredCommandsRaw !== undefined) {
    if (!Array.isArray(requiredCommandsRaw)) {
      return { ok: false, reason: '"preflight.requiredCommands" must be an array' };
    }
    for (const [index, entry] of requiredCommandsRaw.entries()) {
      if (!isNonEmptyString(entry)) {
        return {
          ok: false,
          reason: `"preflight.requiredCommands[${index}]" must be a non-empty string`,
        };
      }
      requiredCommands.push(entry);
    }
  }

  const trackerSection = raw.tracker;
  let trackerKind: TrackerKind | null = null;
  if (trackerSection !== undefined) {
    if (!isRecord(trackerSection)) {
      return { ok: false, reason: '"tracker" must be an object' };
    }
    const kind = trackerSection.kind;
    if (kind !== undefined) {
      if (kind !== "linear" && kind !== "github" && kind !== "local") {
        return { ok: false, reason: '"tracker.kind" must be one of linear|github|local' };
      }
      trackerKind = kind;
    }
  }

  const handoffSection = isRecord(raw.handoff) ? raw.handoff : {};
  const maxLines = handoffSection.maxLines ?? DEFAULT_FORGE_CONFIG.handoff.maxLines;
  const maxChars = handoffSection.maxChars ?? DEFAULT_FORGE_CONFIG.handoff.maxChars;
  if (!isPositiveInteger(maxLines)) {
    return { ok: false, reason: '"handoff.maxLines" must be a positive integer' };
  }
  if (!isPositiveInteger(maxChars)) {
    return { ok: false, reason: '"handoff.maxChars" must be a positive integer' };
  }
  const autoChain = handoffSection.autoChain ?? DEFAULT_FORGE_CONFIG.handoff.autoChain;
  if (typeof autoChain !== "boolean") {
    return { ok: false, reason: '"handoff.autoChain" must be a boolean' };
  }
  const launcher = handoffSection.launcher ?? DEFAULT_FORGE_CONFIG.handoff.launcher;
  if (!isOneOf(HANDOFF_LAUNCHERS, launcher)) {
    return { ok: false, reason: '"handoff.launcher" must be one of auto|orca|bg' };
  }
  const permissionMode =
    handoffSection.permissionMode ?? DEFAULT_FORGE_CONFIG.handoff.permissionMode;
  if (!isOneOf(HANDOFF_PERMISSION_MODES, permissionMode)) {
    return {
      ok: false,
      reason: '"handoff.permissionMode" must be one of bypassPermissions|auto|acceptEdits',
    };
  }
  const afterSpecResult = validateAfterSpecSetting(
    handoffSection.afterSpec ?? DEFAULT_FORGE_CONFIG.handoff.afterSpec,
  );
  if (!afterSpecResult.ok) return afterSpecResult;
  const afterSpec = afterSpecResult.setting;

  const interviewSection = isRecord(raw.interview) ? raw.interview : {};
  const interviewResearch = interviewSection.research ?? DEFAULT_FORGE_CONFIG.interview.research;
  if (typeof interviewResearch !== "boolean") {
    return { ok: false, reason: '"interview.research" must be a boolean' };
  }

  const deploy = validateDeploySection(raw.deploy);
  if (!deploy.ok) return deploy;

  const verify = validateVerifySection(raw.verify);
  if (!verify.ok) return verify;

  const validateSection = validateValidateSection(raw.validate);
  if (!validateSection.ok) return validateSection;

  const landingSection = isRecord(raw.landing) ? raw.landing : {};
  const landingMode = landingSection.mode ?? DEFAULT_FORGE_CONFIG.landing.mode;
  if (!isOneOf(LANDING_MODES, landingMode)) {
    return { ok: false, reason: '"landing.mode" must be one of pr|merge' };
  }
  const landingUnit = landingSection.unit ?? DEFAULT_FORGE_CONFIG.landing.unit;
  if (!isOneOf(LANDING_UNITS, landingUnit)) {
    return { ok: false, reason: '"landing.unit" must be one of spec|wave' };
  }
  const specMergeMethod =
    landingSection.specMergeMethod ?? DEFAULT_FORGE_CONFIG.landing.specMergeMethod;
  if (!isOneOf(MERGE_METHODS, specMergeMethod)) {
    return {
      ok: false,
      reason: '"landing.specMergeMethod" must be one of squash|merge|rebase',
    };
  }
  const pushSpecBranch =
    landingSection.pushSpecBranch ?? DEFAULT_FORGE_CONFIG.landing.pushSpecBranch;
  if (typeof pushSpecBranch !== "boolean") {
    return { ok: false, reason: '"landing.pushSpecBranch" must be a boolean' };
  }
  const holdIrreversible =
    landingSection.holdIrreversible ?? DEFAULT_FORGE_CONFIG.landing.holdIrreversible;
  if (typeof holdIrreversible !== "boolean") {
    return { ok: false, reason: '"landing.holdIrreversible" must be a boolean' };
  }

  const gateSection = isRecord(raw.gate) ? raw.gate : {};
  const gateOnHold = gateSection.onHold ?? DEFAULT_FORGE_CONFIG.gate.onHold;
  if (!isOneOf(GATE_ON_HOLD_POLICIES, gateOnHold)) {
    return { ok: false, reason: '"gate.onHold" must be one of fix-and-continue|stop' };
  }

  const languageSection = isRecord(raw.language) ? raw.language : {};
  const languageConversation =
    languageSection.conversation ?? DEFAULT_FORGE_CONFIG.language.conversation;
  if (!isNonEmptyString(languageConversation)) {
    return { ok: false, reason: '"language.conversation" must be a non-empty string' };
  }
  const languageArtifacts = languageSection.artifacts ?? DEFAULT_FORGE_CONFIG.language.artifacts;
  if (!isNonEmptyString(languageArtifacts)) {
    return { ok: false, reason: '"language.artifacts" must be a non-empty string' };
  }

  const prSection = isRecord(raw.pr) ? raw.pr : {};
  const autoMerge = prSection.autoMerge ?? DEFAULT_FORGE_CONFIG.pr.autoMerge;
  const mergeMethod = prSection.mergeMethod ?? DEFAULT_FORGE_CONFIG.pr.mergeMethod;
  const maxCiFixAttempts = prSection.maxCiFixAttempts ?? DEFAULT_FORGE_CONFIG.pr.maxCiFixAttempts;
  if (typeof autoMerge !== "boolean") {
    return { ok: false, reason: '"pr.autoMerge" must be a boolean' };
  }
  if (!isOneOf(MERGE_METHODS, mergeMethod)) {
    return { ok: false, reason: '"pr.mergeMethod" must be one of squash|merge|rebase' };
  }
  if (
    typeof maxCiFixAttempts !== "number" ||
    !Number.isInteger(maxCiFixAttempts) ||
    maxCiFixAttempts < 0
  ) {
    return { ok: false, reason: '"pr.maxCiFixAttempts" must be a non-negative integer' };
  }

  const usageSection = isRecord(raw.usage) ? raw.usage : {};
  const oversizedReadLines =
    usageSection.oversizedReadLines ?? DEFAULT_FORGE_CONFIG.usage.oversizedReadLines;
  const stalledMinutes = usageSection.stalledMinutes ?? DEFAULT_FORGE_CONFIG.usage.stalledMinutes;
  if (!isPositiveInteger(oversizedReadLines)) {
    return { ok: false, reason: '"usage.oversizedReadLines" must be a positive integer' };
  }
  if (!isPositiveInteger(stalledMinutes)) {
    return { ok: false, reason: '"usage.stalledMinutes" must be a positive integer' };
  }

  const attentionSection = isRecord(raw.attention) ? raw.attention : {};
  const attentionAlert = attentionSection.alert ?? true;
  if (typeof attentionAlert !== "boolean") {
    return { ok: false, reason: '"attention.alert" must be a boolean' };
  }

  const modelsSection = raw.models;
  if (modelsSection !== undefined && !isRecord(modelsSection)) {
    return { ok: false, reason: '"models" must be an object' };
  }
  const modelsRecord = modelsSection ?? {};
  const defaultModels = DEFAULT_FORGE_CONFIG.models;
  const worker = mergeModelChoice(modelsRecord.worker, defaultModels.worker, "models.worker");
  if (!worker.ok) return worker;
  const reviewerRaw = modelsRecord.reviewer;
  if (reviewerRaw !== undefined && !isRecord(reviewerRaw)) {
    return { ok: false, reason: '"models.reviewer" must be an object' };
  }
  const reviewerRecord = reviewerRaw ?? {};
  const reviewerMedium = mergeModelChoice(
    reviewerRecord.medium,
    defaultModels.reviewer.medium,
    "models.reviewer.medium",
  );
  if (!reviewerMedium.ok) return reviewerMedium;
  const reviewerHigh = mergeModelChoice(
    reviewerRecord.high,
    defaultModels.reviewer.high,
    "models.reviewer.high",
  );
  if (!reviewerHigh.ok) return reviewerHigh;
  const reviewerRecheck = mergeModelChoice(
    reviewerRecord.recheck,
    DEFAULT_RECHECK_CHOICE,
    "models.reviewer.recheck",
  );
  if (!reviewerRecheck.ok) return reviewerRecheck;
  const triage = modelsRecord.triage ?? defaultModels.triage;
  if (!isNonEmptyString(triage)) {
    return { ok: false, reason: '"models.triage" must be a non-empty string' };
  }

  const escalationRaw = modelsRecord.escalation;
  let escalation: Record<string, string> = { ...defaultModels.escalation };
  if (escalationRaw !== undefined) {
    if (!isRecord(escalationRaw)) {
      return { ok: false, reason: '"models.escalation" must be an object' };
    }
    escalation = {};
    for (const [tier, next] of Object.entries(escalationRaw)) {
      if (!isNonEmptyString(next)) {
        return { ok: false, reason: `"models.escalation.${tier}" must be a non-empty string` };
      }
      escalation[tier] = next;
    }
  }

  const agentHost = raw.agentHost ?? DEFAULT_AGENT_HOST;
  if (!isOneOf(AGENT_HOSTS, agentHost)) {
    return { ok: false, reason: '"agentHost" must be one of claude|codex' };
  }
  const codex = mergeCodexSection(raw.codex);
  if (!codex.ok) return codex;

  const reviewSection = isRecord(raw.review) ? raw.review : {};
  const highRiskPathsRaw = reviewSection.highRiskPaths;
  const highRiskPaths: string[] = [];
  if (highRiskPathsRaw !== undefined) {
    if (!Array.isArray(highRiskPathsRaw)) {
      return { ok: false, reason: '"review.highRiskPaths" must be an array' };
    }
    for (const [index, entry] of highRiskPathsRaw.entries()) {
      if (!isNonEmptyString(entry)) {
        return { ok: false, reason: `"review.highRiskPaths[${index}]" must be a non-empty string` };
      }
      highRiskPaths.push(entry);
    }
  }

  const contextLines = reviewSection.contextLines ?? DEFAULT_REVIEW_CONTEXT_LINES;
  if (!isNonNegativeInteger(contextLines)) {
    return { ok: false, reason: '"review.contextLines" must be a non-negative integer' };
  }
  const maxPackageBytes = reviewSection.maxPackageBytes ?? DEFAULT_REVIEW_MAX_PACKAGE_BYTES;
  if (!isPositiveInteger(maxPackageBytes)) {
    return { ok: false, reason: '"review.maxPackageBytes" must be a positive integer' };
  }
  const dual = reviewSection.dual ?? DEFAULT_FORGE_CONFIG.review.dual;
  if (!isOneOf(REVIEW_DUAL_MODES, dual)) {
    return { ok: false, reason: '"review.dual" must be one of auto|off' };
  }

  const memorySection = isRecord(raw.memory) ? raw.memory : {};
  const memoryEnabled = memorySection.enabled ?? "auto";
  if (!isOneOf(MEMORY_ENABLED_MODES, memoryEnabled)) {
    return { ok: false, reason: '"memory.enabled" must be one of auto|off' };
  }

  const budgetsSection = raw.budgets;
  if (budgetsSection !== undefined && !isRecord(budgetsSection)) {
    return { ok: false, reason: '"budgets" must be an object' };
  }
  const budgetsRecord = budgetsSection ?? {};
  const budgetKeys = [
    "workerAttempts",
    "reviewRounds",
    "stallNudgeCap",
    "askWaitMinutes",
    "fixRounds",
  ] as const;
  const budgets = { ...DEFAULT_FORGE_CONFIG.budgets };
  for (const key of budgetKeys) {
    const value = budgetsRecord[key];
    if (value === undefined) continue;
    if (!isPositiveInteger(value)) {
      return { ok: false, reason: `"budgets.${key}" must be a positive integer` };
    }
    budgets[key] = value;
  }

  const sizingRecord = isRecord(raw.sizing) ? raw.sizing : {};
  const inlineMaxLines = sizingRecord.inlineMaxLines ?? DEFAULT_FORGE_CONFIG.sizing.inlineMaxLines;
  if (!isPositiveInteger(inlineMaxLines)) {
    return { ok: false, reason: '"sizing.inlineMaxLines" must be a positive integer' };
  }

  const mapRecord = isRecord(raw.map) ? raw.map : {};
  const mapPath = mapRecord.path ?? DEFAULT_FORGE_CONFIG.map.path;
  if (!isNonEmptyString(mapPath)) {
    return { ok: false, reason: '"map.path" must be a non-empty string' };
  }

  const specsRecord = isRecord(raw.specs) ? raw.specs : {};
  const specsDir = specsRecord.dir ?? DEFAULT_FORGE_CONFIG.specs.dir;
  if (!isNonEmptyString(specsDir)) {
    return { ok: false, reason: '"specs.dir" must be a non-empty string' };
  }
  const specsEnabled = specsRecord.enabled ?? DEFAULT_FORGE_CONFIG.specs.enabled;
  if (typeof specsEnabled !== "boolean") {
    return { ok: false, reason: '"specs.enabled" must be a boolean' };
  }

  return {
    ok: true,
    config: {
      version: 1,
      repo: { trunk, remote },
      ticket: { idPattern, branchPrefix },
      concurrency: { waveSize, maxLiveWorkers, runIdleThresholdMs },
      tracker: { kind: trackerKind },
      preflight: { requiredFiles, requiredCommands },
      handoff: {
        maxLines,
        maxChars,
        autoChain,
        launcher,
        permissionMode,
        afterSpec,
      },
      interview: { research: interviewResearch },
      ...(deploy.check === undefined ? {} : { deploy: { check: deploy.check } }),
      ...(verify.browser === undefined ? {} : { verify: { browser: verify.browser } }),
      ...(validateSection.coupledSurfaces === undefined
        ? {}
        : { validate: { coupledSurfaces: validateSection.coupledSurfaces } }),
      landing: {
        mode: landingMode,
        unit: landingUnit,
        specMergeMethod,
        pushSpecBranch,
        holdIrreversible,
      },
      gate: { onHold: gateOnHold },
      language: { conversation: languageConversation, artifacts: languageArtifacts },
      pr: { autoMerge, mergeMethod, maxCiFixAttempts },
      usage: { oversizedReadLines, stalledMinutes },
      attention: { alert: attentionAlert },
      models: {
        worker: worker.value,
        reviewer: {
          medium: reviewerMedium.value,
          high: reviewerHigh.value,
          recheck: reviewerRecheck.value,
        },
        triage,
        escalation,
      },
      ...(raw.agentHost === undefined ? {} : { agentHost }),
      ...(raw.codex === undefined ? {} : { codex: codex.value }),
      review: { highRiskPaths, dual, contextLines, maxPackageBytes },
      ...(raw.memory === undefined ? {} : { memory: { enabled: memoryEnabled } }),
      budgets,
      sizing: { inlineMaxLines },
      map: { path: mapPath },
      specs: { dir: specsDir, enabled: specsEnabled },
    },
  };
}

async function parseConfig(
  source: string,
  read: () => Promise<unknown>,
): Promise<Exclude<ConfigLoadResult, { status: "absent" }>> {
  let raw: unknown;
  try {
    raw = await read();
  } catch (error) {
    return { status: "malformed", reason: `${source} is not valid JSON: ${errorMessage(error)}` };
  }
  const validated = validateAndMerge(raw);
  if (!validated.ok) return { status: "malformed", reason: `${source}: ${validated.reason}` };
  return { status: "ok", config: validated.config };
}

/**
 * Reads and validates `<repoRoot>/emet.config.json`. Never throws — callers
 * pick the tier-appropriate behavior for `'absent'` via
 * {@link requireForgeConfig} (gating/destructive subcommands) or
 * {@link loadForgeConfigWithDefaults} (read-only subcommands); `'malformed'`
 * is always an error in both tiers, since silently falling back to a default
 * `repo.trunk`/`ticket.idPattern` on a typo'd config is exactly how a
 * destructive command like `cleanup` could force-delete unmerged work
 * against the wrong branch.
 */
export async function loadForgeConfig(repoRoot: string): Promise<ConfigLoadResult> {
  const resolved = resolveConfigPath(repoRoot);
  if (resolved === undefined) {
    return { status: "absent" };
  }
  return parseConfig(resolved.path, () => Bun.file(resolved.path).json());
}

/**
 * For gating or destructive subcommands (`preflight`, `cleanup`,
 * `claims --reserve`/`--release`/`--prune`, `slots --acquire`/`--release`):
 * absent or malformed are both a hard `ForgeConfigError`. A repo with no
 * config has never declared it's safe to run `/emet` unattended against.
 */
export async function requireForgeConfig(repoRoot: string): Promise<ForgeConfig> {
  const result = await loadForgeConfig(repoRoot);
  if (result.status === "ok") return result.config;
  if (result.status === "absent") {
    throw new ForgeConfigError(
      `no ${CONFIG_FILE} at ${repoRoot} — run \`${BINARY} init\` in this repo first.`,
    );
  }
  throw new ForgeConfigError(result.reason);
}

/**
 * For read-only subcommands (`usage`, `handoff --check`/`--render`,
 * `claims --list`, `slots --list`): absent degrades to
 * {@link DEFAULT_FORGE_CONFIG} with a note to print, since nothing here can
 * destroy anything. Malformed is still a hard `ForgeConfigError` — a config
 * file that exists but fails to parse is never silently ignored, even for a
 * read-only command, so a typo is never mistaken for "this repo just has no
 * config yet".
 */
export async function loadForgeConfigWithDefaults(
  repoRoot: string,
): Promise<{ readonly config: ForgeConfig; readonly note?: string }> {
  const result = await loadForgeConfig(repoRoot);
  if (result.status === "ok") return { config: result.config };
  if (result.status === "malformed") {
    throw new ForgeConfigError(result.reason);
  }
  return {
    config: DEFAULT_FORGE_CONFIG,
    note: `note: no ${CONFIG_FILE} — using defaults`,
  };
}

async function loadConfigAt(
  repoRoot: string,
  commit: string,
  trunkRef: string,
): Promise<ConfigLoadResult> {
  for (const configFile of [CONFIG_FILE, LEGACY_CONFIG_FILE]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: the legacy name is only tried when the current one is absent
    const shown = await Bun.$`git -C ${repoRoot} show ${commit}:${configFile}`.nothrow().quiet();
    if (shown.exitCode === 0) {
      return parseConfig(`${trunkRef}:${configFile}`, () =>
        new Response(new Uint8Array(shown.stdout)).json(),
      );
    }
  }
  return { status: "absent" };
}

/**
 * Loads the policy from the Trusted base: the config committed at `trunkRef`
 * (`<remote>/<trunk>`, or local trunk when `landing.mode` is `merge`), never
 * the checkout's, which the work under review may have edited.
 *
 * The checkout's config, or the defaults, is used only when the base has none.
 * An invalid config at the base throws, and so does a `trunkRef` that does not
 * exist while the checkout has a config: neither may hand the decision to the
 * checkout. `checkoutDiffers` compares effective values, so a checkout config
 * that is missing or invalid differs, and one that only spells out a default
 * does not.
 */
export async function loadTrustedConfig(
  repoRoot: string,
  trunkRef: string,
): Promise<{ config: ForgeConfig; checkoutDiffers: boolean }> {
  const checkout = await loadForgeConfig(repoRoot);
  const resolved =
    await Bun.$`git -C ${repoRoot} rev-parse --verify --quiet --end-of-options ${`${trunkRef}^{commit}`}`
      .nothrow()
      .quiet();
  if (resolved.exitCode !== 0 && checkout.status !== "absent") {
    throw new ForgeConfigError(
      `cannot read the trusted config: ${trunkRef} does not exist — fetch it or fix "repo" in ${CONFIG_FILE}.`,
    );
  }
  const base: ConfigLoadResult =
    resolved.exitCode === 0
      ? await loadConfigAt(repoRoot, resolved.stdout.toString().trim(), trunkRef)
      : { status: "absent" };
  if (base.status === "malformed") throw new ForgeConfigError(base.reason);
  if (base.status === "absent") {
    const { config } = await loadForgeConfigWithDefaults(repoRoot);
    return { config, checkoutDiffers: false };
  }
  const checkoutDiffers = checkout.status !== "ok" || !Bun.deepEquals(checkout.config, base.config);
  return { config: base.config, checkoutDiffers };
}

export async function resolveRepoRoot(): Promise<string | null> {
  const output = await Bun.$`git rev-parse --show-toplevel`.nothrow().quiet();
  const root = output.stdout.toString().trim();
  return output.exitCode === 0 && root.length > 0 ? root : null;
}
