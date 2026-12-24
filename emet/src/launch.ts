import {
  resolveAgentHost,
  type AgentHost,
  type CommandResult,
  type CommandRunner,
  type HostRegistry,
} from "./agenthost";
import { claudeHost } from "./agenthost-claude";
import { registerCodexHost } from "./agenthost-codex";
import {
  ForgeConfigError,
  loadForgeConfigWithDefaults,
  resolveAgentHostName,
  resolveCodexConfig,
  resolveRepoRoot,
  type ForgeConfig,
  type HandoffLauncher,
} from "./config";
import { reportCaught } from "./errors";
import { appendEvent, readJournalSegments, type JournalEvent } from "./journal";
import { BINARY, LEGACY_PRODUCT, PRODUCT } from "./names";
import { errorMessage, isObject } from "./narrow";
import { optionalProperty } from "./optional";
import { readPhase, writePhase } from "./phase";

/**
 * Launches one wave of a run as a background `claude --bg` session and, per
 * `handoff.launcher`, opens an Orca tab attached to it.
 *
 * This is a CLI command rather than prose in `reference/phases-9-handoff.md`
 * because the prose version failed twice in the field:
 *
 * - A wave launched by hand ("run it in another session") had no written
 *   procedure at all — the Orca step lived only in Phase 9's autoChain
 *   branch — so the coordinator improvised a bare `claude --bg` and never
 *   opened a tab.
 * - Inside autoChain the launching session is itself a `claude --bg`
 *   session, whose environment has no `TERM_PROGRAM`. The documented
 *   `launcher: auto` gate (`TERM_PROGRAM == Orca`) was therefore false on
 *   every chained launch, and none of them opened a tab.
 *
 * Orca is detected by asking the runtime (`orca status --json`), never by
 * looking at the environment, for exactly that reason.
 */

export type { CommandResult, CommandRunner };

export interface LaunchRequest {
  readonly specId: string;
  readonly wave: number;
  readonly repoRoot: string;
  readonly launcher: HandoffLauncher;
  readonly permissionMode: string;
}

export interface OrcaTabOutcome {
  readonly opened: boolean;
  readonly reason: string;
  readonly worktree: string | null;
  readonly surface: string | null;
}

export interface LaunchOutcome {
  readonly name: string;
  readonly id: string | null;
  readonly attach: string;
  readonly orcaTab: OrcaTabOutcome;
}

interface AgentRow {
  readonly id?: string | null;
  readonly name?: string | null;
}

const LAUNCH_TIMEOUT_MS = 15_000;
const MAX_STDERR_LENGTH = 200;

export const defaultRunner: CommandRunner = async (command, options) => {
  try {
    const child = Bun.spawn([...command], {
      ...optionalProperty("cwd", options?.cwd),
      stdout: "pipe",
      stderr: "pipe",
      timeout: LAUNCH_TIMEOUT_MS,
    });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    return { exitCode, stdout, stderr };
  } catch (error: unknown) {
    return { exitCode: 127, stdout: "", stderr: errorMessage(error) };
  }
};

export function waveSessionName(specId: string, wave: number): string {
  return `${PRODUCT}-${specId}-w${wave}`;
}

/**
 * `claude agents --json` lists sessions of every project, and a name can
 * outlive its process, so a "live" `emet-<spec-id>-*` (or legacy `forge-<spec-id>-*`) session is any row
 * carrying that name prefix. Sessions of an earlier or the same wave are
 * ignored so wave n can launch wave n+1 from inside its own session; a
 * session whose wave cannot be read still blocks.
 */
function findBlockingSessions(rows: readonly AgentRow[], specId: string, wave: number): string[] {
  const prefixes = [PRODUCT, LEGACY_PRODUCT].map((product) => `${product}-${specId}-`);
  return rows
    .map((row) => row.name ?? "")
    .flatMap((name) => {
      const prefix = prefixes.find((candidate) => name.startsWith(candidate));
      return prefix === undefined ? [] : [{ name, prefix }];
    })
    .filter(({ name, prefix }) => {
      const match = /^w(\d+)$/.exec(name.slice(prefix.length));
      return !match || Number(match[1]) >= wave;
    })
    .map(({ name }) => name);
}

/**
 * Whether to try opening an Orca tab. `orca` forces the attempt, `bg` never
 * does, and `auto` asks the Orca runtime itself — `TERM_PROGRAM` is absent
 * in `claude --bg` sessions, so it cannot be the gate. `auto` also needs a
 * desktop window: a reachable runtime without one has nowhere to render a
 * tab. A `blocked` window is what a headless host reports, where creating a
 * terminal can still work, so it is attempted and a failure stays quiet.
 */
async function shouldOpenOrcaTab(
  launcher: HandoffLauncher,
  runner: CommandRunner,
): Promise<{ readonly attempt: boolean; readonly reason: string; readonly quiet?: boolean }> {
  if (launcher === "bg") {
    return { attempt: false, reason: 'handoff.launcher is "bg"' };
  }
  if (launcher === "orca") {
    return { attempt: true, reason: 'handoff.launcher is "orca"' };
  }
  const status = await runner(["orca", "status", "--json"]);
  if (status.exitCode !== 0) {
    return {
      attempt: false,
      reason: `orca CLI unavailable (exit ${status.exitCode})`,
    };
  }
  try {
    const parsed: unknown = JSON.parse(status.stdout);
    const result = isObject(parsed) ? parsed.result : undefined;
    const runtime = isObject(result) ? result.runtime : undefined;
    const reachable = isObject(runtime) ? runtime.reachable : undefined;
    if (reachable !== true) return { attempt: false, reason: "orca runtime not reachable" };
    const app = isObject(result) ? result.app : undefined;
    const windowStatus = isObject(app) ? app.desktopWindowStatus : undefined;
    if (windowStatus === "blocked") {
      return { attempt: true, reason: "orca desktop window is blocked", quiet: true };
    }
    return windowStatus === "available"
      ? { attempt: true, reason: "orca runtime reachable with a desktop window" }
      : {
          attempt: false,
          reason: `orca desktop window not usable (${typeof windowStatus === "string" ? windowStatus : "unknown"})`,
        };
  } catch {
    return { attempt: false, reason: "orca status output was not JSON" };
  }
}

function parseOrcaWorktrees(
  stdout: string,
): { readonly path: string; readonly isMainWorktree: boolean }[] | null {
  try {
    const parsed: unknown = JSON.parse(stdout);
    const result = isObject(parsed) ? parsed.result : undefined;
    const rows = isObject(result) ? result.worktrees : undefined;
    if (!Array.isArray(rows)) return null;
    return rows.flatMap((row: unknown) =>
      isObject(row) && typeof row.path === "string"
        ? [{ path: row.path, isMainWorktree: row.isMainWorktree === true }]
        : [],
    );
  } catch {
    return null;
  }
}

function isInside(parent: string, child: string): boolean {
  return child === parent || child.startsWith(`${parent.replace(/\/+$/, "")}/`);
}

/**
 * Maps the repo root to a worktree Orca manages: the root itself when
 * `orca worktree list` has it, else the main worktree whose directory
 * contains it (a coordinator inside `.claude/worktrees/x`). `null` when the
 * list was readable and holds neither; the repo root unchanged when the list
 * cannot be read, so older Orca builds keep their previous behavior.
 */
async function resolveOrcaWorktree(
  repoRoot: string,
  runner: CommandRunner,
): Promise<string | null> {
  const listed = await runner(["orca", "worktree", "list", "--json"]);
  const rows = listed.exitCode === 0 ? parseOrcaWorktrees(listed.stdout) : null;
  if (rows === null) return repoRoot;
  if (rows.some((row) => row.path === repoRoot)) return repoRoot;
  const main = rows
    .filter((row) => row.isMainWorktree && isInside(row.path, repoRoot))
    .toSorted((left, right) => right.path.length - left.path.length)[0];
  return main?.path ?? null;
}

function findTerminalField(parsed: unknown, field: string): string | null {
  const result = isObject(parsed) ? parsed.result : undefined;
  const terminal = isObject(result) ? result.terminal : undefined;
  for (const holder of [result, terminal, parsed]) {
    const value = isObject(holder) ? holder[field] : undefined;
    if (typeof value === "string" && value !== "") return value;
  }
  return null;
}

interface CreatedTab {
  readonly outcome: OrcaTabOutcome;
  readonly handle: string | null;
}

async function createOrcaTab(
  worktree: string,
  name: string,
  command: string,
  focus: boolean,
  runner: CommandRunner,
): Promise<CreatedTab> {
  const result = await runner([
    "orca",
    "terminal",
    "create",
    "--worktree",
    `path:${worktree}`,
    "--title",
    name,
    "--command",
    command,
    ...(focus ? ["--focus"] : []),
    "--json",
  ]);
  const failed = (reason: string): CreatedTab => ({
    outcome: { opened: false, reason, worktree, surface: null },
    handle: null,
  });
  if (result.exitCode !== 0) {
    const detail = result.stderr.trim().slice(0, MAX_STDERR_LENGTH);
    return failed(`orca terminal create failed (exit ${result.exitCode}): ${detail}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return failed("orca terminal create output was not JSON");
  }
  if (!isObject(parsed) || parsed.ok !== true) {
    return failed("orca terminal create returned ok=false");
  }
  const surface = findTerminalField(parsed, "surface");
  const handle = findTerminalField(parsed, "handle");
  if (surface === "background") {
    return {
      outcome: { opened: false, reason: "orca tab opened in the background", worktree, surface },
      handle,
    };
  }
  return { outcome: { opened: true, reason: "orca tab created", worktree, surface }, handle };
}

/**
 * Opens the tab in a managed worktree. A `surface: "background"` answer means
 * the tab is not visible, so it is closed (when Orca reported its handle) and
 * the create is retried exactly once with `--focus`; the close keeps the retry
 * from leaving two tabs behind.
 *
 * The tab's command runs inside `bash -c` with the absolute `claude` path:
 * Orca rewrites a typed command that invokes `claude` (bare or by path) to
 * inject `--plugin-dir` ahead of the subcommand, which turns `attach <name>`
 * into a prompt.
 */
async function openOrcaTab(
  request: LaunchRequest,
  name: string,
  runner: CommandRunner,
  host: AgentHost,
): Promise<OrcaTabOutcome> {
  const worktree = await resolveOrcaWorktree(request.repoRoot, runner);
  if (worktree === null) {
    return {
      opened: false,
      reason: "repo root is not in orca worktree list and no main worktree contains it",
      worktree: null,
      surface: null,
    };
  }
  const command = `bash -c '${host.sessions.attachCommand(name).replace(/^claude(?= )/, Bun.which("claude") ?? "claude")}'`;
  const first = await createOrcaTab(worktree, name, command, false, runner);
  if (first.outcome.surface !== "background") return first.outcome;
  if (first.handle !== null) {
    await runner(["orca", "terminal", "close", "--terminal", first.handle, "--tab", "--json"]);
  }
  const second = await createOrcaTab(worktree, name, command, true, runner);
  return second.outcome.surface === "background"
    ? { ...second.outcome, reason: "orca tab stayed in the background after --focus" }
    : second.outcome;
}

/** The spec and wave a run belongs to; `null` where neither phase file nor run id says. */
export interface WaveContext {
  readonly spec: string | null;
  readonly wave: number | null;
  readonly repo?: string;
}

const RUN_ID_PATTERN = /^[A-Za-z]+(\d+)w(\d+)$/;
const RUN_ID_TIME_DIGITS = 6;

/**
 * Reads the spec and wave of the current run from the phase file, falling back
 * to the spec digits embedded in a run id such as `emet621w2233041`.
 */
export function resolveWaveContext(repoRoot: string, runId?: string): WaveContext {
  const phase = readPhase(repoRoot);
  const match = runId === undefined ? null : RUN_ID_PATTERN.exec(runId);
  const waveDigits = match?.[2]?.slice(0, -RUN_ID_TIME_DIGITS) ?? "";
  const fromRunId = waveDigits === "" ? null : Number(waveDigits);
  return {
    spec: phase?.spec ?? match?.[1] ?? null,
    wave: phase?.wave ?? fromRunId,
    repo: repoRoot,
  };
}

function gitCommonDirectory(repo: string): string | undefined {
  const result = Bun.spawnSync([
    "git",
    "-C",
    repo,
    "rev-parse",
    "--path-format=absolute",
    "--git-common-dir",
  ]);
  const directory = result.stdout.toString().trim();
  return result.exitCode === 0 && directory !== "" ? directory : undefined;
}

/**
 * Returns a lookup from a journaled repo path to an identity shared by every
 * worktree of that repository: the recorded `repoId`, else the git common
 * directory, else the path itself. Each path asks git once.
 */
export function repoIdentities(): (repo: string, recorded?: unknown) => string {
  const known = new Map<string, string>();
  return (repo, recorded) => {
    if (typeof recorded === "string") return recorded;
    const identity = known.get(repo) ?? gitCommonDirectory(repo) ?? repo;
    known.set(repo, identity);
    return identity;
  };
}

/**
 * Whether the journal holds a `launch.result` for the spec (and the wave, when
 * known). A journal that cannot be read counts as no launch.
 */
export function hasLaunchResult(context: WaveContext): boolean {
  if (context.spec === null) return false;
  const identity = repoIdentities();
  const isSameRepo = (event: JournalEvent): boolean =>
    context.repo === undefined ||
    identity(event.repo, event.data.repoId) === identity(context.repo);
  return readJournalSegments().events.some(
    (event) =>
      event.kind === "launch.result" &&
      event.data.outcome !== "failed" &&
      event.data.spec === context.spec &&
      (context.wave === null || event.data.wave === context.wave) &&
      isSameRepo(event),
  );
}

/** Appends the `launch.result` event for a wave launched by `emet launch` or `emet chain`. */
export function recordLaunchResult(
  request: LaunchRequest,
  outcome: LaunchOutcome,
  via: "launch" | "chain",
  verified: boolean,
): void {
  const repoId = gitCommonDirectory(request.repoRoot);
  appendEvent({
    kind: "launch.result",
    repo: request.repoRoot,
    origin: "auto",
    data: {
      ...optionalProperty("repoId", repoId),
      spec: request.specId,
      wave: request.wave,
      name: outcome.name,
      outcome: verified ? "started" : "unverified",
      via,
      orcaTabOpened: outcome.orcaTab.opened,
      orcaTab: { ...outcome.orcaTab },
    },
  });
}

export async function launchWave(
  request: LaunchRequest,
  runner: CommandRunner = defaultRunner,
  host: AgentHost = claudeHost,
  recordResult = true,
): Promise<LaunchOutcome> {
  const name = waveSessionName(request.specId, request.wave);

  const existing = findBlockingSessions(
    await host.sessions.list(runner),
    request.specId,
    request.wave,
  );
  if (existing.length > 0) {
    throw new ForgeConfigError(
      `${BINARY} launch: a session for spec ${request.specId} already exists (${existing.join(", ")}) — not launching a second one.`,
    );
  }

  let started;
  try {
    started = await host.sessions.start(
      {
        name,
        permissionMode: request.permissionMode,
        prompt: `/${BINARY}:run --dispatch ${request.specId}`,
        cwd: request.repoRoot,
      },
      runner,
    );
  } catch (error: unknown) {
    if (recordResult) {
      appendEvent({
        kind: "launch.result",
        repo: request.repoRoot,
        origin: "auto",
        data: { spec: request.specId, wave: request.wave, name, outcome: "failed", via: "launch" },
      });
    }
    throw new Error(`${BINARY} launch: ${errorMessage(error)}`, { cause: error });
  }

  writePhase(request.repoRoot, {
    phase: "dispatch",
    wave: request.wave,
    spec: request.specId,
    runId: null,
  });

  const decision = await shouldOpenOrcaTab(request.launcher, runner);
  const orcaTab = decision.attempt
    ? await openOrcaTab(request, name, runner, host)
    : {
        opened: false,
        reason: `skipped: ${decision.reason}`,
        worktree: null,
        surface: null,
      };
  if (decision.attempt && !orcaTab.opened && decision.quiet !== true) {
    console.error(`${BINARY} launch: no visible Orca tab for ${name}: ${orcaTab.reason}`);
  }

  const outcome = {
    name,
    id: started.id ?? null,
    attach: host.sessions.attachCommand(name),
    orcaTab,
  };
  if (recordResult) recordLaunchResult(request, outcome, "launch", true);
  return outcome;
}

function readFlagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  return argv[index + 1];
}

/**
 * Resolves the Agent host and its launch settings from the repo config. On the
 * Codex host no Orca tab is opened and the permission mode is `codex.sandbox`,
 * `danger-full-access` unless the repo configures `workspace-write`.
 */
export function launchSettingsFor(config: ForgeConfig): {
  host: AgentHost;
  launcher: HandoffLauncher;
  permissionMode: string;
} {
  const registry: HostRegistry = { claude: claudeHost };
  registerCodexHost(registry);
  const hostName = resolveAgentHostName(config);
  const host = resolveAgentHost(hostName, registry);
  return hostName === "codex"
    ? { host, launcher: "bg", permissionMode: resolveCodexConfig(config).sandbox }
    : { host, launcher: config.handoff.launcher, permissionMode: config.handoff.permissionMode };
}

const USAGE = `usage: ${BINARY} launch <spec-id> --wave <n>`;

export async function run(argv: string[], runner: CommandRunner = defaultRunner): Promise<void> {
  try {
    if (argv.length === 0 || argv.includes("--help")) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }

    const specId = argv[0];
    const waveRaw = readFlagValue(argv, "--wave");
    const wave = Number(waveRaw);
    if (!specId || specId.startsWith("--") || !Number.isInteger(wave) || wave < 1) {
      throw new ForgeConfigError(`${BINARY} launch: ${USAGE}`);
    }

    const repoRoot = await resolveRepoRoot();
    if (!repoRoot) {
      throw new ForgeConfigError(`${BINARY} launch: not inside a git repository`);
    }
    const { config } = await loadForgeConfigWithDefaults(repoRoot);

    const settings = launchSettingsFor(config);
    const outcome = await launchWave(
      {
        specId,
        wave,
        repoRoot,
        launcher: settings.launcher,
        permissionMode: settings.permissionMode,
      },
      runner,
      settings.host,
    );
    console.log(JSON.stringify(outcome));
  } catch (error: unknown) {
    process.exitCode = reportCaught(error, 1);
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
