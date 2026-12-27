/**
 * Review findings ledger.
 *
 * Usage:
 *   emet review --ticket <ticket> --findings <file|-> [--changed <a,b>] [--base <ref>] [--head <ref>]
 *   emet review --ticket <ticket> --coverage <file|-> [--expect S1,S3] [--head <ref>]
 *   emet review --ticket <ticket> --escalate --model <model>
 *   emet review --ticket <ticket> --rule <what> --why <why> --cost <cost>
 *   emet review --rulings (--ticket <ticket> | --run <id> | --spec <id>)
 *   emet review --ticket <ticket> --recheck --verdicts <file|->
 *   emet review --ticket <ticket> --reject <findingId> --why <reason>
 *
 * `--run` and `--spec` given while recording are stored with the ledger.
 *
 * The ledger lives at `<git-common-dir>/.emet/review/<ticket>.json`, shared by
 * every worktree. A copy is kept at the old `<repo>/.emet/review/` location,
 * which is read when the shared one is absent.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { ForgeConfigError, loadForgeConfigWithDefaults, resolveRepoRoot } from "./config";
import { reportCaught } from "./errors";
import { readJournalSegments } from "./journal";
import { BINARY, resolveRunDir } from "./names";
import { errorMessage, isObject, isOneOf } from "./narrow";
import { readPhase, writePhase } from "./phase";
import { assertSafeId, runDirectory } from "./runs";

const USAGE = `usage: ${BINARY} review --ticket <ticket> --findings <file|-> [--changed <a,b>] [--base <ref>] [--head <ref>]
       ${BINARY} review --ticket <ticket> --coverage <file|-> [--expect S1,S3] [--head <ref>]
       ${BINARY} review --merge <a.json> <b.json> [--out <file>]
       ${BINARY} review --ticket <ticket> --escalate --model <model>
       ${BINARY} review --ticket <ticket> --rule <what> --why <why> --cost <cost>
       ${BINARY} review --rulings (--ticket <ticket> | --run <id> | --spec <id>)
       ${BINARY} review --ticket <ticket> --recheck --verdicts <file|->
       ${BINARY} review --ticket <ticket> --reject <findingId> --why <reason>`;

const KINDS = ["intent_gap", "bad_plan", "patch", "defer"] as const;
const SEVERITIES = ["blocker", "critical", "major", "minor", "nit"] as const;
export type FindingKind = (typeof KINDS)[number];
type Severity = (typeof SEVERITIES)[number];

const AGREEMENTS = ["both", "single"] as const;
const VERDICTS = ["met", "partial", "unmet"] as const;
const VERIFICATION_GAP_PREFIX = "VG-";
const LEDGER_STATUSES = ["open", "deferred", "resolved", "rejected"] as const;

export interface Finding {
  readonly id: string;
  readonly file: string;
  readonly line: number;
  readonly severity: Severity;
  readonly kind: FindingKind;
  readonly claim: string;
  readonly s?: string;
  readonly userOption?: string;
  readonly preexisting?: boolean;
  readonly agreement?: (typeof AGREEMENTS)[number];
}

export interface CoverageVerdict {
  readonly s: string;
  readonly verdict: (typeof VERDICTS)[number];
  readonly test?: { readonly file: string; readonly name: string };
  /** Non-test proof of a `met`: `path`, `path:line` or `path:from-to`. */
  readonly evidence?: string;
}

interface LedgerFinding extends Finding {
  readonly status: (typeof LEDGER_STATUSES)[number];
  readonly round: number;
  readonly deferReason?: string;
  readonly rejectReason?: string;
}

export interface Ruling {
  readonly what: string;
  readonly why: string;
  readonly cost: string;
}

export interface Ledger {
  readonly ticket: string;
  readonly rounds: number;
  readonly fixRounds: number;
  readonly findings: readonly LedgerFinding[];
  readonly rulings: readonly Ruling[];
  readonly base?: string;
  /** The reviewed commit: set by a findings round and updated by a recheck. */
  readonly head?: string;
  readonly coverage?: readonly CoverageVerdict[];
  readonly run?: string;
  readonly spec?: string;
}

export function emptyLedger(ticket: string): Ledger {
  return { ticket, rounds: 0, fixRounds: 0, findings: [], rulings: [] };
}

/** Longest claim a finding keeps, in UTF-8 bytes; longer claims are truncated. */
export const MAX_CLAIM_BYTES = 1024;

/** Largest findings file `parseFindings` accepts, in UTF-8 bytes. */
export const MAX_FINDINGS_BYTES = 8192;

const LINE_CLAIM_CHARS = 160;

function truncateToBytes(text: string, maxBytes: number): string {
  if (Buffer.byteLength(text) <= maxBytes) return text;
  let end = maxBytes;
  const bytes = Buffer.from(text);
  while (end > 0 && ((bytes[end] ?? 0) & 0xc0) === 0x80) end -= 1;
  return bytes.subarray(0, end).toString("utf8");
}

/** Formats one finding as `id severity file:line claim`, the claim flattened and cut to 160 characters. */
export function formatFindingLine(entry: Finding): string {
  const claim = entry.claim.replace(/\s+/g, " ").trim().slice(0, LINE_CLAIM_CHARS);
  return `${entry.id} ${entry.severity} ${entry.file}:${entry.line} ${claim}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFinding(raw: unknown, index: number): Finding {
  if (!isRecord(raw)) throw new ForgeConfigError(`finding ${index} must be an object`);
  const { id, file, line, severity, kind, claim } = raw;
  if (typeof id !== "string" || !id) {
    throw new ForgeConfigError(`finding ${index}: id must be a non-empty string`);
  }
  if (typeof file !== "string") throw new ForgeConfigError(`finding ${id}: file must be a string`);
  if (typeof line !== "number" || !Number.isInteger(line)) {
    throw new ForgeConfigError(`finding ${id}: line must be an integer`);
  }
  if (!isOneOf(SEVERITIES, severity)) {
    throw new ForgeConfigError(`finding ${id}: severity must be one of ${SEVERITIES.join(", ")}`);
  }
  if (!isOneOf(KINDS, kind)) {
    throw new ForgeConfigError(`finding ${id}: kind must be one of ${KINDS.join(", ")}`);
  }
  if (typeof claim !== "string")
    throw new ForgeConfigError(`finding ${id}: claim must be a string`);
  return {
    id,
    file,
    line,
    severity,
    kind,
    claim: truncateToBytes(claim, MAX_CLAIM_BYTES),
    ...parseOptionalFindingFields(raw, id),
  };
}

function parseOptionalFindingFields(
  raw: Record<string, unknown>,
  id: string,
): Pick<Finding, "s" | "userOption" | "preexisting" | "agreement"> {
  const { preexisting, agreement } = raw;
  const s = raw.s ?? undefined;
  const userOption = raw.userOption ?? undefined;
  if (s !== undefined && typeof s !== "string") {
    throw new ForgeConfigError(`finding ${id}: s must be a string`);
  }
  if (userOption !== undefined && typeof userOption !== "string") {
    throw new ForgeConfigError(`finding ${id}: userOption must be a string`);
  }
  if (preexisting !== undefined && typeof preexisting !== "boolean") {
    throw new ForgeConfigError(`finding ${id}: preexisting must be a boolean`);
  }
  if (agreement !== undefined && !isOneOf(AGREEMENTS, agreement)) {
    throw new ForgeConfigError(`finding ${id}: agreement must be one of ${AGREEMENTS.join(", ")}`);
  }
  return {
    ...(s === undefined ? {} : { s }),
    ...(userOption === undefined ? {} : { userOption }),
    ...(preexisting === undefined ? {} : { preexisting }),
    ...(agreement === undefined ? {} : { agreement }),
  };
}

export function parseFindings(text: string): Finding[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ForgeConfigError("findings are not valid JSON");
  }
  if (!Array.isArray(parsed)) throw new ForgeConfigError("findings must be a JSON array");
  const merged =
    parsed.length > 0 && parsed.every((entry) => isObject(entry) && "agreement" in entry);
  const size = Buffer.byteLength(JSON.stringify(parsed));
  if (!merged && size > MAX_FINDINGS_BYTES) {
    throw new ForgeConfigError(
      `findings file is ${size} bytes; the cap is ${MAX_FINDINGS_BYTES}. Report fewer, shorter findings`,
    );
  }
  return parsed.map(parseFinding);
}

function findingsPair(first: Finding, second: Finding): boolean {
  if (first.s !== undefined && first.s === second.s) return true;
  return first.file === second.file && Math.abs(first.line - second.line) <= 3;
}

function higherSeverity(first: Severity, second: Severity): Severity {
  return SEVERITIES.indexOf(first) <= SEVERITIES.indexOf(second) ? first : second;
}

function mergePair(first: Finding, second: Finding): Finding {
  const userOption = first.userOption ?? second.userOption;
  const s = first.s ?? second.s;
  return {
    ...first,
    severity: higherSeverity(first.severity, second.severity),
    agreement: "both",
    ...(s === undefined ? {} : { s }),
    ...(userOption === undefined ? {} : { userOption }),
  };
}

/**
 * Merges two reviewers' findings. Two findings pair when they share `s` or
 * share `file` with lines at most 3 apart; each pairs at most once. A pair
 * keeps the first finding's id and the higher severity, with agreement
 * `both`; an unpaired finding gets `single`, and second-list ids that collide
 * are prefixed `X-`. Nothing is dropped.
 */
export function mergeFindings(a: readonly Finding[], b: readonly Finding[]): Finding[] {
  const paired = new Set<number>();
  const merged: Finding[] = a.map((first) => {
    const index = b.findIndex(
      (second, position) => !paired.has(position) && findingsPair(first, second),
    );
    const second = b[index];
    if (second === undefined) return { ...first, agreement: "single" };
    paired.add(index);
    return mergePair(first, second);
  });
  const usedIds = new Set(merged.map((entry) => entry.id));
  b.forEach((second, position) => {
    if (paired.has(position)) return;
    let id = second.id;
    while (usedIds.has(id)) id = `X-${id}`;
    usedIds.add(id);
    merged.push({ ...second, id, agreement: "single" });
  });
  return merged;
}

export function triageOrder<T extends { readonly kind: FindingKind }>(findings: readonly T[]): T[] {
  return findings.toSorted((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
}

function isBlocking(severity: Severity): boolean {
  return severity === "blocker" || severity === "critical";
}

export type AddedLines = ReadonlyMap<string, readonly (readonly [number, number])[]>;

export interface RoundOptions {
  readonly changedFiles: readonly string[];
  readonly reviewRounds: number;
  /** Added line ranges of the wave's diff; when set, findings off those lines are marked pre-existing. */
  readonly addedLines?: AddedLines;
  /** Repository root used to make absolute finding paths repo-relative. */
  readonly repoRoot?: string;
}

function isVerificationGap(id: string): boolean {
  return id.startsWith(VERIFICATION_GAP_PREFIX);
}

/** Collects the added or changed line ranges per file from `git diff -U0` output. */
export function parseAddedLines(diff: string): Map<string, [number, number][]> {
  const ranges = new Map<string, [number, number][]>();
  let current: [number, number][] | undefined;
  for (const line of diff.split("\n")) {
    if (line.startsWith("+++ ")) {
      const target = line.slice(4).split("\t")[0] ?? "";
      if (target === "/dev/null") {
        current = undefined;
        continue;
      }
      const file = target.startsWith("b/") ? target.slice(2) : target;
      current = ranges.get(file) ?? [];
      ranges.set(file, current);
      continue;
    }
    const hunk = /^@@ -\S+ \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!hunk || !current) continue;
    const start = Number(hunk[1]);
    const length = hunk[2] === undefined ? 1 : Number(hunk[2]);
    if (length > 0) current.push([start, start + length - 1]);
  }
  return ranges;
}

function normalizeFindingPath(file: string, repoRoot: string | undefined): string {
  const relative =
    repoRoot !== undefined && path.isAbsolute(file) ? path.relative(repoRoot, file) : file;
  return path.posix.normalize(relative.replaceAll("\\", "/"));
}

function touchesLine(
  addedLines: AddedLines,
  file: string,
  line: number,
  repoRoot: string | undefined,
): boolean {
  const ranges = addedLines.get(normalizeFindingPath(file, repoRoot)) ?? [];
  return ranges.some(([start, end]) => line >= start && line <= end);
}

function withPreexisting(
  entry: Finding,
  addedLines: AddedLines | undefined,
  repoRoot: string | undefined,
): Finding {
  const { preexisting: _reported, ...rest } = entry;
  if (addedLines === undefined) return rest;
  if (isVerificationGap(entry.id) || touchesLine(addedLines, entry.file, entry.line, repoRoot)) {
    return rest;
  }
  return { ...rest, preexisting: true };
}

export type RoundResult =
  | { readonly ok: true; readonly ledger: Ledger }
  | { readonly ok: false; readonly reason: string };

function citesPriorFinding(claim: string, priorIds: readonly string[]): boolean {
  return priorIds.some((priorId) => claim.split(/[^\w-]+/).includes(priorId));
}

/** User options and intent gaps need a person, so no rejection covers them. */
function isRejectable(entry: Finding): boolean {
  return entry.userOption === undefined && entry.kind !== "intent_gap";
}

/** True when the ledger rejected a finding with this id and file. */
function matchesRejected(ledger: Ledger, reported: Finding, repoRoot?: string): boolean {
  const file = normalizeFindingPath(reported.file, repoRoot);
  return ledger.findings.some(
    (entry) =>
      entry.status === "rejected" &&
      entry.id === reported.id &&
      normalizeFindingPath(entry.file, repoRoot) === file,
  );
}

export function recordRound(
  ledger: Ledger,
  findings: readonly Finding[],
  options: RoundOptions,
): RoundResult {
  if (ledger.rounds >= options.reviewRounds) {
    return {
      ok: false,
      reason: `review round cap reached (${ledger.rounds}/${options.reviewRounds}); escalate or rule on the open findings`,
    };
  }
  const round = ledger.rounds + 1;
  const priorIds = ledger.findings.map((entry) => entry.id);
  const keptIds = new Set(
    ledger.findings
      .filter((entry) => entry.status !== "deferred" && entry.status !== "rejected")
      .map((entry) => entry.id),
  );
  const changed = new Set(options.changedFiles);
  const added: LedgerFinding[] = [];
  for (const reported of triageOrder(findings)) {
    const rejectedBefore = matchesRejected(ledger, reported, options.repoRoot);
    if (rejectedBefore && isRejectable(reported)) continue;
    const entry = withPreexisting(reported, options.addedLines, options.repoRoot);
    const exempt =
      round === 1 || rejectedBefore || !isBlocking(entry.severity) || keptIds.has(entry.id);
    if (exempt || citesPriorFinding(entry.claim, priorIds) || changed.has(entry.file)) {
      added.push({ ...entry, status: "open", round });
      continue;
    }
    added.push({
      ...entry,
      status: "deferred",
      round,
      deferReason:
        "new blocker in recheck cites no prior finding and no file changed since last review",
    });
  }
  const reportedIds = new Set(findings.map((entry) => entry.id));
  const carried: LedgerFinding[] = [];
  for (const entry of ledger.findings) {
    if (entry.status === "rejected") {
      carried.push(entry);
      continue;
    }
    if (reportedIds.has(entry.id)) continue;
    if (isVerificationGap(entry.id)) {
      carried.push(entry);
      continue;
    }
    carried.push(entry.status === "open" ? { ...entry, status: "resolved" } : entry);
  }
  return { ok: true, ledger: { ...ledger, rounds: round, findings: [...carried, ...added] } };
}

export interface CoverageOptions {
  readonly expect: readonly string[];
  readonly fileContains: (file: string, text: string) => boolean;
  readonly evidenceExists?: (evidence: string) => boolean;
}

function verificationGap(s: string, file: string, claim: string, round: number): LedgerFinding {
  return {
    id: `${VERIFICATION_GAP_PREFIX}${s}`,
    file,
    line: 0,
    severity: "major",
    kind: "patch",
    claim: `verification-gap: ${claim}`,
    status: "open",
    round,
  };
}

function coverageGaps(
  verdicts: readonly CoverageVerdict[],
  options: CoverageOptions,
  round: number,
): LedgerFinding[] {
  const gaps: LedgerFinding[] = [];
  for (const entry of verdicts) {
    if (entry.verdict !== "met") continue;
    const { test, evidence } = entry;
    if (test && options.fileContains(test.file, test.name)) continue;
    if (evidence !== undefined && options.evidenceExists?.(evidence) === true) continue;
    gaps.push(verificationGap(entry.s, test?.file ?? "", `${entry.s} met without evidence`, round));
  }
  const covered = new Set(verdicts.map((entry) => entry.s));
  for (const s of options.expect) {
    if (covered.has(s)) continue;
    gaps.push(verificationGap(s, "", `${s} has no coverage verdict`, round));
  }
  return gaps;
}

/**
 * Stores the Coverage verdicts and re-derives the `VG-` findings: a gap no longer
 * produced is resolved, a produced one is open. Uses no review round.
 */
export function recordCoverage(
  ledger: Ledger,
  verdicts: readonly CoverageVerdict[],
  options: CoverageOptions,
): RoundResult {
  const rejectedIds = new Set(
    ledger.findings.filter((entry) => entry.status === "rejected").map((entry) => entry.id),
  );
  const gaps = coverageGaps(verdicts, options, ledger.rounds).filter(
    (gap) => !rejectedIds.has(gap.id),
  );
  const producedIds = new Set(gaps.map((gap) => gap.id));
  const kept = ledger.findings.flatMap((entry): LedgerFinding[] => {
    if (!isVerificationGap(entry.id) || entry.status === "rejected") return [entry];
    if (producedIds.has(entry.id)) return [];
    return [entry.status === "open" ? { ...entry, status: "resolved" } : entry];
  });
  return {
    ok: true,
    ledger: { ...ledger, coverage: verdicts, findings: [...kept, ...gaps] },
  };
}

export function parseCoverage(text: string): CoverageVerdict[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ForgeConfigError("coverage is not valid JSON");
  }
  if (!Array.isArray(parsed)) throw new ForgeConfigError("coverage must be a JSON array");
  return parsed.map(parseCoverageVerdict);
}

function parseCoverageVerdict(raw: unknown, index: number): CoverageVerdict {
  if (!isRecord(raw)) throw new ForgeConfigError(`coverage verdict ${index} must be an object`);
  const { s, verdict, test } = raw;
  if (typeof s !== "string" || !s) {
    throw new ForgeConfigError(`coverage verdict ${index}: s must be a non-empty string`);
  }
  if (!isOneOf(VERDICTS, verdict)) {
    throw new ForgeConfigError(`coverage ${s}: verdict must be one of ${VERDICTS.join(", ")}`);
  }
  const evidence = parseEvidence(raw.evidence, s);
  const parsedTest = parseCoverageTest(test, s);
  return {
    s,
    verdict,
    ...(parsedTest === undefined ? {} : { test: parsedTest }),
    ...(evidence === undefined ? {} : { evidence }),
  };
}

function parseEvidence(raw: unknown, s: string): string | undefined {
  if (raw === undefined || raw === null || raw === "") return undefined;
  if (typeof raw !== "string") {
    throw new ForgeConfigError(`coverage ${s}: evidence must be a string`);
  }
  return raw;
}

/** A test with an empty field counts as absent. */
function parseCoverageTest(raw: unknown, s: string): CoverageVerdict["test"] {
  if (raw === undefined || raw === null) return undefined;
  if (!isRecord(raw) || typeof raw.file !== "string" || typeof raw.name !== "string") {
    throw new ForgeConfigError(`coverage ${s}: test must be {file, name} strings`);
  }
  return raw.file && raw.name ? { file: raw.file, name: raw.name } : undefined;
}

const QUOTED_TITLE = /\b(describe|test|it)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\2)[^\\])*)\2/g;
const TITLE_SEPARATOR = /\s*[>\u203a]\s*/;

function matchesJoinedTitle(
  name: string,
  describes: ReadonlySet<string>,
  leaves: ReadonlySet<string>,
): boolean {
  if (leaves.has(name)) return true;
  return [...describes].some(
    (title) =>
      title !== "" &&
      name.startsWith(`${title} `) &&
      matchesJoinedTitle(name.slice(title.length + 1), describes, leaves),
  );
}

/**
 * True when the text holds `name`, or `name` is a test title qualified by its
 * `describe` titles, joined by spaces, `>` or `\u203a`.
 */
export function provesTestName(content: string, name: string): boolean {
  if (content.includes(name)) return true;
  const describes = new Set<string>();
  const leaves = new Set<string>();
  for (const match of content.matchAll(QUOTED_TITLE)) {
    (match[1] === "describe" ? describes : leaves).add(match[3] ?? "");
  }
  const segments = name.split(TITLE_SEPARATOR);
  const leaf = segments.pop() ?? "";
  if (segments.length === 0) return matchesJoinedTitle(name, describes, leaves);
  return leaves.has(leaf) && segments.every((segment) => describes.has(segment));
}

export interface RecheckVerdict {
  readonly id: string;
  readonly resolved: boolean;
}

export interface RecheckOptions {
  readonly fixRounds: number;
}

/**
 * Closes a fix round: only a recheck verdict resolves an open finding, and it
 * costs a fix round. Verdicts that only name closed findings change nothing.
 */
export function recordRecheck(
  ledger: Ledger,
  verdicts: readonly RecheckVerdict[],
  options: RecheckOptions,
): RoundResult {
  const openIds = new Set(
    ledger.findings.filter((entry) => entry.status === "open").map((entry) => entry.id),
  );
  const knownIds = new Set(ledger.findings.map((entry) => entry.id));
  const unknown = verdicts.filter((verdict) => !knownIds.has(verdict.id));
  if (unknown.length > 0) {
    return {
      ok: false,
      reason: `recheck verdict for a finding that is not open: ${unknown.map((verdict) => verdict.id).join(", ")}`,
    };
  }
  if (verdicts.length > 0 && verdicts.every((verdict) => !openIds.has(verdict.id))) {
    return { ok: true, ledger };
  }
  if (ledger.fixRounds >= options.fixRounds) {
    return {
      ok: false,
      reason: `fix round cap reached (${ledger.fixRounds}/${options.fixRounds}); rule on the open findings or stop`,
    };
  }
  const resolvedIds = new Set(
    verdicts.filter((verdict) => verdict.resolved).map((verdict) => verdict.id),
  );
  const findings = ledger.findings.map((entry) =>
    resolvedIds.has(entry.id) && openIds.has(entry.id)
      ? { ...entry, status: "resolved" as const }
      : entry,
  );
  return { ok: true, ledger: { ...ledger, fixRounds: ledger.fixRounds + 1, findings } };
}

export function parseVerdicts(text: string): RecheckVerdict[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ForgeConfigError("verdicts are not valid JSON");
  }
  if (!Array.isArray(parsed)) throw new ForgeConfigError("verdicts must be a JSON array");
  return parsed.map((raw: unknown, index) => {
    if (!isRecord(raw)) throw new ForgeConfigError(`verdict ${index} must be an object`);
    const { id, resolved } = raw;
    if (typeof id !== "string" || !id || typeof resolved !== "boolean") {
      throw new ForgeConfigError(`verdict ${index}: id must be a string and resolved a boolean`);
    }
    return { id, resolved };
  });
}

/** Rejects one finding: it stops blocking and the ledger keeps the reason. */
export function rejectFinding(ledger: Ledger, id: string, why: string): RoundResult {
  const matches = ledger.findings.filter((entry) => entry.id === id);
  const target = matches.find((entry) => entry.status !== "rejected") ?? matches[0];
  if (target === undefined) return { ok: false, reason: `no finding ${id} in this ledger` };
  if (!isRejectable(target)) {
    return {
      ok: false,
      reason: `${id} cannot be rejected: user options and intent gaps need a person's decision`,
    };
  }
  const findings = ledger.findings.map((entry) =>
    entry === target ? { ...entry, status: "rejected" as const, rejectReason: why } : entry,
  );
  return { ok: true, ledger: { ...ledger, findings } };
}

export function nextEscalationModel(
  escalation: Readonly<Record<string, string>>,
  model: string,
): string | undefined {
  return escalation[model];
}

export function addRuling(ledger: Ledger, ruling: Ruling): Ledger {
  return { ...ledger, rulings: [...ledger.rulings, ruling] };
}

export function formatRulings(ledger: Ledger): string {
  return ledger.rulings
    .map((entry) => `Ruling: ${entry.what} — ${entry.why} — ${entry.cost} if wrong`)
    .join("\n");
}

function parseLedgerFinding(raw: unknown, index: number): LedgerFinding {
  const finding = parseFinding(raw, index);
  if (!isRecord(raw)) throw new ForgeConfigError(`ledger finding ${index} must be an object`);
  const { status, round, deferReason, rejectReason } = raw;
  if (!isOneOf(LEDGER_STATUSES, status) || typeof round !== "number") {
    throw new ForgeConfigError(`ledger finding ${finding.id}: bad status or round`);
  }
  return {
    ...finding,
    status,
    round,
    ...(typeof deferReason === "string" ? { deferReason } : {}),
    ...(typeof rejectReason === "string" ? { rejectReason } : {}),
  };
}

function parseRuling(raw: unknown, index: number): Ruling {
  if (!isRecord(raw)) throw new ForgeConfigError(`ledger ruling ${index} must be an object`);
  const { what, why, cost } = raw;
  if (typeof what !== "string" || typeof why !== "string" || typeof cost !== "string") {
    throw new ForgeConfigError(`ledger ruling ${index}: what, why and cost must be strings`);
  }
  return { what, why, cost };
}

function parseLedger(parsed: unknown): Ledger {
  if (!isRecord(parsed)) throw new ForgeConfigError("ledger must be a JSON object");
  const {
    ticket,
    rounds,
    findings,
    rulings,
    fixRounds,
    base,
    head,
    coverage,
    run: runId,
    spec,
  } = parsed;
  if (typeof ticket !== "string" || typeof rounds !== "number") {
    throw new ForgeConfigError("ledger needs a string ticket and a numeric rounds");
  }
  if (!Array.isArray(findings) || !Array.isArray(rulings)) {
    throw new ForgeConfigError("ledger findings and rulings must be arrays");
  }
  return {
    ticket,
    rounds,
    fixRounds: typeof fixRounds === "number" ? fixRounds : 0,
    findings: findings.map(parseLedgerFinding),
    rulings: rulings.map(parseRuling),
    ...(typeof base === "string" ? { base } : {}),
    ...(typeof head === "string" ? { head } : {}),
    ...(Array.isArray(coverage) ? { coverage: coverage.map(parseCoverageVerdict) } : {}),
    ...(typeof runId === "string" ? { run: runId } : {}),
    ...(typeof spec === "string" ? { spec } : {}),
  };
}

interface LedgerRoots {
  readonly repoRoot: string;
  /** The git common dir when it resolves, then the repository root. */
  readonly all: readonly string[];
}

async function resolveLedgerRoots(repoRoot: string): Promise<LedgerRoots> {
  const output = await Bun.$`git -C ${repoRoot} rev-parse --path-format=absolute --git-common-dir`
    .nothrow()
    .quiet();
  const common = output.exitCode === 0 ? output.stdout.toString().trim() : "";
  return { repoRoot, all: path.isAbsolute(common) ? [common, repoRoot] : [repoRoot] };
}

function ledgerDirectory(root: string): string {
  return path.join(resolveRunDir(root).path, "review");
}

function readLedgerFile(file: string): Ledger {
  const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
  return parseLedger(parsed);
}

function existingLedgerFile(roots: LedgerRoots, ticket: string): string | undefined {
  return roots.all
    .map((root) => path.join(ledgerDirectory(root), `${ticket}.json`))
    .find((candidate) => existsSync(candidate));
}

/** The ticket's ledger file as `emet review` reads it: the shared one first. */
export async function findLedgerFile(
  repoRoot: string,
  ticket: string,
): Promise<string | undefined> {
  return existingLedgerFile(await resolveLedgerRoots(repoRoot), ticket);
}

function loadLedger(roots: LedgerRoots, ticket: string): Ledger {
  const file = existingLedgerFile(roots, ticket);
  return file === undefined ? emptyLedger(ticket) : readLedgerFile(file);
}

/** Writes the shared ledger and its copy at the old location, kept for older installs. */
function saveLedger(roots: LedgerRoots, ledger: Ledger): void {
  const text = `${JSON.stringify(ledger, null, 2)}\n`;
  for (const root of roots.all) {
    const directory = ledgerDirectory(root);
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, `${ledger.ticket}.json`), text);
  }
}

interface Scope {
  readonly run?: string;
  readonly spec?: string;
}

function readScope(argv: readonly string[]): Scope {
  const runId = readFlagValue(argv, "--run");
  const spec = readFlagValue(argv, "--spec");
  if (runId !== undefined) assertSafeId("run id", runId);
  if (spec !== undefined) assertSafeId("spec id", spec);
  return {
    ...(runId === undefined ? {} : { run: runId }),
    ...(spec === undefined ? {} : { spec }),
  };
}

/** The flags win over what the ledger holds, which wins over the phase file. */
function withScope(ledger: Ledger, flags: Scope, repoRoot: string): Ledger {
  const phase = readPhase(repoRoot);
  const runId = flags.run ?? ledger.run ?? phase?.runId ?? undefined;
  const spec = flags.spec ?? ledger.spec ?? phase?.spec ?? undefined;
  return {
    ...ledger,
    ...(runId === undefined ? {} : { run: runId }),
    ...(spec === undefined ? {} : { spec }),
  };
}

function listJsonNames(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -".json".length));
}

/** Every ledger by ticket, the shared copy first; an unreadable one is reported and skipped. */
function loadAllLedgers(roots: LedgerRoots): Map<string, Ledger> {
  const ledgers = new Map<string, Ledger>();
  for (const root of roots.all) {
    const directory = ledgerDirectory(root);
    for (const ticket of listJsonNames(directory)) {
      if (ledgers.has(ticket)) continue;
      try {
        ledgers.set(ticket, readLedgerFile(path.join(directory, `${ticket}.json`)));
      } catch (error) {
        console.error(`${BINARY} review: skipping ledger ${ticket}: ${errorMessage(error)}`);
      }
    }
  }
  return ledgers;
}

function dispatchedTickets(roots: LedgerRoots, runId: string): string[] {
  return roots.all.flatMap((root) =>
    ["dispatch", "verify"].flatMap((kind) =>
      listJsonNames(path.join(runDirectory(root, runId), kind)),
    ),
  );
}

function specRuns(ledgers: Iterable<Ledger>, spec: string): Set<string> {
  const runs = new Set<string>();
  for (const ledger of ledgers) {
    if (ledger.spec === spec && ledger.run !== undefined) runs.add(ledger.run);
  }
  for (const event of readJournalSegments().events) {
    if (event.data.spec === spec && event.runId !== undefined) runs.add(event.runId);
  }
  return runs;
}

/** The ledgers of a run or spec, ordered by ticket. */
function scopedLedgers(roots: LedgerRoots, scope: Scope): Ledger[] {
  const ledgers = loadAllLedgers(roots);
  const { spec } = scope;
  const runs = spec === undefined ? new Set<string>() : specRuns(ledgers.values(), spec);
  if (scope.run !== undefined) runs.add(scope.run);
  const dispatched = new Set([...runs].flatMap((runId) => dispatchedTickets(roots, runId)));
  return [...ledgers]
    .filter(([ticket, ledger]) => {
      if (spec !== undefined && ledger.spec !== undefined) return ledger.spec === spec;
      return dispatched.has(ticket) || (ledger.run !== undefined && runs.has(ledger.run));
    })
    .toSorted(([first], [second]) => first.localeCompare(second, undefined, { numeric: true }))
    .map(([, ledger]) => ledger);
}

function readInTree(repoRoot: string, file: string, head: string | undefined): string | undefined {
  const resolved = path.resolve(repoRoot, file);
  const relative = path.relative(repoRoot, resolved);
  if (!file || relative.startsWith("..") || path.isAbsolute(relative)) return undefined;
  if (head !== undefined) {
    const shown = Bun.spawnSync(["git", "-C", repoRoot, "cat-file", "blob", `${head}:${relative}`]);
    return shown.exitCode === 0 ? shown.stdout.toString() : undefined;
  }
  try {
    return readFileSync(resolved, "utf8");
  } catch {
    return undefined;
  }
}

const EVIDENCE_LOCATION = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/;

function evidenceExists(repoRoot: string, evidence: string, head: string | undefined): boolean {
  const match = EVIDENCE_LOCATION.exec(evidence);
  const content = readInTree(repoRoot, match?.[1] ?? "", head);
  if (content === undefined) return false;
  const last = match?.[3] ?? match?.[2];
  return last === undefined || Number(last) <= content.replace(/\n$/, "").split("\n").length;
}

async function resolveCommit(repoRoot: string, flag: string, ref: string): Promise<string> {
  const output = await Bun.$`git -C ${repoRoot} rev-parse --verify --quiet ${`${ref}^{commit}`}`
    .nothrow()
    .quiet();
  const sha = output.stdout.toString().trim();
  if (output.exitCode !== 0 || !sha) {
    throw new ForgeConfigError(`${BINARY} review: ${flag} "${ref}" does not resolve to a commit`);
  }
  return sha;
}

async function resolveBase(
  repoRoot: string,
  stored: string | undefined,
  requested: string | undefined,
): Promise<string | undefined> {
  if (requested === undefined) return stored;
  const sha = await resolveCommit(repoRoot, "--base", requested);
  if (stored !== undefined && stored !== sha) {
    throw new ForgeConfigError(
      `${BINARY} review: --base resolves to ${sha} but this ledger's base is ${stored}`,
    );
  }
  return sha;
}

async function readAddedLines(repoRoot: string, base: string, head: string): Promise<AddedLines> {
  const output =
    await Bun.$`git -c core.quotepath=false -C ${repoRoot} diff -U0 --no-color -M ${`${base}..${head}`}`
      .nothrow()
      .quiet();
  if (output.exitCode !== 0) {
    throw new ForgeConfigError(`${BINARY} review: git diff ${base}..${head} failed`);
  }
  return parseAddedLines(output.stdout.toString());
}

/** The checkout's HEAD commit; undefined in a repository without commits. */
async function findHead(repoRoot: string): Promise<string | undefined> {
  const output = await Bun.$`git -C ${repoRoot} rev-parse --verify --quiet ${"HEAD^{commit}"}`
    .nothrow()
    .quiet();
  return output.exitCode === 0 ? output.stdout.toString().trim() : undefined;
}

function withHead(ledger: Ledger, head: string | undefined): Ledger {
  return head === undefined ? ledger : { ...ledger, head };
}

const DEFAULT_FIX_ROUNDS = 2;

function fixRoundsCap(budgets: object): number {
  const cap = "fixRounds" in budgets ? budgets.fixRounds : undefined;
  return typeof cap === "number" ? cap : DEFAULT_FIX_ROUNDS;
}

function readFlagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  return value === undefined || (value.startsWith("--") && value !== "-") ? undefined : value;
}

function readFindingsInput(source: string): Promise<string> {
  return source === "-" ? Bun.stdin.text() : Promise.resolve(readFileSync(source, "utf8"));
}

function runMerge(argv: readonly string[]): void {
  const index = argv.indexOf("--merge");
  const first = argv[index + 1];
  const second = argv[index + 2];
  if (!first || !second || first.startsWith("--") || second.startsWith("--")) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const merged = mergeFindings(
    parseFindings(readFileSync(first, "utf8")),
    parseFindings(readFileSync(second, "utf8")),
  );
  const outFile = readFlagValue(argv, "--out");
  if (outFile === undefined) {
    console.log(JSON.stringify(merged, null, 2));
    return;
  }
  writeFileSync(outFile, `${JSON.stringify(merged)}\n`);
  for (const entry of merged) {
    console.log(`${formatFindingLine(entry)} (${entry.agreement ?? "single"})`);
  }
}

/** The open count, plus the rejected count when there is one. */
function formatCounts(ledger: Ledger): string {
  const count = (status: LedgerFinding["status"]) =>
    ledger.findings.filter((entry) => entry.status === status).length;
  const rejected = count("rejected");
  return `open ${count("open")}${rejected > 0 ? ` rejected ${rejected}` : ""}`;
}

function printOpen(header: string, ledger: Ledger): void {
  const open = triageOrder(ledger.findings.filter((entry) => entry.status === "open"));
  console.log(`${header} ${formatCounts(ledger)}`);
  for (const entry of open) console.log(formatFindingLine(entry));
}

async function printScopedRulings(scope: Scope): Promise<void> {
  const repoRoot = await resolveRepoRoot();
  if (!repoRoot) throw new ForgeConfigError(`${BINARY} review: not inside a git repository`);
  const ledgers = scopedLedgers(await resolveLedgerRoots(repoRoot), scope);
  console.log(ledgers.map(formatRulings).filter(Boolean).join("\n"));
}

export async function run(argv: string[]): Promise<void> {
  try {
    if (argv.includes("--merge")) {
      runMerge(argv);
      return;
    }
    const ticket = readFlagValue(argv, "--ticket");
    const scope = readScope(argv);
    if (!ticket && argv.includes("--rulings") && (scope.run ?? scope.spec) !== undefined) {
      await printScopedRulings(scope);
      return;
    }
    if (!ticket) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    if (!/^[\w-]+$/.test(ticket)) {
      throw new ForgeConfigError(`${BINARY} review: invalid ticket id "${ticket}"`);
    }
    const repoRoot = await resolveRepoRoot();
    if (!repoRoot) throw new ForgeConfigError(`${BINARY} review: not inside a git repository`);
    const { config } = await loadForgeConfigWithDefaults(repoRoot);
    const roots = await resolveLedgerRoots(repoRoot);
    const ledger = withScope(loadLedger(roots, ticket), scope, repoRoot);
    const headRef = readFlagValue(argv, "--head");
    const head =
      headRef === undefined ? undefined : await resolveCommit(repoRoot, "--head", headRef);

    if (argv.includes("--rulings")) {
      console.log(formatRulings(ledger));
      return;
    }

    if (argv.includes("--escalate")) {
      const model = readFlagValue(argv, "--model");
      if (!model)
        throw new ForgeConfigError(`${BINARY} review: --escalate needs --model <current model>`);
      const next = nextEscalationModel(config.models.escalation, model);
      if (!next) {
        console.error(`${BINARY} review: no escalation tier above "${model}"`);
        process.exitCode = 1;
        return;
      }
      console.log(next);
      return;
    }

    const what = readFlagValue(argv, "--rule");
    if (what !== undefined) {
      const why = readFlagValue(argv, "--why");
      const cost = readFlagValue(argv, "--cost");
      if (!why || !cost)
        throw new ForgeConfigError(`${BINARY} review: --rule needs --why and --cost`);
      saveLedger(roots, addRuling(ledger, { what, why, cost }));
      return;
    }

    if (argv.includes("--reject")) {
      const id = readFlagValue(argv, "--reject");
      const why = readFlagValue(argv, "--why");
      if (!id || !why)
        throw new ForgeConfigError(`${BINARY} review: --reject needs <findingId> and --why`);
      const rejected = rejectFinding(ledger, id, why);
      if (!rejected.ok) {
        console.error(rejected.reason);
        process.exitCode = 1;
        return;
      }
      saveLedger(roots, rejected.ledger);
      console.log(`rejected ${id} ${formatCounts(rejected.ledger)}`);
      return;
    }

    if (argv.includes("--recheck")) {
      const verdictSource = readFlagValue(argv, "--verdicts");
      if (!verdictSource) {
        console.error(USAGE);
        process.exitCode = 2;
        return;
      }
      const verdicts = parseVerdicts(await readFindingsInput(verdictSource));
      const rechecked = recordRecheck(ledger, verdicts, {
        fixRounds: fixRoundsCap(config.budgets),
      });
      if (!rechecked.ok) {
        console.error(rechecked.reason);
        process.exitCode = 1;
        return;
      }
      const reviewed = head ?? (await findHead(repoRoot));
      saveLedger(roots, withHead(rechecked.ledger, reviewed));
      printOpen(`fixRound ${rechecked.ledger.fixRounds}`, rechecked.ledger);
      process.exitCode = rechecked.ledger.findings.some((entry) => entry.status === "open") ? 1 : 0;
      return;
    }

    const coverageSource = readFlagValue(argv, "--coverage");
    if (coverageSource !== undefined) {
      const verdicts = parseCoverage(await readFindingsInput(coverageSource));
      const expect = (readFlagValue(argv, "--expect") ?? "").split(",").filter(Boolean);
      const recorded = recordCoverage(ledger, verdicts, {
        expect,
        fileContains: (file, name) => {
          const content = readInTree(repoRoot, file, head);
          return content !== undefined && provesTestName(content, name);
        },
        evidenceExists: (evidence) => evidenceExists(repoRoot, evidence, head),
      });
      if (!recorded.ok) throw new ForgeConfigError(recorded.reason);
      saveLedger(roots, recorded.ledger);
      const open = triageOrder(recorded.ledger.findings.filter((entry) => entry.status === "open"));
      const counts = VERDICTS.map(
        (verdict) =>
          `${verdict} ${(recorded.ledger.coverage ?? []).filter((entry) => entry.verdict === verdict).length}`,
      );
      console.log(`coverage ${counts.join(" ")} ${formatCounts(recorded.ledger)}`);
      process.exitCode = open.length > 0 ? 1 : 0;
      return;
    }

    const source = readFlagValue(argv, "--findings");
    if (!source) {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    const changedFiles = (readFlagValue(argv, "--changed") ?? "").split(",").filter(Boolean);
    const findings = parseFindings(await readFindingsInput(source));
    const base = await resolveBase(repoRoot, ledger.base, readFlagValue(argv, "--base"));
    const result = recordRound(ledger, findings, {
      changedFiles,
      reviewRounds: config.budgets.reviewRounds,
      repoRoot,
      ...(base === undefined
        ? {}
        : { addedLines: await readAddedLines(repoRoot, base, head ?? "HEAD") }),
    });
    if (!result.ok) {
      console.error(result.reason);
      process.exitCode = 1;
      return;
    }
    const reviewed = head ?? (await findHead(repoRoot));
    const stored = withHead(result.ledger, reviewed);
    saveLedger(roots, base === undefined ? stored : { ...stored, base });
    const activeSpec = readPhase(repoRoot)?.spec ?? null;
    writePhase(repoRoot, { phase: "review", wave: null, spec: activeSpec, runId: null });
    const open = triageOrder(result.ledger.findings.filter((entry) => entry.status === "open"));
    printOpen(`round ${result.ledger.rounds}`, result.ledger);
    process.exitCode = open.length > 0 ? 1 : 0;
  } catch (error: unknown) {
    process.exitCode = reportCaught(error, 3);
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
