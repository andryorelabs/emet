import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statfsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { type AgentHost, claudeHost } from "./agenthost";
import { embeddedTree, type TreeSource } from "./assets";
import {
  codexModelsCachePaths,
  listedCodexModels,
  resolveCodexModel,
  type CodexRole,
} from "./codex-models";
import {
  loadForgeConfig,
  type ForgeConfig,
  type LandingMode,
  type LandingUnit,
  type TrackerKind,
} from "./config";
import {
  agentHostOfConfig,
  checkDependencies,
  classifyClaudePluginProbe,
  classifyAgentBrowser,
  classifyEngram,
  classifyForgeAgentsProbe,
  createDependencyProbes,
  formatDependencyCheck,
  resolveBinaryOnPath,
  type DependencyCheck,
  type DependencyProbes,
} from "./dependencies";
import { readEnv, type Env } from "./env";
import { reportCaught } from "./errors";
import { findEmetHookPositions } from "./hooks-merge";
import {
  AGENTS_DOC,
  BINARY,
  CONFIG_FILE,
  LEGACY_AGENTS_DOC,
  LEGACY_CONFIG_FILE,
  LEGACY_PRODUCT,
  LEGACY_RUN_DIR,
  legacyStateDir,
  PRODUCT,
  resolveConfigPath,
  stateDir,
} from "./names";
import { isObject } from "./narrow";
import { DEPRECATED_CONFIG_FIELDS, findTodoMarkersInDocsAgents } from "./preflight";
import { present } from "./present";
import { computeAutoMaxLiveWorkers, readHostResources } from "./resources";
import { promptDestinationOf, rewritePrompt } from "./self-host-claude";
import { readInstallState } from "./self-install";
import {
  checkSkillsContract,
  findPluginByName,
  listInstalledPlugins,
  type InstalledPlugin,
} from "./skills";
import { listOccupiedSlots, resolveLegacySlotsDirectory } from "./slots";

/**
 * `emet doctor` — a read-only fleet sweep. `emet preflight` answers "is
 * dispatch safe right now" for one repo you're standing in; this answers
 * "is `/emet` even set up correctly" across every repo you point it at
 * (e.g. `emet doctor ~/code/*`, shell-glob-expanded before this ever sees
 * argv). Never writes anything, never requires a git repo it's told to
 * check to exist — a path that isn't a repo, or a repo with no
 * `emet.config.json` at all, is a normal, reportable finding, not a crash.
 *
 * Also reports third-party dependency findings (see `dependencies.ts`): the
 * mattpocock-skills plugin and the `forge-worker`/`forge-reviewer` agents in
 * `~/.claude/agents/` (both global — one repo-independent finding each,
 * printed once for the whole sweep, not per repo) and, per repo, `gh` or the
 * Linear MCP server when that repo's `tracker.kind` calls for it. Unlike
 * `preflight`, an `unsatisfied` finding here never blocks anything — this
 * command only ever reports.
 */

const AGENTS_DOC_NAME = path.basename(AGENTS_DOC);
const LEGACY_AGENTS_DOC_NAME = path.basename(LEGACY_AGENTS_DOC);
const REQUIRED_DOCS = [AGENTS_DOC_NAME, "issue-tracker.md", "triage-labels.md", "domain.md"];

export interface RepoDoctorReport {
  readonly path: string;
  readonly isGitRepo: boolean;
  readonly hasConfig: boolean;
  readonly configError: string | null;
  readonly missingDocs: readonly string[];
  readonly todoMarkers: readonly string[];
  readonly selfCheckIssues: readonly string[];
  /** This repo's declared tracker, straight from its config — `null` when
   * absent, which is also why tracker-scoped dependency findings below may
   * be empty even for a repo that actually needs `gh` or Linear. */
  readonly trackerKind: TrackerKind | null;
  /** Repo-scoped dependency findings only (`gh`, Linear) — the plugin check
   * is global and printed once, not per repo; see {@link auditFleet}. */
  readonly dependencyFindings: readonly DependencyCheck[];
  /** Non-`null` only when this repo's `concurrency.maxLiveWorkers` is a
   * pinned number lower than what this HOST could auto-compute
   * (`resources.ts`'s `computeAutoMaxLiveWorkers`) — informational, never
   * part of {@link isReportClean}: a repo may have a deliberate reason to
   * pin it low (a heavier per-worker footprint than the default budget
   * assumes), so this is a nudge toward `"auto"`, not a finding to fix. */
  readonly maxLiveWorkersNote: string | null;
  /** Tracker-target and worktree fork-base findings for this repo — each is a
   * known mismatch (never "could not check"), so any entry dirties the repo. */
  readonly environmentFindings: readonly string[];
  /** Warnings only (never part of {@link isReportClean}): a legacy
   * `CONTEXT.md` without `GLOSSARY.md`, or a deprecated config field that is
   * still set. */
  readonly warnings: readonly string[];
  /** Optional findings that never dirty a repo or change the exit code, e.g.
   * the agent-browser check for a repo that sets `verify.browser`. */
  readonly optionalFindings?: readonly string[];
}

/** A repo is clean if every check came back empty/false-negative — used both
 * to decide the process exit code and to print a one-line "OK" per repo
 * instead of an empty findings list. An `indeterminate` dependency finding
 * (e.g. `gh auth status` timing out) does not dirty a repo — it is something
 * that could not be checked, not something known to be wrong. */
export function isReportClean(report: RepoDoctorReport): boolean {
  if (!report.isGitRepo) return false;
  if (!report.hasConfig) return false;
  if (report.configError !== null) return false;
  return (
    report.missingDocs.length === 0 &&
    report.todoMarkers.length === 0 &&
    report.selfCheckIssues.length === 0 &&
    report.environmentFindings.length === 0 &&
    report.dependencyFindings.every((check) => check.status !== "unsatisfied")
  );
}

/**
 * Which of the four `docs/agents/*.md` files `emet init` generates are
 * missing at this repo root — order matches {@link REQUIRED_DOCS}, not
 * filesystem order, so a report's list is stable across runs.
 */
export function findMissingDocs(existing: ReadonlySet<string>): string[] {
  return REQUIRED_DOCS.filter(
    (doc) =>
      !existing.has(doc) && !(doc === AGENTS_DOC_NAME && existing.has(LEGACY_AGENTS_DOC_NAME)),
  );
}

const DIRECTORY_OPTIONS = new Set(["--cwd", "--prefix", "--dir", "-C"]);

/**
 * Parses `<bun|pnpm|npm> [dir-option] run [dir-option] <script> ...`, where the
 * directory option (`--cwd`, `--prefix`, `--dir`, `-C`, each also as
 * `--opt=<dir>`) points at the package.json the script lives in. Returns null
 * when the command isn't a package-manager `run` invocation.
 */
function parsePackageManagerRun(
  command: string,
): { directory: string | null; script: string } | null {
  const [manager, ...tokens] = command.trim().split(/\s+/);
  if (manager !== "bun" && manager !== "pnpm" && manager !== "npm" && manager !== "yarn") {
    return null;
  }

  let directory: string | null = null;
  let sawRun = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = present(tokens[index]);
    const inlineDirectory = /^(?:--cwd|--prefix|--dir)=(.+)$/.exec(token);
    if (inlineDirectory) {
      directory = present(inlineDirectory[1]);
    } else if (DIRECTORY_OPTIONS.has(token)) {
      directory = tokens[++index] ?? null;
    } else if (token.startsWith("-")) {
      continue;
    } else if (!sawRun) {
      if (token !== "run") return null;
      sawRun = true;
    } else {
      return { directory, script: token };
    }
  }
  return null;
}

/**
 * A `commands.selfCheck` entry "resolves" if either it's a `<packageManager>
 * run <script>` invocation and `package.json` actually declares that
 * script, or its first token is a binary genuinely on `PATH` (checked via
 * Bun Shell's built-in `which` — Bun's shell is its own minimal
 * implementation, not a real POSIX shell, so the usual `command -v` builtin
 * isn't available inside a `Bun.$` template). A command that doesn't parse
 * as either
 * shape is reported as unresolved rather than silently assumed fine —
 * `emet init` never writes anything this check wouldn't recognize, so an
 * unrecognized shape here means a human hand-edited `commands.selfCheck`
 * into something `emet doctor` can't verify, which is itself worth
 * surfacing.
 */
export async function checkSelfCheckCommand(
  repoRoot: string,
  command: string,
  packageManagerScripts: ReadonlySet<string> | null,
): Promise<string | null> {
  const packageRun = parsePackageManagerRun(command);
  if (packageRun) {
    const scripts =
      packageRun.directory === null
        ? packageManagerScripts
        : await readPackageManagerScripts(path.resolve(repoRoot, packageRun.directory));
    if (scripts === null) {
      const where = packageRun.directory === null ? "this repo" : `"${packageRun.directory}"`;
      return `"${command}" looks like a package-manager script, but ${where} has no readable package.json`;
    }
    if (!scripts.has(packageRun.script)) {
      return `"${command}" references package.json script "${packageRun.script}", which doesn't exist`;
    }
    return null;
  }

  const firstToken = command.trim().split(/\s+/)[0];
  if (!firstToken) return `empty command in commands.selfCheck`;
  if (!(await resolveBinaryOnPath(firstToken))) {
    return `"${command}": "${firstToken}" is not on PATH`;
  }
  return null;
}

async function readPackageManagerScripts(repoRoot: string): Promise<ReadonlySet<string> | null> {
  const file = Bun.file(path.join(repoRoot, "package.json"));
  if (!(await file.exists())) return null;
  try {
    const parsed: unknown = await file.json();
    if (!isObject(parsed)) return null;
    const scripts = parsed.scripts;
    if (!isObject(scripts)) return new Set();
    return new Set(Object.keys(scripts));
  } catch {
    return null;
  }
}

/**
 * One warning per {@link DEPRECATED_CONFIG_FIELDS} dotted path that a raw
 * parsed config sets.
 */
export function findDeprecatedConfigFields(rawConfig: unknown): string[] {
  return DEPRECATED_CONFIG_FIELDS.filter((field) => {
    let node: unknown = rawConfig;
    for (const key of field.split(".")) {
      if (!isObject(node) || !(key in node)) return false;
      node = node[key];
    }
    return true;
  }).map((field) => `deprecated config field "${field}" is set; nothing reads it, remove it`);
}

/** Warns about the deprecated `tracker.local.idPrefix` field of a raw parsed config. */
function findLocalTrackerWarnings(rawConfig: unknown): string[] {
  if (!isObject(rawConfig) || !isObject(rawConfig.tracker)) return [];
  const local = rawConfig.tracker.local;
  return isObject(local) && "idPrefix" in local
    ? ["`tracker.local.idPrefix` is deprecated; local ticket ids come from the spec slug"]
    : [];
}

/** Warns when version control tracks any file under `.scratch/`, which must stay unversioned. */
async function findTrackedScratchWarnings(repoRoot: string): Promise<string[]> {
  const listed = await Bun.$`git -C ${repoRoot} ls-files -- .scratch`.nothrow().quiet();
  if (listed.exitCode !== 0 || listed.text().trim() === "") return [];
  return ["`.scratch/` is tracked by git; untrack it with `git rm --cached` and ignore it"];
}

/** Warns when a repo still carries the legacy `CONTEXT.md` without `GLOSSARY.md`. */
export function findGlossaryWarnings(existingFiles: ReadonlySet<string>): string[] {
  return existingFiles.has("CONTEXT.md") && !existingFiles.has("GLOSSARY.md")
    ? ["rename CONTEXT.md to GLOSSARY.md"]
    : [];
}

function resolveConfigFile(repoRoot: string): string {
  return resolveConfigPath(repoRoot)?.path ?? path.join(repoRoot, CONFIG_FILE);
}

/** Lines naming legacy-spelled config, agents doc and run dir present in a repo. */
export function findLegacyNameWarnings(repoRoot: string): string[] {
  const legacyNames = [LEGACY_CONFIG_FILE, LEGACY_AGENTS_DOC, `${LEGACY_RUN_DIR}/`].filter((name) =>
    existsSync(path.join(repoRoot, name)),
  );
  return legacyNames.map((name) => `legacy name ${name} in use; run \`${BINARY} migrate\``);
}

/** A finding when the pre-rename state dir still exists next to (or instead of) the new one. */
export function findLegacyStateDirFindings(env?: Env): string[] {
  const legacy = legacyStateDir(env);
  if (legacy === stateDir(env) || !existsSync(legacy)) return [];
  return [
    `leftover legacy state dir ${legacy}; move its contents to ${stateDir(env)} and delete it`,
  ];
}

const NETWORK_FILESYSTEM_TYPES: ReadonlySet<string> = new Set([
  "nfs",
  "nfs4",
  "cifs",
  "smb3",
  "smbfs",
  "afs",
  "9p",
  "fuse.sshfs",
  "ceph",
  "glusterfs",
  "fuse.glusterfs",
]);

/** The filesystem type of the longest mount point covering `target`, from `/proc/mounts` text. */
export function filesystemTypeOf(target: string, mountsText: string): string | null {
  let best: { mountPoint: string; type: string } | null = null;
  for (const line of mountsText.split("\n")) {
    const [, rawMountPoint, type] = line.split(" ");
    if (rawMountPoint === undefined || type === undefined) continue;
    const mountPoint = rawMountPoint.replaceAll("\\040", " ");
    const covers =
      mountPoint === "/" ||
      target === mountPoint ||
      target.startsWith(mountPoint.endsWith("/") ? mountPoint : `${mountPoint}/`);
    if (covers && (best === null || mountPoint.length >= best.mountPoint.length)) {
      best = { mountPoint, type };
    }
  }
  return best?.type ?? null;
}

/** Reads the mount table; `null` where it does not exist, as on macOS. */
export function readMountsText(file = "/proc/mounts"): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

/**
 * A warning when `stateDir()` sits on a network filesystem, where the
 * journal's single `appendFileSync` is not atomic across hosts. Never part of
 * {@link isReportClean}; other platforms report nothing.
 */
export function findJournalFilesystemFindings(env?: Env, mountsText?: string | null): string[] {
  const mounts = mountsText === undefined ? readMountsText() : mountsText;
  if (mounts === null) return [];
  const directory = stateDir(env);
  const type = filesystemTypeOf(directory, mounts);
  if (type === null || !NETWORK_FILESYSTEM_TYPES.has(type)) return [];
  return [
    `state dir ${directory} is on a network filesystem (${type}); journal appends may interleave or be lost`,
  ];
}

/** The `Journal (warning only)` block, or an empty string when there is nothing to warn about. */
export function formatJournalFindings(findings: readonly string[]): string {
  if (findings.length === 0) return "";
  return `\nJournal (warning only):\n${findings.map((line) => `  - ${line}`).join("\n")}`;
}

/** What {@link findHostWarnings} reads; `null` means unreadable, as on macOS. All of it needs no root. */
export interface HostProbes {
  readonly meminfoText: string | null;
  readonly vmstatText: string | null;
  readonly mountsText: string | null;
  readonly filesystemBytes: (mountPoint: string) => number | null;
}

/** Below the kernel's 50% default for `/tmp`, above the 10% systemd gives `/run`. */
const LARGE_TMPFS_RAM_FRACTION = 0.4;

/** Mounted at 50% of RAM on every Linux host and holds shared memory, not scratch files. */
const IGNORED_TMPFS_MOUNT_POINTS: ReadonlySet<string> = new Set(["/dev/shm"]);

function readProcText(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function readFilesystemBytes(mountPoint: string): number | null {
  try {
    const stats = statfsSync(mountPoint);
    return stats.blocks * stats.bsize;
  } catch {
    return null;
  }
}

function readHostProbes(): HostProbes {
  return {
    meminfoText: readProcText("/proc/meminfo"),
    vmstatText: readProcText("/proc/vmstat"),
    mountsText: readMountsText(),
    filesystemBytes: readFilesystemBytes,
  };
}

function readCounter(text: string | null, name: string): number | null {
  const match = new RegExp(`^${name}:?\\s+(\\d+)`, "m").exec(text ?? "");
  return match ? Number(match[1]) : null;
}

function findLargeTmpfsWarnings(probes: HostProbes): string[] {
  const totalKib = readCounter(probes.meminfoText, "MemTotal");
  if (totalKib === null) return [];
  const totalBytes = totalKib * 1024;
  const mountPoints = (probes.mountsText ?? "").split("\n").flatMap((line) => {
    const [, mountPoint, type] = line.split(" ");
    return mountPoint !== undefined && type === "tmpfs"
      ? [mountPoint.replaceAll("\\040", " ")]
      : [];
  });
  return [...new Set(mountPoints)].flatMap((mountPoint) => {
    if (IGNORED_TMPFS_MOUNT_POINTS.has(mountPoint)) return [];
    const size = probes.filesystemBytes(mountPoint);
    if (size === null || size < totalBytes * LARGE_TMPFS_RAM_FRACTION) return [];
    return [
      `tmpfs ${mountPoint} can grow to ${formatGiB(size)} GiB of ${formatGiB(totalBytes)} GiB RAM; files written there take memory from workers`,
    ];
  });
}

/**
 * Host conditions that get workers killed: no swap, a large tmpfs and kernel
 * OOM kills since boot. Never part of {@link isReportClean}.
 */
export function findHostWarnings(probes: HostProbes = readHostProbes()): string[] {
  const warnings: string[] = [];
  if (readCounter(probes.meminfoText, "SwapTotal") === 0) {
    warnings.push("no swap; the kernel kills processes as soon as RAM runs out");
  }
  warnings.push(...findLargeTmpfsWarnings(probes));
  const oomKills = readCounter(probes.vmstatText, "oom_kill") ?? 0;
  if (oomKills > 0) {
    warnings.push(`the kernel OOM killer has killed ${oomKills} process(es) since boot`);
  }
  return warnings;
}

/** The `Host (warning only)` block, or an empty string when there is nothing to warn about. */
export function formatHostWarnings(warnings: readonly string[]): string {
  if (warnings.length === 0) return "";
  return `\nHost (warning only):\n${warnings.map((line) => `  - ${line}`).join("\n")}`;
}

async function readRawConfig(repoRoot: string): Promise<unknown> {
  try {
    return await Bun.file(resolveConfigFile(repoRoot)).json();
  } catch {
    return null;
  }
}

async function readSelfCheckCommands(repoRoot: string): Promise<string[]> {
  const file = Bun.file(resolveConfigFile(repoRoot));
  if (!(await file.exists())) return [];
  try {
    const parsed: unknown = await file.json();
    if (!isObject(parsed)) return [];
    const commands = parsed.commands;
    if (!isObject(commands)) return [];
    const selfCheck = commands.selfCheck;
    if (!Array.isArray(selfCheck)) return [];
    return selfCheck.filter((entry): entry is string => typeof entry === "string");
  } catch {
    return [];
  }
}

async function isGitRepo(targetPath: string): Promise<boolean> {
  const result = await Bun.$`git -C ${targetPath} rev-parse --show-toplevel`.nothrow().quiet();
  return result.exitCode === 0;
}

/** Flags emet shells out with, per external command. Presence of the binary
 * is not enough: a CLI release that renames or drops one of these breaks a
 * wave mid-flight, so `--help` is the contract being verified. */
const REQUIRED_CLI_FLAGS: readonly {
  readonly label: string;
  readonly command: readonly string[];
  readonly flags: readonly string[];
}[] = [
  { label: "gh issue view", command: ["gh", "issue", "view", "--help"], flags: ["--json"] },
  {
    label: "gh issue edit",
    command: ["gh", "issue", "edit", "--help"],
    flags: ["--add-label", "--remove-label"],
  },
  { label: "gh repo view", command: ["gh", "repo", "view", "--help"], flags: ["--json"] },
];

/** The Agent host's own CLI requirements, one entry per command, labelled by the command minus `--help`. */
function hostCliFlagRequirements(host: AgentHost): (typeof REQUIRED_CLI_FLAGS)[number][] {
  const byCommand = new Map<string, { command: readonly string[]; flags: string[] }>();
  for (const { command, flag } of host.probes.requiredCliFlags) {
    const key = command.join(" ");
    const entry = byCommand.get(key) ?? { command, flags: [] };
    entry.flags.push(flag);
    byCommand.set(key, entry);
  }
  return [...byCommand.values()].map(({ command, flags }) => ({
    label: command.filter((argument) => argument !== "--help").join(" "),
    command,
    flags,
  }));
}

export interface EnvironmentProbes {
  /** `--help` output of the command, or `null` when it could not be run. */
  readonly helpText: (command: readonly string[]) => Promise<string | null>;
  /** `owner/name` per `gh repo view`, or `null` when unavailable. */
  readonly ghRepoNameWithOwner: (repoRoot: string) => Promise<string | null>;
  /** URL of the named git remote, or `null` when it does not exist. */
  readonly remoteUrl: (repoRoot: string, remote: string) => Promise<string | null>;
  /** Full SHA the ref resolves to, or `null` when it does not resolve. */
  readonly resolveRef: (repoRoot: string, ref: string) => Promise<string | null>;
  /** `worktree.baseRef` from the first of repo-local/user settings that sets it. */
  readonly worktreeBaseRef: (repoRoot: string) => Promise<string | null>;
  /** `mergeCommitAllowed` per `gh repo view`, or `undefined` when `gh` is missing or the probe fails. */
  readonly repoMergeCommitAllowed?: (repoRoot: string) => Promise<boolean | undefined>;
  /** Merge methods the trunk's pull-request rule allows, or `undefined` when no rule restricts them or the probe fails. */
  readonly trunkAllowedMergeMethods?: (
    repoRoot: string,
    trunk: string,
  ) => Promise<readonly string[] | undefined>;
}

export function findMissingFlags(helpText: string, flags: readonly string[]): string[] {
  return flags.filter((flag) => !new RegExp(`(^|[\\s,\\[])${flag}(?![\\w-])`).test(helpText));
}

/** One finding per command whose `--help` lacks a required flag. A command
 * that cannot be run at all is reported too: dependency presence is checked
 * elsewhere, but a silent skip here would hide a half-installed CLI. */
export async function checkExternalCliFlags(
  probes: EnvironmentProbes,
  options: { readonly requireGh?: boolean; readonly host?: AgentHost } = {},
): Promise<string[]> {
  const findings: string[] = [];
  const requireGh = options.requireGh ?? true;
  const requirements = [
    ...REQUIRED_CLI_FLAGS,
    ...hostCliFlagRequirements(options.host ?? claudeHost),
  ];
  for (const requirement of requirements) {
    if (!requireGh && requirement.command[0] === "gh") continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
    const helpText = await probes.helpText(requirement.command);
    if (helpText === null) {
      findings.push(
        `\`${requirement.command.join(" ")}\` could not be run — cannot verify ${requirement.flags.join(", ")}`,
      );
      continue;
    }
    const missing = findMissingFlags(helpText, requirement.flags);
    if (missing.length > 0) {
      findings.push(
        `${requirement.label} no longer documents ${missing.join(", ")} in --help — emet relies on it`,
      );
    }
  }
  return findings;
}

export function normalizeGithubSlug(remoteUrl: string): string | null {
  const match = /github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/.exec(remoteUrl.trim());
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

export interface TrackerTargetInput {
  readonly kind: TrackerKind | null;
  readonly ghRepo: string | null;
  readonly remoteUrl: string | null;
  readonly linearTeam: unknown;
}

/** github: the repo `gh` resolves must be the repo the configured remote points
 * at, else tickets get written to the wrong tracker. linear: a team must be
 * declared in `tracker.team`, since the Linear MCP has no ambient repo to infer from. */
export function checkTrackerTarget(input: TrackerTargetInput): string[] {
  if (input.kind === "github") {
    if (input.ghRepo === null || input.remoteUrl === null) return [];
    const remoteSlug = normalizeGithubSlug(input.remoteUrl);
    if (remoteSlug === null) return [];
    if (input.ghRepo.toLowerCase() !== remoteSlug) {
      return [
        `tracker.kind is github but \`gh repo view\` resolves ${input.ghRepo} while the configured remote points at ${remoteSlug} — set the gh default with \`gh repo set-default\``,
      ];
    }
    return [];
  }
  if (input.kind === "linear") {
    if (typeof input.linearTeam !== "string" || input.linearTeam.trim() === "") {
      return ["tracker.kind is linear but tracker.team is not declared in emet.config.json"];
    }
  }
  return [];
}

export interface ForkBaseInput {
  readonly coordinatorHead: string | null;
  readonly harnessBase: string | null;
  readonly baseRefSetting: string | null;
  readonly harnessBaseRef: string;
  readonly host?: AgentHost;
  readonly landingUnit?: LandingUnit;
}

/** The harness forks agent worktrees from `worktree.baseRef` (default: the
 * remote trunk), not from the coordinator's HEAD. A worker forked from a stale
 * base cannot see the ticket's predecessors and merges garbage. Claude-only:
 * the Codex host creates its worktrees itself, so no harness setting applies. */
export function checkWorktreeForkBase(input: ForkBaseInput): string[] {
  if ((input.host ?? claudeHost).name === "codex") return [];
  if (input.baseRefSetting === "head") return [];
  if (input.landingUnit === "spec") {
    return [
      `landing.unit is "spec" but the harness worktree base is not HEAD — set "worktree": { "baseRef": "head" } in .claude/settings.json so workers fork from the tip of the spec branch`,
    ];
  }
  if (input.coordinatorHead === null || input.harnessBase === null) return [];
  if (input.coordinatorHead === input.harnessBase) return [];
  return [
    `harness worktree base ${input.harnessBaseRef} (${input.harnessBase.slice(0, 7)}) != coordinator HEAD (${input.coordinatorHead.slice(0, 7)}) — set "worktree": { "baseRef": "head" } in .claude/settings.json so workers fork from the coordinator's HEAD`,
  ];
}

async function readRawTrackerTeam(repoRoot: string): Promise<unknown> {
  try {
    const parsed: unknown = await Bun.file(resolveConfigFile(repoRoot)).json();
    if (!isObject(parsed)) return undefined;
    const tracker = parsed.tracker;
    return isObject(tracker) ? tracker.team : undefined;
  } catch {
    return undefined;
  }
}

async function runCapture(command: readonly string[], cwd: string): Promise<string | null> {
  try {
    const result = await Bun.$`${command}`.cwd(cwd).nothrow().quiet();
    if (result.exitCode !== 0) return null;
    return result.text().trim();
  } catch {
    return null;
  }
}

/** Repo-scoped settings files first (in the host's order), then the rest, so a repo setting wins over a user one. */
function baseRefCandidates(host: AgentHost, repoRoot: string): string[] {
  const files = host.probes.settingsFiles(os.homedir(), repoRoot);
  const insideRepo = (file: string): boolean => file.startsWith(`${repoRoot}${path.sep}`);
  return [...files.filter(insideRepo), ...files.filter((file) => !insideRepo(file))];
}

async function readBaseRefSetting(
  repoRoot: string,
  host: AgentHost = claudeHost,
): Promise<string | null> {
  const candidates = baseRefCandidates(host, repoRoot);
  for (const candidate of candidates) {
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
      const parsed: unknown = await Bun.file(candidate).json();
      if (!isObject(parsed)) continue;
      const worktree = parsed.worktree;
      if (isObject(worktree)) {
        const baseRef = worktree.baseRef;
        if (typeof baseRef === "string") return baseRef;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function createEnvironmentProbes(host: AgentHost = claudeHost): EnvironmentProbes {
  return {
    helpText: async (command) => {
      if (!command[0] || Bun.which(command[0]) === null) return null;
      try {
        const result = await Bun.$`${command}`.nothrow().quiet();
        const text = `${result.stdout.toString()}${result.stderr.toString()}`;
        return result.exitCode === 0 || text.trim() !== "" ? text : null;
      } catch {
        return null;
      }
    },
    ghRepoNameWithOwner: (repoRoot) =>
      runCapture(
        ["gh", "repo", "view", "--json", "nameWithOwner", "-q", ".nameWithOwner"],
        repoRoot,
      ),
    remoteUrl: (repoRoot, remote) => runCapture(["git", "remote", "get-url", remote], repoRoot),
    resolveRef: (repoRoot, ref) =>
      runCapture(["git", "rev-parse", "--verify", "--quiet", `${ref}^{commit}`], repoRoot),
    worktreeBaseRef: (repoRoot) => readBaseRefSetting(repoRoot, host),
    repoMergeCommitAllowed: async (repoRoot) => {
      const output = await runCapture(
        ["gh", "repo", "view", "--json", "mergeCommitAllowed", "-q", ".mergeCommitAllowed"],
        repoRoot,
      );
      if (output === "true") return true;
      if (output === "false") return false;
      return undefined;
    },
    trunkAllowedMergeMethods: async (repoRoot, trunk) => {
      const output = await runCapture(
        [
          "gh",
          "api",
          `repos/{owner}/{repo}/rules/branches/${trunk}`,
          "--jq",
          '[.[] | select(.type == "pull_request") | .parameters.allowed_merge_methods // empty] | add',
        ],
        repoRoot,
      );
      return parseAllowedMergeMethods(output);
    },
  };
}

async function auditEnvironment(
  repoRoot: string,
  config: {
    readonly trunk: string;
    readonly remote: string;
    readonly kind: TrackerKind | null;
    readonly landingMode: LandingMode;
    readonly landingUnit: LandingUnit;
    readonly host: AgentHost;
  },
  probes: EnvironmentProbes,
): Promise<string[]> {
  const findings: string[] = [];

  findings.push(
    ...checkTrackerTarget({
      kind: config.kind,
      ghRepo: config.kind === "github" ? await probes.ghRepoNameWithOwner(repoRoot) : null,
      remoteUrl: config.kind === "github" ? await probes.remoteUrl(repoRoot, config.remote) : null,
      linearTeam: config.kind === "linear" ? await readRawTrackerTeam(repoRoot) : undefined,
    }),
  );

  const harnessBaseRef =
    config.landingMode === "merge" ? config.trunk : `${config.remote}/${config.trunk}`;
  findings.push(
    ...checkWorktreeForkBase({
      coordinatorHead: await probes.resolveRef(repoRoot, "HEAD"),
      harnessBase: await probes.resolveRef(repoRoot, harnessBaseRef),
      baseRefSetting: await probes.worktreeBaseRef(repoRoot),
      harnessBaseRef,
      host: config.host,
      landingUnit: config.landingUnit,
    }),
  );
  return findings;
}

/** Parses the `allowed_merge_methods` array `gh api` prints; `undefined` when it is absent or malformed. */
export function parseAllowedMergeMethods(output: string | null): readonly string[] | undefined {
  if (output === null || output.length === 0 || output === "null") return undefined;
  try {
    const parsed: unknown = JSON.parse(output);
    if (!Array.isArray(parsed)) return undefined;
    const methods = parsed.filter((entry): entry is string => typeof entry === "string");
    return methods.length > 0 ? methods : undefined;
  } catch {
    return undefined;
  }
}

/** Spec mode lands the spec PR with `landing.specMergeMethod`; warns when the
 * repository settings or the trunk ruleset disallow that method. A missing
 * `gh` or a failed probe gives no finding. */
export async function findMergeCommitWarnings(
  landing: {
    readonly mode: LandingMode;
    readonly unit: LandingUnit;
    readonly specMergeMethod?: string;
  },
  probes: EnvironmentProbes,
  repoRoot: string = process.cwd(),
  trunk?: string,
): Promise<string[]> {
  if (landing.unit !== "spec" || landing.mode !== "pr") return [];
  const method = landing.specMergeMethod ?? "merge";
  const findings: string[] = [];
  if (method === "merge" && probes.repoMergeCommitAllowed !== undefined) {
    let allowed: boolean | undefined;
    try {
      allowed = await probes.repoMergeCommitAllowed(repoRoot);
    } catch {
      allowed = undefined;
    }
    if (allowed === false) {
      findings.push(
        'landing.unit is "spec" but GitHub disallows merge commits on this repository — enable "Allow merge commits" in the repository settings, set landing.specMergeMethod to "squash" or "rebase", or set landing.unit to "wave"',
      );
    }
  }
  if (trunk !== undefined && probes.trunkAllowedMergeMethods !== undefined) {
    let methods: readonly string[] | undefined;
    try {
      methods = await probes.trunkAllowedMergeMethods(repoRoot, trunk);
    } catch {
      methods = undefined;
    }
    if (methods !== undefined && !methods.includes(method)) {
      findings.push(
        `landing.specMergeMethod is "${method}" but the ${trunk} ruleset only allows ${methods.join(", ")} — set landing.specMergeMethod to one of them, or set landing.unit to "wave"`,
      );
    }
  }
  return findings;
}

/** Warns, only when `specs.enabled`, if `specs.dir` is gitignored or is a file.
 * A missing directory is fine: `emet spec-merge` creates it. */
export function findSpecsWarnings(config: ForgeConfig, root: string): string[] {
  if (!config.specs.enabled) return [];
  const findings: string[] = [];
  const specsPath = path.join(root, config.specs.dir);
  if (existsSync(specsPath) && !statSync(specsPath).isDirectory()) {
    findings.push(`specs.dir "${config.specs.dir}" exists but is not a directory`);
  }
  const ignored = Bun.spawnSync(["git", "-C", root, "check-ignore", "-q", "--", config.specs.dir]);
  if (ignored.exitCode === 0) {
    findings.push(
      `specs.dir "${config.specs.dir}" is gitignored, so living specs cannot be committed; remove it from .gitignore`,
    );
  }
  return findings;
}

/** Audits one path. Never throws — every failure mode (not a repo, no
 * config, malformed config, missing docs) is a field on the returned
 * report, not an exception, so a fleet sweep over many paths never aborts
 * partway through on one bad repo.
 *
 * `probes` is required, not optional: an optional parameter that silently
 * skips the dependency checks when omitted is exactly the kind of implicit
 * default this repo avoids, and it would let a test "forget" the stub and
 * accidentally shell out to real binaries. Callers needing no dependency
 * checks at all still pass `createDependencyProbes()` or a stub explicitly.
 */
export async function auditRepo(
  targetPath: string,
  probes: DependencyProbes,
  environment: EnvironmentProbes,
): Promise<RepoDoctorReport> {
  const absolutePath = path.resolve(targetPath);

  if (!(await isGitRepo(absolutePath))) {
    return {
      path: absolutePath,
      isGitRepo: false,
      hasConfig: false,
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
  }

  const configResult = await loadForgeConfig(absolutePath);
  const hasConfig = configResult.status === "ok";
  const configError = configResult.status === "malformed" ? configResult.reason : null;
  const trackerKind = configResult.status === "ok" ? configResult.config.tracker.kind : null;

  let maxLiveWorkersNote: string | null = null;
  if (configResult.status === "ok") {
    const pinned = configResult.config.concurrency.maxLiveWorkers;
    if (pinned !== "auto") {
      const autoCap = computeAutoMaxLiveWorkers(readHostResources());
      if (pinned < autoCap) {
        maxLiveWorkersNote = `concurrency.maxLiveWorkers is pinned at ${pinned}, below what this host could auto-compute (${autoCap}) — consider "auto" unless ${pinned} is deliberate`;
      }
    }
  }

  const environmentFindings =
    configResult.status === "ok"
      ? await auditEnvironment(
          absolutePath,
          {
            ...configResult.config.repo,
            kind: trackerKind,
            landingMode: configResult.config.landing.mode,
            landingUnit: configResult.config.landing.unit,
            host: agentHostOfConfig(configResult.config),
          },
          environment,
        )
      : [];

  const docsAgentsDirectory = path.join(absolutePath, "docs", "agents");
  const existingDocs = new Set(
    [...REQUIRED_DOCS, LEGACY_AGENTS_DOC_NAME].filter((doc) =>
      existsSync(path.join(docsAgentsDirectory, doc)),
    ),
  );
  const missingDocs = existsSync(docsAgentsDirectory)
    ? findMissingDocs(existingDocs)
    : REQUIRED_DOCS;

  const todoMarkers = await findTodoMarkersInDocsAgents(absolutePath);

  const selfCheckCommands =
    configResult.status === "ok" ? await readSelfCheckCommands(absolutePath) : [];
  const packageManagerScripts = await readPackageManagerScripts(absolutePath);
  const selfCheckIssues: string[] = [];
  for (const command of selfCheckCommands) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
    const issue = await checkSelfCheckCommand(absolutePath, command, packageManagerScripts);
    if (issue) selfCheckIssues.push(issue);
  }

  /**
   * The plugin and forge-agents checks are repo-independent and printed once,
   * fleet-wide (see `main`) — only the tracker-scoped checks (gh, Linear)
   * belong to this repo.
   */
  const dependencyFindings = hasConfig
    ? (
        await checkDependencies({
          tracker: trackerKind,
          landingMode: configResult.config.landing.mode,
          repoRoot: absolutePath,
          probes,
          host: agentHostOfConfig(configResult.config),
        })
      ).filter(
        (check) =>
          check.dependency !== "claude-plugin" &&
          check.dependency !== "skills-contract" &&
          check.dependency !== "forge-agents" &&
          check.dependency !== "tracker-kind",
      )
    : [];

  const agentBrowserProbe =
    configResult.status === "ok" && configResult.config.verify?.browser !== undefined
      ? await probes.agentBrowser?.()
      : undefined;
  const optionalFindings =
    agentBrowserProbe === undefined
      ? []
      : [classifyAgentBrowser(agentBrowserProbe)]
          .filter((check) => check.status !== "satisfied")
          .map((check) => formatDependencyCheck(check, "    "));

  return {
    path: absolutePath,
    isGitRepo: true,
    ...(optionalFindings.length > 0 ? { optionalFindings } : {}),
    hasConfig,
    configError,
    missingDocs,
    todoMarkers,
    selfCheckIssues,
    trackerKind,
    dependencyFindings,
    maxLiveWorkersNote,
    environmentFindings,
    warnings: [
      ...findLegacyNameWarnings(absolutePath),
      ...findGlossaryWarnings(
        new Set(
          ["CONTEXT.md", "GLOSSARY.md"].filter((file) => existsSync(path.join(absolutePath, file))),
        ),
      ),
      ...(hasConfig ? findDeprecatedConfigFields(await readRawConfig(absolutePath)) : []),
      ...(hasConfig ? findLocalTrackerWarnings(await readRawConfig(absolutePath)) : []),
      ...(hasConfig ? await findTrackedScratchWarnings(absolutePath) : []),
      ...(configResult.status === "ok"
        ? await findMergeCommitWarnings(
            configResult.config.landing,
            environment,
            absolutePath,
            configResult.config.repo.trunk,
          )
        : []),
      ...(configResult.status === "ok" ? findSpecsWarnings(configResult.config, absolutePath) : []),
    ],
  };
}

function formatReport(report: RepoDoctorReport): string {
  if (!report.isGitRepo) {
    return `${report.path}: not a git repository — skipped`;
  }
  if (isReportClean(report)) {
    const notes = [
      ...(report.maxLiveWorkersNote ? [report.maxLiveWorkersNote] : []),
      ...report.warnings,
    ];
    const optionalLines = (report.optionalFindings ?? []).map((finding) => `  - ${finding}`);
    const noteLines = [...notes.map((note) => `  - note: ${note}`), ...optionalLines];
    return noteLines.length > 0
      ? `${report.path}: OK\n${noteLines.join("\n")}`
      : `${report.path}: OK`;
  }

  const lines = [`${report.path}:`];
  if (!report.hasConfig && report.configError === null) {
    lines.push(`  - no ${CONFIG_FILE} — run "${BINARY} init" here`);
  }
  if (report.configError !== null) {
    lines.push(`  - ${CONFIG_FILE} is malformed: ${report.configError}`);
  }
  for (const doc of report.missingDocs) {
    lines.push(`  - missing docs/agents/${doc}`);
  }
  for (const marker of report.todoMarkers) {
    lines.push(`  - ${marker}`);
  }
  for (const issue of report.selfCheckIssues) {
    lines.push(`  - commands.selfCheck: ${issue}`);
  }
  for (const finding of report.environmentFindings) {
    lines.push(`  - ${finding}`);
  }
  for (const warning of report.warnings) {
    lines.push(`  - warning: ${warning}`);
  }
  for (const finding of report.optionalFindings ?? []) {
    lines.push(`  - ${finding}`);
  }
  for (const check of report.dependencyFindings) {
    if (check.status === "unsatisfied") {
      lines.push(`  - dependency: ${formatDependencyCheck(check, "    ")}`);
    } else if (check.status === "indeterminate") {
      lines.push(`  - note: ${formatDependencyCheck(check, "    ")}`);
    }
  }
  return lines.join("\n");
}

export function parseDoctorArguments(argv: readonly string[]): string[] {
  return argv.filter((argument) => argument !== "--all");
}

/** Prints the plugin's own status once, fleet-wide — the alternative,
 * repeating it under every one of N repos, would both spam a large sweep and
 * hide that it is one global fact, not something particular to any one repo. */
export function formatGlobalDependencyFinding(check: DependencyCheck): string | null {
  if (check.status === "satisfied") return null;
  const label = check.status === "unsatisfied" ? "dependency" : "note";
  return `  - ${label}: ${formatDependencyCheck(check, "    ")}`;
}

const BYTES_PER_GIB = 1024 ** 3;

function formatGiB(bytes: number): string {
  return (bytes / BYTES_PER_GIB).toFixed(1);
}

/**
 * One line, once per sweep — this host's own numbers, the `"auto"` cap they
 * resolve to, and how many slots are actually held right now. The slot pool
 * is host-wide (see `slots.ts`), so this is never per-repo the way the rest
 * of the report is; a repo pinning below this cap gets its own
 * {@link RepoDoctorReport.maxLiveWorkersNote} instead.
 */
async function formatHostResourcesSummary(): Promise<string> {
  const resources = readHostResources();
  const autoCap = computeAutoMaxLiveWorkers(resources);
  const occupied = await listOccupiedSlots();
  const liveOccupied = occupied.filter((entry) => entry.verdict !== "dead");

  const memPart =
    resources.memAvailableBytes !== null
      ? `${formatGiB(resources.memTotalBytes)} GiB RAM (${formatGiB(resources.memAvailableBytes)} GiB available)`
      : `${formatGiB(resources.memTotalBytes)} GiB RAM`;

  const lines = [
    `Host resources: ${resources.cpuCount} vCPU, ${memPart} — "auto" would cap at ${autoCap}; ` +
      `${liveOccupied.length} slot(s) held host-wide right now.`,
  ];

  const legacyDirectory = await resolveLegacySlotsDirectory();
  if (legacyDirectory && existsSync(legacyDirectory) && readdirSync(legacyDirectory).length > 0) {
    lines.push(
      `  - note: ${legacyDirectory} still has entries — leftover from the pre-host-wide per-repo pool, safe to remove once no wave is running.`,
    );
  }

  return lines.join("\n");
}

/**
 * Advisories on `~/.claude/settings.json` keys that specifically affect
 * `/emet` — never blocking, never written by this CLI (only the install's
 * guard-hook wiring touches that file). Personal keys (theme, OTEL, IDE
 * integration, other plugins) are deliberately out of scope: this checks
 * only what determines whether an unattended `/emet` run behaves, not the
 * user's own preferences.
 *
 * `model: "opusplan"` is what makes Phases 1-4 (plan mode) run on Opus and
 * Phase 6 onward run on Sonnet without the user touching `/model` — see the
 * README's "Models & effort" section. `permissions.defaultMode` and the
 * `git push`/`--force` deny rules are what let a wave run unattended without
 * stalling on a prompt or being able to overwrite the trunk branch.
 */
export function checkSettingsAdvisories(settings: unknown): readonly string[] {
  if (!isObject(settings)) return [];
  const advisories: string[] = [];
  const record = settings;

  if (record.model !== "opusplan") {
    advisories.push(
      'model is not "opusplan" — /emet assumes Opus plans (Phases 1-4) and Sonnet ' +
        'executes from Phase 6 on, with no /model switch needed; see the README\'s "Models & effort" section.',
    );
  }

  const permissions = isObject(record.permissions) ? record.permissions : {};
  const unattendedModes = new Set(["auto", "acceptEdits", "bypassPermissions"]);
  if (
    typeof permissions.defaultMode !== "string" ||
    !unattendedModes.has(permissions.defaultMode)
  ) {
    advisories.push(
      "permissions.defaultMode is not one that can run unattended (auto/acceptEdits/bypassPermissions) — " +
        "a /emet wave will stall on a permission prompt with no one there to answer it.",
    );
  }

  const denyRules = Array.isArray(permissions.deny)
    ? permissions.deny.filter((rule): rule is string => typeof rule === "string")
    : [];
  if (!denyRules.some((rule) => /git push[^)]*\b(main|master)\b/.test(rule))) {
    advisories.push(
      "no permissions.deny rule blocks `git push * main|master` — recommended before running /emet unattended.",
    );
  }
  if (!denyRules.some((rule) => /git push[^)]*--force/.test(rule))) {
    advisories.push(
      "no permissions.deny rule blocks `git push --force *` — recommended before running /emet unattended.",
    );
  }

  return advisories;
}

const INSTALL_MANIFEST_RELATIVE_PATHS: readonly string[] = [
  ".claude/emet/.install-manifest.json",
  ".claude/forge/.install-manifest.json",
];

function findInstallManifestPath(homeDirectory: string): string | undefined {
  return INSTALL_MANIFEST_RELATIVE_PATHS.find((relativePath) =>
    existsSync(path.join(homeDirectory, relativePath)),
  );
}

/**
 * Compares every file recorded in the installer's SHA-256 manifest against
 * what is on disk now. Returns one human-readable line per edited or missing
 * file; an absent or unreadable manifest yields no findings (nothing to compare).
 */
export async function findInstallDrift(homeDirectory: string): Promise<string[]> {
  let manifest: unknown;
  try {
    manifest = JSON.parse(
      await readFile(
        path.join(homeDirectory, findInstallManifestPath(homeDirectory) ?? ""),
        "utf8",
      ),
    );
  } catch {
    return [];
  }
  if (typeof manifest !== "object" || manifest === null) return [];

  const findings: string[] = [];
  for (const [relativePath, expectedHash] of Object.entries(manifest)) {
    const absolutePath = path.join(homeDirectory, relativePath);
    let currentHash: string;
    try {
      currentHash = createHash("sha256")
        // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
        .update(await readFile(absolutePath))
        .digest("hex");
    } catch {
      findings.push(`~/${relativePath} is missing — re-run \`${SELF_INSTALL_REMEDY}\``);
      continue;
    }
    if (currentHash !== expectedHash) {
      const pendingNote = existsSync(`${absolutePath}.new`)
        ? ` (new version waiting at ~/${relativePath}.new)`
        : "";
      findings.push(`~/${relativePath} was edited since install${pendingNote}`);
    }
  }
  return findings;
}

/**
 * Warns when a standalone install (`emet self install`) and the emet plugin
 * coexist, which would load two copies of the `/emet` command and agents.
 * Claude-only: on Codex the plugin plus a standalone binary is a supported setup.
 */
export function findDoubleInstall(
  homeDirectory: string,
  plugins: readonly InstalledPlugin[],
  host: AgentHost = claudeHost,
): string[] {
  if (host.name === "codex") return [];
  const pluginInstalled =
    findPluginByName(plugins, PRODUCT) !== null ||
    findPluginByName(plugins, LEGACY_PRODUCT) !== null;
  if (!hasStandaloneInstall(homeDirectory) || !pluginInstalled) return [];
  return [
    "emet is installed standalone and as a plugin, so /emet and the emet agents load twice; remove one: `claude plugin uninstall emet@emet-marketplace`, or `emet uninstall` for the standalone install",
  ];
}

/** The command that repairs or refreshes a standalone install. */
const SELF_INSTALL_REMEDY = "emet self install";

function hasStandaloneInstall(homeDirectory: string): boolean {
  return (
    readInstallState(homeDirectory) !== null || findInstallManifestPath(homeDirectory) !== undefined
  );
}

/** The SHA-256 of each file the install manifest records, keyed by home-relative path. */
function readInstallManifestHashes(homeDirectory: string): ReadonlyMap<string, string> {
  const relativePath = findInstallManifestPath(homeDirectory);
  if (relativePath === undefined) return new Map();
  const manifest = readJsonOrNull(path.join(homeDirectory, relativePath));
  if (!isObject(manifest)) return new Map();
  return new Map(
    Object.entries(manifest).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

/**
 * Lists installed prompt files whose bytes differ from this binary's embedded tree (after the
 * user-level rewrite), for a standalone install. Missing files are left to `findInstallDrift`, and
 * so are files edited since install: `emet self install` keeps those, so it cannot clear this drift.
 */
export function findEmbeddedTreeDrift(
  homeDirectory: string,
  tree: TreeSource = embeddedTree(),
): string[] {
  if (!hasStandaloneInstall(homeDirectory)) return [];
  const manifestHashes = readInstallManifestHashes(homeDirectory);
  const findings: string[] = [];
  for (const treePath of tree.list()) {
    const relativePath = promptDestinationOf(treePath);
    if (relativePath === undefined) continue;
    const installed = readTextOrNull(path.join(homeDirectory, relativePath));
    if (installed === null || installed === rewritePrompt(tree.read(treePath))) continue;
    const recordedHash = manifestHashes.get(relativePath);
    const installedHash = createHash("sha256").update(installed).digest("hex");
    if (recordedHash !== undefined && recordedHash !== installedHash) continue;
    findings.push(
      `~/${relativePath} differs from the files embedded in this emet; run \`${SELF_INSTALL_REMEDY}\``,
    );
  }
  return findings;
}

function readJsonOrNull(file: string): unknown {
  const text = readTextOrNull(file);
  if (text === null) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

/**
 * Warns, for a standalone install, when an update is staged but not applied or when auto-update
 * is switched off, by `self-update.json` in `stateDirectory` or by `EMET_AUTO_UPDATE=0`.
 */
export function findUpdateWarnings(
  homeDirectory: string,
  stateDirectory: string,
  env?: Env,
): string[] {
  if (!hasStandaloneInstall(homeDirectory)) return [];
  const warnings: string[] = [];
  const pending = readJsonOrNull(
    path.join(homeDirectory, ".local", "share", "emet", "pending-update.json"),
  );
  if (pending !== null) {
    const version =
      isObject(pending) && typeof pending.version === "string" ? ` ${pending.version}` : "";
    warnings.push(
      `an emet update${version} is staged but not applied; run \`emet self update\` to apply it`,
    );
  }
  const autoState = readJsonOrNull(path.join(stateDirectory, "self-update.json"));
  if (readEnv("EMET_AUTO_UPDATE", env) === "0") {
    warnings.push("emet auto-update is off because EMET_AUTO_UPDATE=0; unset it to turn it on");
  } else if (isObject(autoState) && autoState.auto === "off") {
    warnings.push("emet auto-update is off; run `emet self update --auto on` to turn it on");
  }
  return warnings;
}

const STANDALONE_CODEX_HOOK_WARNING =
  'Codex has not trusted the emet hooks in ~/.codex/hooks.json, so the emet guard does not run. In Codex, open /hooks and press t to trust them, or approve the "Hooks need review" prompt at startup. Codex asks again after every emet update.';

/** Codex's `hooks.state` event segment: `PreToolUse` as `pre_tool_use`. */
function codexHookStateEvent(event: string): string {
  return event.replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_").toLowerCase();
}

/** The `hooks.state` keys of emet's own entries in `<codexHome>/hooks.json`, in Codex's format. */
function emetCodexHookStateKeys(codexHome: string): string[] {
  const hooksPath = path.join(codexHome, "hooks.json");
  const hooksJson = readJsonOrNull(hooksPath);
  if (!isObject(hooksJson)) return [];
  return findEmetHookPositions(hooksJson).map(
    ({ event, groupIndex, handlerIndex }) =>
      `${hooksPath}:${codexHookStateEvent(event)}:${groupIndex}:${handlerIndex}`,
  );
}

/**
 * Warns when a standalone install covers Codex and an emet entry of `<codexHome>/hooks.json` has
 * no `trusted_hash` in the `hooks.state` table of `config.toml`. Codex keys a hook as
 * `<hooks file>:<event>:<group>:<handler>`; only the exact key of each emet entry counts, so a
 * trusted foreign hook in the same file never satisfies the check. Judged by key presence only;
 * the hash is not recomputed. Returns nothing for an unparsable config or a hooks.json without
 * emet entries.
 */
export function findStandaloneCodexTrustWarnings(
  homeDirectory: string,
  configToml: string | null,
  codexHome: string = path.join(homeDirectory, ".codex"),
): string[] {
  if (readInstallState(homeDirectory)?.hosts.includes("codex") !== true) return [];
  const emetKeys = emetCodexHookStateKeys(codexHome);
  if (emetKeys.length === 0) return [];
  if (configToml === null) return [STANDALONE_CODEX_HOOK_WARNING];
  const config = parseTomlOrNull(configToml);
  if (config === null) return [];
  const hookStates =
    isObject(config) && isObject(config.hooks) && isObject(config.hooks.state)
      ? config.hooks.state
      : {};
  const trusted = emetKeys.every((key) => {
    const state = hookStates[key];
    return (
      isObject(state) && typeof state.trusted_hash === "string" && state.trusted_hash.length > 0
    );
  });
  return trusted ? [] : [STANDALONE_CODEX_HOOK_WARNING];
}

const CODEX_HOOK_TRUST_WARNING =
  'Codex has not trusted the emet plugin hooks, so the emet guard does not run. In Codex, open /hooks and press t to trust them, or approve the "Hooks need review" prompt at startup. Codex asks again after every emet update.';

/** `$CODEX_HOME/config.toml`, defaulting `CODEX_HOME` to `~/.codex`. */
export function codexConfigTomlPath(env?: Env, home: string = os.homedir()): string {
  return path.join(codexHomeDirectory(env, home), "config.toml");
}

/** `CODEX_HOME`, defaulting to `~/.codex`. */
function codexHomeDirectory(env?: Env, home: string = os.homedir()): string {
  return readEnv("CODEX_HOME", env) ?? path.join(home, ".codex");
}

function parseTomlOrNull(text: string): unknown {
  try {
    return Bun.TOML.parse(text);
  } catch {
    return null;
  }
}

/**
 * Warns when Codex's `config.toml` enables an emet plugin (`emet@<marketplace>`)
 * but no `hooks.state` entry for that plugin's hooks carries a `trusted_hash`,
 * so Codex skips the emet guard. Codex's source keys a plugin hook as
 * `<plugin>@<marketplace>:<hooks file>:<event>:<group>:<handler>`, but no plugin
 * key was observed in a real config, so a key counts when it contains the plugin
 * id anywhere. Returns no warning for a missing or unparsable config or a
 * disabled plugin.
 */
export function findCodexHookTrustWarnings(configToml: string | null): string[] {
  if (configToml === null) return [];
  const config = parseTomlOrNull(configToml);
  if (!isObject(config) || !isObject(config.plugins)) return [];
  const enabledPluginIds = Object.entries(config.plugins)
    .filter(
      ([pluginId, entry]) =>
        pluginId.startsWith(`${PRODUCT}@`) && isObject(entry) && entry.enabled !== false,
    )
    .map(([pluginId]) => pluginId);
  if (enabledPluginIds.length === 0) return [];
  const hookStates =
    isObject(config.hooks) && isObject(config.hooks.state) ? config.hooks.state : {};
  const trusted = Object.entries(hookStates).some(
    ([key, state]) =>
      enabledPluginIds.some((pluginId) => key.includes(`${pluginId}:`)) &&
      isObject(state) &&
      typeof state.trusted_hash === "string" &&
      state.trusted_hash.length > 0,
  );
  return trusted ? [] : [CODEX_HOOK_TRUST_WARNING];
}

function readTextOrNull(file: string): string | null {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

const GUARD_HOOK_PATTERN = /^(\S*\/)?(forge|emet) guard( |$)/;
const SETTINGS_FILE_SHELL_PATH = '"$HOME/.claude/settings.json"';
const SETTINGS_BACKUP_SHELL_PATH = '"$HOME/.claude/settings.json.bak-$(date +%Y%m%d%H%M%S)"';
const SETTINGS_TEMP_SHELL_PATH = '"$HOME/.claude/settings.json.tmp"';

const REMOVE_DEAD_HOOKS_JQ_FILTER =
  '.hooks |= (if type == "object" then with_entries(.value |= (if type == "array" then ' +
  'map(if (.hooks | type) == "array" then (.hooks | length) as $before | ' +
  '.hooks |= map(select((.command // "") as $c | $dead | index($c) | not)) | ' +
  "if $before > 0 and (.hooks | length) == 0 then empty else . end else . end) else . end)) else . end)";

export interface DeadGuardHook {
  readonly event: string;
  readonly command: string;
}

/**
 * Finds `forge guard` / `emet guard` hooks in a parsed settings.json whose
 * binary no longer exists. `binaryExists` receives the command's first word
 * (a path possibly starting with `~` or `$HOME`, or a bare name). Commands with
 * any other `$` variable are skipped because their target cannot be resolved.
 */
export function findDeadGuardHooks(
  settings: unknown,
  binaryExists: (command: string) => boolean,
): readonly DeadGuardHook[] {
  if (!isObject(settings) || !isObject(settings.hooks)) return [];
  const found: DeadGuardHook[] = [];
  for (const [event, groups] of Object.entries(settings.hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.hooks)) continue;
      for (const hook of group.hooks) {
        if (!isObject(hook) || typeof hook.command !== "string") continue;
        const command = hook.command;
        if (!GUARD_HOOK_PATTERN.test(command)) continue;
        if (command.replace("$HOME", "").includes("$")) continue;
        const binary = command.split(" ")[0] ?? command;
        if (binaryExists(binary)) continue;
        if (!found.some((entry) => entry.event === event && entry.command === command)) {
          found.push({ event, command });
        }
      }
    }
  }
  return found;
}

function quoteForShell(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Builds a copy-pasteable shell command that backs up settings.json and
 * removes exactly the given hooks with `jq`, dropping groups left with no hooks.
 */
export function deadGuardHookFix(hooks: readonly DeadGuardHook[]): string {
  const deadCommands = JSON.stringify([...new Set(hooks.map((hook) => hook.command))]);
  return (
    `cp ${SETTINGS_FILE_SHELL_PATH} ${SETTINGS_BACKUP_SHELL_PATH} && ` +
    `jq --argjson dead ${quoteForShell(deadCommands)} ${quoteForShell(REMOVE_DEAD_HOOKS_JQ_FILTER)} ` +
    `${SETTINGS_FILE_SHELL_PATH} > ${SETTINGS_TEMP_SHELL_PATH} && ` +
    `cat ${SETTINGS_TEMP_SHELL_PATH} > ${SETTINGS_FILE_SHELL_PATH} && ` +
    `rm ${SETTINGS_TEMP_SHELL_PATH}`
  );
}

function expandHomePrefix(binary: string): string {
  const home = os.homedir();
  if (binary.startsWith("~/")) return path.join(home, binary.slice(2));
  if (binary.startsWith("$HOME/")) return path.join(home, binary.slice(6));
  return binary;
}

function guardBinaryExists(binary: string): boolean {
  if (!binary.includes("/")) return Bun.which(binary) !== null;
  return existsSync(expandHomePrefix(binary));
}

/** The host's user-level settings file (the first it declares), or `undefined` when it has none. */
export function userSettingsFile(host: AgentHost, home: string = os.homedir()): string | undefined {
  return host.probes.settingsFiles(home)[0];
}

async function readUserSettings(settingsFile: string): Promise<unknown> {
  const file = Bun.file(settingsFile);
  if (!(await file.exists())) return null;
  try {
    return await file.json();
  } catch {
    return null;
  }
}

const CODEX_ROLES: readonly CodexRole[] = [
  "worker",
  "workerOverride",
  "reviewerMedium",
  "reviewerHigh",
  "triage",
  "session",
];

/**
 * One warning per Codex role that resolves to no model against the models
 * cache; empty when no cache exists anywhere (nothing to check against).
 */
export function findCodexRoleWarnings(
  config: ForgeConfig,
  cachePaths: string | readonly string[] = codexModelsCachePaths(),
): string[] {
  const listed = listedCodexModels(cachePaths);
  if (listed === undefined) return [];
  return CODEX_ROLES.flatMap((role) => {
    const resolved = resolveCodexModel(role, config, cachePaths);
    if (resolved.model !== undefined) return [];
    return [
      `Codex role ${role} resolves to no model (${resolved.substituted?.reason ?? "unusable"}); the models cache lists: ${
        listed.length > 0 ? listed.join(", ") : "(none)"
      }. Add a listed slug to the codex.models fallbacks in emet.config.json.`,
    ];
  });
}

/** The config of the first target that has a valid one, or `undefined`. */
async function firstValidConfig(targets: readonly string[]): Promise<ForgeConfig | undefined> {
  for (const target of targets) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
    const loaded = await loadForgeConfig(path.resolve(target));
    if (loaded.status === "ok") return loaded.config;
  }
  return undefined;
}

/** False only when at least one target has a valid config and none of those need `gh`. */
async function anyRepoRequiresGh(targets: readonly string[]): Promise<boolean> {
  const loaded = await Promise.all(targets.map((target) => loadForgeConfig(path.resolve(target))));
  const configs = loaded.flatMap((result) => (result.status === "ok" ? [result.config] : []));
  if (configs.length === 0) return true;
  return configs.some((config) => config.tracker.kind === "github" || config.landing.mode === "pr");
}

/** The host of the first target with a valid config; Claude when none has one. */
async function resolveFleetHost(targets: readonly string[]): Promise<AgentHost> {
  for (const target of targets) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
    const loaded = await loadForgeConfig(path.resolve(target));
    if (loaded.status === "ok") return agentHostOfConfig(loaded.config);
  }
  return claudeHost;
}

async function main(targets: readonly string[]): Promise<void> {
  const paths = targets.length > 0 ? targets : ["."];
  const host = await resolveFleetHost(paths);
  const probes = createDependencyProbes(host);
  const environment = createEnvironmentProbes(host);

  const reports: RepoDoctorReport[] = [];
  for (const target of paths) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: later iterations depend on earlier ones or on output order
    reports.push(await auditRepo(target, probes, environment));
  }

  for (const report of reports) {
    console.log(formatReport(report));
  }

  console.log(`\n${await formatHostResourcesSummary()}`);

  const globalPluginCheck = classifyClaudePluginProbe(await probes.claudePlugin(), host);
  const globalForgeAgentsCheck = classifyForgeAgentsProbe(await probes.forgeAgents(), host);
  const skillsChecks =
    probes.skillsContract?.() ?? checkSkillsContract(listInstalledPlugins(host), host);
  const doubleInstall = findDoubleInstall(
    os.homedir(),
    probes.installedPlugins?.() ?? listInstalledPlugins(host),
    host,
  );
  const engramProbe = await probes.engram?.();
  const engramChecks = engramProbe === undefined ? [] : [classifyEngram(engramProbe)];
  const globalFindingLines = [
    globalPluginCheck,
    globalForgeAgentsCheck,
    ...skillsChecks,
    ...engramChecks,
  ]
    .map(formatGlobalDependencyFinding)
    .filter((line): line is string => line !== null);
  if (globalFindingLines.length > 0) {
    console.log(`\nGlobal dependencies:\n${globalFindingLines.join("\n")}`);
  }

  if (doubleInstall.length > 0) {
    console.log(`\nDouble install:\n${doubleInstall.map((line) => `  - ${line}`).join("\n")}`);
  }

  const codexConfigToml = readTextOrNull(codexConfigTomlPath());
  const codexHookTrustWarnings = [
    ...(host.name === "codex" ? findCodexHookTrustWarnings(codexConfigToml) : []),
    ...findStandaloneCodexTrustWarnings(os.homedir(), codexConfigToml, codexHomeDirectory()),
  ];
  if (codexHookTrustWarnings.length > 0) {
    console.log(
      `\nCodex hooks:\n${codexHookTrustWarnings.map((line) => `  - warning: ${line}`).join("\n")}`,
    );
  }

  const codexRoleConfig = host.name === "codex" ? await firstValidConfig(paths) : undefined;
  const codexRoleWarnings =
    codexRoleConfig === undefined ? [] : findCodexRoleWarnings(codexRoleConfig);
  if (codexRoleWarnings.length > 0) {
    console.log(
      `\nCodex models:\n${codexRoleWarnings.map((line) => `  - warning: ${line}`).join("\n")}`,
    );
  }

  const cliFlagFindings = await checkExternalCliFlags(environment, {
    requireGh: await anyRepoRequiresGh(paths),
    host,
  });
  if (cliFlagFindings.length > 0) {
    console.log(
      `\nExternal CLI flags (verified via --help):\n${cliFlagFindings.map((line) => `  - ${line}`).join("\n")}`,
    );
  }

  const settingsFile = userSettingsFile(host);
  const userSettings = settingsFile === undefined ? null : await readUserSettings(settingsFile);
  const settingsAdvisories =
    settingsFile === undefined ? [] : checkSettingsAdvisories(userSettings);
  if (settingsAdvisories.length > 0) {
    console.log(
      `\nSettings advisories (~/.claude/settings.json, never auto-fixed):\n${settingsAdvisories
        .map((advisory) => `  - ${advisory}`)
        .join("\n")}`,
    );
  }

  const deadGuardHooks = findDeadGuardHooks(userSettings, guardBinaryExists);
  if (deadGuardHooks.length > 0) {
    const lines = deadGuardHooks.map((hook) => `  - warning: ${hook.event}: ${hook.command}`);
    console.log(
      `\nDead guard hooks (binary not found; sessions fail with "No such file or directory"):\n${lines.join("\n")}\nFix (backs up settings.json, then removes only these hooks):\n  ${deadGuardHookFix(deadGuardHooks)}`,
    );
  }

  const legacyStateFindings = findLegacyStateDirFindings();
  if (legacyStateFindings.length > 0) {
    console.log(`\nLegacy state:\n${legacyStateFindings.map((line) => `  - ${line}`).join("\n")}`);
  }

  const journalBlock = formatJournalFindings(findJournalFilesystemFindings());
  if (journalBlock !== "") console.log(journalBlock);
  const hostBlock = formatHostWarnings(findHostWarnings());
  if (hostBlock !== "") console.log(hostBlock);

  const installDrift = [
    ...(await findInstallDrift(os.homedir())),
    ...findEmbeddedTreeDrift(os.homedir()),
  ];
  const updateWarnings = findUpdateWarnings(os.homedir(), stateDir());
  if (updateWarnings.length > 0) {
    console.log(`\nUpdates:\n${updateWarnings.map((line) => `  - warning: ${line}`).join("\n")}`);
  }
  if (installDrift.length > 0) {
    console.log(
      `\nInstall drift (informational — ${SELF_INSTALL_REMEDY} keeps your edits and writes <file>.new):\n${installDrift
        .map((line) => `  - ${line}`)
        .join("\n")}`,
    );
  }

  const cleanCount = reports.filter((report) => isReportClean(report)).length;
  const gitRepoCount = reports.filter((report) => report.isGitRepo).length;
  console.log(
    `\n${cleanCount}/${gitRepoCount} repos clean (${reports.length - gitRepoCount} skipped, not a git repo).`,
  );

  const exitClean = isExitClean({
    allReposClean: cleanCount === gitRepoCount,
    cliFlagFindings,
    checks: [globalPluginCheck, globalForgeAgentsCheck, ...skillsChecks],
  });
  process.exitCode = exitClean ? 0 : 1;
}

/**
 * Decides doctor's exit status: clean only when every repo is, no CLI flag is
 * missing and no dependency check is unsatisfied.
 *
 * @param input The verdicts gathered by the run.
 * @returns Whether doctor exits 0.
 */
export function isExitClean(input: {
  readonly allReposClean: boolean;
  readonly cliFlagFindings: readonly string[];
  readonly checks: readonly { readonly status: string }[];
}): boolean {
  return (
    input.allReposClean &&
    input.cliFlagFindings.length === 0 &&
    input.checks.every((check) => check.status !== "unsatisfied")
  );
}

export async function run(argv: string[]): Promise<void> {
  try {
    const targets = parseDoctorArguments(argv);
    await main(targets);
  } catch (error: unknown) {
    const previousExitCode = Number(process.exitCode ?? 0);
    process.exitCode = reportCaught(error, previousExitCode === 0 ? 3 : previousExitCode);
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
