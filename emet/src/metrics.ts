/**
 * `emet metrics --run <id> | --spec <id>`: tokens, API-equivalent dollars and
 * wall time per role, worker, wave and spec, split by cause, read from Claude Code
 * transcripts (JSONL), plus each ticket's estimated context budget against its
 * actual peak context. A figure with no data behind it is omitted, never shown
 * as zero. Read-only. The usage fields read here are the same ones `usage.ts`
 * reads.
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import type { AgentHost } from "./agenthost";
import { claudeHost } from "./agenthost-claude";
import { codexCostUsd, parseCodexJsonl } from "./codex-usage";
import { resolveRepoRoot } from "./config";
import { isObject } from "./narrow";
import { present } from "./present";
import { readCompletionEvent, resolveRunsDirectories, runDirectory } from "./runs";

const USAGE = `usage: emet metrics --run <id> | --spec <id> [--root <dir>] [--json]`;

export interface TokenTotals {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheCreationTokens: number;
}

export type TranscriptMetrics = TokenTotals & {
  readonly turns: number;
  readonly peakContext: number;
  readonly costUsd: number;
  readonly wallMs: number;
  readonly models: readonly string[];
};

interface Rates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead?: number;
}

/**
 * USD per million tokens, first-party API rates (claude-api skill, cached 2026-10-06; Opus 5.6 from the pricing docs, 2026-12-27).
 * Cache creation is 1.25x input; cache read defaults to 0.1x input unless `cacheRead` is set.
 * Entries are matched in order, so the specific Claude 5 ids come before the family fallbacks.
 */
const RATES_BY_MODEL_MARKER: readonly (readonly [string, Rates])[] = [
  ["fable", { input: 10, output: 50, cacheRead: 0.25 }],
  ["opus-5-6", { input: 4, output: 20, cacheRead: 0.2 }],
  ["opus-5-5", { input: 4, output: 20, cacheRead: 0.2 }],
  ["sonnet-5", { input: 2, output: 10, cacheRead: 0.2 }],
  ["haiku-5", { input: 0.1, output: 0.5 }],
  ["opus", { input: 5, output: 25 }],
  ["sonnet", { input: 3, output: 15 }],
  ["haiku", { input: 1, output: 5 }],
];

const FALLBACK_RATES: Rates = { input: 3, output: 15 };

function ratesForModel(model: string): Rates {
  return RATES_BY_MODEL_MARKER.find(([marker]) => model.includes(marker))?.[1] ?? FALLBACK_RATES;
}

function claudeJsonlCostUsd(model: string, tokens: TokenTotals): number {
  const rates = ratesForModel(model);
  const cacheReadRate = rates.cacheRead ?? rates.input * 0.1;
  return (
    (tokens.inputTokens * rates.input +
      tokens.cacheReadTokens * cacheReadRate +
      tokens.cacheCreationTokens * rates.input * 1.25 +
      tokens.outputTokens * rates.output) /
    1e6
  );
}

function numberOr0(value: unknown): number {
  return typeof value === "number" ? value : 0;
}

/**
 * The key that makes one API message count once: Claude Code writes one line
 * per content block, each repeating the message's `usage`. A message without
 * an id is its own entry.
 */
export function usageKey(message: Record<string, unknown>): string | symbol {
  return typeof message.id === "string" ? message.id : Symbol("unidentified message");
}

interface MessageUsage {
  readonly model: string;
  readonly tokens: TokenTotals;
}

function parseClaudeJsonlMetrics(text: string): TranscriptMetrics {
  const messages = new Map<string | symbol, MessageUsage>();
  let inputTokens = 0;
  let outputTokens = 0;
  let cacheReadTokens = 0;
  let cacheCreationTokens = 0;
  let peakContext = 0;
  let cost = 0;
  let firstMs = Number.POSITIVE_INFINITY;
  let lastMs = Number.NEGATIVE_INFINITY;
  const models = new Set<string>();

  for (const line of text.split("\n")) {
    if (line.trim().length === 0) continue;
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      continue;
    }
    if (!isObject(event)) continue;
    const record = event;

    const stamp = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : Number.NaN;
    if (Number.isFinite(stamp)) {
      firstMs = Math.min(firstMs, stamp);
      lastMs = Math.max(lastMs, stamp);
    }

    const message = record.message;
    if (!isObject(message)) continue;
    const usage = message.usage;
    if (!isObject(usage)) continue;
    const fields = usage;
    if (typeof fields.input_tokens !== "number") continue;

    const turn: TokenTotals = {
      inputTokens: fields.input_tokens,
      outputTokens: numberOr0(fields.output_tokens),
      cacheReadTokens: numberOr0(fields.cache_read_input_tokens),
      cacheCreationTokens: numberOr0(fields.cache_creation_input_tokens),
    };
    const model = message.model;
    const modelName = typeof model === "string" ? model : "";
    messages.set(usageKey(message), { model: modelName, tokens: turn });
  }

  for (const { model, tokens: turn } of messages.values()) {
    if (model) models.add(model);
    inputTokens += turn.inputTokens;
    outputTokens += turn.outputTokens;
    cacheReadTokens += turn.cacheReadTokens;
    cacheCreationTokens += turn.cacheCreationTokens;
    peakContext = Math.max(
      peakContext,
      turn.inputTokens + turn.cacheReadTokens + turn.cacheCreationTokens,
    );
    cost += claudeJsonlCostUsd(model, turn);
  }

  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheCreationTokens,
    turns: messages.size,
    peakContext,
    costUsd: cost,
    wallMs: Number.isFinite(firstMs) ? lastMs - firstMs : 0,
    models: [...models].toSorted(),
  };
}

export type TranscriptFormat = AgentHost["transcriptFormat"];

export interface MetricsParser {
  parse(text: string): TranscriptMetrics;
  costUsd(model: string, tokens: TokenTotals): number;
}

/**
 * Metrics parsers and price tables by transcript format. `claude-jsonl` is
 * the Claude Code reader; `codex-jsonl` is the Codex reader from `codex-usage.ts`.
 */
export const metricsParsers: Record<TranscriptFormat, MetricsParser> = {
  "claude-jsonl": { parse: parseClaudeJsonlMetrics, costUsd: claudeJsonlCostUsd },
  "codex-jsonl": {
    parse: parseCodexJsonl,
    costUsd: codexCostUsd,
  },
};

export function costUsd(
  model: string,
  tokens: TokenTotals,
  format: TranscriptFormat = "claude-jsonl",
): number {
  return metricsParsers[format].costUsd(model, tokens);
}

export function parseTranscriptMetrics(
  text: string,
  format: TranscriptFormat = "claude-jsonl",
): TranscriptMetrics {
  return metricsParsers[format].parse(text);
}

/** Highest precedence first: when intervals overlap, productive time wins over waiting. */
const CAUSES = [
  "review",
  "fixRounds",
  "implementing",
  "ciWait",
  "claimWait",
  "humanWait",
  "idle",
] as const;

export type Cause = (typeof CAUSES)[number];

export type ByCause = Partial<Record<Cause, number>>;

interface Interval {
  readonly start: number;
  readonly end: number;
  readonly cause: Cause;
}

/** A silent stretch outside any tool call longer than this is idle, not model time. */
const IDLE_GAP_MS = 5 * 60_000;

/** Quoted and escaped runs, heredoc openers, comments, separators, then plain words. */
const SHELL_TOKEN =
  /(?<heredoc><<-?[ \t]*(["']?)(?<terminator>[A-Za-z_]\w*)\2)|(?<comment>(?<![^\s;&|()])#[^\n]*)|(?<separator>[;&|()`\n])|(?<redirect>\d*[<>]+&?)|(?<word>(?:\$(?!\()|"(?:\\[\s\S]|[^"\\])*"|'[^']*'|\\[\s\S]|[^\s"'\\;&|()`<>$])+)/g;

/** The words of each command `command` runs. Heredoc bodies and comments are not commands. */
function shellCommands(command: string): string[][] {
  const commands: string[][] = [[]];
  const terminators: string[] = [];
  const token = new RegExp(SHELL_TOKEN);
  let redirected = false;
  for (let match = token.exec(command); match !== null; match = token.exec(command)) {
    const { terminator, separator, redirect, word } = match.groups ?? {};
    if (terminator !== undefined) terminators.push(terminator);
    if (redirect !== undefined) redirected = true;
    if (word !== undefined) {
      if (!redirected) commands.at(-1)?.push(word.replaceAll(/["']/g, ""));
      redirected = false;
    }
    if (separator === undefined) continue;
    commands.push([]);
    if (separator !== "\n") continue;
    for (const end of terminators.splice(0)) {
      const closing = new RegExp(`^[ \\t]*${end}[ \\t]*$`, "gm");
      closing.lastIndex = token.lastIndex;
      token.lastIndex = closing.exec(command) === null ? command.length : closing.lastIndex;
    }
  }
  return commands.filter((words) => words.length > 0);
}

/** Words that precede the invoked command: assignments, flags, durations, wrappers and keywords. */
const PREFIX_WORD =
  /^(?:\w+=.*|-.*|\d+[smhd]?|\$|!|\{|do|then|else|if|elif|while|until|env|timeout|nice|nohup|command|exec|time|setsid|stdbuf|ionice|xargs)$/;
const PACKAGE_RUNNERS = new Set(["bun", "npm", "pnpm", "yarn", "turbo"]);
const E2E_SCRIPT = /^(?:[a-zA-Z0-9]*[:_-])*e2e(?:[:_-][\w:-]*)?$/;
const OPTIONS_WITH_VALUE = new Set(["-C", "-F", "-w", "--cwd", "--dir", "--filter", "--prefix"]);

function positionalWords(words: readonly string[]): string[] {
  return words.filter(
    (word, index) => !word.startsWith("-") && !OPTIONS_WITH_VALUE.has(words[index - 1] ?? ""),
  );
}

function waitCauseOfEmet(args: readonly string[]): Cause | null {
  const [subcommand = ""] = args;
  if (subcommand === "ask") return "humanWait";
  if (subcommand === "ci" || subcommand === "deploy-check") return "ciWait";
  return ["claims", "preflight", "slots"].includes(subcommand) && args.includes("--wait")
    ? "claimWait"
    : null;
}

function isE2e(base: string, args: readonly string[]): boolean {
  const positionals = positionalWords(args);
  if (base === "playwright") return positionals[0] === "test";
  if (base === "bunx" || base === "npx") {
    return positionals[0] === "playwright" && positionals[1] === "test";
  }
  if (!PACKAGE_RUNNERS.has(base)) return false;
  const scripts = positionals.filter((word) => word !== "run" && word !== "run-script");
  if (scripts[0] === "playwright") return scripts[1] === "test";
  return scripts
    .slice(0, base === "turbo" ? scripts.length : 1)
    .some((name) => E2E_SCRIPT.test(name));
}

function waitCauseOfWords(words: readonly string[]): Cause | null {
  const start = words.findIndex((word) => !PREFIX_WORD.test(word));
  if (start === -1) return null;
  const base = path.basename(words[start] ?? "");
  const args = words.slice(start + 1);
  if (base === "emet") return waitCauseOfEmet(args);
  if (base === "bun" && path.basename(args[0] ?? "") === "emet.ts") {
    return waitCauseOfEmet(args.slice(1));
  }
  if (base === "gh") {
    const action = `${args[0] ?? ""} ${args[1] ?? ""}`;
    return action === "pr checks" || action === "run watch" ? "ciWait" : null;
  }
  if (base === "bash" || base === "sh") {
    const flag = args.findIndex((word) => /^-[a-z]*c$/.test(word));
    return flag === -1 ? null : waitCauseOfCommand(args[flag + 1] ?? "");
  }
  return isE2e(base, args) ? "ciWait" : null;
}

function waitCauseOfCommand(command: string): Cause | null {
  for (const words of shellCommands(command)) {
    const cause = waitCauseOfWords(words);
    if (cause !== null) return cause;
  }
  return null;
}

function waitCauseOfTool(name: unknown, input: unknown): Cause | null {
  if (name === "AskUserQuestion") return "humanWait";
  if (!isObject(input) || typeof input.command !== "string") return null;
  return waitCauseOfCommand(input.command);
}

interface TranscriptRecord {
  readonly at: number;
  readonly type: string;
  readonly origin: string | null;
  readonly stopReason: string | null;
  readonly isMeta: boolean;
  readonly content: unknown;
}

function parseRecord(line: string): TranscriptRecord | null {
  let event: unknown;
  try {
    event = JSON.parse(line);
  } catch {
    return null;
  }
  if (!isObject(event) || typeof event.timestamp !== "string") return null;
  const at = Date.parse(event.timestamp);
  if (!Number.isFinite(at)) return null;
  const message = isObject(event.message) ? event.message : {};
  const { origin } = event;
  return {
    at,
    type: typeof event.type === "string" ? event.type : "",
    origin: isObject(origin) && typeof origin.kind === "string" ? origin.kind : null,
    stopReason: typeof message.stop_reason === "string" ? message.stop_reason : null,
    isMeta: event.isMeta === true,
    content: message.content,
  };
}

/** A record of the conversation itself; wall time and causes are both measured on these. */
function isTurn(record: TranscriptRecord): boolean {
  return record.type === "assistant" || record.type === "user";
}

function blocksOf(record: TranscriptRecord, type: string): Record<string, unknown>[] {
  if (!Array.isArray(record.content)) return [];
  return record.content.flatMap((block: unknown) =>
    isObject(block) && block.type === type ? [block] : [],
  );
}

/** A new instruction, as opposed to a tool result or an injected reminder. */
function isPrompt(record: TranscriptRecord): boolean {
  if (record.type !== "user" || record.isMeta) return false;
  if (typeof record.content === "string") return !record.content.startsWith("<system-reminder>");
  return blocksOf(record, "tool_result").length === 0;
}

interface PendingTool {
  readonly at: number;
  readonly cause: Cause | null;
  readonly background: boolean;
}

/**
 * The intervals of one transcript. `active` names what the agent's own work
 * counts as; a prompt that arrives after the agent ended its turn makes the
 * rest of its work a fix round when `resumedIsFix` is set.
 */
function transcriptIntervals(text: string, active: Cause, resumedIsFix: boolean): Interval[] {
  const intervals: Interval[] = [];
  const pending = new Map<string, PendingTool>();
  const background = new Map<string, PendingTool>();
  let previous: TranscriptRecord | null = null;
  let working = active;
  const add = (start: number, end: number, cause: Cause): void => {
    if (end > start) intervals.push({ start, end, cause });
  };

  for (const line of text.split("\n")) {
    const record = parseRecord(line);
    if (record === null || !isTurn(record)) continue;
    const ended = previous?.stopReason === "end_turn";
    if (previous !== null && pending.size === 0) {
      const isHuman = record.origin === "human";
      const isSilent = ended || record.at - previous.at > IDLE_GAP_MS;
      add(previous.at, record.at, isHuman ? "humanWait" : isSilent ? "idle" : working);
    }
    if (ended && resumedIsFix && isPrompt(record)) working = "fixRounds";

    if (typeof record.content === "string") {
      for (const [id, tool] of background) {
        if (!record.content.includes(`<tool-use-id>${id}</tool-use-id>`)) continue;
        add(tool.at, record.at, tool.cause ?? working);
        background.delete(id);
      }
    }
    for (const block of blocksOf(record, "tool_use")) {
      if (typeof block.id !== "string") continue;
      const { input } = block;
      pending.set(block.id, {
        at: record.at,
        cause: waitCauseOfTool(block.name, input),
        background: isObject(input) && input.run_in_background === true,
      });
    }
    for (const block of blocksOf(record, "tool_result")) {
      const id = block.tool_use_id;
      if (typeof id !== "string") continue;
      const tool = pending.get(id);
      if (tool === undefined) continue;
      pending.delete(id);
      if (tool.background && tool.cause !== null) background.set(id, tool);
      else add(tool.at, record.at, tool.cause ?? working);
    }
    previous = record;
  }
  return intervals;
}

/** First to last timestamp of one or several transcripts, with the intervals inside. */
export interface Timeline {
  readonly start: number;
  readonly end: number;
  readonly intervals: readonly Interval[];
}

function mergeTimelines(timelines: readonly Timeline[]): Timeline {
  return {
    start: Math.min(...timelines.map((timeline) => timeline.start)),
    end: Math.max(...timelines.map((timeline) => timeline.end)),
    intervals: timelines.flatMap((timeline) => timeline.intervals),
  };
}

/** Each instant of the covered time counts once, for the highest-precedence cause. */
function splitByCause({ start: first, end: last, intervals }: Timeline): ByCause | undefined {
  if (intervals.length === 0) return undefined;
  const edges = [first, last, ...intervals.flatMap((one) => [one.start, one.end])];
  const bounds = [...new Set(edges)].toSorted((a, b) => a - b);
  const totals: ByCause = {};
  for (const [index, end] of bounds.entries()) {
    const start = bounds[index - 1];
    if (start === undefined) continue;
    const covering = new Set(
      intervals.filter((one) => one.start <= start && one.end >= end).map((one) => one.cause),
    );
    const cause = CAUSES.find((candidate) => covering.has(candidate)) ?? "idle";
    totals[cause] = (totals[cause] ?? 0) + (end - start);
  }
  return Object.fromEntries(Object.entries(totals).filter(([, spent]) => spent >= 1000));
}

function timing(timelines: readonly Timeline[]): { wallMs: number; byCause?: ByCause } {
  const merged = mergeTimelines(timelines);
  const byCause = splitByCause(merged);
  return { wallMs: merged.end - merged.start, ...(byCause === undefined ? {} : { byCause }) };
}

export type TicketMetrics = TranscriptMetrics & {
  readonly ticket: string;
  readonly wave: number;
  readonly estimatedPeakTokens: number | null;
  readonly byCause?: ByCause;
};

type GroupMetrics = TokenTotals & {
  readonly costUsd: number;
  readonly wallMs: number;
  readonly turns: number;
  readonly byCause?: ByCause;
};

const ROLES = ["coordinator", "worker", "reviewer"] as const;

export type Role = (typeof ROLES)[number];

/** The usage of one coordinator or reviewer transcript, counted in the wave it served. */
export interface RoleUsage {
  readonly role: Exclude<Role, "worker">;
  readonly wave: number;
  readonly metrics: TranscriptMetrics;
}

export interface RunMetrics {
  readonly runId: string;
  readonly roles: Partial<Record<Role, GroupMetrics>>;
  readonly tickets: readonly TicketMetrics[];
  readonly waves: ReadonlyMap<number, GroupMetrics>;
  readonly run: GroupMetrics;
}

function sumGroup(members: readonly TranscriptMetrics[]): GroupMetrics {
  const total = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheCreationTokens: 0,
    costUsd: 0,
    wallMs: 0,
    turns: 0,
  };
  for (const member of members) {
    total.inputTokens += member.inputTokens;
    total.outputTokens += member.outputTokens;
    total.cacheReadTokens += member.cacheReadTokens;
    total.cacheCreationTokens += member.cacheCreationTokens;
    total.costUsd += member.costUsd;
    total.wallMs += member.wallMs;
    total.turns += member.turns;
  }
  return total;
}

/**
 * With a timeline per wave, wall time and causes come from the merged
 * transcripts. Without one, waves run in sequence, so a wave's wall time is its
 * slowest ticket and the run's is the sum of waves. Wave and run tokens and cost
 * cover every role.
 */
export function aggregateRun(
  runId: string,
  tickets: readonly TicketMetrics[],
  timelines: ReadonlyMap<number, Timeline> = new Map(),
  usages: readonly RoleUsage[] = [],
): RunMetrics {
  const byWave = new Map<number, TicketMetrics[]>();
  for (const ticket of tickets)
    byWave.set(ticket.wave, [...(byWave.get(ticket.wave) ?? []), ticket]);
  const waves = new Map<number, GroupMetrics>();
  for (const wave of [...byWave.keys()].toSorted((a, b) => a - b)) {
    const members = present(byWave.get(wave));
    const timeline = timelines.get(wave);
    waves.set(wave, {
      ...sumGroup([
        ...members,
        ...usages.filter((usage) => usage.wave === wave).map((usage) => usage.metrics),
      ]),
      ...(timeline === undefined
        ? { wallMs: Math.max(...members.map((member) => member.wallMs)) }
        : timing([timeline])),
    });
  }
  const spans = [...waves.keys()].flatMap((wave) => timelines.get(wave) ?? []);
  const roles: Partial<Record<Role, GroupMetrics>> = {};
  for (const role of ROLES) {
    const members =
      role === "worker"
        ? tickets
        : usages.filter((usage) => usage.role === role).map((usage) => usage.metrics);
    if (members.length > 0) roles[role] = sumGroup(members);
  }
  return {
    runId,
    tickets,
    waves,
    roles,
    run: {
      ...sumGroup([...tickets, ...usages.map((usage) => usage.metrics)]),
      ...(spans.length === 0
        ? { wallMs: [...waves.values()].reduce((sum, wave) => sum + wave.wallMs, 0) }
        : timing(spans)),
    },
  };
}

function formatTokens(tokens: number): string {
  return tokens >= 1e6 ? `${(tokens / 1e6).toFixed(2)}M` : `${(tokens / 1e3).toFixed(1)}K`;
}

function formatDuration(milliseconds: number): string {
  const totalSeconds = Math.round(milliseconds / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  return minutes > 0
    ? `${minutes}m${String(totalSeconds % 60).padStart(2, "0")}s`
    : `${totalSeconds}s`;
}

function totalTokens(group: TokenTotals): number {
  return group.inputTokens + group.outputTokens + group.cacheReadTokens + group.cacheCreationTokens;
}

function groupLine(label: string, group: GroupMetrics): string {
  return `${label}: ${formatTokens(totalTokens(group))} tokens, $${group.costUsd.toFixed(2)} API-equivalent, ${formatDuration(group.wallMs)} wall`;
}

function budgetCell(ticket: TicketMetrics): string {
  const actual = formatTokens(ticket.peakContext);
  if (ticket.estimatedPeakTokens === null) return `peak ${actual} (no estimate)`;
  const verdict = ticket.peakContext > ticket.estimatedPeakTokens ? "OVER" : "within";
  return `peak ${actual} vs est ${formatTokens(ticket.estimatedPeakTokens)} (${verdict})`;
}

const CAUSE_LABELS: Record<Cause, string> = {
  implementing: "implementing",
  review: "review",
  fixRounds: "fix rounds",
  ciWait: "CI/E2E wait",
  claimWait: "claim/slot wait",
  humanWait: "waiting on a person",
  idle: "idle",
};

function causeList(byCause: ByCause | undefined): string {
  if (byCause === undefined) return "cause split unavailable";
  return CAUSES.flatMap((cause) => {
    const milliseconds = byCause[cause];
    return milliseconds === undefined
      ? []
      : [`${CAUSE_LABELS[cause]} ${formatDuration(milliseconds)}`];
  }).join(", ");
}

/** Markdown block the Phase 9 final report appends. */
export function formatMetricsSummary(metrics: RunMetrics, scope = "run"): string {
  const total = scope === "spec" ? "Spec" : "Run";
  const lines = [`## Metrics — ${scope} ${metrics.runId}`, ""];
  const addGroup = (label: string, group: GroupMetrics): void => {
    lines.push(`- ${groupLine(label, group)}`);
    if (group.byCause !== undefined) lines.push(`  - ${causeList(group.byCause)}`);
  };
  addGroup(total, metrics.run);
  for (const [wave, group] of metrics.waves) addGroup(`Wave ${wave}`, group);
  lines.push("", "| Role | Tokens | $ |", "| --- | --- | --- |");
  for (const role of ROLES) {
    const group = metrics.roles[role];
    if (group === undefined) continue;
    lines.push(`| ${role} | ${formatTokens(totalTokens(group))} | $${group.costUsd.toFixed(2)} |`);
  }
  lines.push(
    "",
    "| Ticket | Wave | Tokens | $ | Wall | By cause | Context budget |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  );
  for (const ticket of metrics.tickets) {
    lines.push(
      `| ${ticket.ticket} | ${ticket.wave} | ${formatTokens(totalTokens(ticket))} | $${ticket.costUsd.toFixed(2)} | ${formatDuration(ticket.wallMs)} | ${causeList(ticket.byCause)} | ${budgetCell(ticket)} |`,
    );
  }
  return lines.join("\n");
}

interface PlanEntry {
  readonly id: string;
  readonly wave: number;
  readonly estimatedPeakTokens: number | null;
}

function readPlanEntries(ticketsPath: string): PlanEntry[] {
  const parsed: unknown = JSON.parse(readFileSync(ticketsPath, "utf8"));
  const list = Array.isArray(parsed) ? parsed : isObject(parsed) ? parsed.tickets : undefined;
  if (!Array.isArray(list)) throw new Error(`${ticketsPath}: expected a tickets array`);
  return list.flatMap((entry: unknown) => {
    if (!isObject(entry)) return [];
    const candidate = entry;
    if (typeof candidate.id !== "string") return [];
    return [
      {
        id: candidate.id,
        wave: typeof candidate.wave === "number" ? candidate.wave : 1,
        estimatedPeakTokens:
          typeof candidate.estimatedPeakTokens === "number" ? candidate.estimatedPeakTokens : null,
      },
    ];
  });
}

function readFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  return index === -1 ? undefined : argv[index + 1];
}

/**
 * The run ids whose directory may hold `tickets.json`: the id itself, then the
 * spec run of a wave run id (`emet<spec>w<n>` or `spec<spec>w<n>` maps to `spec<spec>`).
 */
export function specRunIdsFor(runId: string): string[] {
  const match = /^(?:emet|spec)(.+?)w\d+$/.exec(runId);
  return match?.[1] === undefined ? [runId] : [runId, `spec${match[1]}`];
}

interface AgentTranscript {
  readonly file: string;
  readonly description: string;
  readonly agentType: string;
}

/** The sibling subagents of a worker's transcript, described by their `meta.json`. */
function sessionAgents(directory: string): AgentTranscript[] {
  if (path.basename(directory) !== "subagents" || !existsSync(directory)) return [];
  return readdirSync(directory).flatMap((name) => {
    if (!name.endsWith(".meta.json")) return [];
    const file = path.join(directory, name.replace(/\.meta\.json$/, ".jsonl"));
    if (!existsSync(file)) return [];
    try {
      const meta: unknown = JSON.parse(readFileSync(path.join(directory, name), "utf8"));
      if (!isObject(meta) || typeof meta.agentType !== "string") return [];
      const description = typeof meta.description === "string" ? meta.description : "";
      return [{ file, description, agentType: meta.agentType }];
    } catch {
      return [];
    }
  });
}

function timelineOf(
  text: string,
  hasCauses: boolean,
  intervals: (text: string) => Interval[],
): Timeline | null {
  const stamps = text.split("\n").flatMap((line) => {
    const record = parseRecord(line);
    return record !== null && (!hasCauses || isTurn(record)) ? [record.at] : [];
  });
  if (stamps.length === 0) return null;
  return {
    start: stamps.reduce((a, b) => Math.min(a, b)),
    end: stamps.reduce((a, b) => Math.max(a, b)),
    intervals: hasCauses ? intervals(text) : [],
  };
}

/** Coordinator work between the first and the last review is fixing what the review found. */
function markFixWindow(
  intervals: readonly Interval[],
  reviews: readonly Timeline[],
): readonly Interval[] {
  if (reviews.length < 2) return intervals;
  const ends = reviews.map((review) => review.end);
  const from = Math.min(...ends);
  const to = Math.max(...ends);
  return intervals.flatMap((one) => {
    if (one.cause !== "implementing") return [one];
    const parts: Interval[] = [
      { start: one.start, end: Math.min(one.end, from), cause: "implementing" },
      { start: Math.max(one.start, from), end: Math.min(one.end, to), cause: "fixRounds" },
      { start: Math.max(one.start, to), end: one.end, cause: "implementing" },
    ];
    return parts.filter((part) => part.end > part.start);
  });
}

/**
 * The recorded transcript path, or the same session file under another project
 * directory: Claude Code moves a session's transcripts when its worktree goes.
 */
function locateTranscript(recorded: string | undefined): string | null {
  if (!recorded) return null;
  if (existsSync(recorded)) return recorded;
  const subagents = path.dirname(recorded);
  const session = path.dirname(subagents);
  const projects = path.dirname(path.dirname(session));
  if (path.basename(subagents) !== "subagents" || !existsSync(projects)) return null;
  const tail = path.join(path.basename(session), "subagents", path.basename(recorded));
  return (
    readdirSync(projects)
      .map((project) => path.join(projects, project, tail))
      .find((candidate) => existsSync(candidate)) ?? null
  );
}

/** The wave in a run id named `emet<spec>w<wave><HHMMSS>`, when it has that shape. */
function waveOfRun(runId: string): number | null {
  const digits = /w(\d+?)\d{6}$/.exec(runId)?.[1];
  return digits === undefined ? null : Number(digits);
}

/** The part of a coordinator session that belongs to one run. */
interface Window {
  readonly from: number;
  readonly to: number;
}

const WHOLE_SESSION: Window = { from: -Infinity, to: Infinity };

function clip(timeline: Timeline, { from, to }: Window): Timeline | null {
  const start = Math.max(timeline.start, from);
  const end = Math.min(timeline.end, to);
  if (end <= start) return null;
  const intervals = timeline.intervals.flatMap((one) => {
    const part = { ...one, start: Math.max(one.start, start), end: Math.min(one.end, end) };
    return part.end > part.start ? [part] : [];
  });
  return { start, end, intervals };
}

/** When each tool call that names `runId` was made. */
function mentionsOf(text: string, runId: string): number[] {
  return text.split("\n").flatMap((line) => {
    const record = line.includes(runId) ? parseRecord(line) : null;
    const named =
      record !== null &&
      blocksOf(record, "tool_use").some((block) => JSON.stringify(block.input).includes(runId));
    return named ? [record.at] : [];
  });
}

interface RunSpan {
  readonly runId: string;
  readonly start: number;
  readonly end: number;
}

/** When the workers of each run that reported from this session directory ran. */
function runsOfSession(
  directory: string,
  runsDirectories: readonly string[],
  commonDirectory: string,
): RunSpan[] {
  const runIds = new Set(
    runsDirectories.flatMap((runs) => (existsSync(runs) ? readdirSync(runs) : [])),
  );
  const spans = [...runIds].flatMap((runId) => {
    const stamps = runsDirectories.flatMap((runs) => {
      const events = path.join(runs, runId, "events");
      if (!existsSync(events)) return [];
      return readdirSync(events).flatMap((name) => {
        if (!name.endsWith(".json")) return [];
        const ticket = name.slice(0, -".json".length);
        const event = readCompletionEvent(commonDirectory, runId, ticket);
        const file = locateTranscript(event?.agentTranscriptPath);
        if (file === null || path.dirname(file) !== directory) return [];
        const span = timelineOf(readFileSync(file, "utf8"), true, () => []);
        return span === null ? [] : [span.start, span.end];
      });
    });
    return stamps.length === 0
      ? []
      : [{ runId, start: Math.min(...stamps), end: Math.max(...stamps) }];
  });
  return spans.toSorted((a, b) => a.start - b.start);
}

/**
 * A session that ran several runs is cut where the next run begins: its first
 * tool call naming that run after the previous workers ended, else when its
 * first worker started.
 */
function windowOfRun(runId: string, runs: readonly RunSpan[], coordinator: string): Window {
  const index = runs.findIndex((one) => one.runId === runId);
  if (index === -1) return WHOLE_SESSION;
  const boundary = (at: number): number => {
    const next = runs[at];
    const previous = runs[at - 1];
    if (next === undefined) return Infinity;
    if (previous === undefined) return -Infinity;
    const named = mentionsOf(coordinator, next.runId).find(
      (stamp) => stamp >= previous.end && stamp <= next.start,
    );
    return named ?? next.start;
  };
  return { from: boundary(index), to: boundary(index + 1) };
}

/** The lines of a transcript stamped inside the window of one run. */
function linesWithin(text: string, window: Window): string {
  if (window === WHOLE_SESSION) return text;
  return text
    .split("\n")
    .filter((line) => {
      const at = parseRecord(line)?.at;
      return at !== undefined && at >= window.from && at < window.to;
    })
    .join("\n");
}

function startsWithin(file: string, { from, to }: Window): boolean {
  const span = timelineOf(readFileSync(file, "utf8"), false, () => []);
  return span !== null && span.start >= from && span.start < to;
}

interface SessionTimelines {
  readonly coordinator: Timeline | null;
  readonly reviews: readonly Timeline[];
  readonly window: Window;
  readonly coordinatorText: string;
  readonly reviewerTexts: readonly string[];
  readonly isTranscriptMissing: boolean;
}

interface SessionInput {
  readonly subagents: string;
  readonly runId: string;
  readonly runs: readonly RunSpan[];
  readonly hasCauses: boolean;
}

/** The coordinator and reviewer transcripts of one run in the session that dispatched it. */
function readSession({ subagents, runId, runs, hasCauses }: SessionInput): SessionTimelines {
  const read = (text: string, active: Cause): Timeline | null =>
    timelineOf(text, hasCauses, (source) => transcriptIntervals(source, active, false));
  const file = `${path.dirname(subagents)}.jsonl`;
  const text =
    path.basename(subagents) === "subagents" && existsSync(file)
      ? readFileSync(file, "utf8")
      : null;
  const window = windowOfRun(runId, runs, text ?? "");
  const reviewers = sessionAgents(subagents)
    .filter((agent) => agent.agentType.endsWith("emet-reviewer"))
    .flatMap((agent) => {
      const source = readFileSync(agent.file, "utf8");
      const review = read(source, "review");
      const isInWindow = review !== null && review.start >= window.from && review.start < window.to;
      return isInWindow ? [{ source, review }] : [];
    });
  const reviews = reviewers.map((reviewer) => reviewer.review);
  const whole = text === null ? null : read(text, "implementing");
  const clipped = whole && clip(whole, window);
  const coordinator = clipped && {
    ...clipped,
    intervals: markFixWindow(clipped.intervals, reviews),
  };
  return {
    coordinator,
    reviews,
    window,
    coordinatorText: text === null ? "" : linesWithin(text, window),
    reviewerTexts: reviewers.map((reviewer) => reviewer.source),
    isTranscriptMissing: text === null,
  };
}

interface Scope {
  readonly kind: "run" | "spec";
  readonly id: string;
  readonly planRunIds: readonly string[];
}

function scopeOf(argv: string[]): Scope | null {
  const spec = readFlag(argv, "--spec");
  const runId =
    spec === undefined
      ? (readFlag(argv, "--run") ?? argv.find((argument) => !argument.startsWith("--")))
      : `spec${spec}`;
  if (!runId || spec === "" || /[\\/]|^\.\.?$/.test(runId)) return null;
  const specId = spec ?? /^spec(.+?)(?<!w\d+)$/.exec(runId)?.[1];
  return specId === undefined
    ? { kind: "run", id: runId, planRunIds: specRunIdsFor(runId) }
    : { kind: "spec", id: specId, planRunIds: [`spec${specId}`] };
}

/** The wave runs of a spec: every run directory named `emet<spec>w<n>` or `spec<spec>w<n>`. */
function waveRunIds(specId: string, runsDirectories: readonly string[]): string[] {
  const names = runsDirectories.flatMap((directory) =>
    existsSync(directory) ? readdirSync(directory) : [],
  );
  const matches = names.filter((name) => {
    const rest = /^(?:emet|forge|spec)(.*)$/.exec(name)?.[1];
    return rest?.startsWith(specId) === true && /^w\d+$/.test(rest.slice(specId.length));
  });
  return [...new Set(matches)].toSorted();
}

/** The plan entries a run dispatched; every entry when the run records none. */
function entriesOfRun(
  runId: string,
  plan: readonly PlanEntry[],
  runsDirectories: readonly string[],
): readonly PlanEntry[] {
  const dispatched = plan.filter((entry) =>
    runsDirectories.some((directory) =>
      ["events", "results", "dispatch"].some((kind) =>
        existsSync(path.join(directory, runId, kind, `${entry.id}.json`)),
      ),
    ),
  );
  return dispatched.length > 0 ? dispatched : plan;
}

interface Collected {
  readonly tickets: readonly TicketMetrics[];
  readonly timelines: ReadonlyMap<number, Timeline>;
  readonly usages: readonly RoleUsage[];
  readonly missing: readonly string[];
  readonly unavailable: readonly string[];
}

interface CollectInput {
  readonly scope: Scope;
  readonly plan: readonly PlanEntry[];
  readonly runsDirectories: readonly string[];
  readonly commonDirectory: string;
  readonly format: TranscriptFormat;
}

function collect(input: CollectInput): Collected {
  const { scope, plan, runsDirectories, commonDirectory, format } = input;
  const hasCauses = format === "claude-jsonl";
  const runIds = scope.kind === "spec" ? waveRunIds(scope.id, runsDirectories) : [scope.id];
  const transcripts = new Map<string, Map<string, number>>();
  const waveTimelines = new Map<number, Timeline[]>();
  const unavailable: string[] = [];
  const usages: RoleUsage[] = [];
  const addUsage = (role: RoleUsage["role"], wave: number, text: string): void => {
    const metrics = parseTranscriptMetrics(text, format);
    if (metrics.turns > 0) usages.push({ role, wave, metrics });
  };
  const addTimelines = (wave: number, timelines: readonly Timeline[]): void => {
    waveTimelines.set(wave, [...(waveTimelines.get(wave) ?? []), ...timelines]);
  };

  for (const runId of runIds) {
    const entries = scope.kind === "spec" ? plan : entriesOfRun(runId, plan, runsDirectories);
    const sessions = new Map<string, number>();
    for (const entry of entries) {
      const event = readCompletionEvent(commonDirectory, runId, entry.id);
      const file = locateTranscript(event?.agentTranscriptPath);
      if (file === null) continue;
      const directory = path.dirname(file);
      const wave = waveOfRun(runId) ?? entry.wave;
      sessions.set(directory, wave);
      const window = windowOfRun(
        runId,
        runsOfSession(directory, runsDirectories, commonDirectory),
        "",
      );
      const retries = sessionAgents(directory).filter(
        (agent) =>
          agent.agentType.endsWith("emet-worker") &&
          agent.description.split(/\s/)[0] === entry.id &&
          startsWithin(agent.file, window),
      );
      const files = transcripts.get(entry.id) ?? new Map<string, number>();
      for (const found of [file, ...retries.map((agent) => agent.file)]) files.set(found, wave);
      transcripts.set(entry.id, files);
    }
    for (const [directory, wave] of sessions) {
      const runs = runsOfSession(directory, runsDirectories, commonDirectory);
      const session = readSession({ subagents: directory, runId, runs, hasCauses });
      const { coordinator, reviews, isTranscriptMissing } = session;
      addUsage("coordinator", wave, session.coordinatorText);
      for (const text of session.reviewerTexts) addUsage("reviewer", wave, text);
      if (isTranscriptMissing) unavailable.push(`coordinator transcript of ${runId}`);
      addTimelines(wave, [...(coordinator === null ? [] : [coordinator]), ...reviews]);
    }
  }

  const tickets: TicketMetrics[] = [];
  const missing: string[] = [];
  const planned =
    scope.kind === "spec" ? plan : entriesOfRun(present(runIds[0]), plan, runsDirectories);
  for (const entry of planned) {
    const attempts = [...(transcripts.get(entry.id) ?? [])]
      .flatMap(([file, wave]) => {
        const text = readFileSync(file, "utf8");
        const span = timelineOf(text, hasCauses, () => []);
        return span === null ? [] : [{ text, span, wave }];
      })
      .toSorted((a, b) => a.span.start - b.span.start);
    const own = attempts.map(({ text, span, wave }, index) => {
      const active = index === 0 ? "implementing" : "fixRounds";
      return {
        timeline: {
          ...span,
          intervals: hasCauses ? transcriptIntervals(text, active, true) : [],
        },
        metrics: parseTranscriptMetrics(text, format),
        wave,
      };
    });
    if (own.length === 0) {
      missing.push(entry.id);
      continue;
    }
    const parsed = own.map((one) => one.metrics);
    const timelines = own.map((one) => one.timeline);
    for (const one of own) addTimelines(one.wave, [one.timeline]);
    tickets.push({
      ...sumGroup(parsed),
      ...timing(timelines),
      peakContext: Math.max(...parsed.map((one) => one.peakContext)),
      models: [...new Set(parsed.flatMap((one) => one.models))].toSorted(),
      ticket: entry.id,
      wave: present(own[0]).wave,
      estimatedPeakTokens: entry.estimatedPeakTokens,
    });
  }
  const timelines = new Map(
    [...waveTimelines].map(([wave, list]) => [wave, mergeTimelines(list)] as const),
  );
  return { tickets, timelines, usages, missing, unavailable };
}

export async function run(argv: string[], host: AgentHost = claudeHost): Promise<void> {
  const scope = scopeOf(argv);
  if (scope === null) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const root = readFlag(argv, "--root") ?? (await resolveRepoRoot()) ?? process.cwd();
  const commonDirectoryOutput =
    await Bun.$`git -C ${root} rev-parse --path-format=absolute --git-common-dir`.nothrow().quiet();
  const commonDirectory =
    commonDirectoryOutput.exitCode === 0 ? commonDirectoryOutput.stdout.toString().trim() : root;
  const runsDirectories = [
    ...new Set([
      path.dirname(runDirectory(commonDirectory, scope.id)),
      ...(await resolveRunsDirectories(root)),
    ]),
  ];
  const candidates = scope.planRunIds.flatMap((runId) =>
    runsDirectories.map((directory) => path.join(directory, runId, "tickets.json")),
  );
  const ticketsPath = candidates.find((candidate) => existsSync(candidate));
  if (ticketsPath === undefined) {
    console.error(`emet metrics: no tickets.json at ${candidates.join(", ")}`);
    process.exitCode = 1;
    return;
  }

  const { tickets, timelines, usages, missing, unavailable } = collect({
    scope,
    plan: readPlanEntries(ticketsPath),
    runsDirectories,
    commonDirectory,
    format: host.transcriptFormat,
  });
  if (tickets.length === 0) {
    console.error(
      `emet metrics: no transcripts found for ${scope.id} (${missing.join(", ")}); nothing to report`,
    );
    process.exitCode = 1;
    return;
  }
  const metrics = aggregateRun(scope.id, tickets, timelines, usages);
  console.log(
    argv.includes("--json")
      ? JSON.stringify({
          spec: { id: scope.id, ...metrics.run },
          wave: Object.fromEntries(metrics.waves),
          role: metrics.roles,
          worker: metrics.tickets,
          missing,
          unavailable,
        })
      : formatMetricsSummary(metrics, scope.kind),
  );
  if (missing.length > 0)
    console.error(`emet metrics: no transcript found for ${missing.join(", ")}`);
  if (unavailable.length > 0) console.error(`emet metrics: no ${unavailable.join(", ")}`);
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
