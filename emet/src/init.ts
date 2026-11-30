import { existsSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

import type { AgentHost } from "./agenthost";
import { readTemplate } from "./assets";
import {
  DEFAULT_FORGE_CONFIG,
  loadForgeConfig,
  resolveRepoRoot,
  type AfterSpecMode,
  type ForgeConfig,
  type TrackerKind,
} from "./config";
import { readConfig, readPath, renderDiff, serializeConfig, type RawConfig } from "./config-edit";
import {
  agentHostOfConfig,
  checkDependencies,
  createDependencyProbes,
  findLinearMcpEntry,
  classifyEngram,
  formatDependencyCheck,
} from "./dependencies";
import { snapshotEnv, type Env } from "./env";
import { EmetError, reportCaught } from "./errors";
import { exitCodes } from "./exit-codes";
import {
  AFTER_SPEC_CHOICES,
  TRACKER_CHOICES,
  askInitQuestions,
  equivalentCommand,
  splitList,
  summarizeAnswers,
  type InitAnswers,
} from "./init-wizard";
import { resolveMode, type ModeStreams } from "./mode";
import {
  BINARY,
  CONFIG_FILE,
  LEGACY_CONFIG_FILE,
  LEGACY_PRODUCT,
  PRODUCT,
  RUN_DIR,
  TODO_MARKERS,
} from "./names";
import { isObject } from "./narrow";
import { present } from "./present";
import {
  CANCEL_EXIT_CODE,
  createPromptAdapter,
  isCancelled,
  type PromptAdapter,
  type PromptMode,
} from "./prompt";

/**
 * `emet init` — generates a repo's `emet.config.json` plus its
 * `docs/agents/{emet,issue-tracker,triage-labels,domain}.md` skeleton from
 * templates, so `/emet` can run in any repo without a human hand-writing
 * either from scratch. Autodetects what it safely can (package manager,
 * trunk branch, tracker kind); everything it can't infer (a shared singleton
 * resource, schema ownership, a Linear team key) is left as a `TODO(emet):`
 * marker in the generated docs — `emet preflight` refuses to dispatch while
 * one remains (see `preflight.ts`'s `checkForTodoMarkers`).
 *
 * Deliberately non-interactive: no readline prompts. A CLI tool asking
 * blocking questions on stdin doesn't compose with how `/emet` itself
 * (a Claude Code command) would drive this — if the command wants an actual
 * conversational interview before running `init`, it has that conversation
 * itself and either edits the generated file afterward or a future flag
 * feeds the answers in directly. `init` today's job is just: infer
 * everything inferable, mark everything else, never guess silently.
 */

export type PackageManager =
  | "bun"
  | "pnpm"
  | "yarn"
  | "npm"
  | "go"
  | "cargo"
  | "uv"
  | "poetry"
  | "pip"
  | "unknown";

export type { TrackerKind };

type JsPackageManager = "bun" | "pnpm" | "yarn" | "npm";

const JS_PACKAGE_MANAGERS: ReadonlySet<string> = new Set(["bun", "pnpm", "yarn", "npm"]);

function isJsPackageManager(value: string): value is JsPackageManager {
  return JS_PACKAGE_MANAGERS.has(value);
}

const PACKAGE_MANAGER_PROBE_FILES: readonly string[] = [
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "yarn.lock",
  "package-lock.json",
  "package.json",
  "go.mod",
  "Cargo.toml",
  "uv.lock",
  "poetry.lock",
  "pyproject.toml",
  "requirements.txt",
  "setup.py",
];

/**
 * Pure classification shared by `emet init` (files probed on disk) and
 * `emet map` (the tracked file list). Lockfiles win, then the
 * `package.json` `packageManager` field, then a bare `package.json` means
 * npm; non-JS ecosystems follow, and `'unknown'` is never guessed into a
 * JS manager.
 */
export function classifyPackageManager(
  has: (fileName: string) => boolean,
  packageManagerField: string | null,
): PackageManager {
  if (has("bun.lock") || has("bun.lockb")) return "bun";
  if (has("pnpm-lock.yaml")) return "pnpm";
  if (has("yarn.lock")) return "yarn";
  if (has("package-lock.json")) return "npm";
  const declared = packageManagerField?.split("@")[0] ?? "";
  if (isJsPackageManager(declared)) return declared;
  if (has("package.json")) return "npm";
  if (has("go.mod")) return "go";
  if (has("Cargo.toml")) return "cargo";
  if (has("uv.lock")) return "uv";
  if (has("poetry.lock")) return "poetry";
  if (has("pyproject.toml") || has("requirements.txt") || has("setup.py")) return "pip";
  return "unknown";
}

async function readPackageManagerField(repoRoot: string): Promise<string | null> {
  const file = Bun.file(path.join(repoRoot, "package.json"));
  if (!(await file.exists())) return null;
  try {
    const parsed: unknown = await file.json();
    return isObject(parsed) && typeof parsed.packageManager === "string"
      ? parsed.packageManager
      : null;
  } catch {
    return null;
  }
}

export async function detectPackageManager(repoRoot: string): Promise<PackageManager> {
  const presentFiles = new Set<string>();
  for (const fileName of PACKAGE_MANAGER_PROBE_FILES) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential probe, cheap
    if (await Bun.file(path.join(repoRoot, fileName)).exists()) presentFiles.add(fileName);
  }
  return classifyPackageManager(
    (fileName) => presentFiles.has(fileName),
    presentFiles.has("package.json") ? await readPackageManagerField(repoRoot) : null,
  );
}

/**
 * Non-empty bootstrap per ecosystem; `unknown` has none (never guessed).
 */
export function defaultBootstrap(packageManager: PackageManager): string[] {
  switch (packageManager) {
    case "bun": {
      return ["bun install --frozen-lockfile"];
    }
    case "pnpm": {
      return ["pnpm install --frozen-lockfile"];
    }
    case "yarn": {
      return ["yarn install --immutable"];
    }
    case "npm": {
      return ["npm ci"];
    }
    case "uv": {
      return ["uv sync"];
    }
    case "poetry": {
      return ["poetry install"];
    }
    case "pip": {
      return [
        "if [ -f requirements.txt ]; then pip install -r requirements.txt; else pip install -e .; fi",
      ];
    }
    case "go": {
      return ["go mod download"];
    }
    case "cargo": {
      return ["cargo fetch"];
    }
    case "unknown":
    default: {
      return [];
    }
  }
}

/**
 * Ecosystem-default self-check, used when the repo gives no better signal
 * (JS repos prefer their own `package.json` scripts, see
 * {@link detectJsSelfCheck}).
 */
export function defaultSelfCheck(packageManager: PackageManager): string[] {
  switch (packageManager) {
    case "bun":
    case "pnpm":
    case "yarn":
    case "npm": {
      return [`${packageManager} run test`];
    }
    case "go": {
      return ["go build ./...", "go test ./..."];
    }
    case "cargo": {
      return ["cargo test", "cargo clippy -- -D warnings"];
    }
    case "uv": {
      return ["uv run pytest"];
    }
    case "poetry": {
      return ["poetry run pytest"];
    }
    case "pip": {
      return ["pytest"];
    }
    case "unknown":
    default: {
      return [];
    }
  }
}

/** Public URL of the config JSON Schema, written as `$schema` by `emet init`. */
export const CONFIG_SCHEMA_URL = "https://emet.andryore.dev/schema/emet.config.schema.json";

const EMET_BEGIN_MARKER = `<!-- ${PRODUCT}:begin -->`;
const EMET_END_MARKER = `<!-- ${PRODUCT}:end -->`;
const LEGACY_BEGIN_MARKER = `<!-- ${LEGACY_PRODUCT}:begin -->`;
const LEGACY_END_MARKER = `<!-- ${LEGACY_PRODUCT}:end -->`;

/**
 * Inserts `section` between the emet markers: replaces a previous emet
 * section in place, otherwise appends. Everything outside the markers is
 * returned byte-for-byte. `section` may already carry the markers.
 */
export function upsertEmetSection(existing: string, section: string): string {
  const block = section.includes(EMET_BEGIN_MARKER)
    ? section.trim()
    : `${EMET_BEGIN_MARKER}\n${section.trim()}\n${EMET_END_MARKER}`;
  for (const [beginMarker, endMarker] of [
    [EMET_BEGIN_MARKER, EMET_END_MARKER],
    [LEGACY_BEGIN_MARKER, LEGACY_END_MARKER],
  ] as const) {
    const beginIndex = existing.indexOf(beginMarker);
    const endIndex = beginIndex === -1 ? -1 : existing.indexOf(endMarker, beginIndex);
    if (beginIndex !== -1 && endIndex !== -1) {
      return existing.slice(0, beginIndex) + block + existing.slice(endIndex + endMarker.length);
    }
  }
  if (existing.length === 0) return `${block}\n`;
  return `${existing.replace(/\n*$/, "\n")}\n${block}\n`;
}

/**
 * The text between the emet markers of `existing` (the legacy markers count
 * too), or the whole text when there are none: what `upsertEmetSection`
 * replaces, so a kept section never drags the end marker or the text after
 * the block back into the block.
 */
export function emetSectionOf(existing: string): string {
  for (const [beginMarker, endMarker] of [
    [EMET_BEGIN_MARKER, EMET_END_MARKER],
    [LEGACY_BEGIN_MARKER, LEGACY_END_MARKER],
  ] as const) {
    const beginIndex = existing.indexOf(beginMarker);
    const endIndex = beginIndex === -1 ? -1 : existing.indexOf(endMarker, beginIndex);
    if (beginIndex !== -1 && endIndex !== -1) {
      return existing.slice(beginIndex + beginMarker.length, endIndex).trim();
    }
  }
  return existing;
}

/**
 * `origin/HEAD`'s symref is the correct source for "which branch is trunk" —
 * unlike `git branch --show-current`, it's unaffected by which branch this
 * checkout happens to have open right now (several repos in this fleet sit on
 * a feature branch most of the time). Returns `null` (never a guessed
 * default) when the symref is missing so the caller can fall back
 * explicitly and say so.
 */
export async function detectTrunk(repoRoot: string): Promise<string | null> {
  const result = await Bun.$`git -C ${repoRoot} symbolic-ref --short refs/remotes/origin/HEAD`
    .nothrow()
    .quiet();
  if (result.exitCode !== 0) return null;
  const ref = result.stdout.toString().trim();
  const prefix = "origin/";
  return ref.startsWith(prefix) ? ref.slice(prefix.length) : ref || null;
}

/**
 * Tracker *autodetection* asks a laxer question than the dependency check in
 * `dependencies.ts` does: a Linear entry that exists but is malformed still
 * means "this repo means to use Linear", which is what `init` needs to pick a
 * tracker kind — reporting that the entry is broken is the gate's job, not
 * detection's. Both share {@link findLinearMcpEntry} so the two can never
 * disagree about what counts as a Linear entry in the first place.
 */
export async function hasLinearMcpServer(repoRoot: string): Promise<boolean> {
  const file = Bun.file(path.join(repoRoot, ".mcp.json"));
  if (!(await file.exists())) return false;
  let parsed: unknown;
  try {
    parsed = await file.json();
  } catch {
    return false;
  }
  return findLinearMcpEntry(parsed).kind !== "absent";
}

/**
 * A GitHub remote existing and `gh` being authenticated is *not* by itself
 * evidence this repo actually uses GitHub Issues as its tracker — every
 * repo with `hasIssuesEnabled` (the GitHub default) would match. The real
 * signal is whether the repo has any issue at all, open or closed —
 * surveyed against this fleet, every repo with real issue-tracker usage had
 * several, and every repo without had exactly zero. `gh repo view` failing
 * outright (no remote, `gh` not authenticated) also reads as `false` here,
 * never thrown — this is a soft detection signal, not a required dependency.
 */
async function hasGithubIssueUsage(repoRoot: string): Promise<boolean> {
  const view = await Bun.$`gh repo view --json hasIssuesEnabled -q .hasIssuesEnabled`
    .cwd(repoRoot)
    .nothrow()
    .quiet();
  if (view.exitCode !== 0) return false;
  if (view.stdout.toString().trim() !== "true") return false;
  const list = await Bun.$`gh issue list --state all --limit 1 --json number`
    .cwd(repoRoot)
    .nothrow()
    .quiet();
  if (list.exitCode !== 0) return false;
  try {
    const issues: unknown = JSON.parse(list.stdout.toString());
    return Array.isArray(issues) && issues.length > 0;
  } catch {
    return false;
  }
}

/**
 * Priority order matches `emet.config.json`'s own design notes: a
 * networked tracker only counts if there's real evidence of it — a
 * configured Linear MCP server, or actual (not merely enabled) GitHub Issues
 * usage. Failing both, a `.scratch/` directory (the local tracker's root)
 * means `local`. Absent all three it returns `null` and `init` writes a
 * `TODO(emet):` marker asking the owner to choose.
 */
export async function detectTrackerKind(repoRoot: string): Promise<TrackerKind | null> {
  if (await hasLinearMcpServer(repoRoot)) return "linear";
  if (await hasGithubIssueUsage(repoRoot)) return "github";
  if (await hasScratchDirectory(repoRoot)) return "local";
  return null;
}

async function hasScratchDirectory(repoRoot: string): Promise<boolean> {
  try {
    return (await stat(path.join(repoRoot, ".scratch"))).isDirectory();
  } catch {
    return false;
  }
}

/** True when the repo has at least one git remote configured. */
async function detectHasRemote(repoRoot: string): Promise<boolean> {
  const result = await Bun.$`git -C ${repoRoot} remote`.nothrow().quiet();
  return result.exitCode === 0 && result.stdout.toString().trim().length > 0;
}

/**
 * Picks the after-spec mode from the repo: `release` with a `v*` tag and a
 * release workflow, `promote` with a `develop` branch and no `v*` tag,
 * otherwise `none`.
 */
export async function detectAfterSpec(repoRoot: string): Promise<AfterSpecMode> {
  const tags = await Bun.$`git -C ${repoRoot} tag --list ${"v*"}`.nothrow().quiet();
  const hasVersionTag = tags.exitCode === 0 && tags.stdout.toString().trim().length > 0;
  if (hasVersionTag) {
    const workflowNames = await readdir(path.join(repoRoot, ".github", "workflows")).catch(
      () => [] as string[],
    );
    return workflowNames.some((name) => name.toLowerCase().includes("release"))
      ? "release"
      : "none";
  }
  const branches = await Bun.$`git -C ${repoRoot} branch --all --list ${"develop"} ${"*/develop"}`
    .nothrow()
    .quiet();
  const hasDevelop = branches.exitCode === 0 && branches.stdout.toString().trim().length > 0;
  return hasDevelop ? "promote" : "none";
}

/**
 * Reads `package.json`'s own `scripts` map (never invents a command this
 * repo doesn't already have) — prefers a single `check` alias if one exists
 * (this fleet's own convention for "format+lint+typecheck in one call"),
 * otherwise falls back to `lint`+`typecheck` run separately, otherwise an
 * empty list (never guessed) so the generated doc's TODO(emet) is honest
 * about there being nothing to autodetect.
 */
export async function detectJsSelfCheck(
  repoRoot: string,
  packageManager: JsPackageManager,
): Promise<string[]> {
  const file = Bun.file(path.join(repoRoot, "package.json"));
  if (!(await file.exists())) return [];
  let parsed: unknown;
  try {
    parsed = await file.json();
  } catch {
    return [];
  }
  const scripts = isObject(parsed) && isObject(parsed.scripts) ? parsed.scripts : undefined;
  if (!scripts) return [];
  const runner = `${packageManager} run`;
  if (typeof scripts.check === "string") return [`${runner} check`];
  const commands: string[] = [];
  if (typeof scripts.lint === "string") commands.push(`${runner} lint`);
  if (typeof scripts.typecheck === "string") commands.push(`${runner} typecheck`);
  if (commands.length === 0 && typeof scripts.test === "string") commands.push(`${runner} test`);
  return commands;
}

/**
 * Go has no `package.json`/`scripts` map to read, so this is a fixed,
 * near-universal pair (`go vet` is subsumed by `go build`'s own checks) plus
 * `make lint` only if this repo's own `Makefile` actually declares that
 * target — never invented for a repo with no `Makefile` at all.
 */
export async function detectGoSelfCheck(repoRoot: string): Promise<string[]> {
  const commands = ["go build ./...", "go test ./..."];
  const makefile = Bun.file(path.join(repoRoot, "Makefile"));
  if (await makefile.exists()) {
    const content = await makefile.text();
    if (/^lint:/m.test(content)) commands.push("make lint");
  }
  return commands;
}

async function detectSelfCheck(
  repoRoot: string,
  packageManager: PackageManager,
): Promise<string[]> {
  if (isJsPackageManager(packageManager)) return detectJsSelfCheck(repoRoot, packageManager);
  if (packageManager === "go") return detectGoSelfCheck(repoRoot);
  return defaultSelfCheck(packageManager);
}

/**
 * `nfkit` -> `NFK`, `le-petit-prince` -> `LEP`, `a` -> `A` (never empty —
 * `emet.config.json`'s own validation rejects an empty `idPrefix`, and
 * `TICKET` is the last-resort fallback for a basename with no letters at
 * all, e.g. a directory named only digits/punctuation).
 */
export function deriveIdPrefix(repoBasename: string): string {
  const letters = repoBasename.replaceAll(/[^a-zA-Z]/g, "").toUpperCase();
  if (letters.length === 0) return "TICKET";
  return letters.slice(0, 3);
}

export interface DetectedRepoInfo {
  readonly repoName: string;
  readonly packageManager: PackageManager;
  readonly trunk: string;
  readonly trunkWasDetected: boolean;
  readonly tracker: TrackerKind;
  readonly idPrefix: string;
  readonly selfCheck: readonly string[];
  /** When `false` and the tracker is `local`, landing defaults to `merge`. */
  readonly hasRemote?: boolean;
  /** The after-spec mode to write; `none` when absent. */
  readonly afterSpec?: AfterSpecMode;
}

const LOCAL_ID_PATTERN = String.raw`^[a-z0-9-]+-\d{2,}$`;

const DRIZZLE_CONFIG_FILES = [
  "drizzle.config.ts",
  "drizzle.config.js",
  "drizzle.config.mjs",
  "drizzle.config.cjs",
];

function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Paths that define shared schema, for `schema.ownedPaths`: the Prisma schema
 * file (or its `prisma/schema/` folder when the file is absent), plus
 * `drizzle/` when a Drizzle config and that migrations folder both exist.
 * Empty when nothing is detected.
 */
export function detectOwnedPaths(root: string): string[] {
  const owned: string[] = [];
  if (existsSync(path.join(root, "prisma", "schema.prisma"))) {
    owned.push("prisma/schema.prisma");
  } else if (isDirectory(path.join(root, "prisma", "schema"))) {
    owned.push("prisma/schema/");
  }
  const hasDrizzleConfig = DRIZZLE_CONFIG_FILES.some((file) => existsSync(path.join(root, file)));
  if (hasDrizzleConfig && isDirectory(path.join(root, "drizzle"))) owned.push("drizzle/");
  return owned;
}

const SCHEMA_OWNERSHIP_TODO =
  /TODO\(emet\): if this repo has a shared schema[\s\S]*?delete this\nsection\./;

function schemaOwnershipSection(ownedPaths: readonly string[]): string {
  const listed = ownedPaths.map((entry) => `\`${entry}\``).join(", ");
  return (
    `Auto-detected owned paths: ${listed} (\`schema.ownedPaths\` in \`emet.config.json\`). ` +
    "At most one ticket per wave may touch them."
  );
}

/**
 * Merges autodetected values into a fully-materialized {@link ForgeConfig} —
 * every field explicit, per `emet.config.json`'s own design (`emet init`
 * never writes a partial file relying on implicit defaults, even though the
 * loader would accept one).
 */
export function buildForgeConfig(detected: DetectedRepoInfo): ForgeConfig {
  const isLocal = detected.tracker === "local";
  const landingMode = isLocal && detected.hasRemote === false ? "merge" : "pr";
  return {
    version: 1,
    repo: { trunk: detected.trunk, remote: "origin" },
    ticket: isLocal
      ? { idPattern: LOCAL_ID_PATTERN, branchPrefix: PRODUCT }
      : {
          idPattern: `^${detected.idPrefix}-\\d+$`,
          branchPrefix: detected.idPrefix.toLowerCase(),
        },
    concurrency: { ...DEFAULT_FORGE_CONFIG.concurrency },
    tracker: { kind: detected.tracker },
    /**
     * `gh` is seeded for a github repo so the written config shows the value
     * rather than leaving a reader to infer an implicit one. It is not
     * injected at runtime: `preflight` reads exactly what is on disk.
     */
    preflight: {
      requiredFiles: [],
      requiredCommands: detected.tracker === "github" ? ["gh"] : [],
    },
    handoff: { ...DEFAULT_FORGE_CONFIG.handoff, afterSpec: detected.afterSpec ?? "none" },
    interview: { ...DEFAULT_FORGE_CONFIG.interview },
    landing: { ...DEFAULT_FORGE_CONFIG.landing, mode: landingMode },
    gate: { ...DEFAULT_FORGE_CONFIG.gate },
    language: { ...DEFAULT_FORGE_CONFIG.language },
    pr: { ...DEFAULT_FORGE_CONFIG.pr },
    usage: { ...DEFAULT_FORGE_CONFIG.usage },
    models: DEFAULT_FORGE_CONFIG.models,
    review: { ...DEFAULT_FORGE_CONFIG.review },
    budgets: { ...DEFAULT_FORGE_CONFIG.budgets },
    sizing: { ...DEFAULT_FORGE_CONFIG.sizing },
    map: { ...DEFAULT_FORGE_CONFIG.map },
    specs: { ...DEFAULT_FORGE_CONFIG.specs },
  };
}

/**
 * Prose-only `tracker` section (schema at `../schema/emet.config.schema.json`,
 * consumed by the `/emet` *command* per `docs/agents/issue-tracker.md` — see
 * `reference/tracker-<kind>.md` for the literal calls each shape below drives).
 * Never validated by `config.ts` — this CLI never reads it — but every default
 * here has to exist for `/emet` Phase 0 to have something to read at all:
 * without it, `tracker.kind` and `tracker.transitions` (the source of
 * non-negotiable #4 — "the coordinator writes a transition only where
 * `tracker.transitions` names it `coordinator`") are simply undefined, and a
 * freshly-`init`'d repo can't be dispatched against until someone hand-writes
 * this whole block first.
 *
 * `transitions` per kind mirror what
 * `reference/tracker-<kind>.md` and `templates/issue-tracker-<kind>.md.tpl`
 * already document as this repo's own convention — not invented here, only
 * finally written down where the command can actually read them:
 * - `linear`: `onStart` is the worker's own first write; `onPrOpen`/
 *   `onPrMerge` are `automatic` (Linear's GitHub integration moves the issue
 *   on PR open/merge on its own).
 * - `github`: `onStart` is the worker; `onPrOpen` is `coordinator` (a label
 *   swap — GitHub has no native workflow-state field); `onPrMerge` is
 *   `automatic` (the PR's own closing keyword closes the issue).
 * - `local`: no tracker-side automation exists, so every transition is
 *   `coordinator` (see `reference/tracker-local.md`); ids are
 *   `<feature-slug>-<NN>`.
 */
export function buildTrackerConfig(detected: DetectedRepoInfo): Record<string, unknown> {
  if (detected.tracker === "linear") {
    return {
      kind: "linear",
      transitions: { onStart: "worker", onPrOpen: "automatic", onPrMerge: "automatic" },
    };
  }

  if (detected.tracker === "github") {
    return {
      kind: "github",
      transitions: { onStart: "worker", onPrOpen: "coordinator", onPrMerge: "automatic" },
      github: {
        priorityLabels: {},
        stateLabels: {
          todo: "status:todo",
          "in-progress": "status:in-progress",
          "in-review": "status:in-review",
        },
      },
    };
  }

  return {
    kind: "local",
    transitions: { onStart: "coordinator", onPrOpen: "coordinator", onPrMerge: "coordinator" },
  };
}

/** Replaces every `{{TOKEN}}` in `template` with `vars.TOKEN`, throwing on an
 * unresolved token — a silently-unreplaced `{{...}}` in a generated doc is a
 * template bug, not something to ship. */
export function substituteTemplate(
  template: string,
  vars: Readonly<Record<string, string>>,
): string {
  return template.replaceAll(/\{\{([A-Z_]+)\}\}/g, (_match, token: string) => {
    if (!(token in vars)) {
      throw new Error(`init: template references unknown placeholder {{${token}}}`);
    }
    return present(vars[token]);
  });
}

function selfCheckSection(selfCheck: readonly string[]): string {
  if (selfCheck.length === 0) {
    return (
      "TODO(emet): no self-check command was auto-detected for this repo — " +
      "add one to `commands.selfCheck` in `emet.config.json` (a lint/typecheck " +
      "alias, `go vet`, etc.), or delete this TODO if this repo genuinely has " +
      "none and workers should judge for themselves."
    );
  }
  return `Auto-detected: ${selfCheck.map((command) => `\`${command}\``).join(", ")}.`;
}

function monorepoSection(hasWorkspaces: boolean): string {
  if (hasWorkspaces) {
    return (
      "This repo has monorepo signals (a `pnpm-workspace.yaml`/`workspaces` field, " +
      "or populated `packages/*`). TODO(emet): describe the workspace layout — " +
      "which package(s) a typical ticket touches, and whether `GLOSSARY.md`/" +
      "`docs/adr/` live at the repo root or per-package."
    );
  }
  return (
    "Single-context repo (no monorepo signals detected: no " +
    "`pnpm-workspace.yaml`, no `workspaces` field, no populated `packages/*`).\n\n" +
    "```\n/\n├── GLOSSARY.md\n└── docs/adr/\n    ├── 0001-....md\n    └── 0002-....md\n```"
  );
}

async function detectHasWorkspaces(repoRoot: string): Promise<boolean> {
  if (await Bun.file(path.join(repoRoot, "pnpm-workspace.yaml")).exists()) return true;
  const packageJson = Bun.file(path.join(repoRoot, "package.json"));
  if (await packageJson.exists()) {
    try {
      const parsed: unknown = await packageJson.json();
      if (
        isObject(parsed) &&
        (Array.isArray(parsed.workspaces) || typeof parsed.workspaces === "object")
      ) {
        return true;
      }
    } catch {
      /**
       * malformed package.json — treated as no workspaces, not fatal here
       */
    }
  }
  return false;
}

function idExampleFor(idPrefix: string): string {
  return `${idPrefix}-1`;
}

/** Whether `text` still carries a `TODO(emet):` marker. */
function hasTodoMarker(text: string): boolean {
  return TODO_MARKERS.some((marker) => text.includes(marker));
}

/** Splits `text` into heading-led sections; the text before the first heading has the key `""`. */
function splitSections(text: string): { key: string; body: string }[] {
  const sections: { key: string; body: string }[] = [];
  let inFence = false;
  for (const line of text.split("\n")) {
    if (line.startsWith("```")) inFence = !inFence;
    const isHeading = !inFence && /^#{1,6} /.test(line);
    const current = sections.at(-1);
    if (isHeading || current === undefined)
      sections.push({ key: isHeading ? line : "", body: line });
    else current.body += `\n${line}`;
  }
  return sections;
}

/**
 * The freshly `rendered` doc where every section that still carries a
 * `TODO(emet):` marker is replaced by the same section of `existing` once
 * that one has none: an answer already written there survives `--force` and
 * its TODO is not added back.
 */
export function keepFilledSections(rendered: string, existing: string): string {
  const previous = new Map<string, string>();
  for (const { key, body } of splitSections(existing)) {
    if (!previous.has(key)) previous.set(key, body);
  }
  return splitSections(rendered)
    .map(({ key, body }) => {
      const earlier = previous.get(key);
      return hasTodoMarker(body) && earlier !== undefined && !hasTodoMarker(earlier)
        ? earlier
        : body;
    })
    .join("\n");
}

/** What a doc write does: `apply` false only reports the outcome. */
interface DocWriteOptions {
  readonly force: boolean;
  readonly apply: boolean;
}

async function writeIfAbsentOrForced(
  filePath: string,
  rendered: string,
  options: DocWriteOptions,
): Promise<"written" | "skipped-exists"> {
  const file = Bun.file(filePath);
  const exists = await file.exists();
  if (!options.force && exists) return "skipped-exists";
  const content = exists ? keepFilledSections(rendered, await file.text()) : rendered;
  if (options.apply) await Bun.write(filePath, content);
  return "written";
}

const TRACKER_CHOICE_TODO =
  "TODO(emet): no Linear MCP server, GitHub Issues usage or `.scratch/` directory was " +
  "detected, so `tracker.kind` in `emet.config.json` is a placeholder (`github`). Choose a " +
  "tracker by re-running `emet init --force --tracker <linear|github|local>`.";

const DOC_FOOTERS: readonly string[] = [PRODUCT, LEGACY_PRODUCT].map(
  (name) => `Generated by \`${name} init\``,
);

/**
 * Docs shared with `setup-matt-pocock-skills` (`issue-tracker.md`,
 * `domain.md`, `triage-labels.md`): emet's content lives between the
 * `emet:begin`/`emet:end` markers and nothing outside them is ever touched.
 * A file written by an older emet (footer, no markers) is left alone rather
 * than duplicated.
 */
async function writeSharedDoc(
  filePath: string,
  rendered: string,
  options: DocWriteOptions,
): Promise<"written" | "updated" | "skipped-legacy"> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    if (options.apply) await Bun.write(filePath, upsertEmetSection("", rendered));
    return "written";
  }
  const existing = await file.text();
  const hasMarkers = existing.includes(EMET_BEGIN_MARKER) || existing.includes(LEGACY_BEGIN_MARKER);
  if (!hasMarkers && DOC_FOOTERS.some((footer) => existing.includes(footer))) {
    return "skipped-legacy";
  }
  const section =
    options.force && hasMarkers ? keepFilledSections(rendered, emetSectionOf(existing)) : rendered;
  if (options.apply) await Bun.write(filePath, upsertEmetSection(existing, section));
  return "updated";
}

/**
 * For the `local` tracker: appends `.emet/` (runtime state) and `.scratch/`
 * (the unversioned tracker root) unless an equivalent rule is already there.
 * Returns the file content unchanged when both are present.
 */
function appendLocalTrackerIgnores(existing: string, lines: readonly string[]): string {
  const trimmed = new Set(lines.map((line) => line.trim()));
  const missing: string[] = [];
  const runDirRules = [RUN_DIR].flatMap((dir) => [dir, `${dir}/`, `${dir}/*`]);
  if (!runDirRules.some((rule) => trimmed.has(rule))) {
    missing.push(`${RUN_DIR}/`);
  }
  if (![".scratch", ".scratch/"].some((rule) => trimmed.has(rule))) {
    missing.push(".scratch/");
  }
  if (missing.length === 0) return existing;
  const block = ["# emet: runtime state and the local tracker are not versioned.", ...missing, ""];
  const head = existing.length > 0 ? `${existing.replace(/\n+$/, "\n")}\n` : "";
  return `${head}${block.join("\n")}`;
}

/**
 * Ignores emet's runtime state under `.emet/` (reviewer output such as
 * `review-<runId>.md`) for every tracker. For `local` it also ignores
 * `.scratch/` and no longer un-ignores `.emet/tickets/`; other trackers
 * keep the legacy un-ignore of `.emet/tickets/`. Refuses rather than silently
 * doing nothing useful if a broader existing rule (a bare `.emet` or
 * `.emet/` line) would still shadow the un-ignore — that combination needs
 * a human to resolve, not a guess about which line to remove.
 */
async function ensureEmetStateGitignore(repoRoot: string, tracker: TrackerKind): Promise<string[]> {
  const gitignorePath = path.join(repoRoot, ".gitignore");
  const file = Bun.file(gitignorePath);
  const existing = (await file.exists()) ? await file.text() : "";
  const lines = existing.split("\n");
  const warnings: string[] = [];

  if (tracker === "local") {
    await Bun.write(gitignorePath, appendLocalTrackerIgnores(existing, lines));
    return warnings;
  }

  const shadowingRule = lines.find((line) =>
    [RUN_DIR].some((dir) => line.trim() === dir || line.trim() === `${dir}/`),
  );
  if (shadowingRule) {
    warnings.push(
      `.gitignore already has a blanket "${shadowingRule.trim()}" rule that would ` +
        `shadow an un-ignore for ${RUN_DIR}/tickets/ — resolve this by hand; the ` +
        `working pattern is \`${RUN_DIR}/*\` followed by \`!${RUN_DIR}/tickets/\`.`,
    );
    return warnings;
  }

  const alreadyPresent = lines.some((line) =>
    [RUN_DIR].some((dir) => line.trim() === `!${dir}/tickets/`),
  );
  if (alreadyPresent) return warnings;

  const block = [
    "",
    "# emet local tracker: tickets are versioned, tracker state is not.",
    `${RUN_DIR}/*`,
    `!${RUN_DIR}/tickets/`,
    "",
  ];
  const updated =
    existing.length > 0 ? `${existing.replace(/\n+$/, "\n")}${block.join("\n")}` : block.join("\n");
  await Bun.write(gitignorePath, updated);
  return warnings;
}

/** Idempotent — `gh label create --force` overwrites color/description on an
 * existing label rather than erroring, matching the plan's "init is the only
 * point where it touches the remote" design. Failures (no `gh`, not
 * authenticated, insufficient permissions) are reported, never fatal to the
 * rest of `init`. */
async function ensureGithubStateLabels(repoRoot: string): Promise<string[]> {
  const labels: { name: string; color: string; description: string }[] = [
    { name: "status:todo", color: "ededed", description: "emet: not started" },
    {
      name: "status:in-progress",
      color: "fbca04",
      description: "emet: a worker is on this",
    },
    {
      name: "status:in-review",
      color: "0e8a16",
      description: "emet: PR open, awaiting merge",
    },
  ];
  const failures: string[] = [];
  for (const label of labels) {
    const result =
      // oxlint-disable-next-line eslint/no-await-in-loop -- git and gh calls stay sequential to keep output and side effects ordered
      await Bun.$`gh label create ${label.name} --color ${label.color} --description ${label.description} --force`
        .cwd(repoRoot)
        .nothrow()
        .quiet();
    if (result.exitCode !== 0) {
      failures.push(`${label.name}: ${result.stderr.toString().trim()}`);
    }
  }
  return failures;
}

export interface InitOptions {
  readonly force: boolean;
  readonly trackerOverride: TrackerKind | null;
  readonly afterSpecOverride: AfterSpecMode | null;
  readonly linearTeamOverride: string | null;
  readonly linearProjectOverride: string | null;
  readonly trunkOverride: string | null;
  readonly checkCommandsOverride: readonly string[] | null;
  readonly schemaPathsOverride: readonly string[] | null;
  readonly dryRun: boolean;
}

/** A bad `emet init` argument: reported as one line and exit code 2. */
export class InitUsageError extends EmetError {
  constructor(message: string) {
    super("usage", message, "Run `emet init --help` for the accepted flags.", exitCodes.usage);
  }
}

function flagValues(argv: readonly string[], flag: string): string[] {
  const values: string[] = [];
  for (const [index, token] of argv.entries()) {
    const value = argv[index + 1];
    if (token === flag && value !== undefined) values.push(value);
  }
  return values;
}

function choiceOf<Choice extends string>(
  argv: readonly string[],
  flag: string,
  choices: readonly Choice[],
): Choice | null {
  const raw = flagValues(argv, flag).at(-1);
  if (raw === undefined) return null;
  const match = choices.find((choice) => choice === raw);
  if (match === undefined) {
    throw new InitUsageError(
      `emet init: ${flag} must be one of ${choices.join("|")}, got "${raw}"`,
    );
  }
  return match;
}

function textOf(argv: readonly string[], flag: string): string | null {
  const raw = flagValues(argv, flag).at(-1)?.trim();
  if (raw === undefined) return null;
  if (raw === "") throw new InitUsageError(`emet init: ${flag} needs a non-empty value`);
  return raw;
}

export function parseInitArguments(argv: readonly string[]): InitOptions {
  const checkCommands = flagValues(argv, "--check-cmd")
    .map((command) => command.trim())
    .filter((command) => command !== "");
  const schemaPaths = flagValues(argv, "--schema-paths").flatMap((value) => splitList(value, ","));
  return {
    force: argv.includes("--force"),
    trackerOverride: choiceOf(argv, "--tracker", TRACKER_CHOICES),
    afterSpecOverride: choiceOf(argv, "--after-spec", AFTER_SPEC_CHOICES),
    linearTeamOverride: textOf(argv, "--linear-team"),
    linearProjectOverride: textOf(argv, "--linear-project"),
    trunkOverride: textOf(argv, "--trunk"),
    checkCommandsOverride: argv.includes("--check-cmd") ? checkCommands : null,
    schemaPathsOverride: argv.includes("--schema-paths") ? schemaPaths : null,
    dryRun: argv.includes("--dry-run"),
  };
}

/**
 * The Agent host an existing config selects, read before `--force` rewrites
 * it; Claude Code when there is no readable config yet.
 */
async function resolveInitAgentHost(repoRoot: string): Promise<AgentHost> {
  const loaded = await loadForgeConfig(repoRoot);
  return agentHostOfConfig(loaded.status === "ok" ? loaded.config : DEFAULT_FORGE_CONFIG);
}

/**
 * The `agentHost` and `codex` keys of an existing config, read raw so
 * `--force` carries the user's Agent host choice into the rewritten file
 * instead of silently reverting the repo to Claude Code.
 */
async function readPreservedHostKeys(configPath: string): Promise<Record<string, unknown>> {
  const file = Bun.file(configPath);
  if (!(await file.exists())) return {};
  try {
    const parsed: unknown = await file.json();
    if (typeof parsed !== "object" || parsed === null) return {};
    const preserved: Record<string, unknown> = {};
    for (const key of ["agentHost", "codex"] as const) {
      const value: unknown = Reflect.get(parsed, key);
      if (value !== undefined) preserved[key] = value;
    }
    return preserved;
  } catch {
    return {};
  }
}

/** What `emet init` needs from its host: the terminal state and, for tests, an environment. */
export interface InitHost extends ModeStreams {
  readonly stdin: ModeStreams["stdin"] & Readable;
  readonly stderr: ModeStreams["stderr"] & Writable;
  readonly env?: Env;
}

/** What a repo's existing config already answers; only read under `--force`. */
interface ExistingAnswers {
  readonly answers: Partial<InitAnswers>;
  readonly idPrefix: string | null;
  readonly config: RawConfig | undefined;
}

function textAt(config: RawConfig, dotted: string): string | undefined {
  const value = readPath(config, dotted);
  return typeof value === "string" && value !== "" ? value : undefined;
}

function listAt(config: RawConfig, dotted: string): string[] | undefined {
  const value = readPath(config, dotted);
  return Array.isArray(value) && value.every((item) => typeof item === "string")
    ? value
    : undefined;
}

function readExistingConfig(repoRoot: string): RawConfig | undefined {
  try {
    return readConfig(repoRoot);
  } catch {
    return undefined;
  }
}

function existingAnswersOf(config: RawConfig | undefined): ExistingAnswers {
  if (config === undefined) return { answers: {}, idPrefix: null, config };
  const tracker = TRACKER_CHOICES.find((kind) => kind === textAt(config, "tracker.kind"));
  const afterSpec = AFTER_SPEC_CHOICES.find((mode) => mode === textAt(config, "handoff.afterSpec"));
  const trunk = textAt(config, "repo.trunk");
  const checkCommands = listAt(config, "commands.selfCheck");
  const schemaPaths = listAt(config, "schema.ownedPaths");
  const idPrefix = /^\^([A-Za-z0-9]+)-/.exec(textAt(config, "ticket.idPattern") ?? "")?.[1] ?? null;
  return {
    answers: {
      ...(tracker === undefined ? {} : { tracker }),
      ...(afterSpec === undefined ? {} : { afterSpec }),
      ...(trunk === undefined ? {} : { trunk }),
      ...(checkCommands === undefined ? {} : { checkCommands }),
      ...(schemaPaths === undefined ? {} : { schemaPaths }),
    },
    idPrefix,
    config,
  };
}

/** The answers the flags give; a question with an entry here is never asked. */
function presetOf(options: InitOptions): Partial<InitAnswers> {
  return {
    ...(options.trackerOverride === null ? {} : { tracker: options.trackerOverride }),
    ...(options.linearTeamOverride === null ? {} : { linearTeam: options.linearTeamOverride }),
    ...(options.linearProjectOverride === null
      ? {}
      : { linearProject: options.linearProjectOverride }),
    ...(options.trunkOverride === null ? {} : { trunk: options.trunkOverride }),
    ...(options.checkCommandsOverride === null
      ? {}
      : { checkCommands: options.checkCommandsOverride }),
    ...(options.afterSpecOverride === null ? {} : { afterSpec: options.afterSpecOverride }),
    ...(options.schemaPathsOverride === null ? {} : { schemaPaths: options.schemaPathsOverride }),
  };
}

function promptModeFor(env: Env): PromptMode {
  return Reflect.get(env, "ACCESSIBLE") === "1" ? "accessible" : "clack";
}

const LINEAR_INTRO_TODO =
  "TODO(emet): fill in this workspace's team key and project name below (`emet\ninit` detected a Linear MCP server in `.mcp.json` but can't read your\nworkspace's team/project settings over MCP without making live calls during\n`init`).\n\n";

/** The Linear lines of the issue-tracker doc: the answer, or the `TODO(emet):` marker that asks for it. */
function linearVars(answers: InitAnswers): Record<string, string> {
  const team = answers.linearTeam;
  const project = answers.linearProject;
  return {
    LINEAR_INTRO: team !== null && project !== null ? "" : LINEAR_INTRO_TODO,
    LINEAR_TEAM: team === null ? "TODO(emet) `<key>`." : `\`${team}\`.`,
    LINEAR_PROJECT:
      project === null
        ? "TODO(emet) — does a Linear project named after this repo already exist? Put its name here."
        : `\`${project}\`.`,
  };
}

/** One doc `emet init` renders. */
interface PlannedDoc {
  readonly target: string;
  readonly rendered: string;
  readonly shared: boolean;
}

function renderDocs(
  answers: InitAnswers,
  vars: Readonly<Record<string, string>>,
  trackerNeedsChoice: boolean,
): PlannedDoc[] {
  const owned = answers.schemaPaths;
  const planned = [
    { template: "emet.md.tpl", target: "emet.md", shared: false, note: "" },
    {
      template: `issue-tracker-${answers.tracker}.md.tpl`,
      target: "issue-tracker.md",
      shared: true,
      note: trackerNeedsChoice ? `${TRACKER_CHOICE_TODO}\n\n` : "",
    },
    {
      template: `triage-labels-${answers.tracker}.md.tpl`,
      target: "triage-labels.md",
      shared: true,
      note: "",
    },
    { template: "domain.md.tpl", target: "domain.md", shared: true, note: "" },
  ];
  return planned.map(({ template, target, shared, note }) => {
    const templateText =
      owned.length > 0
        ? readTemplate(template).replace(SCHEMA_OWNERSHIP_TODO, schemaOwnershipSection(owned))
        : readTemplate(template);
    return { target, shared, rendered: note + substituteTemplate(templateText, vars) };
  });
}

/** What the questions default to, from the existing config under `--force` and from detection. */
interface Defaults {
  readonly answers: InitAnswers;
  readonly trackerUnknown: boolean;
  readonly trunkDetected: boolean;
  readonly idPrefix: string;
  readonly packageManager: PackageManager;
  readonly hasWorkspaces: boolean;
}

async function collectDefaults(
  repoRoot: string,
  options: InitOptions,
  existing: ExistingAnswers,
): Promise<Defaults> {
  const packageManager = await detectPackageManager(repoRoot);
  const detectedTrunk = await detectTrunk(repoRoot);
  const detectedTracker = await detectTrackerKind(repoRoot);
  const known = existing.answers;
  return {
    answers: {
      tracker: options.trackerOverride ?? known.tracker ?? detectedTracker ?? "github",
      linearTeam: null,
      linearProject: null,
      trunk: known.trunk ?? detectedTrunk ?? "main",
      checkCommands: known.checkCommands ?? (await detectSelfCheck(repoRoot, packageManager)),
      afterSpec: known.afterSpec ?? (await detectAfterSpec(repoRoot)),
      schemaPaths: known.schemaPaths ?? detectOwnedPaths(repoRoot),
    },
    trackerUnknown:
      options.trackerOverride === null && known.tracker === undefined && detectedTracker === null,
    trunkDetected: detectedTrunk !== null || known.trunk !== undefined,
    idPrefix: existing.idPrefix ?? deriveIdPrefix(path.basename(repoRoot)),
    packageManager,
    hasWorkspaces: await detectHasWorkspaces(repoRoot),
  };
}

/** The answers for a run with no prompts: the flags first, then the defaults. */
function answersWithoutPrompts(defaults: InitAnswers, preset: Partial<InitAnswers>): InitAnswers {
  const tracker = preset.tracker ?? defaults.tracker;
  return {
    tracker,
    linearTeam: tracker === "linear" ? (preset.linearTeam ?? null) : null,
    linearProject: tracker === "linear" ? (preset.linearProject ?? null) : null,
    trunk: preset.trunk ?? defaults.trunk,
    checkCommands: preset.checkCommands ?? defaults.checkCommands,
    afterSpec: preset.afterSpec ?? defaults.afterSpec,
    schemaPaths: preset.schemaPaths ?? defaults.schemaPaths,
  };
}

/** What the interview suggests for the Linear questions and whether it confirms before writing. */
interface InterviewHints {
  readonly idPrefix: string;
  readonly repoName: string;
  readonly confirm: boolean;
  readonly rerunFlags: readonly string[];
}

/** Asks the questions, shows the summary and confirms; `null` means cancelled and nothing is written. */
async function interview(
  adapter: PromptAdapter,
  defaults: InitAnswers,
  preset: Partial<InitAnswers>,
  hints: InterviewHints,
): Promise<InitAnswers | null> {
  const asked = await askInitQuestions(
    { ...defaults, linearTeam: hints.idPrefix, linearProject: hints.repoName },
    adapter,
    preset,
  );
  if (isCancelled(asked)) return null;
  await adapter.note("Summary", summarizeAnswers(asked));
  if (hints.confirm) {
    const confirmed = await adapter.confirm({
      message: "Write these files?",
      flag: "--yes",
      initialValue: true,
    });
    if (isCancelled(confirmed) || !confirmed) return null;
  }
  console.log("Run this again without prompts:");
  console.log(`  ${equivalentCommand(asked, hints.rerunFlags)}`);
  return asked;
}

/** The answers to write, asked when a person can answer; `null` means cancelled. */
async function resolveAnswers(
  interactive: boolean,
  host: InitHost,
  env: Env,
  defaults: Defaults,
  options: InitOptions,
  repoRoot: string,
): Promise<InitAnswers | null> {
  const preset = presetOf(options);
  if (!interactive) return answersWithoutPrompts(defaults.answers, preset);
  const adapter = createPromptAdapter(promptModeFor(env), {
    input: host.stdin,
    output: host.stderr,
  });
  try {
    return await interview(adapter, defaults.answers, preset, {
      idPrefix: defaults.idPrefix,
      repoName: path.basename(repoRoot),
      confirm: !options.dryRun,
      rerunFlags: [...(options.force ? ["--force"] : []), ...(options.dryRun ? ["--dry-run"] : [])],
    });
  } finally {
    adapter.close();
  }
}

/** Whether `--force` may keep the existing `ticket` section: same tracker and no new Linear team. */
function keepsExistingTicket(
  options: InitOptions,
  existing: ExistingAnswers,
  answers: InitAnswers,
): boolean {
  if (!options.force || existing.config === undefined) return false;
  if (existing.answers.tracker !== answers.tracker) return false;
  if (answers.linearTeam !== null && answers.linearTeam !== existing.idPrefix) return false;
  return isObject(readPath(existing.config, "ticket"));
}

/** Whether `--force` may keep the existing `tracker` and `worktree` answers: the tracker did not change. */
function keepsExistingTracker(
  options: InitOptions,
  existing: ExistingAnswers,
  answers: InitAnswers,
): boolean {
  if (!options.force || existing.config === undefined) return false;
  return (
    existing.answers.tracker === answers.tracker && isObject(readPath(existing.config, "tracker"))
  );
}

/** The generated tracker section with every key the existing one already sets laid over it. */
function mergeKeptTracker(
  generated: Record<string, unknown>,
  existing: unknown,
): Record<string, unknown> {
  if (!isObject(existing)) return generated;
  const merged: Record<string, unknown> = { ...generated };
  for (const [key, value] of Object.entries(existing)) {
    const base = merged[key];
    merged[key] = isObject(base) && isObject(value) ? mergeKeptTracker({ ...base }, value) : value;
  }
  return merged;
}

/** The existing `worktree` section when `--force` keeps the answers, else `undefined`. */
function keptWorktree(
  options: InitOptions,
  existing: ExistingAnswers,
  answers: InitAnswers,
): Record<string, unknown> | undefined {
  if (!keepsExistingTracker(options, existing, answers)) return undefined;
  const kept = readPath(existing.config ?? {}, "worktree");
  return isObject(kept) ? { ...kept } : undefined;
}

async function main(options: InitOptions, argv: readonly string[], host: InitHost): Promise<void> {
  const repoRoot = await resolveRepoRoot();
  if (!repoRoot) {
    console.error("emet init: not inside a git repository");
    process.exitCode = 2;
    return;
  }

  const configPath = path.join(repoRoot, CONFIG_FILE);
  const existingConfigPath = [configPath, path.join(repoRoot, LEGACY_CONFIG_FILE)].find(
    (candidate) => existsSync(candidate),
  );
  if (!options.force && existingConfigPath !== undefined) {
    console.error(
      `${BINARY} init: ${existingConfigPath} already exists — pass --force to overwrite.`,
    );
    process.exitCode = 2;
    return;
  }

  const env = host.env ?? snapshotEnv();
  const mode = resolveMode(argv, env, host);
  const existing = existingAnswersOf(options.force ? readExistingConfig(repoRoot) : undefined);
  const collected = await collectDefaults(repoRoot, options, existing);
  const trackerNeedsChoice = collected.trackerUnknown && !mode.interactive;
  if (trackerNeedsChoice && mode.consent !== "assume-yes") {
    console.error(
      `emet init: no issue tracker detected. Pass --tracker ${TRACKER_CHOICES.join("|")} (or --yes to default to github).`,
    );
    process.exitCode = exitCodes.usage;
    return;
  }

  const answers = await resolveAnswers(mode.interactive, host, env, collected, options, repoRoot);
  if (answers === null) {
    process.exitCode = CANCEL_EXIT_CODE;
    return;
  }

  const agentHost = await resolveInitAgentHost(repoRoot);
  const repoBasename = path.basename(repoRoot);
  const { packageManager, hasWorkspaces } = collected;
  const tracker = answers.tracker;
  const idPrefix = answers.linearTeam ?? collected.idPrefix;
  const apply = !options.dryRun;

  const detected: DetectedRepoInfo = {
    repoName: repoBasename,
    packageManager,
    trunk: answers.trunk,
    trunkWasDetected: collected.trunkDetected || options.trunkOverride !== null,
    tracker,
    idPrefix,
    selfCheck: answers.checkCommands,
    hasRemote: await detectHasRemote(repoRoot),
    afterSpec: answers.afterSpec,
  };

  const config = buildForgeConfig(detected);
  const ownedPaths = answers.schemaPaths;
  const existingTicket =
    existing.config !== undefined && keepsExistingTicket(options, existing, answers)
      ? { ticket: readPath(existing.config, "ticket") }
      : {};
  const configJson = {
    $schema: CONFIG_SCHEMA_URL,
    "//":
      `Generated by \`emet init\` on ${new Date().toISOString().slice(0, 10)}. ` +
      "Every value below is either autodetected or a built-in default — review " +
      "before relying on it, especially repo.trunk if it was not detected (see " +
      "the summary this command printed). `commands` is prose-only (see the " +
      "schema) — the /emet command reads it directly, this CLI never does.",
    ...config,
    ...existingTicket,
    review: { highRiskPaths: [...config.review.highRiskPaths] },
    ...(ownedPaths.length > 0 ? { schema: { ownedPaths } } : {}),
    ...(await readPreservedHostKeys(configPath)),
    tracker: keepsExistingTracker(options, existing, answers)
      ? mergeKeptTracker(buildTrackerConfig(detected), readPath(existing.config ?? {}, "tracker"))
      : buildTrackerConfig(detected),
    commands: { selfCheck: detected.selfCheck },
    worktree: keptWorktree(options, existing, answers) ?? {
      bootstrap: defaultBootstrap(packageManager),
    },
  };
  if (apply) await Bun.write(configPath, `${JSON.stringify(configJson, null, 2)}\n`);

  const vars: Record<string, string> = {
    REPO_NAME: detected.repoName,
    TRACKER_KIND: detected.tracker,
    ID_PATTERN: config.ticket.idPattern,
    ID_PREFIX: detected.idPrefix,
    ID_EXAMPLE: idExampleFor(detected.idPrefix),
    BRANCH_PREFIX: config.ticket.branchPrefix,
    SELF_CHECK_SECTION: selfCheckSection(detected.selfCheck),
    MONOREPO_SECTION: monorepoSection(hasWorkspaces),
    DATE: new Date().toISOString().slice(0, 10),
    ...linearVars(answers),
  };

  const docsAgentsDirectory = path.join(repoRoot, "docs", "agents");
  if (apply) await Bun.$`mkdir -p ${docsAgentsDirectory}`.quiet();

  const results: string[] = [];
  const writeOptions = { force: options.force, apply };
  for (const { target, rendered, shared } of renderDocs(answers, vars, trackerNeedsChoice)) {
    const targetPath = path.join(docsAgentsDirectory, target);
    const write = shared
      ? writeSharedDoc(targetPath, rendered, writeOptions)
      : writeIfAbsentOrForced(targetPath, rendered, writeOptions);
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
    const outcome = await write;
    results.push(`docs/agents/${target}: ${outcome}`);
  }

  const warnings: string[] = [];
  if (!detected.trunkWasDetected) {
    warnings.push(
      `repo.trunk: could not resolve origin/HEAD's symref — defaulted to "main". ` +
        "Run `git remote set-head origin --auto` if that's wrong, then re-run " +
        "`emet init --force`.",
    );
  }
  if (apply) {
    warnings.push(...(await ensureEmetStateGitignore(repoRoot, detected.tracker)));
    if (detected.tracker === "github") {
      const labelFailures = await ensureGithubStateLabels(repoRoot);
      if (labelFailures.length > 0) {
        warnings.push(
          `could not create tracker.github status labels (create them by hand): ${labelFailures.join("; ")}`,
        );
      }
    }
  }

  const dependencyProbes = createDependencyProbes(agentHost);
  const dependencyChecks = await checkDependencies({
    tracker,
    repoRoot,
    host: agentHost,
    probes: dependencyProbes,
  });
  const engramProbe = await dependencyProbes.engram?.();
  const engramCheck = engramProbe === undefined ? null : classifyEngram(engramProbe);

  console.log(`emet init${apply ? "" : " (dry run)"} — ${repoRoot}`);
  console.log(`  package manager: ${packageManager}`);
  console.log(
    `  trunk: ${answers.trunk}${detected.trunkWasDetected ? "" : " (default — not detected)"}`,
  );
  console.log(`  tracker: ${tracker}${options.trackerOverride ? " (--tracker override)" : ""}`);
  console.log(`  ticket id prefix: ${idPrefix}`);
  console.log("");
  for (const line of results) console.log(`  ${line}`);
  if (!apply) {
    console.log(`\nChanges to ${CONFIG_FILE}:`);
    console.log(
      existing.config === undefined || Object.keys(existing.config).length === 0
        ? serializeConfig(configJson)
            .trimEnd()
            .split("\n")
            .map((line) => `+ ${line}`)
            .join("\n")
        : renderDiff(existing.config, configJson),
    );
    console.log("\nDry run: nothing was written.");
  }
  if (warnings.length > 0) {
    console.log("\nWarnings:");
    for (const warning of warnings) console.log(`  - ${warning}`);
  }
  const dependencyNotes = dependencyChecks.filter((check) => check.status !== "satisfied");
  const limitations = dependencyChecks.flatMap((check) =>
    check.status === "satisfied" && check.limitation !== null ? [check.limitation] : [],
  );
  if (dependencyNotes.length > 0 || limitations.length > 0) {
    console.log("\nDependencies:");
    for (const check of dependencyNotes) {
      console.log(`  - ${formatDependencyCheck(check, "      ")}`);
    }
    for (const limitation of limitations) console.log(`  - note: ${limitation}`);
  }
  if (engramCheck !== null && engramCheck.status !== "satisfied") {
    console.log(`\nRecommended:\n  - ${formatDependencyCheck(engramCheck, "      ")}`);
  }
  if (apply) {
    console.log(
      "\nNext: fill in every TODO(emet): marker under docs/agents/ — run `emet config` for the settings and `emet init` for the questions; `emet preflight` refuses to dispatch while one remains.",
    );
  }
}

export async function run(argv: string[], host: InitHost = process): Promise<void> {
  try {
    const options = parseInitArguments(argv);
    await main(options, argv, host);
  } catch (error: unknown) {
    process.exitCode = reportCaught(error, Number(process.exitCode ?? 1));
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
