import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import {
  DEFAULT_FORGE_CONFIG,
  ForgeConfigError,
  loadForgeConfigWithDefaults,
  requireForgeConfig,
  resolveRepoRoot,
} from "./config";
import { reportCaught } from "./errors";
import {
  didAcquireLock,
  didReclaimStaleLock,
  type LockHolder,
  releaseLock,
  resolveLockDirectory,
} from "./locks";
import { LEGACY_PRODUCT, LEGACY_RUN_DIR, PRODUCT, RUN_DIR } from "./names";
import { errnoCode, isObject } from "./narrow";
import { optionalProperty } from "./optional";
import {
  classifyRun,
  readProcessStartToken,
  resolveRunDirSync,
  resolveSessionSlug,
  type RunVerdict,
} from "./runs";
import { findSurfaceOverlaps } from "./surfaces";
import { listWorktreeEntries, resolveWorktreeOwner, type WorktreeEntry } from "./worktrees";

/**
 * Per-ticket reservations under `<git-common-dir>/emet/tickets/` — the
 * registry two `/emet` coordinators race against so the same ticket never
 * gets dispatched twice at once. See PROJ-256/PROJ-258. `<git-common-dir>`
 * (resolved via `git rev-parse --git-common-dir`) rather than `.git`
 * directly, because every worktree of a repo shares one `.git` and what this
 * protects is host-wide, not per-worktree.
 *
 * Worktree ownership itself is *not* tracked here — that rides on git's own
 * `git worktree lock` primitive (written via `lockreason.ts`, parsed by
 * `worktrees.ts`'s `resolveWorktreeOwner`), not a parallel JSON registry
 * that could disagree with git about which worktrees exist.
 *
 * **Call this through `emet claims`, never through an inline `bun
 * -e` snippet.** A coordinator once called the positional
 * {@link didReserveTicket} with its arguments in the wrong order —
 * `(ticket, runId, anchorPid)` instead of `(runId, anchorPid, ticket)`, three
 * positional parameters where two are `string` — and since ad-hoc snippets
 * never pass through `typecheck`, the malformed reservation
 * (`{runId:"PROJ-285", anchorPid:"session_...", ticket:1090684}`) was written
 * to disk without a single error surfacing. That ticket (PROJ-285) never had a
 * real reservation, and its worker went on to lose worktree isolation
 * entirely — the dispatch mutex hadn't failed, it had never existed for that
 * ticket. {@link didReserveTicket} and {@link releaseTicket} now validate
 * their inputs and throw immediately on a malformed call instead of writing
 * it through; the CLI below (`if (import.meta.main)`) is the supported
 * calling convention.
 */

export interface Reservation {
  readonly runId: string;
  readonly anchorPid: number;
  readonly anchorStartToken?: string;
  readonly ticket: string;
  readonly reservedAt: number;
  /**
  The reserving run's own `resolveSessionSlug()` at write time — captured
  here rather than re-derived from the *checking* caller's `cwd` when a
  reservation is later read back, since a worktree worker's `cwd` differs
  from the coordinator's (or a sibling worker's), and `classifyRun`'s
  transcript lookup only finds the right file under the *owner's* slug.
  */
  readonly sessionSlug: string;
  /**
   * The ticket's allowed edit surfaces (globs), set by `--surfaces`. A
   * reserve whose surfaces overlap a live or idle claim of another run is
   * denied with a {@link SurfaceDenial}.
   */
  readonly surfaces?: readonly string[];
}

/**
 * Why {@link didReserveTicket} refused a reserve over surfaces: `globA` is the
 * requester's glob, `globB` the glob of `otherTicket`, held by `otherRun`.
 */
export interface SurfaceDenial {
  readonly otherRun: string;
  readonly otherTicket: string;
  readonly globA: string;
  readonly globB: string;
}

/**
 * The ticket-id shape this module enforces — historically hardcoded to
 * `AO-<digits>` (a Linear team key), now sourced from
 * `emet.config.json`'s `ticket.idPattern` via {@link configureTicketPattern}
 * so this module works against any repo's ticket ids, not only one Linear
 * team's. Defaults to a generic `<UPPERCASE-PREFIX>-<digits>` shape (still
 * matching `AO-<digits>`) until `run()` configures it from the repo's own
 * config. Rejecting anything outside the configured shape at the door is
 * what would have caught the PROJ-285 incident (see the file-level doc
 * comment): a `ticket` argument that's actually a `runId` or a bare number
 * never matches a well-formed pattern.
 */
let TICKET_PATTERN = new RegExp(DEFAULT_FORGE_CONFIG.ticket.idPattern);

/**
 * Overrides {@link TICKET_PATTERN} from a repo's own `emet.config.json`.
 * Called once, by `run()`, before any reservation logic executes — every
 * function below reads the module-level `TICKET_PATTERN` rather than taking
 * it as a parameter, so this is the single point of configuration and every
 * call site (including this file's own tests) stays untouched.
 */
export function configureTicketPattern(source: string): void {
  TICKET_PATTERN = new RegExp(source);
}

/**
 * Throws with a message naming the exact bad argument and its position,
 * rather than letting a malformed call silently write a corrupt reservation
 * — the PROJ-285 failure mode this whole module exists to close off. Called at
 * the top of every function that accepts `runId`/`anchorPid`/`ticket`, before
 * any lock is acquired or any file is touched.
 */
function assertValidReservationArguments(runId: string, anchorPid: number, ticket: string): void {
  if (typeof runId !== "string" || runId.length === 0) {
    throw new TypeError(
      `emet-claims: runId must be a non-empty string, got ${JSON.stringify(runId)}. Check argument order — the signature is (runId, anchorPid, ticket).`,
    );
  }
  if (!Number.isSafeInteger(anchorPid) || anchorPid <= 0) {
    throw new TypeError(
      `emet-claims: anchorPid must be a positive integer, got ${JSON.stringify(anchorPid)}. Check argument order — the signature is (runId, anchorPid, ticket).`,
    );
  }
  if (!TICKET_PATTERN.test(ticket)) {
    throw new TypeError(
      `emet-claims: ticket must match ${TICKET_PATTERN} (e.g. "PROJ-321"), got ${JSON.stringify(ticket)}. Check argument order — the signature is (runId, anchorPid, ticket).`,
    );
  }
}

function assertValidTicket(ticket: string): void {
  if (!TICKET_PATTERN.test(ticket)) {
    throw new TypeError(
      `emet-claims: ticket must match ${TICKET_PATTERN} (e.g. "PROJ-321"), got ${JSON.stringify(ticket)}.`,
    );
  }
}

/**
Resolves `<git-common-dir>/emet`, the shared root every worktree of this repo agrees on, falling back to a pre-rename `<git-common-dir>/forge` while only that one holds a `tickets/` directory, so an empty `emet/` appearing next to live legacy reservations never moves the root. Reuses `locks.ts`'s own `--git-common-dir` resolution rather than a second copy of it.
*/
async function resolveForgeDirectory(): Promise<string> {
  const currentDirectory = await resolveLockDirectory(PRODUCT);
  const legacyDirectory = path.join(path.dirname(currentDirectory), LEGACY_PRODUCT);
  const legacyTicketsExist = existsSync(path.join(legacyDirectory, "tickets"));
  const currentTicketsExist = existsSync(path.join(currentDirectory, "tickets"));
  return legacyTicketsExist && !currentTicketsExist ? legacyDirectory : currentDirectory;
}

function ticketsDirectory(forgeDirectory: string): string {
  return path.join(forgeDirectory, "tickets");
}

function reservationFilePath(forgeDirectory: string, ticket: string): string {
  return path.join(ticketsDirectory(forgeDirectory), `${ticket}.json`);
}

function reservationLockPath(forgeDirectory: string, ticket: string): string {
  return path.join(ticketsDirectory(forgeDirectory), `${ticket}.lock`);
}

/**
 * One lock for every reserve that carries surfaces, so two runs reserving
 * different tickets with overlapping surfaces cannot both pass the check.
 */
function surfacesLockPath(forgeDirectory: string): string {
  return path.join(ticketsDirectory(forgeDirectory), ".surfaces.lock");
}

function assertValidSurfaces(surfaces: readonly string[] | undefined): void {
  if (surfaces === undefined) return;
  if (
    !Array.isArray(surfaces) ||
    surfaces.length === 0 ||
    !surfaces.every((glob) => typeof glob === "string" && glob.length > 0)
  ) {
    throw new TypeError(
      `emet-claims: surfaces must be a non-empty list of globs, got ${JSON.stringify(surfaces)}.`,
    );
  }
}

/**
 * Splits a `--surfaces` value on commas outside `{...}` braces, so a brace glob
 * such as `src/{a,b}.ts` stays one entry. Throws when no glob remains.
 */
export function parseSurfacesFlag(value: string): string[] {
  const globs: string[] = [];
  let depth = 0;
  let current = "";
  for (const character of value) {
    if (character === "{") depth++;
    if (character === "}") depth = Math.max(0, depth - 1);
    if (character === "," && depth === 0) {
      globs.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  globs.push(current);
  const trimmed = globs.map((glob) => glob.trim()).filter((glob) => glob.length > 0);
  if (trimmed.length === 0) {
    throw new Error("emet:claims — --surfaces needs at least one glob");
  }
  return trimmed;
}

/**
 * The first overlap between `surfaces` and a claim of another run that is
 * live or idle. Claims of `runId`, claims of `ticket` itself, claims without
 * surfaces and dead claims are ignored.
 */
function findCrossRunSurfaceDenial(
  runId: string,
  ticket: string,
  surfaces: readonly string[],
  reservations: readonly Reservation[],
  classifyRunOptions: Parameters<typeof classifyRun>[3],
): SurfaceDenial | undefined {
  for (const other of reservations) {
    if (other.runId === runId || other.ticket === ticket) continue;
    if (other.surfaces === undefined || other.surfaces.length === 0) continue;
    const [overlap] = findSurfaceOverlaps([
      { ticket, surfaces },
      { ticket: other.ticket, surfaces: other.surfaces },
    ]);
    if (overlap === undefined) continue;
    const verdict = classifyRun(
      other.anchorPid,
      other.sessionSlug,
      other.runId,
      withAnchorStartToken(classifyRunOptions, other),
    );
    if (verdict === "dead") continue;
    return {
      otherRun: other.runId,
      otherTicket: other.ticket,
      globA: overlap.globA,
      globB: overlap.globB,
    };
  }
  return undefined;
}

function readJsonFile(filePath: string): unknown {
  try {
    return JSON.parse(readFileSync(filePath, "utf8"));
  } catch (error) {
    if (errnoCode(error) === "ENOENT") return undefined;
    throw error;
  }
}

function readReservationFile(filePath: string): Reservation | undefined {
  const raw = readJsonFile(filePath);
  return isValidReservationShape(raw) ? raw : undefined;
}

function listReservationFiles(directory: string): Reservation[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => readReservationFile(path.join(directory, name)))
    .filter((entry): entry is Reservation => entry !== undefined);
}

/**
 * How long a reservation-write lock may sit before its holder is considered
 * a pid-reuse victim rather than a genuinely slow writer — see
 * `isLockStale`'s own doc comment for why the age check only ever fires
 * once the pid is *also* confirmed dead. The write this lock guards
 * (read one small JSON file, decide, write one small JSON file) is
 * sub-millisecond, so this only exists as a defensive ceiling, not a
 * realistic wait.
 */
const RESERVATION_LOCK_MAX_AGE_MS = 5 * 60_000;

function buildReservationLockHolder(): LockHolder {
  return { pid: process.pid, worktree: process.cwd(), acquiredAt: Date.now() };
}

/**
 * Atomic acquire via `locks.ts`'s `didAcquireLock`/`didReclaimStaleLock` —
 * unlike a bare `mkdirSync`, this reclaims immediately if the process that
 * held the lock died mid-reservation (killed between acquiring this lock
 * and its `finally` release below), rather than leaving `<ticket>.lock`
 * behind forever and permanently blocking that ticket from ever being
 * reserved again.
 */
function didAcquireReservationLock(lockPath: string): boolean {
  if (didAcquireLock(lockPath, buildReservationLockHolder())) return true;
  if (didReclaimStaleLock(lockPath, RESERVATION_LOCK_MAX_AGE_MS)) {
    return didAcquireLock(lockPath, buildReservationLockHolder());
  }
  return false;
}

/**
 * Pure decision at the heart of {@link didReserveTicket}, split out so the
 * "only one wins" semantics are unit-testable without real concurrency or a
 * `/proc`/git dependency. `runId` may (re)write the reservation when there
 * is none yet, when it already owns it (idempotent re-reservation), or when
 * the current owner's run has been classified `'dead'` — never on `'live'`
 * or `'idle'`, since idle is deliberately ambiguous and must never be
 * auto-reclaimed.
 */
export function shouldWriteReservation(
  runId: string,
  existing: Reservation | undefined,
  existingOwnerVerdict: RunVerdict,
): boolean {
  if (!existing) return true;
  if (existing.runId === runId) return true;
  return existingOwnerVerdict === "dead";
}

/**
 * Attempts to reserve `ticket` for `runId`/`anchorPid`. Returns `false`
 * both when the lock itself is contested right now (another reservation
 * attempt for the same ticket is mid-flight — vanishingly short window,
 * retry later) and when the ticket is genuinely already held by a live or
 * idle run; returns `true` once the reservation file is written.
 *
 * `classifyRunOptions` is an escape hatch for tests only — it threads
 * straight through to the internal `classifyRun` call so a test can inject
 * a fake `isAnchorAliveFn`/`transcriptMtimeFn` instead of depending on a
 * real `claude`-ancestor process, which does not exist on a plain CI
 * runner. Production callers never pass this.
 *
 * With `surfaces`, the claim stores them, and the reserve is denied with a
 * {@link SurfaceDenial} (never `true`, so compare the result with `=== true`)
 * when they overlap the surfaces of a live or idle claim held by another run.
 * Without `surfaces` the result is always a boolean, as before.
 */
export async function didReserveTicket(
  runId: string,
  anchorPid: number,
  ticket: string,
  forgeDirectory?: string,
  classifyRunOptions?: Parameters<typeof classifyRun>[3],
  surfaces?: readonly string[],
): Promise<boolean | SurfaceDenial> {
  assertValidReservationArguments(runId, anchorPid, ticket);
  assertValidSurfaces(surfaces);
  const resolvedForgeDirectory = forgeDirectory ?? (await resolveForgeDirectory());
  mkdirSync(ticketsDirectory(resolvedForgeDirectory), { recursive: true });

  const lockPath = reservationLockPath(resolvedForgeDirectory, ticket);
  if (!didAcquireReservationLock(lockPath)) return false;

  try {
    if (surfaces === undefined) {
      return writeReservationIfFree(
        runId,
        anchorPid,
        ticket,
        resolvedForgeDirectory,
        classifyRunOptions,
      );
    }
    const surfacesLock = surfacesLockPath(resolvedForgeDirectory);
    if (!didAcquireReservationLock(surfacesLock)) return false;
    try {
      const denial = findCrossRunSurfaceDenial(
        runId,
        ticket,
        surfaces,
        listReservationFiles(ticketsDirectory(resolvedForgeDirectory)),
        classifyRunOptions,
      );
      if (denial !== undefined) return denial;
      return writeReservationIfFree(
        runId,
        anchorPid,
        ticket,
        resolvedForgeDirectory,
        classifyRunOptions,
        surfaces,
      );
    } finally {
      releaseLock(surfacesLock);
    }
  } finally {
    releaseLock(lockPath);
  }
}

/** The write step of {@link didReserveTicket}, run under the ticket's lock. */
function writeReservationIfFree(
  runId: string,
  anchorPid: number,
  ticket: string,
  resolvedForgeDirectory: string,
  classifyRunOptions: Parameters<typeof classifyRun>[3],
  surfaces?: readonly string[],
): boolean {
  const filePath = reservationFilePath(resolvedForgeDirectory, ticket);
  const existing = readReservationFile(filePath);
  const existingOwnerVerdict = existing
    ? classifyRun(
        existing.anchorPid,
        existing.sessionSlug,
        existing.runId,
        withAnchorStartToken(classifyRunOptions, existing),
      )
    : "dead";

  if (!shouldWriteReservation(runId, existing, existingOwnerVerdict)) return false;

  const reservation: Reservation = {
    runId,
    anchorPid,
    ...optionalProperty("anchorStartToken", readProcessStartToken(anchorPid)),
    ticket,
    reservedAt: Date.now(),
    sessionSlug: resolveSessionSlug(),
    ...optionalProperty("surfaces", surfaces),
  };
  writeJsonAtomically(filePath, reservation);
  return true;
}

export type ReleaseTicketResult =
  | { readonly outcome: "released"; readonly previousOwnerRunId?: string }
  | { readonly outcome: "not-reserved" }
  | { readonly outcome: "owned-by-another"; readonly ownerRunId: string };

/**
 * Releases `ticket`'s reservation, but only on behalf of `expectedRunId` —
 * the run this caller believes currently owns it. Before this ownership
 * check existed, `releaseTicket(ticket)` deleted the reservation file
 * unconditionally: `emet claims --release PROJ-321` from run B could free run
 * A's still-live reservation with no error at all, reopening the exact
 * double-dispatch race `didReserveTicket` exists to prevent — a real risk
 * once two coordinators (e.g. two Orca worktrees of the same repo) can both
 * reach for the same ticket id.
 *
 * Three outcomes rather than a boolean: `'not-reserved'` (nothing to
 * release — same no-op the old unconditional `rmSync` produced when the file
 * never existed) and `'owned-by-another'` (a real reservation exists, but for
 * a different run — refused unless `force`) are distinguishable so a caller
 * can tell "already clean" from "blocked." `force` is the deliberate escape
 * hatch for a human clearing a genuinely stuck reservation by hand.
 */
export async function releaseTicket(
  ticket: string,
  expectedRunId: string,
  options?: { readonly forgeDirectory?: string; readonly force?: boolean },
): Promise<ReleaseTicketResult> {
  assertValidTicket(ticket);
  const resolvedForgeDirectory = options?.forgeDirectory ?? (await resolveForgeDirectory());
  const filePath = reservationFilePath(resolvedForgeDirectory, ticket);
  const existing = readReservationFile(filePath);
  if (!existing) return { outcome: "not-reserved" };
  if (existing.runId !== expectedRunId && !options?.force) {
    return { outcome: "owned-by-another", ownerRunId: existing.runId };
  }
  rmSync(filePath, { force: true });
  return { outcome: "released", previousOwnerRunId: existing.runId };
}

export async function listReservations(forgeDirectory?: string): Promise<Reservation[]> {
  const resolvedForgeDirectory = forgeDirectory ?? (await resolveForgeDirectory());
  return listReservationFiles(ticketsDirectory(resolvedForgeDirectory));
}

function withAnchorStartToken(
  classifyRunOptions: Parameters<typeof classifyRun>[3],
  reservation: Reservation,
): Parameters<typeof classifyRun>[3] {
  return {
    ...classifyRunOptions,
    ...optionalProperty("anchorStartToken", reservation.anchorStartToken),
  };
}

function writeJsonAtomically(filePath: string, value: unknown): void {
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(temporaryPath, JSON.stringify(value, null, 2));
  renameSync(temporaryPath, filePath);
}

function isValidReservationShape(value: unknown): value is Reservation {
  if (!isObject(value)) return false;
  const record = value;
  return (
    typeof record.runId === "string" &&
    record.runId.length > 0 &&
    typeof record.anchorPid === "number" &&
    Number.isSafeInteger(record.anchorPid) &&
    record.anchorPid > 0 &&
    typeof record.ticket === "string" &&
    TICKET_PATTERN.test(record.ticket) &&
    typeof record.reservedAt === "number" &&
    typeof record.sessionSlug === "string" &&
    (record.surfaces === undefined ||
      (Array.isArray(record.surfaces) && record.surfaces.every((glob) => typeof glob === "string")))
  );
}

export interface PruneResult {
  readonly releasedTickets: string[];
  /**
  Files whose content doesn't pass {@link isValidReservationShape} — e.g. a
  past call with `runId`/`anchorPid`/`ticket` in the wrong order (the PROJ-285
  incident this module's validation now prevents at write time, but an
  already-corrupted file predates that fix). Never auto-deleted: a sweep that
  can't classify a record's owner must never guess at whether it's safe to
  remove. Reported by name so a human can inspect and delete it by hand.
  */
  readonly malformedFiles: string[];
}

/**
 * Sweeps every reservation file directly (not through {@link listReservations
 * }, which trusts its cast) and releases the ones whose owning run
 * classifies `'dead'` — the same verdict {@link shouldWriteReservation}
 * already treats as reclaimable on the next `didReserveTicket` call for that
 * ticket, exposed here as its own pass so a coordinator can clear the
 * registry without waiting for each ticket to be re-dispatched. `'live'` and
 * `'idle'` owners are left untouched. A file that fails
 * {@link isValidReservationShape} is skipped and reported separately rather
 * than passed to `classifyRun`, which expects well-typed fields it can't
 * defend against a corrupted record it never wrote.
 */
export async function pruneDeadReservations(
  forgeDirectory?: string,
  classifyRunOptions?: Parameters<typeof classifyRun>[3],
  isDryRun = false,
): Promise<PruneResult> {
  const resolvedForgeDirectory = forgeDirectory ?? (await resolveForgeDirectory());
  const directory = ticketsDirectory(resolvedForgeDirectory);
  const releasedTickets: string[] = [];
  const malformedFiles: string[] = [];

  if (!existsSync(directory)) {
    return { releasedTickets, malformedFiles };
  }

  for (const fileName of readdirSync(directory)) {
    if (!fileName.endsWith(".json")) continue;
    const filePath = path.join(directory, fileName);
    const raw: unknown = readJsonFile(filePath);
    if (!isValidReservationShape(raw)) {
      malformedFiles.push(fileName);
      continue;
    }
    const verdict = classifyRun(
      raw.anchorPid,
      raw.sessionSlug,
      raw.runId,
      withAnchorStartToken(classifyRunOptions, raw),
    );
    if (verdict === "dead") {
      if (!isDryRun) rmSync(filePath, { force: true });
      releasedTickets.push(raw.ticket);
    }
  }

  return { releasedTickets, malformedFiles };
}

/** A JSON file that lists surfaces, with the rest of its content kept for rewriting. */
interface SurfaceDocument {
  readonly filePath: string;
  readonly content: Record<string, unknown>;
  readonly surfaces: readonly string[];
}

/**
 * Reads a dispatch record or a `surface.json` (an object with `surfaces`, or a
 * bare list). Returns `undefined` when the file is missing and throws when it
 * cannot be rewritten without losing content.
 */
function readSurfaceDocument(filePath: string): SurfaceDocument | undefined {
  let raw: unknown;
  try {
    raw = readJsonFile(filePath);
  } catch (error) {
    throw new Error(`emet:claims — cannot read ${filePath}`, { cause: error });
  }
  if (raw === undefined) return undefined;
  const content = Array.isArray(raw) ? { surfaces: raw } : raw;
  if (isObject(content)) {
    const surfaces = content.surfaces ?? [];
    if (Array.isArray(surfaces) && surfaces.every((glob) => typeof glob === "string")) {
      return { filePath, content, surfaces };
    }
  }
  throw new Error(`emet:claims — ${filePath} holds no list of surfaces to widen`);
}

function mergeSurfaces(current: readonly string[], added: readonly string[]): string[] {
  return [...new Set([...current, ...added])];
}

function writeSurfaceDocument(document: SurfaceDocument, added: readonly string[]): void {
  writeJsonAtomically(document.filePath, {
    ...document.content,
    surfaces: mergeSurfaces(document.surfaces, added),
  });
}

function readWorkerSurfaceDocument(directory: string): SurfaceDocument {
  const filePath = path.join(directory, RUN_DIR, "surface.json");
  const legacyPath = path.join(directory, LEGACY_RUN_DIR, "surface.json");
  const current = readSurfaceDocument(filePath) ?? readSurfaceDocument(legacyPath);
  return { content: {}, surfaces: [], ...current, filePath };
}

/** The `surface.json` of every worktree locked for this run and ticket. */
function readWorkerSurfaceDocuments(
  worktrees: readonly WorktreeEntry[],
  runId: string,
  ticket: string,
): SurfaceDocument[] {
  return worktrees
    .filter((entry) => {
      const owner = resolveWorktreeOwner(entry);
      return owner?.runId === runId && owner.ticket === ticket && existsSync(entry.directory);
    })
    .map((entry) => readWorkerSurfaceDocument(entry.directory));
}

/** Runs `action` holding `lockPath`; `undefined` when another process holds it. */
function withReservationLock<T>(lockPath: string, action: () => T): T | undefined {
  if (!didAcquireReservationLock(lockPath)) return undefined;
  try {
    return action();
  } finally {
    releaseLock(lockPath);
  }
}

export type ExtendClaimResult =
  | {
      readonly outcome: "extended";
      readonly runId: string;
      readonly surfaces: readonly string[];
      readonly recordPath?: string;
      readonly surfacePaths: readonly string[];
    }
  | { readonly outcome: "not-reserved" }
  | { readonly outcome: "owned-by-another"; readonly ownerRunId: string }
  | { readonly outcome: "busy" }
  | { readonly outcome: "overlap"; readonly denial: SurfaceDenial };

export interface ExtendClaimOptions {
  /** The checkout the dispatch record and the worker worktrees are resolved from. */
  readonly repoRoot: string;
  /** When set, the claim must belong to this run unless `force`. */
  readonly runId?: string;
  readonly force?: boolean;
  readonly forgeDirectory?: string;
  readonly classifyRunOptions?: Parameters<typeof classifyRun>[3];
}

/**
 * Widens `ticket`'s surfaces in its claim, its dispatch record and the
 * `surface.json` of its worker worktree. All three are read before any is
 * written, and added globs that overlap another run's claim change nothing.
 */
export async function extendClaim(
  ticket: string,
  surfaces: readonly string[],
  options: ExtendClaimOptions,
): Promise<ExtendClaimResult> {
  assertValidTicket(ticket);
  assertValidSurfaces(surfaces);
  const forgeDirectory = options.forgeDirectory ?? (await resolveForgeDirectory());
  const worktrees = await listWorktreeEntries();
  mkdirSync(ticketsDirectory(forgeDirectory), { recursive: true });

  const extend = (): ExtendClaimResult => {
    const filePath = reservationFilePath(forgeDirectory, ticket);
    const claim = readReservationFile(filePath);
    if (!claim) return { outcome: "not-reserved" };
    const { runId } = claim;
    if (options.runId !== undefined && options.runId !== runId && !options.force) {
      return { outcome: "owned-by-another", ownerRunId: runId };
    }
    const current = claim.surfaces ?? [];
    const denial = findCrossRunSurfaceDenial(
      runId,
      ticket,
      surfaces.filter((glob) => !current.includes(glob)),
      listReservationFiles(ticketsDirectory(forgeDirectory)),
      options.classifyRunOptions,
    );
    if (denial !== undefined) return { outcome: "overlap", denial };

    const merged = mergeSurfaces(current, surfaces);
    const record = readSurfaceDocument(
      path.join(resolveRunDirSync(options.repoRoot, runId), "dispatch", `${ticket}.json`),
    );
    const workerSurfaces = readWorkerSurfaceDocuments(worktrees, runId, ticket);

    writeJsonAtomically(filePath, { ...claim, surfaces: merged });
    if (record) writeSurfaceDocument(record, merged);
    for (const document of workerSurfaces) {
      mkdirSync(path.dirname(document.filePath), { recursive: true });
      writeSurfaceDocument(document, merged);
    }
    return {
      outcome: "extended",
      runId,
      surfaces: merged,
      ...optionalProperty("recordPath", record?.filePath),
      surfacePaths: workerSurfaces.map((document) => document.filePath),
    };
  };

  const result = withReservationLock(reservationLockPath(forgeDirectory, ticket), () =>
    withReservationLock(surfacesLockPath(forgeDirectory), extend),
  );
  return result ?? { outcome: "busy" };
}

/** How `--wait` polls; only tests override it. */
export interface WaitTiming {
  readonly pollMs: number;
  readonly timeoutMs: number;
}

/** Below the 10 minute ceiling of a foreground tool call. */
const DEFAULT_WAIT_TIMING: WaitTiming = { pollMs: 2000, timeoutMs: 9 * 60_000 };

/** Exit status when `--wait` runs out of time, as in `emet dispatch --wait`. */
const EXIT_WAIT_TIMEOUT = 124;

/**
 * Calls `attempt` once, or with `timing` until nothing blocks it. Returns the
 * unblocked result, or `undefined` after reporting the blocker and setting the
 * exit code.
 */
async function attemptUntilUnblocked<T>(
  attempt: () => Promise<T>,
  describeBlocker: (result: T) => string | undefined,
  timing: WaitTiming | undefined,
): Promise<T | undefined> {
  const deadline = Date.now() + (timing?.timeoutMs ?? 0);
  let isAnnounced = false;
  for (;;) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling on purpose
    const result = await attempt();
    const blocker = describeBlocker(result);
    if (blocker === undefined) return result;
    if (timing === undefined) {
      console.error(`emet:claims — ${blocker}`);
      process.exitCode = 1;
      return undefined;
    }
    if (Date.now() >= deadline) {
      console.error(`emet:claims — timed out waiting: ${blocker}`);
      process.exitCode = EXIT_WAIT_TIMEOUT;
      return undefined;
    }
    if (!isAnnounced) console.error(`emet:claims — waiting: ${blocker}`);
    isAnnounced = true;
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling on purpose
    await Bun.sleep(timing.pollMs);
  }
}

function describeDenial(ticket: string, denial: SurfaceDenial): string {
  return `${ticket} surface ${denial.globA} overlaps ${denial.globB} of ${denial.otherTicket}, held by run ${denial.otherRun}.`;
}

async function runReserve(argv: readonly string[], timing: WaitTiming | undefined): Promise<void> {
  const ticket = requireFlagValue(argv, "--reserve");
  const runId = requireFlagValue(argv, "--run");
  const anchorPid = Number(requireFlagValue(argv, "--anchor"));
  const surfaces = argv.includes("--surfaces")
    ? parseSurfacesFlag(requireFlagValue(argv, "--surfaces"))
    : undefined;
  const result = await attemptUntilUnblocked(
    () => didReserveTicket(runId, anchorPid, ticket, undefined, undefined, surfaces),
    (attempted) => {
      if (attempted === true) return undefined;
      return attempted === false
        ? `${ticket} is already reserved by a live or idle run.`
        : describeDenial(ticket, attempted);
    },
    timing,
  );
  if (result === true) console.log(`emet:claims — reserved ${ticket} for run ${runId}.`);
}

async function runExtend(
  argv: readonly string[],
  repoRoot: string,
  timing: WaitTiming | undefined,
): Promise<void> {
  const ticket = requireFlagValue(argv, "--extend");
  const surfaces = parseSurfacesFlag(requireFlagValue(argv, "--surfaces"));
  const runId = argv.includes("--run") ? requireFlagValue(argv, "--run") : undefined;
  const result = await attemptUntilUnblocked(
    () =>
      extendClaim(ticket, surfaces, {
        repoRoot,
        force: argv.includes("--force"),
        ...optionalProperty("runId", runId),
      }),
    (attempted) => {
      if (attempted.outcome === "busy") return `${ticket} is being reserved by another process.`;
      return attempted.outcome === "overlap" ? describeDenial(ticket, attempted.denial) : undefined;
    },
    timing,
  );
  if (result === undefined) return;
  if (result.outcome === "extended") {
    const record = result.recordPath ?? "no dispatch record";
    const workers = result.surfacePaths.join(", ") || "no worker worktree";
    console.log(
      `emet:claims — extended ${ticket} to ${result.surfaces.join(", ")} (record: ${record}; surface.json: ${workers}).`,
    );
    return;
  }
  console.error(
    result.outcome === "owned-by-another"
      ? `emet:claims — ${ticket} is reserved by run ${result.ownerRunId}, not ${String(runId)} — pass --force to extend it anyway.`
      : `emet:claims — ${ticket} is not reserved.`,
  );
  process.exitCode = 1;
}

function readFlagValue(argv: readonly string[], flag: string): string | null {
  const index = argv.indexOf(flag);
  if (index === -1) return null;
  const value = argv[index + 1];
  return value && !value.startsWith("--") ? value : null;
}

function requireFlagValue(argv: readonly string[], flag: string): string {
  const value = readFlagValue(argv, flag);
  if (!value) {
    throw new Error(`emet:claims — ${flag} requires a value`);
  }
  return value;
}

/**
 * CLI entry point — the only supported calling convention (see the
 * file-level doc comment for why an inline `bun -e` snippet is not).
 *
 * ```
 * emet claims --reserve PROJ-321 --run <runId> --anchor <pid> [--surfaces <glob>[,<glob>...]] [--wait]
 * emet claims --extend PROJ-321 --surfaces <glob>[,<glob>...] [--run <runId> [--force]] [--wait]
 * emet claims --release PROJ-321 --run <runId> [--force]
 * emet claims --list
 * emet claims --prune [--dry-run]
 * ```
 */
async function main(repoRoot: string, waitTiming: WaitTiming): Promise<void> {
  const argv = process.argv.slice(2);
  const timing = argv.includes("--wait") ? waitTiming : undefined;

  if (argv.includes("--reserve")) {
    await runReserve(argv, timing);
    return;
  }

  if (argv.includes("--extend")) {
    await runExtend(argv, repoRoot, timing);
    return;
  }

  if (argv.includes("--release")) {
    const ticket = requireFlagValue(argv, "--release");
    const runId = requireFlagValue(argv, "--run");
    const force = argv.includes("--force");
    const result = await releaseTicket(ticket, runId, { force });
    if (result.outcome === "owned-by-another") {
      console.error(
        `emet:claims — ${ticket} is reserved by run ${result.ownerRunId}, not ${runId} — pass --force to release it anyway.`,
      );
      process.exitCode = 1;
      return;
    }
    console.log(`emet:claims — released ${ticket}.`);
    return;
  }

  if (argv.includes("--list")) {
    const reservations = await listReservations();
    if (reservations.length === 0) {
      console.log("emet:claims — no reservations.");
      return;
    }
    for (const reservation of reservations) {
      console.log(
        `${reservation.ticket}  run=${reservation.runId}  anchor=${reservation.anchorPid}  since=${new Date(reservation.reservedAt).toISOString()}`,
      );
    }
    return;
  }

  if (argv.includes("--prune")) {
    const isDryRun = argv.includes("--dry-run");
    const { releasedTickets, malformedFiles } = await pruneDeadReservations(
      undefined,
      undefined,
      isDryRun,
    );
    console.log(
      `emet:claims — ${isDryRun ? "would release" : "released"} ${releasedTickets.length} dead reservation(s)${releasedTickets.length > 0 ? `: ${releasedTickets.join(", ")}` : ""}.`,
    );
    if (malformedFiles.length > 0) {
      console.log(
        `emet:claims — ${malformedFiles.length} malformed reservation file(s), never auto-deleted, review by hand:\n${malformedFiles.map((name) => `  ${path.join("<git-common-dir>/emet/tickets", name)}`).join("\n")}`,
      );
    }
    return;
  }

  console.error(
    "usage: emet claims --reserve <ticket> --run <runId> --anchor <pid> [--surfaces <glob>[,<glob>...]] [--wait] | --extend <ticket> --surfaces <glob>[,<glob>...] [--run <runId> [--force]] [--wait] | --release <ticket> --run <runId> [--force] | --list | --prune [--dry-run]",
  );
  process.exitCode = 1;
}

/**
 * Entry point invoked by the `emet` CLI dispatcher (`bin/emet.ts`) for the
 * `claims` subcommand. `main()` reads its arguments off `process.argv`
 * directly, so this wrapper stages `argv` onto `process.argv` before
 * delegating — safe because the dispatcher runs exactly one subcommand per
 * process.
 *
 * `--wait` makes `--reserve` and `--extend` retry until the blocking claim is
 * released, exiting 124 after `waitTiming.timeoutMs`.
 *
 * `--list` is read-only (falls back to {@link DEFAULT_FORGE_CONFIG} when a
 * repo has no `emet.config.json` yet); `--reserve`/`--extend`/`--release`/`--prune`
 * mutate the dispatch-mutex registry, so they require a real config — see
 * `config.ts`'s two loader tiers.
 */
export async function run(
  argv: string[],
  waitTiming: WaitTiming = DEFAULT_WAIT_TIMING,
): Promise<void> {
  process.argv = [...process.argv.slice(0, 2), ...argv];
  try {
    const repoRoot = await resolveRepoRoot();
    if (!repoRoot) {
      throw new ForgeConfigError("emet claims: not inside a git repository");
    }
    const config = argv.includes("--list")
      ? (await loadForgeConfigWithDefaults(repoRoot)).config
      : await requireForgeConfig(repoRoot);
    configureTicketPattern(config.ticket.idPattern);
    await main(repoRoot, waitTiming);
  } catch (error: unknown) {
    process.exitCode = reportCaught(error, 1);
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
