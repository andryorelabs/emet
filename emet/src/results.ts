import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { resolveRepoRoot } from "./config";
import { reportTicketNote } from "./handoff";
import { resolveRunDir } from "./names";
import { errorMessage, isObject, isOneOf } from "./narrow";

async function resolveSharedRoot(): Promise<string> {
  const output = await Bun.$`git rev-parse --path-format=absolute --git-common-dir`
    .nothrow()
    .quiet();
  const commonDirectory = output.stdout.toString().trim();
  if (output.exitCode === 0 && commonDirectory.length > 0) return commonDirectory;
  return (await resolveRepoRoot()) ?? process.cwd();
}

const USAGE = `usage: emet results --run <id> --write <ticket> --status <status> --report <path> --risk "<Risk: ...>" [--root <dir>]
       emet results --run <id> --read <ticket> [--root <dir>]
       emet results --run <id> --continue <ticket> [--root <dir>]

status: DONE | DONE_WITH_CONCERNS | BLOCKED | NEEDS_CONTEXT
Files live in <git-common-dir>/.emet/runs/<id>/results/<ticket>.json, shared by every worktree
(local; only the coordinator writes the tracker).`;

const RESULT_STATUSES = ["DONE", "DONE_WITH_CONCERNS", "BLOCKED", "NEEDS_CONTEXT"] as const;

type ResultStatus = (typeof RESULT_STATUSES)[number];

export interface WorkerResult {
  readonly status: ResultStatus;
  readonly reportPath: string;
  readonly risk: string;
}

function resultPath(resultsDirectory: string, ticket: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(ticket) || ticket.includes("..")) {
    throw new Error(`invalid ticket id: ${ticket}`);
  }
  return path.join(resultsDirectory, `${ticket}.json`);
}

/** Same-worker continuations allowed per ticket before a fresh `workerAttempts` retry. */
export const MAX_CONTINUATIONS = 1;

export interface ContinuationGrant {
  readonly granted: boolean;
  readonly count: number;
}

/** Kept without a `.json` suffix so scans of `results/*.json` never mistake it for a result. */
function continuationPath(resultsDirectory: string, ticket: string): string {
  return resultPath(resultsDirectory, ticket).replace(/\.json$/, ".continuation");
}

/** Number of continuations already spent on `ticket` in this run. */
export function readContinuationCount(resultsDirectory: string, ticket: string): number {
  const target = continuationPath(resultsDirectory, ticket);
  if (!existsSync(target)) return 0;
  const parsed: unknown = JSON.parse(readFileSync(target, "utf8"));
  if (!isObject(parsed) || typeof parsed.count !== "number" || !Number.isInteger(parsed.count)) {
    throw new Error("continuation record is malformed");
  }
  return parsed.count;
}

/**
 * Spends one same-worker continuation for `ticket`: granted while fewer than
 * {@link MAX_CONTINUATIONS} were spent, after which the Coordinator charges a
 * fresh `workerAttempts` retry instead.
 */
export function recordContinuation(resultsDirectory: string, ticket: string): ContinuationGrant {
  const count = readContinuationCount(resultsDirectory, ticket);
  if (count >= MAX_CONTINUATIONS) return { granted: false, count };
  mkdirSync(resultsDirectory, { recursive: true });
  writeFileSync(
    continuationPath(resultsDirectory, ticket),
    `${JSON.stringify({ count: count + 1 })}\n`,
  );
  return { granted: true, count: count + 1 };
}

function validateResult(result: WorkerResult): void {
  if (!RESULT_STATUSES.includes(result.status)) {
    throw new Error(`invalid status "${result.status}" (expected ${RESULT_STATUSES.join("|")})`);
  }
  if (result.reportPath.trim().length === 0) throw new Error("report path is empty");
  if (!/^Risk: \S/.test(result.risk)) {
    throw new Error('risk line must be "Risk: none" or "Risk: item N (reason)"');
  }
}

export function writeResult(resultsDirectory: string, ticket: string, result: WorkerResult): void {
  const target = resultPath(resultsDirectory, ticket);
  validateResult(result);
  mkdirSync(resultsDirectory, { recursive: true });
  const { status, reportPath, risk } = result;
  writeFileSync(target, `${JSON.stringify({ status, reportPath, risk }, null, 2)}\n`);
}

export function readResult(resultsDirectory: string, ticket: string): WorkerResult | null {
  const target = resultPath(resultsDirectory, ticket);
  if (!existsSync(target)) return null;
  const parsed: unknown = JSON.parse(readFileSync(target, "utf8"));
  if (!isObject(parsed)) throw new Error("result is not a JSON object");
  const { status, reportPath, risk } = parsed;
  if (!isOneOf(RESULT_STATUSES, status)) {
    throw new Error(`invalid status "${String(status)}" (expected ${RESULT_STATUSES.join("|")})`);
  }
  if (typeof reportPath !== "string" || typeof risk !== "string") {
    throw new Error("report path and risk must be strings");
  }
  const result: WorkerResult = { status, reportPath, risk };
  validateResult(result);
  return result;
}

function readFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

export async function run(argv: string[]): Promise<void> {
  const runId = readFlag(argv, "--run");
  if (runId === undefined || runId.length === 0 || /[\\/]|^\.\.?$/.test(runId)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const root = readFlag(argv, "--root") ?? (await resolveSharedRoot());
  const resultsDirectory = path.join(resolveRunDir(root).path, "runs", runId, "results");
  const writeTicket = readFlag(argv, "--write");
  const readTicket = readFlag(argv, "--read");
  const continueTicket = readFlag(argv, "--continue");

  try {
    if (writeTicket !== undefined) {
      const status = readFlag(argv, "--status");
      const reportPath = readFlag(argv, "--report");
      const risk = readFlag(argv, "--risk");
      if (status === undefined || reportPath === undefined || risk === undefined) {
        console.error(USAGE);
        process.exitCode = 2;
        return;
      }
      if (!isOneOf(RESULT_STATUSES, status)) {
        throw new Error(`invalid status "${status}" (expected ${RESULT_STATUSES.join("|")})`);
      }
      resultPath(resultsDirectory, writeTicket);
      if (status.startsWith("DONE") && !(await reportTicketNote(writeTicket))) {
        console.error(`emet results: ${status} refused, fix the handoff note first`);
        process.exitCode = 1;
        return;
      }
      writeResult(resultsDirectory, writeTicket, {
        status,
        reportPath,
        risk,
      });
      return;
    }
    if (continueTicket !== undefined) {
      const grant = recordContinuation(resultsDirectory, continueTicket);
      console.log(JSON.stringify(grant));
      if (!grant.granted) process.exitCode = 1;
      return;
    }
    if (readTicket !== undefined) {
      const result = readResult(resultsDirectory, readTicket);
      if (result === null) {
        console.error(`emet results: no result for ${readTicket}`);
        process.exitCode = 1;
        return;
      }
      console.log(JSON.stringify(result));
      return;
    }
    console.error(USAGE);
    process.exitCode = 2;
  } catch (error) {
    console.error(`emet results: ${errorMessage(error)}`);
    process.exitCode = 1;
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
