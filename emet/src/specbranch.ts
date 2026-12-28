/**
 * `emet spec-branch ensure|integrate|status|sync|land|abandon`: the spec
 * branch `spec/<id>` that collects every integrated wave of one spec.
 *
 * `ensure` creates it from trunk, `integrate` merges a wave branch into it
 * with `Emet-Wave` and `Emet-Tickets` trailers, and `status` reads it back,
 * rebuilding `.emet/specs/<id>/branch.json` from those trailers when a crash
 * left the file behind the git history. History is never rebased.
 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import path from "node:path";

import {
  DEFAULT_FORGE_CONFIG,
  loadForgeConfigWithDefaults,
  loadTrustedConfig,
  type ForgeConfig,
} from "./config";
import { EmetError, reportCaught } from "./errors";
import { exitCodes } from "./exit-codes";
import { appendEvent } from "./journal";
import { CONFIG_FILE, LEGACY_CONFIG_FILE, RUN_DIR } from "./names";
import { isObject } from "./narrow";
import { trunkReference } from "./worktrees";

/** One integrated wave recorded in `branch.json`. */
export interface IntegratedWave {
  wave: number;
  tickets: string[];
  sha: string;
}

/** The `.emet/specs/<id>/branch.json` document, with `tip` read live from git. */
export interface SpecBranchState {
  spec: string;
  branch: string;
  tip: string;
  waves: IntegratedWave[];
}

/** What every subcommand receives after the dispatcher resolved the repo. */
export interface SpecBranchContext {
  root: string;
  spec: string;
  config: ForgeConfig;
  trunk: string;
}

const USAGE = `usage: emet spec-branch <ensure|integrate|status|sync|land|abandon> --spec <id> [...]

  ensure     --spec <id>                                  create spec/<id> from trunk
  integrate  --spec <id> --wave <n> [--branch <ref>] --tickets a,b
                                                          merge the wave branch into spec/<id>
  status     --spec <id>                                  print the branch, tip, waves and behindTrunk as JSON, or exists:false
  sync       --spec <id>                                  merge trunk into spec/<id>
  land       --spec <id> [--partial] [--allow-irreversible]  land spec/<id> on trunk
  abandon    --spec <id> --force                          tag and delete spec/<id>`;

class SpecBranchUsageError extends EmetError {
  constructor(message: string) {
    super("usage", message, "see `emet spec-branch --help`", exitCodes.usage);
  }
}

/** A refusal of a spec branch command, or of a landing whose trusted config is ambiguous. */
export class SpecBranchRefusedError extends EmetError {
  constructor(message: string) {
    super(
      "refused",
      message,
      "resolve the refusal and rerun `emet spec-branch`",
      exitCodes.findings,
    );
  }
}

interface GitResult {
  exitCode: number;
  stdout: string;
  stderr: string;
}

async function git(cwd: string, ...args: string[]): Promise<GitResult> {
  const result = await Bun.$`git -C ${cwd} ${args}`.nothrow().quiet();
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString().trim(),
    stderr: result.stderr.toString().trim(),
  };
}

async function requireGit(cwd: string, ...args: string[]): Promise<string> {
  const result = await git(cwd, ...args);
  if (result.exitCode !== 0) {
    throw new SpecBranchRefusedError(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
  return result.stdout;
}

/** The branch name of a spec: `spec/<id>`. */
export function specBranchName(spec: string): string {
  return `spec/${spec}`;
}

/** The wave branch name of a spec: `spec/<id>-w<n>`. */
export function waveBranchName(spec: string, wave: number): string {
  return `spec/${spec}-w${wave}`;
}

function branchFilePath(root: string, spec: string): string {
  return path.join(root, RUN_DIR, "specs", spec, "branch.json");
}

function parseWaves(value: unknown): IntegratedWave[] {
  if (!Array.isArray(value)) return [];
  const waves: IntegratedWave[] = [];
  for (const entry of value) {
    if (!isObject(entry)) continue;
    const { wave, tickets, sha } = entry;
    if (typeof wave !== "number" || typeof sha !== "string" || !Array.isArray(tickets)) continue;
    waves.push({
      wave,
      sha,
      tickets: tickets.filter((ticket): ticket is string => typeof ticket === "string"),
    });
  }
  return waves;
}

function readRecordedWaves(root: string, spec: string): IntegratedWave[] | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(branchFilePath(root, spec), "utf8"));
    return isObject(parsed) ? parseWaves(parsed.waves) : [];
  } catch {
    return null;
  }
}

function writeBranchFile(root: string, state: SpecBranchState): void {
  const file = branchFilePath(root, state.spec);
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temporary, file);
}

async function branchExists(root: string, branch: string): Promise<boolean> {
  const result = await git(root, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`);
  return result.exitCode === 0;
}

const TRAILER_FORMAT =
  "%H%x1f%(trailers:key=Emet-Wave,valueonly,separator=%x2c)%x1f%(trailers:key=Emet-Tickets,valueonly,separator=%x2c)%x1e";

async function wavesFromTrailers(
  root: string,
  trunk: string,
  branch: string,
): Promise<IntegratedWave[]> {
  const log = await git(
    root,
    "log",
    "--first-parent",
    "--reverse",
    `--format=${TRAILER_FORMAT}`,
    `${trunk}..${branch}`,
  );
  if (log.exitCode !== 0) return [];
  const waves: IntegratedWave[] = [];
  for (const record of log.stdout.split("\x1e")) {
    const [sha, waveText, ticketText] = record.trim().split("\x1f");
    if (sha === undefined || waveText === undefined || !/^\d+$/.test(waveText.trim())) continue;
    const tickets = (ticketText ?? "")
      .split(",")
      .map((ticket) => ticket.trim())
      .filter((ticket) => ticket.length > 0);
    waves.push({ wave: Number(waveText.trim()), tickets, sha });
  }
  return waves;
}

function sameWaves(left: readonly IntegratedWave[], right: readonly IntegratedWave[]): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

/**
 * Reads `branch.json` and reconciles it with the `Emet-Wave` trailers in git,
 * rewriting the file when a wave is missing. Returns `null` when the branch
 * does not exist. `trunk` is the ref the waves are counted from; it defaults to
 * the one the checkout's config names.
 */
export async function readSpecBranchState(
  root: string,
  spec: string,
  trunk?: string,
): Promise<SpecBranchState | null> {
  const branch = specBranchName(spec);
  if (!(await branchExists(root, branch))) return null;
  const recorded = readRecordedWaves(root, spec);
  const base =
    trunk ?? (await resolveTrunk(root, (await loadForgeConfigWithDefaults(root)).config));
  const waves = await wavesFromTrailers(root, base, branch);
  const state: SpecBranchState = {
    spec,
    branch,
    tip: await requireGit(root, "rev-parse", branch),
    waves,
  };
  if (recorded === null || !sameWaves(recorded, waves)) writeBranchFile(root, state);
  return state;
}

/** The trunk ref a spec branch forks from: `<remote>/<trunk>` in `pr` mode, local trunk in `merge` mode. */
export function specTrunkReference(config: ForgeConfig): string {
  return trunkReference(config.repo.remote, config.repo.trunk, config.landing.mode === "merge");
}

async function resolveTrunk(root: string, config: ForgeConfig): Promise<string> {
  const reference = specTrunkReference(config);
  const found = await git(root, "rev-parse", "--verify", "--quiet", `${reference}^{commit}`);
  return found.exitCode === 0 ? reference : config.repo.trunk;
}

/** The policy read from the Trusted base, the trunk ref it names, and a note when the checkout differs. */
export interface TrustedRepoConfig {
  config: ForgeConfig;
  trunk: string;
  note?: string;
}

type TrunkName = ForgeConfig["repo"];

/** The remote and trunk the config committed at `ref` names, or undefined when it has no readable config. */
async function trunkNamedAt(root: string, ref: string): Promise<TrunkName | undefined> {
  const shown = await Promise.all(
    [CONFIG_FILE, LEGACY_CONFIG_FILE].map((file) => git(root, "show", `${ref}:${file}`)),
  );
  const text = shown.find((result) => result.exitCode === 0)?.stdout;
  if (text === undefined) return undefined;
  try {
    const raw: unknown = JSON.parse(text);
    if (!isObject(raw)) return undefined;
    const named = isObject(raw.repo) ? raw.repo : {};
    const defaults = DEFAULT_FORGE_CONFIG.repo;
    return {
      trunk: typeof named.trunk === "string" ? named.trunk : defaults.trunk,
      remote: typeof named.remote === "string" ? named.remote : defaults.remote,
    };
  } catch {
    return undefined;
  }
}

/** Whether both name one trunk. In `merge` mode trunk is the local branch, so the remote is moot. */
function isSameTrunk(config: ForgeConfig, left: TrunkName, right: TrunkName): boolean {
  return (
    left.trunk === right.trunk && (config.landing.mode === "merge" || left.remote === right.remote)
  );
}

/** A full ref as messages show it: `origin/main`, `main`. */
function shortReference(ref: string): string {
  return ref.replace(/^refs\/(?:heads|remotes)\//, "");
}

async function commitAt(root: string, ref: string): Promise<string | undefined> {
  const found = await git(root, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  return found.exitCode === 0 ? found.stdout : undefined;
}

/**
 * The default branch, the one ref a commit on a wave cannot choose: `origin`'s
 * (or the first other remote's) `HEAD`, else the usual names on `origin` and
 * then locally. The remote is not read from the config, which a wave can edit.
 */
async function findDefaultBranch(root: string): Promise<string | undefined> {
  const heads = await git(root, "for-each-ref", "--format=%(symref)", "refs/remotes/*/HEAD");
  const remoteHeads = heads.stdout.split("\n").filter(Boolean);
  const initial = await git(root, "config", "--get", "init.defaultBranch");
  const names = ["main", "master", ...(initial.stdout === "" ? [] : [initial.stdout])];
  const candidates = [
    ...remoteHeads.filter((ref) => ref.startsWith("refs/remotes/origin/")),
    ...remoteHeads,
    ...names.map((name) => `refs/remotes/origin/${name}`),
    ...names.map((name) => `refs/heads/${name}`),
  ];
  const found = await Promise.all(candidates.map((ref) => commitAt(root, ref)));
  return candidates.find((_ref, index) => found[index] !== undefined);
}

/**
 * The full ref of the trunk `name` describes: the one the landing mode reads,
 * else any branch of that name. Full refs, because a local branch or a tag
 * called `origin/main` would shadow the short name.
 */
async function findTrunkBranch(
  root: string,
  config: ForgeConfig,
  name: TrunkName,
): Promise<string | undefined> {
  const local = `refs/heads/${name.trunk}`;
  const preferred =
    config.landing.mode === "merge"
      ? [local]
      : [`refs/remotes/${name.remote}/${name.trunk}`, local];
  const found = await Promise.all(preferred.map((ref) => commitAt(root, ref)));
  const reference = preferred.find((_ref, index) => found[index] !== undefined);
  if (reference !== undefined) return reference;
  const refs = await git(
    root,
    "for-each-ref",
    "--format=%(refname)",
    `refs/remotes/*/${name.trunk}`,
  );
  return refs.stdout.split("\n").find((ref) => ref !== "");
}

/** A trunk named earlier in the config history of `trunk` that still names itself. */
async function findStandingFormerTrunk(
  root: string,
  config: ForgeConfig,
  trunk: string,
): Promise<string | undefined> {
  const history = await git(
    root,
    "log",
    "--full-history",
    "--format=%H",
    trunk,
    "--",
    CONFIG_FILE,
    LEGACY_CONFIG_FILE,
  );
  const commits = history.exitCode === 0 ? history.stdout.split("\n").filter(Boolean) : [];
  const named = await Promise.all(commits.map((commit) => trunkNamedAt(root, commit)));
  const others = new Map<string, TrunkName>();
  for (const name of named) {
    if (name === undefined || isSameTrunk(config, name, config.repo)) continue;
    others.set(`${name.remote}/${name.trunk}`, name);
  }
  const formers = await Promise.all(
    [...others.values()].map(async (name) => {
      const ref = await findTrunkBranch(root, config, name);
      const current = ref === undefined ? undefined : await trunkNamedAt(root, ref);
      const stands = current !== undefined && isSameTrunk(config, current, name);
      return ref !== undefined && stands ? [ref] : [];
    }),
  );
  return formers.flat()[0];
}

/** What contradicts `trunk` being the trunk, or undefined when nothing does. */
async function findTrunkConflict(
  root: string,
  config: ForgeConfig,
  trunk: string,
): Promise<string | undefined> {
  const anchor = await findDefaultBranch(root);
  const anchored = anchor === undefined ? undefined : await trunkNamedAt(root, anchor);
  if (anchor === undefined || anchored === undefined) {
    const former = await findStandingFormerTrunk(root, config, trunk);
    return former === undefined ? undefined : `${shortReference(former)} still names itself`;
  }
  if (isSameTrunk(config, anchored, config.repo)) return undefined;
  const reference = await findTrunkBranch(root, config, anchored);
  const landed = reference === undefined ? undefined : await trunkNamedAt(root, reference);
  if (reference === undefined || landed === undefined) {
    return `${shortReference(anchor)} names ${anchored.trunk}`;
  }
  if (isSameTrunk(config, landed, config.repo)) return undefined;
  return isSameTrunk(config, landed, anchored)
    ? `${shortReference(reference)} still names itself`
    : `${shortReference(reference)} names ${landed.trunk}`;
}

/**
 * Refuses a trunk that the work under review chose. The default branch is the
 * anchor: `repo.remote` and `repo.trunk` must be the ones its config names, or
 * the ones that trunk's own config has since moved to. When the default branch
 * has no config, a trunk named earlier in the config history that still names
 * itself refuses. `trunk` must also resolve to that branch itself, not to a
 * local branch or tag that shadows its name.
 *
 * Not covered: the first config of a repo has nothing to be compared with, so
 * the trunk it names is accepted. Local trunk is trusted in `merge` mode.
 */
async function requireLandedTrunk(root: string, config: ForgeConfig, trunk: string): Promise<void> {
  const conflict = await findTrunkConflict(root, config, trunk);
  if (conflict !== undefined) {
    throw new SpecBranchRefusedError(
      `the config at ${trunk} makes it the trunk, but ${conflict}; a "repo.trunk" or "repo.remote" change counts once it lands on the trunk it replaces. Land it there first, or undo it`,
    );
  }
  const read = await commitAt(root, trunk);
  if (read === undefined) return;
  const branch = await findTrunkBranch(root, config, config.repo);
  if (branch !== undefined && (await commitAt(root, branch)) === read) return;
  throw new SpecBranchRefusedError(
    `${trunk} does not resolve to the trunk branch${branch === undefined ? "" : ` ${branch}`}; rename the local branch or tag called ${trunk}`,
  );
}

/**
 * Loads the config from trunk with {@link loadTrustedConfig}. The checkout's
 * config only says where trunk is; when the config found there names another
 * trunk, that one is read instead, once. Refuses when the config that decides
 * still names another trunk: its policy must never govern a merge into a ref it
 * was not read from. Refuses too when the work under review chose that
 * trunk, see {@link requireLandedTrunk}. Never fetches.
 */
export async function loadTrustedRepoConfig(root: string): Promise<TrustedRepoConfig> {
  const { config: checkout } = await loadForgeConfigWithDefaults(root);
  let source = await resolveTrunk(root, checkout);
  let loaded = await loadTrustedConfig(root, source);
  const named = await resolveTrunk(root, loaded.config);
  if (named !== source) {
    source = named;
    loaded = await loadTrustedConfig(root, source);
  }
  const trunk = await resolveTrunk(root, loaded.config);
  if (trunk !== source) {
    throw new SpecBranchRefusedError(
      `the config at ${source} names ${trunk} as trunk; its policy cannot decide a landing on ${trunk}. Fix "repo" in the emet config`,
    );
  }
  await requireLandedTrunk(root, loaded.config, trunk);
  return {
    config: loaded.config,
    trunk,
    ...(loaded.checkoutDiffers
      ? { note: `note: the emet config in this checkout differs from ${source}; using ${source}'s` }
      : {}),
  };
}

async function trustedLandContext(context: SpecBranchContext): Promise<SpecBranchContext> {
  const { root, spec, config: checkout } = context;
  if (checkout.landing.mode !== "merge") {
    await git(root, "fetch", checkout.repo.remote, checkout.repo.trunk);
  }
  const { config, trunk, note } = await loadTrustedRepoConfig(root);
  if (note !== undefined) console.error(note);
  return { root, spec, config, trunk };
}

async function checkedOutBranches(root: string): Promise<Map<string, string>> {
  const listing = await git(root, "worktree", "list", "--porcelain");
  const branches = new Map<string, string>();
  if (listing.exitCode !== 0) return branches;
  let directory = "";
  for (const line of listing.stdout.split("\n")) {
    if (line.startsWith("worktree ")) directory = line.slice("worktree ".length);
    else if (line.startsWith("branch refs/heads/")) {
      branches.set(line.slice("branch refs/heads/".length), directory);
    }
  }
  return branches;
}

async function refuseForeignCheckout(spec: string): Promise<void> {
  const head = await git(process.cwd(), "symbolic-ref", "--short", "-q", "HEAD");
  const other = /^spec\/(.+?)(?:-w\d+)?$/.exec(head.stdout)?.[1];
  if (other !== undefined && other !== spec) {
    throw new SpecBranchRefusedError(
      `spec ${other} is checked out here (${head.stdout}); switch this checkout away before ensuring spec ${spec}`,
    );
  }
}

async function ensure(context: SpecBranchContext): Promise<number> {
  const { root, spec, trunk } = context;
  await refuseForeignCheckout(spec);
  const branch = specBranchName(spec);
  const trunkCheck = await git(root, "rev-parse", "--verify", "--quiet", `${trunk}^{commit}`);
  if (trunkCheck.exitCode !== 0) {
    throw new SpecBranchRefusedError(`trunk ${trunk} does not exist`);
  }
  if (!(await branchExists(root, branch))) await requireGit(root, "branch", branch, trunk);
  const state = await readSpecBranchState(root, spec);
  if (state === null) throw new SpecBranchRefusedError(`could not create ${branch}`);
  writeBranchFile(root, state);
  console.log(JSON.stringify(state));
  return exitCodes.success;
}

interface IntegrateOptions {
  wave: number;
  branch: string;
  tickets: string[];
}

/**
 * Moves `branch` from `tip` to its descendant `commit`. A worktree holding the
 * branch is fast-forwarded in place, so it must be clean, and a file git does
 * not track is never overwritten. Returns why the branch was left alone.
 */
export async function moveSpecBranch(
  root: string,
  branch: string,
  tip: string,
  commit: string,
): Promise<string | undefined> {
  const holder = (await checkedOutBranches(root)).get(branch);
  if (holder === undefined) {
    const updated = await git(root, "update-ref", `refs/heads/${branch}`, commit, tip);
    return updated.exitCode === 0 ? undefined : `git update-ref failed: ${updated.stderr}`;
  }
  const changes = await git(holder, "status", "--porcelain", "--untracked-files=no");
  if (changes.exitCode !== 0) return `git status failed in ${holder}: ${changes.stderr}`;
  if (changes.stdout.length > 0) return `${branch} is checked out in ${holder} and not clean`;
  const forwarded = await git(holder, "merge", "--ff-only", "--no-overwrite-ignore", "-q", commit);
  return forwarded.exitCode === 0
    ? undefined
    : `could not fast-forward ${branch} in ${holder}: ${forwarded.stderr}`;
}

async function advanceSpecBranch(
  root: string,
  branch: string,
  tip: string,
  merged: string,
  message: string[],
): Promise<string> {
  const tree = await git(root, "merge-tree", "--write-tree", tip, merged);
  if (tree.exitCode !== 0) {
    throw new SpecBranchRefusedError(`merge conflict between ${merged} and ${branch}`);
  }
  const treeSha = tree.stdout.split("\n")[0] ?? "";
  const messageArguments = message.flatMap((part) => ["-m", part]);
  const commit = await requireGit(
    root,
    "commit-tree",
    treeSha,
    "-p",
    tip,
    "-p",
    merged,
    ...messageArguments,
  );
  const refusal = await moveSpecBranch(root, branch, tip, commit);
  if (refusal !== undefined) throw new SpecBranchRefusedError(refusal);
  return commit;
}

async function pushSpecBranch(
  context: SpecBranchContext,
  branch: string,
  options: IntegrateOptions,
): Promise<void> {
  if (!context.config.landing.pushSpecBranch) return;
  const remoteName = context.config.repo.remote;
  const remote = await git(context.root, "remote", "get-url", remoteName);
  if (remote.exitCode !== 0) {
    console.error(`emet spec-branch: no ${remoteName} remote; spec branch not pushed`);
    return;
  }
  const pushed = await git(context.root, "push", remoteName, `${branch}:${branch}`);
  if (pushed.exitCode !== 0) {
    const rerun = `emet spec-branch integrate --spec ${context.spec} --wave ${options.wave} --tickets ${options.tickets.join(",")}`;
    throw new SpecBranchRefusedError(
      `pushing ${branch} failed: ${pushed.stderr}\nthe merge is local in ${branch}; rerun \`${rerun}\` to push it`,
    );
  }
}

async function integrate(context: SpecBranchContext, options: IntegrateOptions): Promise<number> {
  const { root, spec } = context;
  const branch = specBranchName(spec);
  const state = await readSpecBranchState(root, spec);
  if (state === null) {
    throw new SpecBranchRefusedError(`${branch} does not exist; run \`emet spec-branch ensure\``);
  }
  if (state.waves.some((entry) => entry.wave === options.wave)) {
    await pushSpecBranch(context, branch, options);
    console.log(JSON.stringify(state));
    return exitCodes.success;
  }
  if (!(await branchExists(root, options.branch))) {
    throw new SpecBranchRefusedError(`wave branch ${options.branch} does not exist`);
  }
  const ancestor = await git(root, "merge-base", "--is-ancestor", options.branch, branch);
  if (ancestor.exitCode === 0) {
    throw new SpecBranchRefusedError(`${options.branch} is already merged into ${branch}`);
  }
  const commit = await advanceSpecBranch(root, branch, state.tip, options.branch, [
    `chore: 🔀 integrate wave ${options.wave} of ${spec}`,
    `Emet-Wave: ${options.wave}\nEmet-Tickets: ${options.tickets.join(",")}`,
  ]);
  const next: SpecBranchState = {
    spec,
    branch,
    tip: commit,
    waves: [...state.waves, { wave: options.wave, tickets: options.tickets, sha: commit }],
  };
  writeBranchFile(root, next);
  appendEvent({
    kind: "spec.integrate",
    repo: root,
    origin: "auto",
    data: { spec, wave: options.wave, tickets: options.tickets, tip: commit },
  });
  await pushSpecBranch(context, branch, options);
  console.log(JSON.stringify(next));
  return exitCodes.success;
}

async function status(context: SpecBranchContext): Promise<number> {
  const { root, spec, trunk } = context;
  const state = await readSpecBranchState(root, spec);
  if (state === null) {
    console.log(JSON.stringify({ spec, branch: specBranchName(spec), exists: false, waves: [] }));
    return exitCodes.success;
  }
  const behind = await requireGit(root, "rev-list", "--count", `${state.branch}..${trunk}`);
  console.log(JSON.stringify({ ...state, behindTrunk: Number(behind) }));
  return exitCodes.success;
}

function flagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("--")) {
    throw new SpecBranchUsageError(`${flag} requires a value\n\n${USAGE}`);
  }
  return value;
}

function requireFlag(argv: readonly string[], flag: string): string {
  const value = flagValue(argv, flag);
  if (value === undefined) throw new SpecBranchUsageError(`missing ${flag}\n\n${USAGE}`);
  return value;
}

function parseIntegrateOptions(argv: readonly string[], spec: string): IntegrateOptions {
  const waveText = requireFlag(argv, "--wave");
  if (!/^\d+$/.test(waveText)) {
    throw new SpecBranchUsageError(`--wave must be a number\n\n${USAGE}`);
  }
  const wave = Number(waveText);
  const tickets = requireFlag(argv, "--tickets")
    .split(",")
    .map((ticket) => ticket.trim())
    .filter((ticket) => ticket.length > 0);
  if (tickets.length === 0) {
    throw new SpecBranchUsageError(`--tickets lists no ticket\n\n${USAGE}`);
  }
  return { wave, tickets, branch: flagValue(argv, "--branch") ?? waveBranchName(spec, wave) };
}

async function resolveMainWorktree(cwd: string): Promise<string> {
  const common = await git(cwd, "rev-parse", "--path-format=absolute", "--git-common-dir");
  if (common.exitCode !== 0) throw new SpecBranchRefusedError("not inside a git repository");
  return path.dirname(await realpath(common.stdout));
}

async function dispatch(subcommand: string, argv: string[]): Promise<number> {
  const spec = requireFlag(argv, "--spec");
  const root = await resolveMainWorktree(process.cwd());
  const { config } = await loadForgeConfigWithDefaults(root);
  const context: SpecBranchContext = {
    root,
    spec,
    config,
    trunk: await resolveTrunk(root, config),
  };
  switch (subcommand) {
    case "ensure":
      return ensure(context);
    case "integrate":
      return integrate(context, parseIntegrateOptions(argv, spec));
    case "status":
      return status(context);
    case "sync":
      return (await import("./speclanding")).runSync(argv, context);
    case "land":
      return (await import("./speclanding")).runLand(argv, await trustedLandContext(context));
    case "abandon":
      return (await import("./specabandon")).runAbandon(argv, context);
  }
  throw new SpecBranchUsageError(`unknown subcommand ${subcommand}\n\n${USAGE}`);
}

/** Runs `emet spec-branch`; returns the process exit code. */
export async function run(argv: string[]): Promise<number> {
  const [subcommand, ...rest] = argv;
  if (subcommand === undefined || subcommand === "--help" || subcommand === "-h") {
    console.log(USAGE);
    return subcommand === undefined ? exitCodes.usage : exitCodes.success;
  }
  try {
    return await dispatch(subcommand, rest);
  } catch (error: unknown) {
    return reportCaught(error, exitCodes.internal);
  }
}
