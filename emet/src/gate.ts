/**
 * `emet gate <ticket>` — one decision for auto-merge and autoChain.
 *
 * Prints `{decision, reasons[], chargeAttempt, label?}` as JSON, where
 * decision is merge | hold | chain | stop | defer.
 *
 * Inputs: verify record (`.emet/runs/<run>/verify/<ticket>.json`), assess
 * record (`.emet/runs/<run>/assess.json`, the risk tier), review ledger
 * (`.emet/review/<ticket>.json`), attempt counter
 * (`.emet/runs/<run>/attempts/<ticket>.json` = {count}), CI and
 * integration-suite results (flags), and the policy in the Trusted base's
 * emet.config.json. `--tier` can raise the recorded tier, never lower it.
 * With landing unit `wave`, an irreversible change stops an otherwise clean
 * ticket while `landing.holdIrreversible` is on; unit `spec` holds it at the final landing.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { findIrreversibleLanding } from "./assess";
import { resolveRepoRoot, type LandingUnit } from "./config";
import { appendEvent } from "./journal";
import { resolveLandingUnit } from "./landing-unit";
import { hasLaunchResult, resolveWaveContext, type WaveContext } from "./launch";
import { CONFIG_FILE, LEGACY_CONFIG_FILE, resolveConfigPath } from "./names";
import { isObject, isOneOf } from "./narrow";
import { writePhase } from "./phase";
import { present } from "./present";
import { findLedgerFile, type FindingKind } from "./review";
import { findDispatchedRuns, resolveRunDir, resolveRunsDirectories } from "./runs";
import { loadTrustedRepoConfig } from "./specbranch";

const USAGE = `usage: emet gate <ticket> [--run <id>] [--tier passive|medium|high]
       [--ci pass|fail|pending|none|env-fault] [--integration pass|fail|pending|none]
       [--env-exit <code>] [--env-output <file>] [--attempts <n>] [--waves-remaining <n>] [--no-record]`;

const DEFERRED_LABEL = "emet:deferred";

type Decision = "merge" | "hold" | "chain" | "stop" | "defer";
type CheckState = "pass" | "fail" | "pending" | "none";
type CiState = CheckState | "env-fault";
type GateOnHold = "fix-and-continue" | "stop";
type GateNext = "fix-findings" | "rerun-failed-specs" | "rerun-ci" | "report-infrastructure";
const FINDING_KINDS = ["intent_gap", "bad_plan", "patch", "defer"] as const;
const GATE_TIERS = ["passive", "medium", "high"] as const;
type GateTier = (typeof GATE_TIERS)[number];
const FINDING_SEVERITIES = ["blocker", "critical", "major", "minor", "nit"] as const;
type FindingSeverity = (typeof FINDING_SEVERITIES)[number];

export interface GateInput {
  /** null = no verify record exists. */
  readonly verifyOk: boolean | null;
  readonly tier: GateTier;
  readonly openFindings: readonly {
    readonly severity: FindingSeverity;
    readonly kind: FindingKind;
    readonly preexisting?: boolean;
    readonly userOption?: string;
  }[];
  /** Why the review evidence does not cover the code being gated, or null when it does. */
  readonly evidenceGap: string | null;
  readonly reviewRoundsUsed: number;
  readonly reviewRoundsCap: number;
  readonly ci: CiState;
  readonly integration: CheckState;
  readonly onHold: GateOnHold;
  readonly fixRoundsUsed: number;
  readonly fixRoundsCap: number;
  /** Failures of the integration suite including the one being decided. */
  readonly integrationFailures: number;
  /** Consecutive CI environment faults including the one being decided. */
  readonly ciEnvFaults: number;
  readonly attemptsUsed: number;
  readonly workerAttempts: number;
  readonly envFault: boolean;
  readonly autoChain: boolean;
  readonly wavesRemaining: number;
  /** `spec` defers the integration suite to the final landing (ADR-0053). */
  readonly landingUnit: LandingUnit;
  /** Whether `commands.fullSuite` names a command whose result the final landing needs. */
  readonly fullSuiteConfigured: boolean;
  /** Files whose landing waits for a person; empty when `landing.holdIrreversible` is off. */
  readonly irreversible: readonly string[];
}

export interface GateResult {
  readonly decision: Decision;
  readonly reasons: readonly string[];
  readonly chargeAttempt: boolean;
  readonly label?: string;
  readonly next?: GateNext;
}

const OUTAGE_PATTERN =
  /overloaded_error|\b(?:429|500|502|503|504|529)\b.*(?:error|status)|rate.?limit|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|socket hang up|service unavailable|provider outage/i;

export function isEnvFault(exitCode: number, output: string): boolean {
  return exitCode === 126 || exitCode === 127 || OUTAGE_PATTERN.test(output);
}

function blockingSeverities(tier: GateTier): readonly FindingSeverity[] {
  return tier === "high" ? ["blocker", "critical", "major"] : ["blocker", "critical"];
}

function hold(reasons: string[], chargeAttempt = false, next?: GateNext): GateResult {
  return next === undefined
    ? { decision: "hold", reasons, chargeAttempt }
    : { decision: "hold", reasons, chargeAttempt, next };
}

function stop(reason: string): GateResult {
  return { decision: "stop", reasons: [reason], chargeAttempt: false };
}

function decideIntegrationFailure(input: GateInput): GateResult {
  if (input.onHold === "fix-and-continue" && input.integrationFailures <= 1) {
    return hold(
      ["integration suite failed; rerun the failed specs in isolation"],
      false,
      "rerun-failed-specs",
    );
  }
  const reason =
    input.onHold === "fix-and-continue"
      ? "integration suite failed again after its failed specs were rerun; rule on it"
      : "integration suite is red; nothing merges or chains until it is green";
  return stop(reason);
}

function decideOpenFindings(input: GateInput, summary: string, hasIntentGap: boolean): GateResult {
  if (input.onHold === "stop") {
    if (input.reviewRoundsUsed >= input.reviewRoundsCap) {
      return stop(
        `${summary}; review rounds exhausted (${input.reviewRoundsUsed}/${input.reviewRoundsCap}), rule on them`,
      );
    }
    return hold([summary]);
  }
  if (hasIntentGap) return stop(`${summary}; an intent_gap finding needs a human ruling`);
  if (input.fixRoundsUsed >= input.fixRoundsCap) {
    return stop(
      `${summary}; fix rounds exhausted (${input.fixRoundsUsed}/${input.fixRoundsCap}), rule on them`,
    );
  }
  return hold(
    [`${summary}; fix round ${input.fixRoundsUsed + 1}/${input.fixRoundsCap} next`],
    false,
    "fix-findings",
  );
}

function isUserOption(finding: { readonly userOption?: string }): boolean {
  return finding.userOption !== undefined;
}

/** Drops pre-existing findings from the gate's view, keeping User option ones. */
export function decide(input: GateInput): GateResult {
  const ignored = input.openFindings.filter(
    (finding) => finding.preexisting === true && !isUserOption(finding),
  ).length;
  const result = decideCounted({
    ...input,
    openFindings: input.openFindings.filter(
      (finding) => finding.preexisting !== true || isUserOption(finding),
    ),
  });
  if (ignored === 0) return result;
  return { ...result, reasons: [...result.reasons, `${ignored} pre-existing finding(s) ignored`] };
}

function isMissingFinalIntegration(input: GateInput): boolean {
  return (
    input.landingUnit === "spec" &&
    input.wavesRemaining === 0 &&
    input.integration === "none" &&
    input.fullSuiteConfigured
  );
}

/** Why a clean non-final wave may chain, or undefined when it may not. */
function chainReason(input: GateInput): string | undefined {
  if (input.integration === "pass") {
    return "verify, review and CI green; integration suite green; waves remain";
  }
  if (input.integration === "none" && input.landingUnit === "spec") {
    return "verify, review and CI green; integration suite deferred to the final landing; waves remain";
  }
  return undefined;
}

function decideCounted(input: GateInput): GateResult {
  if (input.integration === "fail") return decideIntegrationFailure(input);
  if (input.envFault) {
    return hold([
      "environment fault (exit 126/127 or provider outage); pausing without charging an attempt",
    ]);
  }
  if (input.verifyOk === null) return hold(["no verify record; run emet verify first"]);
  if (!input.verifyOk) {
    if (input.attemptsUsed >= input.workerAttempts) {
      return {
        decision: "defer",
        reasons: [
          `worker attempts exhausted (${input.attemptsUsed}/${input.workerAttempts}); deferring the ticket`,
        ],
        chargeAttempt: false,
        label: DEFERRED_LABEL,
      };
    }
    return hold([`verify failed (attempt ${input.attemptsUsed}/${input.workerAttempts})`], true);
  }

  const blocking = blockingSeverities(input.tier);
  const openBlocking = input.openFindings.filter(
    (finding) => isUserOption(finding) || blocking.includes(finding.severity),
  );
  const hasIntentGap =
    input.onHold === "fix-and-continue" &&
    input.openFindings.some((finding) => finding.kind === "intent_gap");
  if (openBlocking.length > 0 || hasIntentGap) {
    const userOptions = openBlocking.filter(isUserOption).length;
    const userNote = userOptions > 0 ? ` (${userOptions} user option)` : "";
    const summary = `${openBlocking.length} open ${blocking.join("/")} finding(s)${userNote} at tier ${input.tier}`;
    return decideOpenFindings(input, summary, hasIntentGap);
  }
  if (input.evidenceGap !== null) return hold([input.evidenceGap]);
  if (input.ci === "env-fault") {
    if (input.ciEnvFaults >= 2) {
      return hold(
        ["CI never ran twice in a row; report the infrastructure problem"],
        false,
        "report-infrastructure",
      );
    }
    return hold(["CI never ran (environment fault); rerun it"], false, "rerun-ci");
  }
  if (input.ci !== "pass") {
    return hold([input.ci === "none" ? "no CI result yet" : `CI is ${input.ci}`]);
  }
  if (input.integration === "pending") return hold(["integration suite has not finished"]);
  if (isMissingFinalIntegration(input)) {
    return hold([
      "final landing: the integration result is missing; run commands.fullSuite and pass --integration",
    ]);
  }

  if (input.landingUnit === "wave" && input.irreversible.length > 0) {
    return stop(
      `irreversible change in ${input.irreversible.join(", ")}; landing.holdIrreversible leaves the merge to a person`,
    );
  }

  if (input.autoChain && input.wavesRemaining > 0) {
    const chained = chainReason(input);
    if (chained !== undefined) {
      return { decision: "chain", reasons: [chained], chargeAttempt: false };
    }
  }
  return { decision: "merge", reasons: ["verify, review and CI green"], chargeAttempt: false };
}

function readFlag(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function readJsonIfPresent(file: string): unknown {
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
}

function readVerifyRecord(file: string): { ok?: boolean } | undefined {
  const raw = readJsonIfPresent(file);
  return isObject(raw) ? { ok: raw.ok === true } : undefined;
}

function readAttemptRecord(file: string): { count?: number } | undefined {
  const raw = readJsonIfPresent(file);
  if (!isObject(raw)) return undefined;
  return typeof raw.count === "number" ? { count: raw.count } : {};
}

interface LedgerFinding {
  readonly status: string;
  readonly severity: FindingSeverity;
  readonly kind: FindingKind;
  readonly preexisting?: boolean;
  readonly userOption?: string;
}

interface ReviewLedger {
  readonly rounds: number;
  readonly fixRounds: number;
  /** The reviewed commit; absent in a ledger written before it was recorded. */
  readonly head?: string;
  /** Where the reviewed range starts; absent when the review named none. */
  readonly base?: string;
  readonly findings: readonly LedgerFinding[];
}

function readReviewLedger(file: string): ReviewLedger | undefined {
  const raw = readJsonIfPresent(file);
  if (!isObject(raw)) return undefined;
  const findings = Array.isArray(raw.findings) ? raw.findings : [];
  return {
    rounds: typeof raw.rounds === "number" ? raw.rounds : 0,
    fixRounds: typeof raw.fixRounds === "number" ? raw.fixRounds : 0,
    ...(isCommitSha(raw.head) ? { head: raw.head } : {}),
    ...(isCommitSha(raw.base) ? { base: raw.base } : {}),
    findings: findings.flatMap((finding): LedgerFinding[] =>
      isObject(finding) &&
      typeof finding.status === "string" &&
      isOneOf(FINDING_SEVERITIES, finding.severity)
        ? [
            {
              status: finding.status,
              severity: finding.severity,
              kind: isOneOf(FINDING_KINDS, finding.kind) ? finding.kind : "patch",
              ...(finding.preexisting === true ? { preexisting: true } : {}),
              ...(typeof finding.userOption === "string" ? { userOption: finding.userOption } : {}),
            },
          ]
        : [],
    ),
  };
}

/** A full commit sha: a branch name would follow the branch and hide a moved HEAD. */
function isCommitSha(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{40,64}$/.test(value);
}

interface AssessRecord {
  readonly tier: GateTier;
  readonly head: string;
  readonly base: string;
  readonly irreversible: readonly string[];
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

function readAssessRecord(file: string): AssessRecord | undefined {
  const raw = readJsonIfPresent(file);
  if (raw === undefined) return undefined;
  if (
    !isObject(raw) ||
    !isOneOf(GATE_TIERS, raw.tier) ||
    !isCommitSha(raw.head) ||
    !isCommitSha(raw.base) ||
    !isStringArray(raw.irreversible)
  ) {
    throw new Error(`malformed assess record at ${file}; run emet assess again`);
  }
  return { tier: raw.tier, head: raw.head, base: raw.base, irreversible: raw.irreversible };
}

const ASSESS_FILE = "assess.json";

async function findAssessRecord(
  repoRoot: string,
  runId: string,
  runDir: string,
): Promise<AssessRecord | undefined> {
  const runsDirectories = await resolveRunsDirectories(repoRoot);
  const file = [runDir, ...runsDirectories.map((runsDir) => path.join(runsDir, runId))]
    .map((directory) => path.join(directory, ASSESS_FILE))
    .find((candidate) => existsSync(candidate));
  return file === undefined ? undefined : readAssessRecord(file);
}

/** The recorded tier, or `--tier` when it is stricter or nothing is recorded. */
function effectiveTier(recorded: GateTier | undefined, flag: string | undefined): GateTier {
  if (flag !== undefined && !isOneOf(GATE_TIERS, flag)) {
    throw new Error("--tier must be passive|medium|high");
  }
  if (recorded === undefined) return flag ?? "medium";
  if (flag === undefined) return recorded;
  return GATE_TIERS.indexOf(flag) > GATE_TIERS.indexOf(recorded) ? flag : recorded;
}

interface GitOutput {
  readonly ok: boolean;
  readonly stdout: string;
}

async function git(repoRoot: string, ...args: readonly string[]): Promise<GitOutput> {
  const output = await Bun.$`git -C ${repoRoot} ${args}`.nothrow().quiet();
  return { ok: output.exitCode === 0, stdout: output.stdout.toString().trim() };
}

async function resolveCommit(repoRoot: string, ref: string): Promise<string | undefined> {
  const found = await git(repoRoot, "rev-parse", "--verify", "--quiet", `${ref}^{commit}`);
  return found.ok ? found.stdout : undefined;
}

/** The tree merging `ours` and `theirs` gives with no conflict, or undefined when they conflict. */
async function mergedTree(
  repoRoot: string,
  ours: string,
  theirs: string,
): Promise<string | undefined> {
  const merged = await git(repoRoot, "merge-tree", "--write-tree", ours, theirs);
  return merged.ok ? merged.stdout : undefined;
}

async function treeOf(repoRoot: string, commit: string): Promise<string> {
  return (await git(repoRoot, "rev-parse", `${commit}^{tree}`)).stdout;
}

/** Whether HEAD holds the reviewed work: as an ancestor, or as content after a squash landing. */
async function holdsReviewedWork(
  repoRoot: string,
  head: string,
  reviewed: string,
): Promise<boolean> {
  if (await isAncestor(repoRoot, reviewed, head)) return true;
  return (await mergedTree(repoRoot, head, reviewed)) === (await treeOf(repoRoot, head));
}

/** A merge adds nothing of its own when git reproduces its tree from its two parents. */
async function isPlainMerge(repoRoot: string, commit: string, parents: readonly string[]) {
  const [first, second, ...others] = parents;
  if (first === undefined || second === undefined || others.length > 0) return false;
  return (await mergedTree(repoRoot, first, second)) === (await treeOf(repoRoot, commit));
}

/** The commits one review or `passive` assessment looked at: `base..head`, or all of `head` without a base. */
interface ReviewedRange {
  readonly head: string;
  readonly base?: string;
}

async function isAncestor(repoRoot: string, ancestor: string, commit: string): Promise<boolean> {
  return (await git(repoRoot, "merge-base", "--is-ancestor", ancestor, commit)).ok;
}

/**
 * The commits of a range. A base from another history would put commits in the
 * range that its diff never showed, so it must be behind the head or on trunk.
 */
async function listRange(repoRoot: string, trunk: string, range: ReviewedRange): Promise<string[]> {
  const { head, base } = range;
  if (
    base !== undefined &&
    !(await isAncestor(repoRoot, base, head)) &&
    !(await isAncestor(repoRoot, base, trunk))
  ) {
    return [];
  }
  const listed = await git(
    repoRoot,
    "rev-list",
    head,
    ...(base === undefined ? [] : ["--not", base]),
  );
  return listed.ok ? listed.stdout.split("\n") : [];
}

interface CoverageInput {
  readonly repoRoot: string;
  readonly head: string;
  readonly trunk: string;
  readonly ranges: readonly ReviewedRange[];
}

/**
 * Whether HEAD has work no review saw: a commit, or a merge that git would not
 * have made by itself, outside trunk and every reviewed range. An integration
 * or trunk-sync merge therefore does not count as HEAD moving.
 */
async function hasUnreviewedWork(input: CoverageInput): Promise<boolean> {
  const { repoRoot, head, trunk, ranges } = input;
  const trunkCommit = await resolveCommit(repoRoot, trunk);
  const listed = await git(
    repoRoot,
    "rev-list",
    "--parents",
    head,
    ...(trunkCommit === undefined ? [] : ["--not", trunkCommit]),
  );
  if (!listed.ok) return true;
  const pending = new Map(
    listed.stdout
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const [commit = "", ...parents] = line.split(" ");
        return [commit, parents] as const;
      }),
  );
  const inHistory = ranges.filter((range) => pending.has(range.head));
  const covered = await Promise.all(inHistory.map((range) => listRange(repoRoot, trunk, range)));
  for (const commit of covered.flat()) pending.delete(commit);
  const plain = await Promise.all(
    [...pending].map(([commit, parents]) => isPlainMerge(repoRoot, commit, parents)),
  );
  return plain.includes(false);
}

/**
 * The irreversible files HEAD would land: the recorded ones plus any a commit
 * after the assessment added. None once HEAD's work is on trunk, because a
 * person approves a held landing by merging it.
 */
async function findHeldFiles(
  repoRoot: string,
  trunk: string,
  record: AssessRecord | undefined,
): Promise<readonly string[]> {
  const recorded = record?.irreversible ?? [];
  const head = await resolveCommit(repoRoot, "HEAD");
  const trunkCommit = await resolveCommit(repoRoot, trunk);
  if (head === undefined || trunkCommit === undefined) return recorded;
  if ((await mergedTree(repoRoot, trunkCommit, head)) === (await treeOf(repoRoot, trunkCommit))) {
    return [];
  }
  const current = await findIrreversibleLanding(repoRoot, trunkCommit, head);
  return [...new Set([...recorded, ...current])];
}

function listDirectory(directory: string): string[] {
  return existsSync(directory)
    ? readdirSync(directory).map((name) => path.join(directory, name))
    : [];
}

/** Reads what a sibling's record says, skipping one that cannot be read. */
function readSibling<T>(read: () => T | undefined): T[] {
  try {
    const value = read();
    return value === undefined ? [] : [value];
  } catch {
    return [];
  }
}

/** What a ledger reviewed, or nothing when it holds no review or names no commit. */
function ledgerRange(ledger: ReviewLedger): ReviewedRange[] {
  if (ledger.rounds === 0 || ledger.head === undefined) return [];
  return [{ head: ledger.head, ...(ledger.base === undefined ? {} : { base: ledger.base }) }];
}

/** Every range the repo's review ledgers and `passive` assess records cover, whatever the ticket. */
async function findReviewedRanges(repoRoot: string): Promise<ReviewedRange[]> {
  const runsDirectories = await resolveRunsDirectories(repoRoot);
  const reviewed = runsDirectories
    .flatMap((runsDir) => listDirectory(path.join(path.dirname(runsDir), "review")))
    .filter((file) => file.endsWith(".json"))
    .flatMap((file) => readSibling(() => readReviewLedger(file)))
    .flatMap(ledgerRange);
  const passive = runsDirectories
    .flatMap(listDirectory)
    .flatMap((directory) => readSibling(() => readAssessRecord(path.join(directory, ASSESS_FILE))))
    .filter((record) => record.tier === "passive");
  return [...reviewed, ...passive];
}

interface EvidenceInput {
  readonly repoRoot: string;
  readonly ticket: string;
  readonly runId: string;
  readonly trunk: string;
  readonly tier: GateTier;
  readonly record: AssessRecord | undefined;
  readonly ledger: ReviewLedger | undefined;
}

/** Why the assess record and review ledger do not cover the checkout's HEAD, or null when they do. */
async function findEvidenceGap(input: EvidenceInput): Promise<string | null> {
  const { repoRoot, ticket, tier, record, ledger } = input;
  if (record === undefined) {
    return `no assess record for run ${input.runId}; run emet assess first`;
  }
  const passive = tier === "passive";
  if (!passive && (ledger === undefined || ledger.rounds === 0)) {
    return `no review ledger for ${ticket} at tier ${tier}; review it and record the findings first`;
  }
  const reviewedSha = passive ? record.head : ledger?.head;
  if (reviewedSha === undefined) {
    return `the review ledger for ${ticket} names no reviewed commit; record a recheck`;
  }
  const head = await resolveCommit(repoRoot, "HEAD");
  if (head === undefined) return "HEAD cannot be resolved; run the gate inside the repository";
  const reviewed = await resolveCommit(repoRoot, reviewedSha);
  if (reviewed === undefined || !(await holdsReviewedWork(repoRoot, head, reviewed))) {
    return `HEAD ${head.slice(0, 9)} does not hold the reviewed commit ${reviewedSha.slice(0, 9)}; run the gate on the reviewed branch`;
  }
  const ranges = await findReviewedRanges(repoRoot);
  if (!(await hasUnreviewedWork({ repoRoot, head, trunk: input.trunk, ranges }))) return null;
  return `HEAD moved to ${head.slice(0, 9)} after ${reviewed.slice(0, 9)} was reviewed; ${passive ? "run emet assess again over the whole wave" : "recheck it with emet review --recheck"}`;
}

/**
 * The `commands` section of the config at `trunk`, or of the checkout's when
 * trunk has no config. It is prose config that `loadForgeConfig` does not type,
 * so it is read raw.
 */
export async function readTrustedCommands(
  repoRoot: string,
  trunk: string,
): Promise<Record<string, unknown>> {
  const [current, legacy] = await Promise.all(
    [CONFIG_FILE, LEGACY_CONFIG_FILE].map((file) => git(repoRoot, "show", `${trunk}:${file}`)),
  );
  const base = [current, legacy].find((shown) => shown?.ok === true);
  const checkout = resolveConfigPath(repoRoot);
  let raw: unknown;
  if (base !== undefined) raw = JSON.parse(base.stdout);
  else if (checkout !== undefined) raw = readJsonIfPresent(checkout.path);
  return isObject(raw) && isObject(raw.commands) ? raw.commands : {};
}

function hasFullSuite(commands: Record<string, unknown>): boolean {
  const { fullSuite } = commands;
  return isObject(fullSuite) && typeof fullSuite.run === "string" && fullSuite.run !== "";
}

export function parseState(value: string | undefined, flag: string): CheckState {
  if (value === undefined) return "none";
  if (value === "pass" || value === "fail" || value === "pending" || value === "none") return value;
  throw new Error(`${flag} must be pass|fail|pending|none`);
}

function parseCiState(value: string | undefined): CiState {
  if (value === "env-fault") return "env-fault";
  try {
    return parseState(value, "--ci");
  } catch {
    throw new Error("--ci must be pass|fail|pending|none|env-fault");
  }
}

interface CheckCounters {
  readonly ciEnvFaults: number;
  readonly integrationFailures: number;
}

function count(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

function readCounters(file: string): CheckCounters {
  const raw = readJsonIfPresent(file);
  return isObject(raw)
    ? { ciEnvFaults: count(raw.ciEnvFaults), integrationFailures: count(raw.integrationFailures) }
    : { ciEnvFaults: 0, integrationFailures: 0 };
}

function nextCounters(before: CheckCounters, ci: CiState, integration: CheckState): CheckCounters {
  let ciEnvFaults = before.ciEnvFaults;
  if (ci === "env-fault") ciEnvFaults += 1;
  else if (ci === "pass" || ci === "fail") ciEnvFaults = 0;
  let integrationFailures = before.integrationFailures;
  if (integration === "fail") integrationFailures += 1;
  else if (integration === "pass") integrationFailures = 0;
  return { ciEnvFaults, integrationFailures };
}

/**
 * The most recently dispatched of `runIds` that cleanup has not closed, or
 * undefined when every one of them is closed.
 */
async function newestOpenRun(
  repoRoot: string,
  ticket: string,
  runIds: readonly string[],
): Promise<string | undefined> {
  const runsDirectories = await resolveRunsDirectories(repoRoot);
  let newest: { runId: string; dispatchedAt: number } | undefined;
  for (const runId of runIds) {
    const directories = runsDirectories.map((runsDir) => path.join(runsDir, runId));
    if (directories.some((directory) => existsSync(path.join(directory, "closed.json")))) continue;
    const dispatchedAt = Math.max(
      ...directories
        .map((directory) => path.join(directory, "dispatch", `${ticket}.json`))
        .filter((record) => existsSync(record))
        .map((record) => statSync(record).mtimeMs),
    );
    if (newest === undefined || dispatchedAt > newest.dispatchedAt) {
      newest = { runId, dispatchedAt };
    }
  }
  return newest?.runId;
}

async function resolveRunId(
  repoRoot: string,
  ticket: string,
  explicit: string | undefined,
): Promise<string> {
  if (explicit) return explicit;
  const { candidates, total } = await findDispatchedRuns(repoRoot, ticket);
  if (candidates.length === 1) return present(candidates[0]);
  const newest = await newestOpenRun(repoRoot, ticket, candidates);
  if (newest === undefined) {
    throw new Error(
      `cannot infer run for ${ticket}: found no open run among ${candidates.length}/${total} runs with a dispatch record; pass --run <id>`,
    );
  }
  return newest;
}

interface GateEventInput {
  readonly repoRoot: string;
  readonly runId: string;
  readonly ticket: string;
  readonly tier: GateTier;
  readonly result: GateResult;
  readonly waveContext: WaveContext;
}

/**
 * Journals the decision, plus an `intervention` when the decision is `stop` and
 * no `launch.result` exists for the run's wave, meaning the coordinator session continued it by hand.
 */
function recordGateEvents(input: GateEventInput): void {
  const { repoRoot, runId, ticket, tier, result, waveContext } = input;
  const launched = hasLaunchResult(waveContext);
  appendEvent({
    kind: "gate.decision",
    runId,
    repo: repoRoot,
    origin: launched ? "auto" : "human",
    data: {
      ticket,
      tier,
      decision: result.decision,
      reasonCount: result.reasons.length,
      reason: result.reasons.join("; "),
      chargeAttempt: result.chargeAttempt,
    },
  });
  if (launched || result.decision !== "stop") return;
  appendEvent({
    kind: "intervention",
    runId,
    repo: repoRoot,
    origin: "human",
    data: { ticket, source: "gate", spec: waveContext.spec, wave: waveContext.wave },
  });
}

export async function run(argv: string[]): Promise<void> {
  const ticket = argv[0];
  if (!ticket || ticket.startsWith("--")) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  try {
    const repoRoot = (await resolveRepoRoot()) ?? process.cwd();
    const { config, trunk, note } = await loadTrustedRepoConfig(repoRoot);
    if (note !== undefined) console.error(note);
    const runId = await resolveRunId(repoRoot, ticket, readFlag(argv, "--run"));
    if (!/^[\w-]+$/.test(runId) || !/^[\w-]+$/.test(ticket))
      throw new Error("invalid run or ticket id");
    const runDir = await resolveRunDir(repoRoot, runId);

    const verify = readVerifyRecord(path.join(runDir, "verify", `${ticket}.json`));
    const ledgerFile = await findLedgerFile(repoRoot, ticket);
    const ledger = ledgerFile === undefined ? undefined : readReviewLedger(ledgerFile);
    const stored = readAttemptRecord(path.join(runDir, "attempts", `${ticket}.json`));

    const record = await findAssessRecord(repoRoot, runId, runDir);
    const tier = effectiveTier(record?.tier, readFlag(argv, "--tier"));
    const envExit = readFlag(argv, "--env-exit");
    const envOutputFile = readFlag(argv, "--env-output");
    const envOutput =
      envOutputFile && existsSync(envOutputFile) ? readFileSync(envOutputFile, "utf8") : "";

    const attemptsUsedBefore = Number(readFlag(argv, "--attempts") ?? stored?.count ?? 0);
    const ci = parseCiState(readFlag(argv, "--ci"));
    const integration = parseState(readFlag(argv, "--integration"), "--integration");
    const countersFile = path.join(runDir, "checks", `${ticket}.json`);
    const counters = nextCounters(readCounters(countersFile), ci, integration);
    const landingUnit = resolveLandingUnit(config, runId, repoRoot);
    const result = decide({
      verifyOk: verify === undefined ? null : verify.ok === true,
      tier,
      openFindings: (ledger?.findings ?? []).filter((finding) => finding.status === "open"),
      evidenceGap: await findEvidenceGap({
        repoRoot,
        ticket,
        runId,
        trunk,
        tier,
        record,
        ledger,
      }),
      reviewRoundsUsed: ledger?.rounds ?? 0,
      reviewRoundsCap: config.budgets.reviewRounds,
      ci,
      integration,
      onHold: config.gate.onHold,
      fixRoundsUsed: ledger?.fixRounds ?? 0,
      fixRoundsCap: config.budgets.fixRounds,
      integrationFailures: counters.integrationFailures,
      ciEnvFaults: counters.ciEnvFaults,
      attemptsUsed: attemptsUsedBefore,
      workerAttempts: config.budgets.workerAttempts,
      envFault: isEnvFault(envExit === undefined ? 0 : Number(envExit), envOutput),
      autoChain: config.handoff.autoChain,
      wavesRemaining: Number(readFlag(argv, "--waves-remaining") ?? 0),
      landingUnit,
      fullSuiteConfigured: hasFullSuite(await readTrustedCommands(repoRoot, trunk)),
      irreversible:
        landingUnit === "wave" && config.landing.holdIrreversible
          ? await findHeldFiles(repoRoot, trunk, record)
          : [],
    });
    if (result.chargeAttempt && !argv.includes("--no-record")) {
      const attemptsDir = path.join(runDir, "attempts");
      mkdirSync(attemptsDir, { recursive: true });
      writeFileSync(
        path.join(attemptsDir, `${ticket}.json`),
        JSON.stringify({ count: attemptsUsedBefore + 1 }),
      );
    }
    if (!argv.includes("--no-record")) {
      mkdirSync(path.dirname(countersFile), { recursive: true });
      writeFileSync(countersFile, JSON.stringify(counters));
    }
    const waveContext = resolveWaveContext(repoRoot, runId);
    writePhase(repoRoot, { phase: "checking", wave: null, spec: null, runId });
    console.log(JSON.stringify(result));
    if (!argv.includes("--no-record")) {
      recordGateEvents({ repoRoot, runId, ticket, tier, result, waveContext });
    }
  } catch (error) {
    console.error(`emet gate: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
