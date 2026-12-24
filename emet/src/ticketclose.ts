import { loadForgeConfigWithDefaults, resolveRepoRoot } from "./config";

interface GhResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type GhRunner = (args: readonly string[]) => Promise<GhResult>;

export type CloseReason = "completed" | "not_planned";

export interface TicketCloseOptions {
  readonly pr?: number;
  readonly reason: CloseReason;
}

export interface TicketCloseResult {
  readonly ticket: string;
  readonly issue: number | null;
  readonly outcome: "closed" | "already-closed" | "failed";
  readonly detail?: string;
}

const TICKET_PATTERN = /^(?:CLA-|#)?(\d+)$/;

/**
 * Extracts the GitHub issue number from `CLA-<n>`, `#<n>`, a bare `<n>`, or an
 * id matching the configured `idPattern` that ends in `<n>`. Anything else, or
 * a zero, is `null`.
 */
export function parseIssueNumber(ticket: string, idPattern?: string): number | null {
  const id = ticket.trim();
  const configured =
    idPattern !== undefined && new RegExp(idPattern).test(id) ? /(\d+)$/.exec(id) : null;
  const match = TICKET_PATTERN.exec(id) ?? configured;
  if (match === null) return null;
  const issue = Number(match[1]);
  return Number.isSafeInteger(issue) && issue > 0 ? issue : null;
}

async function configuredIdPattern(): Promise<string | undefined> {
  const root = await resolveRepoRoot();
  if (!root) return undefined;
  return (await loadForgeConfigWithDefaults(root)).config.ticket.idPattern;
}

/** The real runner: spawns `gh` and captures its output. */
export const runGh: GhRunner = async (args) => {
  const result = await Bun.$`gh ${args}`.nothrow().quiet();
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
  };
};

function failureDetail(result: GhResult): string {
  const text = result.stderr.trim() || result.stdout.trim();
  return text.length > 0 ? text : `gh exited ${result.exitCode}`;
}

async function readState(issue: number, gh: GhRunner): Promise<string> {
  const result = await gh(["issue", "view", String(issue), "--json", "state", "--jq", ".state"]);
  if (result.exitCode !== 0) throw new Error(failureDetail(result));
  return result.stdout.trim();
}

async function closeOne(
  ticket: string,
  options: TicketCloseOptions,
  gh: GhRunner,
  idPattern: string | undefined,
): Promise<TicketCloseResult> {
  const issue = parseIssueNumber(ticket, idPattern);
  if (issue === null) {
    return { ticket, issue, outcome: "failed", detail: `"${ticket}" is not a ticket id` };
  }
  try {
    if ((await readState(issue, gh)) === "CLOSED") {
      return { ticket, issue, outcome: "already-closed" };
    }
    const args = [
      "issue",
      "close",
      String(issue),
      "--reason",
      options.reason === "not_planned" ? "not planned" : "completed",
    ];
    if (options.pr !== undefined) args.push("--comment", `Landed in #${options.pr}`);
    const closed = await gh(args);
    if (closed.exitCode !== 0) {
      return { ticket, issue, outcome: "failed", detail: failureDetail(closed) };
    }
    const state = await readState(issue, gh);
    if (state !== "CLOSED") {
      return { ticket, issue, outcome: "failed", detail: `issue is ${state} after close` };
    }
    return { ticket, issue, outcome: "closed" };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { ticket, issue, outcome: "failed", detail };
  }
}

/**
 * Closes each ticket's GitHub issue, in order, then verifies the state. A
 * ticket already closed reports `already-closed`; one failure never stops the
 * rest. `options.pr` adds the comment "Landed in #<pr>".
 */
export async function closeGithubTickets(
  tickets: readonly string[],
  options: TicketCloseOptions,
  gh: GhRunner,
): Promise<readonly TicketCloseResult[]> {
  const results: TicketCloseResult[] = [];
  const idPattern = await configuredIdPattern();
  for (const ticket of tickets) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: a repeated ticket must see the earlier close
    results.push(await closeOne(ticket, options, gh, idPattern));
  }
  return results;
}

export interface SpecCloseResult {
  readonly spec: number | null;
  readonly ticket?: number;
  readonly outcome: "closed" | "open" | "already-closed" | "failed";
  readonly detail?: string;
}

interface SpecProgress {
  readonly state: string;
  readonly total: number;
  readonly complete: boolean;
}

async function readParent(issue: number, gh: GhRunner): Promise<number | null> {
  const result = await gh([
    "issue",
    "view",
    String(issue),
    "--json",
    "parent",
    "--jq",
    ".parent.number",
  ]);
  if (result.exitCode !== 0) throw new Error(failureDetail(result));
  const text = result.stdout.trim();
  return parseIssueNumber(text);
}

function nodesComplete(
  subIssues: unknown,
  closedNow: ReadonlySet<number>,
): { readonly total: number } | null {
  if (!isRecord(subIssues) || !Array.isArray(subIssues.nodes)) return null;
  const nodes: unknown[] = subIssues.nodes;
  if (nodes.length === 0 || subIssues.totalCount !== nodes.length) return null;
  const allDone = nodes.every((node) => {
    if (!isRecord(node)) return false;
    if (node.state === "CLOSED") return true;
    return typeof node.number === "number" && closedNow.has(node.number);
  });
  return allDone ? { total: nodes.length } : null;
}

async function readSpecProgress(
  spec: number,
  gh: GhRunner,
  closedNow: ReadonlySet<number>,
): Promise<SpecProgress> {
  const result = await gh([
    "issue",
    "view",
    String(spec),
    "--json",
    "state,subIssuesSummary,subIssues",
  ]);
  if (result.exitCode !== 0) throw new Error(failureDetail(result));
  const parsed: unknown = JSON.parse(result.stdout);
  if (!isRecord(parsed) || !isRecord(parsed.subIssuesSummary)) {
    throw new Error("unexpected issue view output");
  }
  const { state } = parsed;
  const { total, completed } = parsed.subIssuesSummary;
  if (typeof state !== "string" || typeof total !== "number" || typeof completed !== "number") {
    throw new Error("unexpected issue view output");
  }
  if (total > 0 && completed === total) return { state, total, complete: true };
  const fromNodes = nodesComplete(parsed.subIssues, closedNow);
  if (fromNodes !== null) return { state, total: fromNodes.total, complete: true };
  return { state, total, complete: false };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function closeSpec(
  spec: number,
  gh: GhRunner,
  closedNow: ReadonlySet<number>,
): Promise<SpecCloseResult> {
  try {
    const progress = await readSpecProgress(spec, gh, closedNow);
    if (progress.state === "CLOSED") return { spec, outcome: "already-closed" };
    if (!progress.complete) return { spec, outcome: "open" };
    const closed = await gh([
      "issue",
      "close",
      String(spec),
      "--reason",
      "completed",
      "--comment",
      `All ${progress.total} tickets landed.`,
    ]);
    if (closed.exitCode !== 0) {
      return { spec, outcome: "failed", detail: failureDetail(closed) };
    }
    const state = await readState(spec, gh);
    if (state !== "CLOSED") {
      return { spec, outcome: "failed", detail: `issue is ${state} after close` };
    }
    return { spec, outcome: "closed" };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    return { spec, outcome: "failed", detail };
  }
}

/**
 * Closes the parent spec of every ticket that ended `closed` or
 * `already-closed`, once per distinct parent, when all its sub-issues are
 * completed. A ticket without a parent adds no entry; a failed parent read
 * reports `failed` with `spec: null` and the ticket's own issue number in
 * `ticket`, because the parent is unknown.
 */
export async function closeCompletedSpecs(
  results: readonly TicketCloseResult[],
  gh: GhRunner,
): Promise<readonly SpecCloseResult[]> {
  const specs: SpecCloseResult[] = [];
  const seen = new Set<number>();
  const closedNow = new Set<number>();
  for (const result of results) {
    if (result.issue !== null && result.outcome !== "failed") closedNow.add(result.issue);
  }
  for (const result of results) {
    if (result.issue === null) continue;
    if (result.outcome !== "closed" && result.outcome !== "already-closed") continue;
    try {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: the same parent must be read once
      const parent = await readParent(result.issue, gh);
      if (parent === null || seen.has(parent)) continue;
      seen.add(parent);
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose
      specs.push(await closeSpec(parent, gh, closedNow));
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      specs.push({
        spec: null,
        ticket: result.issue,
        outcome: "failed",
        detail: `parent read failed: ${detail}`,
      });
    }
  }
  return specs;
}
