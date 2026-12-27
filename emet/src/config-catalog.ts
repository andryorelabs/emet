import { LANDING_UNITS, type AfterSpecMode, type LandingMode, type TrackerKind } from "./config";

/** The editor sections, in menu order. */
export const SECTIONS = [
  "tracker",
  "branches",
  "landing",
  "selfCheck",
  "schema",
  "concurrency",
] as const;

export type Section = (typeof SECTIONS)[number];

type ConfigKeyType = "string" | "enum" | "boolean" | "number" | "number-or-keyword" | "string-list";

/** One editable `emet.config.json` key, described for the wizard, the menu, `config explain` and `config set`. */
export interface ConfigKeySpec {
  /** Dotted path inside `emet.config.json`, for example `landing.mode`. */
  readonly path: string;
  readonly section: Section;
  /** Short name shown in menus and prompts. */
  readonly label: string;
  /** What the key is, in plain language. */
  readonly explanation: string;
  /** What changing it changes in a run. */
  readonly effect: string;
  readonly type: ConfigKeyType;
  /** Allowed values of an `enum` key; also the keywords a `number-or-keyword` key accepts besides a number. */
  readonly values?: readonly string[];
  readonly default: unknown;
  /** A value that is valid for the key, as `config set` takes it. */
  readonly example: string;
  /** Repo-relative docs path with the anchor of the key's section. */
  readonly docs: string;
}

const DOCS_PAGE = "docs/reference/configuration.md";

const TRACKER_KINDS = ["linear", "github", "local"] as const satisfies readonly TrackerKind[];

const AFTER_SPEC_MODES = ["release", "promote", "none"] as const satisfies readonly AfterSpecMode[];

const LANDING_MODES = ["pr", "merge"] as const satisfies readonly LandingMode[];

const MERGE_METHODS = ["merge", "squash", "rebase"] as const;

/** Every key the editor handles, grouped by section and in the order the editor asks them. */
export const CONFIG_CATALOG: readonly ConfigKeySpec[] = [
  {
    path: "tracker.kind",
    section: "tracker",
    label: "Issue tracker",
    explanation:
      "The issue tracker this repository's tickets live in: Linear, GitHub issues or local files.",
    effect:
      "Decides which dependency checks run, which tracker adapter the prompts follow and how ticket states change.",
    type: "enum",
    values: TRACKER_KINDS,
    default: null,
    example: "github",
    docs: `${DOCS_PAGE}#tracker`,
  },
  {
    path: "repo.trunk",
    section: "branches",
    label: "Trunk branch",
    explanation: "The branch that finished work merges into, such as main or develop.",
    effect:
      "Every cleanup and preflight git comparison uses it as the base, and landing targets it.",
    type: "string",
    default: "main",
    example: "develop",
    docs: `${DOCS_PAGE}#repo`,
  },
  {
    path: "repo.remote",
    section: "branches",
    label: "Git remote",
    explanation: "The git remote that the trunk branch lives on, almost always origin.",
    effect: "Fetches, pushes and pull requests of a run go through this remote.",
    type: "string",
    default: "origin",
    example: "origin",
    docs: `${DOCS_PAGE}#repo`,
  },
  {
    path: "ticket.branchPrefix",
    section: "branches",
    label: "Worker branch prefix",
    explanation: "The lowercase prefix of the local branch each worker creates for its ticket.",
    effect:
      "Worker branches are named <prefix>-<number>-<slug>, and cleanup sweeps every branch matching <prefix>-*.",
    type: "string",
    default: "ticket",
    example: "cla",
    docs: `${DOCS_PAGE}#ticket`,
  },
  {
    path: "landing.mode",
    section: "landing",
    label: "Landing mode",
    explanation: "How a finished wave reaches the trunk: through a pull request or a local merge.",
    effect:
      "pr opens a pull request and needs gh. merge merges into local trunk, never pushes, and treats the self-check commands as CI.",
    type: "enum",
    values: LANDING_MODES,
    default: "pr",
    example: "merge",
    docs: `${DOCS_PAGE}#landing`,
  },
  {
    path: "landing.unit",
    section: "landing",
    label: "Landing unit",
    explanation: "What one landing carries to the trunk: the whole spec or a single wave.",
    effect:
      "spec integrates every wave into one spec branch and lands it once. wave lands each wave on its own.",
    type: "enum",
    values: LANDING_UNITS,
    default: "spec",
    example: "wave",
    docs: `${DOCS_PAGE}#landing`,
  },
  {
    path: "landing.specMergeMethod",
    section: "landing",
    label: "Spec merge method",
    explanation: "How the spec pull request merges into the trunk.",
    effect:
      "merge keeps one merge commit per wave so a wave can be reverted. squash and rebase suit a trunk that allows no merge commits.",
    type: "enum",
    values: MERGE_METHODS,
    default: "merge",
    example: "squash",
    docs: `${DOCS_PAGE}#landing`,
  },
  {
    path: "landing.pushSpecBranch",
    section: "landing",
    label: "Push the spec branch",
    explanation: "Whether the spec branch is pushed to the remote while its waves integrate.",
    effect:
      "false keeps the spec branch local until the final landing, so nothing is published early.",
    type: "boolean",
    default: true,
    example: "false",
    docs: `${DOCS_PAGE}#landing`,
  },
  {
    path: "landing.holdIrreversible",
    section: "landing",
    label: "Hold irreversible changes",
    explanation: "Whether a change that cannot be undone leaves the landing for a person.",
    effect:
      "true holds a landing with a migration path or data-destroying SQL until a person approves it. false lands it like any other change.",
    type: "boolean",
    default: true,
    example: "false",
    docs: `${DOCS_PAGE}#landing`,
  },
  {
    path: "handoff.afterSpec",
    section: "landing",
    label: "After the last wave",
    explanation: "What happens once a spec's last wave has merged clean.",
    effect:
      "release opens a release pull request for a person, promote merges the development branch into the release branch, none does nothing.",
    type: "enum",
    values: AFTER_SPEC_MODES,
    default: "none",
    example: "promote",
    docs: `${DOCS_PAGE}#handoff`,
  },
  {
    path: "commands.selfCheck",
    section: "selfCheck",
    label: "Self-check commands",
    explanation: "The commands a worker runs before it considers its change done.",
    effect:
      "Workers run them in order and fix failures first. Under the merge landing mode they stand in for CI.",
    type: "string-list",
    default: [],
    example: "bun run check,bun run test",
    docs: `${DOCS_PAGE}#commands`,
  },
  {
    path: "schema.ownedPaths",
    section: "schema",
    label: "Shared schema paths",
    explanation:
      "The files that define a shared data schema or migrations, such as prisma/schema.prisma.",
    effect:
      "Ticket planning lets at most one worker per wave touch these paths, which avoids conflicting schema edits.",
    type: "string-list",
    default: [],
    example: "prisma/schema.prisma,migrations/**",
    docs: `${DOCS_PAGE}#schema`,
  },
  {
    path: "concurrency.waveSize",
    section: "concurrency",
    label: "Wave size",
    explanation: "The most workers dispatched together in one wave.",
    effect:
      "A larger wave finishes sooner but uses more of the machine and raises merge conflicts.",
    type: "number",
    default: 4,
    example: "3",
    docs: `${DOCS_PAGE}#concurrency`,
  },
  {
    path: "concurrency.maxLiveWorkers",
    section: "concurrency",
    label: "Live worker cap",
    explanation:
      "The cap on workers running at once on this machine across every repository: auto or a positive number.",
    effect:
      "auto derives the cap from the CPU count and RAM. A number pins it. The EMET_MAX_LIVE_WORKERS variable overrides it.",
    type: "number-or-keyword",
    values: ["auto"],
    default: "auto",
    example: "6",
    docs: `${DOCS_PAGE}#concurrency`,
  },
  {
    path: "concurrency.runIdleThresholdMs",
    section: "concurrency",
    label: "Idle threshold (ms)",
    explanation:
      "How many milliseconds a run's transcript may stay quiet before the run counts as idle rather than dead.",
    effect:
      "A longer threshold keeps slow runs resumable. The EMET_RUN_IDLE_THRESHOLD_MS variable overrides it.",
    type: "number",
    default: 5_400_000,
    example: "3600000",
    docs: `${DOCS_PAGE}#concurrency`,
  },
];

/** The spec of one catalog key, or `undefined` when the path is not an editable key. */
export function findKey(path: string): ConfigKeySpec | undefined {
  return CONFIG_CATALOG.find((spec) => spec.path === path);
}

/** The editor section of a catalog key, or `undefined` when the path is not an editable key. */
export function sectionOf(path: string): Section | undefined {
  return findKey(path)?.section;
}
