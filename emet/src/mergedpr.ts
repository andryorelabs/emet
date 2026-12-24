/**
 * Deletes local branches whose pull request already merged. `emet cleanup`
 * decides worker branches by ticket state and content, which leaves two gaps:
 * a branch that names no ticket (the wave's integration branch, a release or
 * fix branch) is never looked at, and a squash-merged branch stops looking
 * merged once trunk moves on. The evidence used here does not decay: GitHub
 * holds a merged pull request whose head branch has this name and whose head
 * commit is exactly the local tip. That commit was merged, so the local
 * branch holds nothing else.
 */
import { cpSync, existsSync, mkdirSync, realpathSync } from "node:fs";
import path from "node:path";

import type { AgentHost, CommandRunner } from "./agenthost";
import { listCodexSessions } from "./codex-session";
import type { ForgeConfig } from "./config";
import { resolveLockDirectory } from "./locks";
import { BINARY, LEGACY_RUN_DIR, resolveRunDir, RUN_DIR } from "./names";
import { errorMessage, isObject } from "./narrow";
import { isForgeShapedBranch, listWorktreeEntries, type WorktreeEntry } from "./worktrees";

export interface LocalBranch {
  readonly name: string;
  readonly sha: string;
  /** The branch's upstream, or `null` when it tracks nothing. */
  readonly upstream: string | null;
}

/**
 * The name the Agent host gives the branch it creates for a named worktree.
 * `worktree-agent-<id>` branches share the prefix but belong to a worker.
 */
const SCAFFOLD_PREFIX = "worktree-";

export type MergedPullRequestRunner = (
  branch: string,
) => Promise<{ readonly exitCode: number; readonly stdout: string }>;

const runGithubPullRequestList: MergedPullRequestRunner = async (branch) => {
  const result =
    await Bun.$`gh pr list --state merged --head ${branch} --json number,headRefOid --limit 30`
      .nothrow()
      .quiet();
  return { exitCode: result.exitCode, stdout: result.stdout.toString() };
};

/**
 * The number of the merged pull request, in `gh pr list --json
 * number,headRefOid` output, whose head commit is `tipSha`, or `null` when
 * none is. Output it cannot interpret is `null` too: an unreadable answer must
 * never count as merged.
 */
export function parseMergedPullRequest(stdout: string, tipSha: string): number | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const items: readonly unknown[] = parsed;
  for (const item of items) {
    if (typeof item !== "object" || item === null) continue;
    if (!("number" in item) || !("headRefOid" in item)) continue;
    if (typeof item.number === "number" && item.headRefOid === tipSha) return item.number;
  }
  return null;
}

/**
 * Looks up the merged pull request that landed exactly `tipSha` from a head
 * branch named `branch`. A `gh` failure (missing, offline, unauthenticated)
 * answers `null`, so nothing is ever deleted on a failed read.
 */
export async function findMergedPullRequest(
  branch: string,
  tipSha: string,
  run: MergedPullRequestRunner = runGithubPullRequestList,
): Promise<number | null> {
  let result: { readonly exitCode: number; readonly stdout: string };
  try {
    result = await run(branch);
  } catch {
    return null;
  }
  if (result.exitCode !== 0) return null;
  return parseMergedPullRequest(result.stdout, tipSha);
}

/**
 * Parses `git for-each-ref refs/heads` output with the format
 * `%(refname:short)%09%(objectname)%09%(upstream:short)`.
 */
export function parseLocalBranches(output: string): LocalBranch[] {
  const branches: LocalBranch[] = [];
  for (const line of output.split("\n")) {
    const [name, sha, upstream] = line.split("\t");
    if (!name || !sha) continue;
    const tracked = upstream?.trim() ?? "";
    branches.push({
      name: name.trim(),
      sha: sha.trim(),
      upstream: tracked.length > 0 ? tracked : null,
    });
  }
  return branches;
}

async function listLocalBranches(): Promise<LocalBranch[]> {
  const output =
    await Bun.$`git for-each-ref refs/heads '--format=%(refname:short)%09%(objectname)%09%(upstream:short)'`.text();
  return parseLocalBranches(output);
}

/** Why a worktree must stay because of a session, or `null` when none works in it. */
export type LiveSessionCheck = (directory: string) => Promise<string | null>;

const LIVE_SESSION = "working directory of a live session";
const UNREADABLE_SESSIONS = "live sessions could not be read";

const runSessionList: CommandRunner = async (command) => {
  const result = await Bun.$`${command}`.nothrow().quiet();
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
};

function realDirectory(directory: string): string {
  try {
    return realpathSync(directory);
  } catch {
    return path.resolve(directory);
  }
}

/**
 * The working directories in `claude agents --json`, or `null` when the
 * answer cannot be trusted: a failed command, output that is not a list, or a
 * session with no directory.
 */
async function readClaudeSessionDirectories(run: CommandRunner): Promise<string[] | null> {
  try {
    const result = await run(["claude", "agents", "--json"]);
    if (result.exitCode !== 0) return null;
    const parsed: unknown = JSON.parse(result.stdout);
    if (!Array.isArray(parsed)) return null;
    const rows: readonly unknown[] = parsed;
    const directories: string[] = [];
    for (const row of rows) {
      if (!isObject(row) || typeof row.cwd !== "string") return null;
      directories.push(realDirectory(row.cwd));
    }
    return directories;
  } catch {
    return null;
  }
}

/**
 * Builds the check every worktree removal goes through. A worktree is in use
 * when a session's working directory is it or lies under it. Sessions come
 * from `claude agents --json`, read once on first use, from the Codex session
 * records kept in the worktree itself, and from the caller's own directory.
 * With the Claude host an unreadable list keeps every worktree; the Codex
 * host may have no `claude` to ask, so there it only adds to the records.
 */
export function createLiveSessionCheck(
  host: AgentHost,
  run: CommandRunner = runSessionList,
): LiveSessionCheck {
  let listing: Promise<string[] | null> | undefined;
  return async (directory) => {
    if (listCodexSessions(directory).length > 0) return LIVE_SESSION;
    listing ??= readClaudeSessionDirectories(run);
    const listed = await listing;
    const target = realDirectory(directory);
    const isInUse = [realDirectory(process.cwd()), ...(listed ?? [])].some(
      (candidate) => candidate === target || candidate.startsWith(target + path.sep),
    );
    if (isInUse) return LIVE_SESSION;
    return listed === null && host.name === "claude" ? UNREADABLE_SESSIONS : null;
  };
}

/** Everything one cleanup deleted, and where it archived the records of removed worktrees. */
export interface DeletionLog {
  readonly paths: string[];
  readonly branches: string[];
  readonly archives: string[];
}

export function emptyDeletionLog(): DeletionLog {
  return { paths: [], branches: [], archives: [] };
}

/**
 * Copies a worktree's `.emet/` (and a legacy `.forge/`) to
 * `<git common dir>/.emet/archive/<worktree>-<ms>/` before the worktree goes:
 * those files are ignored by git, so removal would lose them. Returns the
 * failure, or `null` when the records are safe or there were none. On a
 * failure the caller must keep the worktree.
 */
export async function archiveWorktreeRecords(
  directory: string,
  deletions?: DeletionLog,
): Promise<string | null> {
  const names = [RUN_DIR, LEGACY_RUN_DIR].filter((name) => existsSync(path.join(directory, name)));
  if (names.length === 0) return null;
  try {
    const archive = path.join(
      resolveRunDir(await resolveLockDirectory(".")).path,
      "archive",
      `${path.basename(directory)}-${Date.now()}`,
    );
    mkdirSync(archive, { recursive: true });
    for (const name of names) {
      cpSync(path.join(directory, name), path.join(archive, name), {
        recursive: true,
        verbatimSymlinks: true,
      });
    }
    deletions?.archives.push(archive);
    return null;
  } catch (error: unknown) {
    return `${directory} — could not archive its records: ${errorMessage(error)}`;
  }
}

export type MergedBranchPlan =
  | { readonly action: "delete"; readonly branch: string; readonly pullRequest: number }
  | {
      readonly action: "remove-worktree";
      readonly branch: string;
      readonly pullRequest: number;
      readonly directory: string;
    }
  | {
      readonly action: "keep";
      readonly branch: string;
      readonly pullRequest: number;
      readonly reason: string;
    };

export interface MergedBranchInput {
  readonly branch: string;
  readonly pullRequest: number;
  /** The worktree that has the branch checked out, if any. */
  readonly entry: WorktreeEntry | undefined;
  readonly isAgentWorktree: boolean;
  readonly isDirty: boolean;
  /** Why a session keeps the worktree in use, from a {@link LiveSessionCheck}. */
  readonly liveSession: string | null;
}

/**
 * What to do with one branch whose pull request merged. A branch nothing has
 * checked out is deleted. One checked out in a worktree goes only together
 * with that worktree, and only when the worktree is the agent's own (under
 * the host's agent worktree directory), unlocked, clean and no session's
 * working directory; a lock means someone still holds it and a dirty tree
 * holds work no pull request has.
 */
export function planMergedBranch(input: MergedBranchInput): MergedBranchPlan {
  const { branch, pullRequest, entry } = input;
  if (entry === undefined) return { action: "delete", branch, pullRequest };
  const keep = (reason: string): MergedBranchPlan => ({
    action: "keep",
    branch,
    pullRequest,
    reason: `${entry.directory}: ${reason}`,
  });
  if (!input.isAgentWorktree) return keep("checked out outside the agent worktree directory");
  if (entry.lockedReason !== null) return keep("worktree is locked");
  if (input.isDirty) return keep("worktree has uncommitted changes");
  if (input.liveSession !== null) return keep(input.liveSession);
  return { action: "remove-worktree", branch, pullRequest, directory: entry.directory };
}

/**
 * Branch names the sweep never considers: trunk, the remote's default branch,
 * and whatever the main worktree and the working directory have checked out.
 */
export function protectedBranchNames(
  trunk: string,
  defaultBranch: string | null,
  mainBranch: string | null,
  currentBranch: string | null,
): Set<string> {
  const names = new Set<string>([trunk]);
  for (const name of [defaultBranch, mainBranch, currentBranch]) {
    if (name) names.add(name);
  }
  return names;
}

async function readTrimmed(
  command: Promise<{ exitCode: number; stdout: Buffer }>,
): Promise<string | null> {
  const result = await command;
  const text = result.stdout.toString().trim();
  return result.exitCode === 0 && text.length > 0 ? text : null;
}

async function resolveDefaultBranch(remote: string): Promise<string | null> {
  const reference = await readTrimmed(
    Bun.$`git symbolic-ref --short refs/remotes/${remote}/HEAD`.nothrow().quiet(),
  );
  return reference === null ? null : reference.slice(remote.length + 1);
}

async function isDirty(directory: string): Promise<boolean> {
  if (!existsSync(directory)) return false;
  const result = await Bun.$`git -C ${directory} status --porcelain`.nothrow().quiet();
  return result.exitCode !== 0 || result.stdout.toString().trim().length > 0;
}

async function removeWorktree(directory: string, deletions?: DeletionLog): Promise<string | null> {
  const archiveFailure = await archiveWorktreeRecords(directory, deletions);
  if (archiveFailure !== null) return archiveFailure;
  const result = await Bun.$`git worktree remove ${directory}`.nothrow().quiet();
  if (result.exitCode !== 0) return `${directory} — ${result.stderr.toString().trim()}`;
  deletions?.paths.push(directory);
  return null;
}

async function deleteLocalBranch(branch: string, deletions?: DeletionLog): Promise<string | null> {
  const result = await Bun.$`git branch -D ${branch}`.nothrow().quiet();
  if (result.exitCode !== 0) return `${branch} — ${result.stderr.toString().trim()}`;
  deletions?.branches.push(branch);
  return null;
}

/** The run, and the spec it belongs to, a `--run` sweep is limited to. */
export interface MergedSweepScope {
  readonly runId: string;
  /** `null` when the run id names no spec. */
  readonly spec: string | null;
}

const WAVE_RUN_ID = /^(?:emet|forge|spec)(.+?)w\d+(?![A-Za-z0-9])/;
const SPEC_RUN_ID = /^spec(.+)$/;

/** The scope of a run id: `emet<spec>w<n>` and `spec<spec>` name their spec. */
export function mergedSweepScope(runId: string): MergedSweepScope {
  const spec = WAVE_RUN_ID.exec(runId)?.[1] ?? SPEC_RUN_ID.exec(runId)?.[1] ?? null;
  return { runId, spec };
}

function namesScopedRun(name: string, scope: MergedSweepScope): boolean {
  if (name === scope.runId || name.startsWith(`${scope.runId}-`)) return true;
  return scope.spec !== null && WAVE_RUN_ID.exec(name)?.[1] === scope.spec;
}

/**
 * Whether a branch belongs to the scope, by name: the spec branch, one of its
 * wave branches, or a branch or worktree directory named after a run of the
 * spec. A branch nothing attributes is outside every scope, so a `--run`
 * sweep leaves it to the bare `emet cleanup`.
 */
function isInScope(
  branch: string,
  entry: WorktreeEntry | undefined,
  scope: MergedSweepScope,
): boolean {
  if (scope.spec !== null) {
    const specBranch = `spec/${scope.spec}`;
    if (branch === specBranch) return true;
    if (branch.startsWith(specBranch) && /^-w\d+$/.test(branch.slice(specBranch.length))) {
      return true;
    }
  }
  const names = branch.split("/");
  if (branch.startsWith(SCAFFOLD_PREFIX)) names.push(branch.slice(SCAFFOLD_PREFIX.length));
  if (entry !== undefined) names.push(path.basename(entry.directory));
  return names.some((name) => namesScopedRun(name, scope));
}

export interface MergedSweepContext {
  readonly config: ForgeConfig;
  readonly host: AgentHost;
  readonly dryRun: boolean;
  /** Limits the sweep to one run and its spec; absent, the sweep is repo-wide. */
  readonly scope?: MergedSweepScope;
  readonly liveSession?: LiveSessionCheck;
  /** Collects every worktree and branch the sweep deletes. */
  readonly deletions?: DeletionLog;
  readonly findMergedPullRequest?: (branch: string, tipSha: string) => Promise<number | null>;
}

export interface MergedSweepResult {
  readonly deleted: readonly string[];
  /** Host scaffold branches deleted because trunk already holds their tip. */
  readonly scaffolds: readonly string[];
  readonly kept: readonly string[];
  readonly failures: readonly string[];
}

interface SweepCandidates {
  readonly entries: readonly WorktreeEntry[];
  readonly branches: readonly LocalBranch[];
}

/**
 * The local branches a sweep may look at: every one except the protected
 * names, the worker and `worktree-agent-*` branches, and whatever falls
 * outside the scope.
 */
async function listSweepCandidates(context: MergedSweepContext): Promise<SweepCandidates> {
  const { config, scope } = context;
  const entries = await listWorktreeEntries();
  const currentBranch = await readTrimmed(
    Bun.$`git symbolic-ref --short -q HEAD`.nothrow().quiet(),
  );
  const skipped = protectedBranchNames(
    config.repo.trunk,
    await resolveDefaultBranch(config.repo.remote),
    entries[0]?.branch ?? null,
    currentBranch,
  );
  const branches = (await listLocalBranches()).filter(
    (branch) =>
      !skipped.has(branch.name) &&
      !isForgeShapedBranch(branch.name, config.ticket.branchPrefix) &&
      (scope === undefined ||
        isInScope(
          branch.name,
          entries.find((entry) => entry.branch === branch.name),
          scope,
        )),
  );
  return { entries, branches };
}

async function isInTrunk(sha: string, config: ForgeConfig): Promise<boolean> {
  const references = [
    `refs/remotes/${config.repo.remote}/${config.repo.trunk}`,
    `refs/heads/${config.repo.trunk}`,
  ];
  for (const reference of references) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: the second reference is only a fallback
    const result = await Bun.$`git merge-base --is-ancestor ${sha} ${reference}`.nothrow().quiet();
    if (result.exitCode === 0) return true;
  }
  return false;
}

/**
 * The host scaffold branches that hold nothing: named `worktree-<name>`,
 * checked out nowhere, tracking no upstream, with a tip trunk already
 * contains, and whose worktree `<name>` is gone. A session still working in
 * that worktree sits on another branch, and the host expects the scaffold
 * when the session leaves. The Agent host creates one per named worktree and the session
 * then works on another branch, so the scaffold never gets a commit or a
 * pull request. Runs in every landing mode. No mutations.
 */
async function planScaffoldBranchSweep(context: MergedSweepContext): Promise<string[]> {
  const { config } = context;
  const { entries, branches } = await listSweepCandidates(context);
  const scaffolds: string[] = [];
  for (const branch of branches) {
    if (!branch.name.startsWith(SCAFFOLD_PREFIX) || branch.upstream !== null) continue;
    if (entries.some((entry) => entry.branch === branch.name)) continue;
    const worktreeName = branch.name.slice(SCAFFOLD_PREFIX.length);
    if (entries.some((entry) => path.basename(entry.directory) === worktreeName)) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: output in branch order
    if (await isInTrunk(branch.sha, config)) scaffolds.push(branch.name);
  }
  return scaffolds;
}

/**
 * Plans every local branch that names no ticket against its merged pull
 * request. Worker and scaffold branches stay with `emet cleanup`'s own
 * reclaim, which decides them by ticket. With `landing.mode: merge` there are
 * no pull requests, so there is nothing to plan. No mutations.
 */
export async function planMergedBranchSweep(
  context: MergedSweepContext,
): Promise<MergedBranchPlan[]> {
  const { config, host } = context;
  if (config.landing.mode === "merge") return [];
  const lookup = context.findMergedPullRequest ?? findMergedPullRequest;
  const liveSession = context.liveSession ?? createLiveSessionCheck(host);
  const { entries, branches } = await listSweepCandidates(context);
  const plans: MergedBranchPlan[] = [];
  for (const branch of branches) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: one gh call at a time, output in branch order
    const pullRequest = await lookup(branch.name, branch.sha);
    if (pullRequest === null) continue;
    const entry = entries.find((candidate) => candidate.branch === branch.name);
    plans.push(
      planMergedBranch({
        branch: branch.name,
        pullRequest,
        entry,
        isAgentWorktree: entry !== undefined && host.isAgentWorktree(entry.directory),
        // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: one gh call at a time, output in branch order
        isDirty: entry !== undefined && (await isDirty(entry.directory)),
        // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: the session list is read once and reused
        liveSession: entry === undefined ? null : await liveSession(entry.directory),
      }),
    );
  }
  return plans;
}

async function applyPlan(plan: MergedBranchPlan, deletions?: DeletionLog): Promise<string | null> {
  if (plan.action === "keep") return null;
  if (plan.action === "remove-worktree") {
    const failure = await removeWorktree(plan.directory, deletions);
    if (failure !== null) return failure;
  }
  return deleteLocalBranch(plan.branch, deletions);
}

function describe(plan: MergedBranchPlan): string {
  const suffix = plan.action === "remove-worktree" ? `, with worktree ${plan.directory}` : "";
  return `${plan.branch} (PR #${plan.pullRequest} merged${suffix})`;
}

/**
 * Runs the sweep and prints its report: branches deleted (with the worktree
 * that went with them), merged branches kept and why, and failures. Under
 * `dryRun` nothing is touched and the report says what would go.
 */
export async function sweepMergedBranches(context: MergedSweepContext): Promise<MergedSweepResult> {
  const plans = await planMergedBranchSweep(context);
  const deleted: string[] = [];
  const kept: string[] = [];
  const failures: string[] = [];
  for (const plan of plans) {
    if (plan.action === "keep") {
      kept.push(`${plan.branch} (PR #${plan.pullRequest} merged) — ${plan.reason}`);
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: a worktree goes before its branch, output in branch order
    const failure = context.dryRun ? null : await applyPlan(plan, context.deletions);
    if (failure === null) deleted.push(describe(plan));
    else failures.push(failure);
  }
  if (deleted.length > 0) {
    console.log(
      `\n${context.dryRun ? "Would delete" : "Deleted"} ${deleted.length} branch(es) whose pull request merged:`,
    );
    for (const line of deleted) console.log(`  - ${line}`);
  }
  if (kept.length > 0) {
    console.log(`\nKept ${kept.length} merged branch(es) still checked out:`);
    for (const line of kept) console.log(`  - ${line}`);
  }
  const scaffolds: string[] = [];
  for (const branch of await planScaffoldBranchSweep(context)) {
    if (deleted.some((line) => line.startsWith(`${branch} (`))) continue;
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: output in branch order
    const failure = context.dryRun ? null : await deleteLocalBranch(branch, context.deletions);
    if (failure === null) scaffolds.push(branch);
    else failures.push(failure);
  }
  if (scaffolds.length > 0) {
    console.log(
      `\n${context.dryRun ? "Would delete" : "Deleted"} ${scaffolds.length} host scaffold branch(es) already in ${context.config.repo.trunk}:`,
    );
    for (const line of scaffolds) console.log(`  - ${line}`);
  }
  if (failures.length > 0) {
    console.log(`\n${BINARY}:cleanup — failed to delete ${failures.length} branch(es):`);
    for (const line of failures) console.log(`  - ${line}`);
    process.exitCode = 1;
  }
  return { deleted, scaffolds, kept, failures };
}
