import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_FORGE_CONFIG,
  loadForgeConfigWithDefaults,
  resolveRepoRoot,
  type CoupledSurfacePair,
  type ForgeConfig,
} from "./config";
import { analyzeTicketGraph } from "./dependencies";
import { reportCaught } from "./errors";
import { errorMessage, isObject } from "./narrow";
import { present } from "./present";
import { findSurfaceOverlaps, globsOverlap } from "./surfaces";
import { resolveTrackerRoot } from "./tracker-files";

const USAGE = `usage: emet validate --file <plan.json | ->
       emet validate --file <spec.md | -> --tickets <tickets.json | ->
       emet validate --spec <id> --tickets <tickets.json | ->

plan.json: { "spec": "<markdown with S# items>", "sizing"?: { "inlineMaxLines": n },
             "tickets": [{ "id", "covers": ["S1"], "surfaces": ["glob"], "wave"?: n,
                           "blockedBy"?: ["id"], "newSurfaceLines"?: n, "estimatedPeakTokens"?: n, "folded"?: bool }] }
tickets.json: the "tickets" array, or { "tickets": [...] }`;

export interface PlanTicket {
  readonly id: string;
  readonly covers: readonly string[];
  readonly surfaces: readonly string[];
  readonly wave: number;
  readonly blockedBy: readonly string[];
  readonly newSurfaceLines?: number;
  readonly estimatedPeakTokens?: number;
  readonly bodyLines?: number;
  readonly folded: boolean;
}

interface ValidationFinding {
  readonly severity: "error" | "warn";
  readonly code:
    | "no-tickets"
    | "uncovered-spec-item"
    | "ticket-covers-nothing"
    | "unknown-spec-item"
    | "missing-scenario"
    | "surface-overlap"
    | "dependency-cycle"
    | "unknown-blocker"
    | "undersized-ticket"
    | "coupled-surface-split"
    | "spec-too-long"
    | "spec-item-too-long"
    | "ticket-body-too-long";
  readonly message: string;
}

export interface ValidationResult {
  readonly ok: boolean;
  readonly findings: ValidationFinding[];
}

const SPEC_ITEM_START = /^\s*[-*]\s+\*\*(S\d+)\*\*/;
export const MAX_SPEC_WORDS = 650;
export const MAX_SPEC_ITEM_LINES = 3;

/** Counts the words of the spec's `## Specs` section, or of the whole spec when it has none. */
function countSpecWords(specMarkdown: string): number {
  const section = /^##\s+Specs\s*$([\s\S]*?)(?=^##\s|(?![\s\S]))/m.exec(specMarkdown);
  const text = section?.[1] ?? specMarkdown;
  return text.split(/\s+/).filter((word) => word.length > 0).length;
}

function countItemLines(text: string): number {
  return text.split("\n").filter((line) => line.trim().length > 0).length;
}

const SCENARIO_MARKER = /\bscenario\b|\bwhen\b[\s\S]*\bthen\b/i;

/** Maps each S# to the text of its item, up to the next S# item or heading. */
export function parseSpecItems(specMarkdown: string): Map<string, string> {
  const items = new Map<string, string>();
  let currentId: string | null = null;
  for (const line of specMarkdown.split("\n")) {
    const start = SPEC_ITEM_START.exec(line);
    if (start) {
      currentId = present(start[1]);
      items.set(currentId, line);
    } else if (/^#{1,6}\s/.test(line)) {
      currentId = null;
    } else if (currentId !== null) {
      items.set(currentId, `${items.get(currentId)}\n${line}`);
    }
  }
  return items;
}

function touches(ticket: PlanTicket, glob: string): boolean {
  return ticket.surfaces.some((surface) => globsOverlap(surface, glob));
}

function findCoupledSurfaceSplits(
  tickets: readonly PlanTicket[],
  pairs: readonly CoupledSurfacePair[],
): string[] {
  const messages: string[] = [];
  for (const pair of pairs) {
    for (const source of tickets) {
      if (!touches(source, pair.source)) continue;
      for (const dependent of tickets) {
        if (dependent.wave <= source.wave || !touches(dependent, pair.dependents)) continue;
        messages.push(
          `${source.id} (wave ${source.wave}) touches ${pair.source} but ${dependent.id} (wave ${dependent.wave}) touches ${pair.dependents}; ship them in the same wave`,
        );
      }
    }
  }
  return messages;
}

export function validatePlan(
  input: {
    readonly specMarkdown: string;
    readonly tickets: readonly PlanTicket[];
    readonly inlineMaxLines?: number;
  },
  options: { readonly coupledSurfaces?: readonly CoupledSurfacePair[] } = {},
): ValidationResult {
  const findings: ValidationFinding[] = [];
  const add = (
    severity: ValidationFinding["severity"],
    code: ValidationFinding["code"],
    message: string,
  ) => findings.push({ severity, code, message });
  const inlineMaxLines = input.inlineMaxLines ?? DEFAULT_FORGE_CONFIG.sizing.inlineMaxLines;
  const specItems = parseSpecItems(input.specMarkdown);

  if (input.tickets.length === 0)
    add("error", "no-tickets", "plan has no tickets; write one folded ticket");

  const covered = new Set(input.tickets.flatMap((ticket) => ticket.covers));
  const specWords = countSpecWords(input.specMarkdown);
  if (specWords > MAX_SPEC_WORDS)
    add("warn", "spec-too-long", `spec has ${specWords} words (> ${MAX_SPEC_WORDS}); tighten it`);
  for (const [id, text] of specItems) {
    const itemLines = countItemLines(text);
    if (itemLines > MAX_SPEC_ITEM_LINES)
      add(
        "warn",
        "spec-item-too-long",
        `${id} spans ${itemLines} lines (> ${MAX_SPEC_ITEM_LINES}); shorten it`,
      );
    if (!covered.has(id)) add("error", "uncovered-spec-item", `${id} is not covered by any ticket`);
    if (!SCENARIO_MARKER.test(text))
      add("error", "missing-scenario", `${id} has no acceptance scenario`);
  }
  for (const ticket of input.tickets) {
    if (ticket.covers.length === 0)
      add("error", "ticket-covers-nothing", `${ticket.id} covers no S#`);
    for (const id of ticket.covers) {
      if (!specItems.has(id))
        add("error", "unknown-spec-item", `${ticket.id} covers ${id}, which is not in the spec`);
    }
    if (ticket.bodyLines !== undefined && ticket.bodyLines > inlineMaxLines) {
      add(
        "warn",
        "ticket-body-too-long",
        `${ticket.id} body has ${ticket.bodyLines} lines (> sizing.inlineMaxLines ${inlineMaxLines}); shorten it`,
      );
    }
    if (
      !ticket.folded &&
      ticket.newSurfaceLines !== undefined &&
      ticket.newSurfaceLines <= inlineMaxLines
    ) {
      add(
        "warn",
        "undersized-ticket",
        `${ticket.id} adds ~${ticket.newSurfaceLines} lines (<= ${inlineMaxLines}) and is not folded into a sibling`,
      );
    }
  }

  const waves = new Map<number, PlanTicket[]>();
  for (const ticket of input.tickets)
    waves.set(ticket.wave, [...(waves.get(ticket.wave) ?? []), ticket]);
  for (const [wave, members] of waves) {
    for (const o of findSurfaceOverlaps(
      members.map((t) => ({ ticket: t.id, surfaces: t.surfaces })),
    )) {
      add(
        "error",
        "surface-overlap",
        `wave ${wave}: ${o.ticketA} (${o.globA}) overlaps ${o.ticketB} (${o.globB})`,
      );
    }
  }

  for (const message of findCoupledSurfaceSplits(input.tickets, options.coupledSurfaces ?? [])) {
    add("error", "coupled-surface-split", message);
  }

  const ids = new Set(input.tickets.map((ticket) => ticket.id));
  for (const ticket of input.tickets) {
    for (const blocker of ticket.blockedBy) {
      if (!ids.has(blocker))
        add("error", "unknown-blocker", `${ticket.id} is blocked by unknown ticket ${blocker}`);
    }
  }
  const graph = analyzeTicketGraph(
    input.tickets.map((ticket) => ({
      id: ticket.id,
      status: "todo" as const,
      priority: 0,
      createdAt: "",
      blockedBy: ticket.blockedBy,
    })),
  );
  if (graph.cycle !== null)
    add("error", "dependency-cycle", `dependency cycle: ${graph.cycle.join(" -> ")}`);

  return { ok: findings.every((finding) => finding.severity !== "error"), findings };
}

function stringsField(value: unknown, label: string, id: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    throw new Error(`emet validate: ${id}.${label} must be string[]`);
  }
  return value;
}

function parseTicket(entry: unknown, index: number): PlanTicket {
  const candidate: Record<string, unknown> = isObject(entry) ? entry : {};
  if (typeof candidate.id !== "string")
    throw new Error(`emet validate: ticket ${index} needs an "id"`);
  const id = candidate.id;
  const newSurfaceLines =
    typeof candidate.newSurfaceLines === "number" ? candidate.newSurfaceLines : undefined;
  const estimatedPeakTokens =
    typeof candidate.estimatedPeakTokens === "number" ? candidate.estimatedPeakTokens : undefined;
  const bodyLines =
    typeof candidate.bodyLines === "number"
      ? candidate.bodyLines
      : typeof candidate.body === "string"
        ? candidate.body.split("\n").length
        : undefined;
  return {
    id,
    covers: stringsField(candidate.covers, "covers", id),
    surfaces: stringsField(candidate.surfaces, "surfaces", id),
    wave: typeof candidate.wave === "number" ? candidate.wave : 1,
    blockedBy: stringsField(candidate.blockedBy, "blockedBy", id),
    ...(newSurfaceLines === undefined ? {} : { newSurfaceLines }),
    ...(estimatedPeakTokens === undefined ? {} : { estimatedPeakTokens }),
    ...(bodyLines === undefined ? {} : { bodyLines }),
    folded: candidate.folded === true,
  };
}

/** Reads a tickets array, bare or wrapped as `{"tickets": [...]}`; throws on a malformed entry. */
export function parseTickets(input: unknown): PlanTicket[] {
  const raw = isObject(input) && Array.isArray(input.tickets) ? input.tickets : input;
  if (!Array.isArray(raw)) throw new Error('emet validate: "tickets" must be an array');
  return raw.map((entry, index) => parseTicket(entry, index));
}

function flagValue(argv: readonly string[], flag: string): string | undefined {
  const index = argv.indexOf(flag);
  return index === -1 ? undefined : argv[index + 1];
}

function readSource(source: string): Promise<string> {
  return source === "-" ? Bun.stdin.text() : Promise.resolve(readFileSync(source, "utf8"));
}

async function fetchSpecBody(specId: string, ghCommand: string): Promise<string> {
  const child = Bun.spawn([ghCommand, "issue", "view", specId, "--json", "body", "-q", ".body"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const [body, code] = await Promise.all([new Response(child.stdout).text(), child.exited]);
  if (code !== 0) throw new Error(`emet validate: could not read spec issue ${specId}`);
  return body;
}

function parsePlanJson(source: string): unknown {
  try {
    return JSON.parse(source);
  } catch (error) {
    throw new Error(
      `emet validate: plan is not JSON (${errorMessage(error)}); a markdown spec needs --tickets`,
      { cause: error },
    );
  }
}

async function loadRepoConfig(): Promise<ForgeConfig> {
  const repoRoot = await resolveRepoRoot();
  if (repoRoot === null) return DEFAULT_FORGE_CONFIG;
  return (await loadForgeConfigWithDefaults(repoRoot)).config;
}

async function readLocalSpecBody(specId: string): Promise<string> {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(specId))
    throw new Error(`emet validate: invalid spec slug "${specId}"`);
  const root = await resolveTrackerRoot();
  const specPath = path.join(root, ".scratch", specId, "spec.md");
  try {
    return readFileSync(specPath, "utf8");
  } catch {
    throw new Error(`emet validate: could not read local spec ${specPath}`);
  }
}

/** Test seam: `ghCommand` overrides the `gh` executable used to read a spec issue. */
interface ValidateDeps {
  readonly ghCommand?: string;
}

export async function run(argv: string[], deps: ValidateDeps = {}): Promise<void> {
  try {
    const file = flagValue(argv, "--file");
    const specId = flagValue(argv, "--spec");
    const ticketsSource = flagValue(argv, "--tickets");
    let specMarkdown: string;
    let rawTickets: unknown;
    let inlineMaxLines: number | undefined;
    const config = await loadRepoConfig();
    if (file !== undefined && ticketsSource !== undefined) {
      specMarkdown = await readSource(file);
      rawTickets = JSON.parse(await readSource(ticketsSource));
      inlineMaxLines = config.sizing.inlineMaxLines;
    } else if (file !== undefined) {
      const plan = parsePlanJson(await readSource(file));
      const spec = isObject(plan) ? plan.spec : undefined;
      if (!isObject(plan) || typeof spec !== "string")
        throw new Error('emet validate: plan needs a "spec" string');
      specMarkdown = spec;
      rawTickets = plan.tickets;
      const sizing = plan.sizing;
      const planInlineMaxLines = isObject(sizing) ? sizing.inlineMaxLines : undefined;
      if (typeof planInlineMaxLines === "number") inlineMaxLines = planInlineMaxLines;
    } else if (specId !== undefined && ticketsSource !== undefined) {
      specMarkdown =
        config.tracker.kind === "local"
          ? await readLocalSpecBody(specId)
          : await fetchSpecBody(specId, deps.ghCommand ?? "gh");
      rawTickets = JSON.parse(await readSource(ticketsSource));
    } else {
      console.error(USAGE);
      process.exitCode = 2;
      return;
    }
    const result = validatePlan(
      {
        specMarkdown,
        tickets: parseTickets(rawTickets),
        ...(inlineMaxLines === undefined ? {} : { inlineMaxLines }),
      },
      { coupledSurfaces: config.validate?.coupledSurfaces ?? [] },
    );
    for (const finding of result.findings) console.error(`${finding.severity}: ${finding.message}`);
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    process.exitCode = reportCaught(error, 2);
  }
}

if (import.meta.main) {
  await run(process.argv.slice(2));
}
