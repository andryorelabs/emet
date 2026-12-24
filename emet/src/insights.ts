/**
 * `emet insights`: reads every journal segment and reports runs by origin,
 * gate decisions, human interventions, launch outcomes and tickets closed.
 * `--mark-baseline` appends a `baseline` event; without `--all` the report
 * covers only events after the latest one. `--audit` adds what went wrong or
 * stalled: failed commands, unmerged promotes, manual launches and waits.
 */

import path from "node:path";

import { resolveRepoRoot } from "./config";
import { stringifySorted } from "./envelope";
import { exitCodes } from "./exit-codes";
import { appendEvent, readJournalSegments, type JournalDeps, type JournalEvent } from "./journal";
import { repoIdentities } from "./launch";

/** The aggregate `emet insights` prints. */
export interface InsightsReport {
  runsByOrigin: Record<"human" | "auto", number>;
  gateByDecision: Record<string, number>;
  topReasons: { reason: string; count: number }[];
  interventionsPerRun: number;
  launches: { ok: number; failed: number };
  ticketsClosed: number;
  specEvents: { integrate: number; land: number; abandon: number };
  skippedLines: number;
}

/** A command that exited non-zero. */
interface CommandFailure {
  ts: string;
  command: string;
  exitCode: number;
  errorCode: string | null;
  run: string | null;
  spec: string | null;
}

/** A spec whose latest promotion left its pull request unmerged. */
interface UnmergedPromote {
  ts: string;
  repo: string;
  spec: string | null;
  prNumber: number | null;
  error: string | null;
}

/** A wave launched by `emet launch` and not by the chain. */
interface ManualLaunch {
  ts: string;
  spec: string | null;
  wave: number | null;
  outcome: string | null;
}

/** Time spent blocked, by a waiting command or by a session that needed a decision. */
type Wait =
  | { ts: string; kind: "command"; command: string; run: string | null; durationMs: number | null }
  | {
      ts: string;
      kind: "decision";
      sessionId: string;
      run: string | null;
      durationMs: number | null;
    };

/** What `emet insights --audit` adds to the report. */
export interface AuditReport {
  failures: CommandFailure[];
  unmergedPromotes: UnmergedPromote[];
  manualLaunches: ManualLaunch[];
  waits: Wait[];
}

/** Filters for `summarizeJournal`; `since` is epoch milliseconds. */
export interface SummarizeOptions {
  since?: number;
  repo?: string;
  all: boolean;
}

const USAGE =
  "usage: emet insights [--since <iso|7d|30d>] [--repo <path>] [--all] [--json] [--audit] [--mark-baseline]";
const TOP_REASON_LIMIT = 5;
const DAY_MS = 86_400_000;
const FAILED_OUTCOMES = new Set(["failed", "failure", "error", "timeout", "unverified"]);
const KNOWN_FLAGS = new Set(["--since", "--repo", "--json", "--all", "--mark-baseline", "--audit"]);

function text(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function numeric(value: unknown): number | null {
  return typeof value === "number" ? value : null;
}

function increment(counts: Record<string, number>, key: string): void {
  counts[key] = (counts[key] ?? 0) + 1;
}

function afterLatestBaseline(events: readonly JournalEvent[]): readonly JournalEvent[] {
  const lastBaseline = events.findLastIndex((event) => event.kind === "baseline");
  return lastBaseline === -1 ? events : events.slice(lastBaseline + 1);
}

function selectEvents(
  events: readonly JournalEvent[],
  options: SummarizeOptions,
): readonly JournalEvent[] {
  const scoped = options.all ? events : afterLatestBaseline(events);
  return scoped.filter((event) => {
    if (options.repo !== undefined && event.repo !== options.repo) return false;
    return options.since === undefined || Date.parse(event.ts) >= options.since;
  });
}

/** Aggregates journal events into an `InsightsReport`; `skippedLines` is left at zero for the caller. */
export function summarizeJournal(
  events: readonly JournalEvent[],
  options: SummarizeOptions,
): InsightsReport {
  const selected = selectEvents(events, options);
  const identity = repoIdentities();
  const waveKey = (event: JournalEvent): string =>
    `${identity(event.repo, event.data.repoId)}#${String(event.data.spec)}#${String(event.data.wave)}`;
  const launchedWaves = new Set(
    selected
      .filter((event) => event.kind === "launch.result" && event.data.outcome !== "failed")
      .map(waveKey),
  );
  const report: InsightsReport = {
    runsByOrigin: { human: 0, auto: 0 },
    gateByDecision: {},
    topReasons: [],
    interventionsPerRun: 0,
    launches: { ok: 0, failed: 0 },
    ticketsClosed: 0,
    specEvents: { integrate: 0, land: 0, abandon: 0 },
    skippedLines: 0,
  };
  const reasonCounts: Record<string, number> = {};
  let interventions = 0;
  for (const event of selected) {
    if (event.kind === "run.start") {
      const origin =
        event.origin === "auto" || launchedWaves.has(waveKey(event)) ? "auto" : "human";
      report.runsByOrigin[origin] += 1;
    } else if (event.kind === "gate.decision") {
      increment(report.gateByDecision, text(event.data.decision) ?? "unknown");
      const reason = text(event.data.reason);
      if (reason !== undefined) increment(reasonCounts, reason);
    } else if (event.kind === "intervention") {
      interventions += 1;
    } else if (event.kind === "launch.result") {
      const failed = FAILED_OUTCOMES.has(text(event.data.outcome) ?? "");
      report.launches[failed ? "failed" : "ok"] += 1;
    } else if (event.kind === "ticket.close") {
      report.ticketsClosed += 1;
    } else if (event.kind === "spec.integrate") {
      report.specEvents.integrate += 1;
    } else if (event.kind === "spec.land") {
      report.specEvents.land += 1;
    } else if (event.kind === "spec.abandon") {
      report.specEvents.abandon += 1;
    }
  }
  report.topReasons = Object.entries(reasonCounts)
    .map(([reason, count]) => ({ reason, count }))
    .toSorted((left, right) => right.count - left.count || left.reason.localeCompare(right.reason))
    .slice(0, TOP_REASON_LIMIT);
  const runs = report.runsByOrigin.human + report.runsByOrigin.auto;
  report.interventionsPerRun = runs === 0 ? 0 : Math.round((interventions / runs) * 100) / 100;
  return report;
}

function commandFailures(events: readonly JournalEvent[]): CommandFailure[] {
  return events
    .filter((event) => event.kind === "command.end" && event.data.exitCode !== 0)
    .map(({ ts, data }) => ({
      ts,
      command: text(data.command) ?? "unknown",
      exitCode: numeric(data.exitCode) ?? exitCodes.internal,
      errorCode: text(data.errorCode) ?? null,
      run: text(data.run) ?? null,
      spec: text(data.spec) ?? null,
    }));
}

function unmergedPromotes(events: readonly JournalEvent[]): UnmergedPromote[] {
  const identity = repoIdentities();
  const latest = new Map<string, JournalEvent>();
  for (const event of events) {
    if (event.kind !== "promote" || event.data.mode === "none") continue;
    latest.set(`${identity(event.repo)}#${String(event.data.spec)}`, event);
  }
  return [...latest.values()]
    .filter((event) => event.data.merged !== true)
    .map(({ ts, repo, data }) => ({
      ts,
      repo,
      spec: text(data.spec) ?? null,
      prNumber: numeric(data.prNumber),
      error: text(data.error) ?? null,
    }));
}

function manualLaunches(events: readonly JournalEvent[]): ManualLaunch[] {
  return events
    .filter((event) => event.kind === "launch.result" && event.data.via === "launch")
    .map(({ ts, data }) => ({
      ts,
      spec: text(data.spec) ?? null,
      wave: numeric(data.wave),
      outcome: text(data.outcome) ?? null,
    }));
}

/** Every wait in order of its start; a decision still pending has a `null` duration. */
function waitsIn(events: readonly JournalEvent[]): Wait[] {
  const waits: Wait[] = [];
  const pending = new Map<string, Wait>();
  for (const { kind, ts, runId, data } of events) {
    if (kind === "command.end" && data.waited === true) {
      const command = text(data.command) ?? "unknown";
      const runOfEvent = runId ?? null;
      waits.push({
        ts,
        kind: "command",
        command,
        run: runOfEvent,
        durationMs: numeric(data.durationMs),
      });
      continue;
    }
    const sessionId = text(data.sessionId);
    if (kind !== "session.attention" || sessionId === undefined) continue;
    const open = pending.get(sessionId);
    if (data.state !== "needs-decision") {
      if (open !== undefined) open.durationMs = Date.parse(ts) - Date.parse(open.ts);
      pending.delete(sessionId);
    } else if (open === undefined) {
      const runOfEvent = runId ?? null;
      const wait: Wait = { ts, kind: "decision", sessionId, run: runOfEvent, durationMs: null };
      pending.set(sessionId, wait);
      waits.push(wait);
    }
  }
  return waits;
}

/** Lists what failed or stalled, under the same filters as `summarizeJournal`. */
export function auditJournal(
  events: readonly JournalEvent[],
  options: SummarizeOptions,
): AuditReport {
  const selected = selectEvents(events, options);
  return {
    failures: commandFailures(selected),
    unmergedPromotes: unmergedPromotes(selected),
    manualLaunches: manualLaunches(selected),
    waits: waitsIn(selected),
  };
}

function formatDuration(durationMs: number | null): string {
  return durationMs === null ? "open" : `${Math.round(durationMs / 1000)}s`;
}

function formatAudit(audit: AuditReport): string {
  return [
    `failed commands: ${audit.failures.length}`,
    ...audit.failures.map(
      (entry) =>
        `  ${entry.ts} ${entry.command} exit=${entry.exitCode} code=${entry.errorCode ?? "none"} run=${entry.run ?? "none"} spec=${entry.spec ?? "none"}`,
    ),
    `unmerged promotes: ${audit.unmergedPromotes.length}`,
    ...audit.unmergedPromotes.map(
      (entry) =>
        `  ${entry.ts} spec=${entry.spec ?? "none"} pr=${entry.prNumber ?? "none"} error=${entry.error ?? "none"}`,
    ),
    `manual launches: ${audit.manualLaunches.length}`,
    ...audit.manualLaunches.map(
      (entry) =>
        `  ${entry.ts} spec=${entry.spec ?? "none"} wave=${entry.wave ?? "none"} outcome=${entry.outcome ?? "none"}`,
    ),
    `waits: ${audit.waits.length}`,
    ...audit.waits.map((entry) => {
      const subject = entry.kind === "command" ? entry.command : `session ${entry.sessionId}`;
      return `  ${entry.ts} ${entry.kind} ${subject} ${formatDuration(entry.durationMs)}`;
    }),
  ].join("\n");
}

/** Parses `--since`: an ISO date or `<n>d`; returns epoch milliseconds or `undefined` when invalid. */
export function parseSince(value: string, now: number): number | undefined {
  const days = /^(\d+)d$/.exec(value)?.[1];
  if (days !== undefined) return now - Number(days) * DAY_MS;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** Renders the report as human-readable lines. */
export function formatReport(report: InsightsReport): string {
  const decisions = Object.entries(report.gateByDecision)
    .map(([decision, count]) => `${decision}=${count}`)
    .join(" ");
  return [
    `runs: human=${report.runsByOrigin.human} auto=${report.runsByOrigin.auto}`,
    `gate decisions: ${decisions === "" ? "none" : decisions}`,
    ...report.topReasons.map((entry) => `  reason (${entry.count}): ${entry.reason}`),
    `interventions per run: ${report.interventionsPerRun}`,
    `launches: ok=${report.launches.ok} failed=${report.launches.failed}`,
    `tickets closed: ${report.ticketsClosed}`,
    `spec branch: integrated=${report.specEvents.integrate} landed=${report.specEvents.land} abandoned=${report.specEvents.abandon}`,
    `skipped lines: ${report.skippedLines}`,
  ].join("\n");
}

function fail(message: string): void {
  console.error(`emet insights: ${message}\n${USAGE}`);
  process.exitCode = exitCodes.usage;
}

interface ParsedArguments {
  since?: string;
  repo?: string;
  json: boolean;
  all: boolean;
  markBaseline: boolean;
  audit: boolean;
}

function parseArguments(argv: readonly string[]): ParsedArguments | string {
  const parsed: ParsedArguments = { json: false, all: false, markBaseline: false, audit: false };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index] ?? "";
    if (!KNOWN_FLAGS.has(flag)) return `unknown argument ${flag}`;
    if (flag === "--json") parsed.json = true;
    else if (flag === "--all") parsed.all = true;
    else if (flag === "--mark-baseline") parsed.markBaseline = true;
    else if (flag === "--audit") parsed.audit = true;
    else {
      index += 1;
      const value = argv[index];
      if (value === undefined) return `${flag} needs a value`;
      if (flag === "--since") parsed.since = value;
      else parsed.repo = path.resolve(value);
    }
  }
  return parsed;
}

/** Runs `emet insights`; `deps` is the journal test seam. */
export async function run(argv: string[], deps?: JournalDeps): Promise<void> {
  const args = parseArguments(argv);
  if (typeof args === "string") {
    fail(args);
    return;
  }
  if (args.markBaseline) {
    const repo = (await resolveRepoRoot()) ?? process.cwd();
    appendEvent({ kind: "baseline", repo, origin: "human", data: {} }, deps);
    console.log(args.json ? stringifySorted({ baseline: true }) : "baseline recorded");
    return;
  }
  const since = args.since === undefined ? undefined : parseSince(args.since, Date.now());
  if (args.since !== undefined && since === undefined) {
    fail(`invalid --since ${args.since}`);
    return;
  }
  const { events, skippedLines } = readJournalSegments(deps);
  const options: SummarizeOptions = { all: args.all };
  if (since !== undefined) options.since = since;
  if (args.repo !== undefined) options.repo = args.repo;
  const report = {
    ...summarizeJournal(events, options),
    skippedLines,
  };
  const audit = args.audit ? auditJournal(events, options) : undefined;
  if (args.json) console.log(stringifySorted(audit === undefined ? report : { ...report, audit }));
  else {
    const auditText = audit === undefined ? [] : [formatAudit(audit)];
    console.log([formatReport(report), ...auditText].join("\n"));
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
