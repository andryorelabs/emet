import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { claudeHost } from "./agenthost-claude";
import {
  aggregateRun,
  costUsd,
  formatMetricsSummary,
  parseTranscriptMetrics,
  run,
  specRunIdsFor,
  type TicketMetrics,
} from "./metrics";
import { present } from "./present";

function turn(timestamp: string, model: string, usage: Record<string, number>): string {
  return JSON.stringify({ type: "assistant", timestamp, message: { model, usage } });
}

describe("parseTranscriptMetrics", () => {
  const text = [
    turn("2026-01-01T00:00:00Z", "claude-sonnet-5", {
      input_tokens: 100,
      output_tokens: 50,
      cache_read_input_tokens: 1000,
      cache_creation_input_tokens: 200,
    }),
    "not json",
    JSON.stringify({ type: "user", timestamp: "2026-01-01T00:01:00Z", message: { content: [] } }),
    turn("2026-01-01T00:02:00Z", "claude-sonnet-5", {
      input_tokens: 10,
      output_tokens: 5,
      cache_read_input_tokens: 2000,
    }),
  ].join("\n");

  test("sums tokens, finds peak context and wall time", () => {
    const metrics = parseTranscriptMetrics(text);
    expect(metrics.turns).toBe(2);
    expect(metrics.inputTokens).toBe(110);
    expect(metrics.outputTokens).toBe(55);
    expect(metrics.cacheReadTokens).toBe(3000);
    expect(metrics.cacheCreationTokens).toBe(200);
    expect(metrics.peakContext).toBe(2010);
    expect(metrics.wallMs).toBe(120_000);
    expect(metrics.models).toEqual(["claude-sonnet-5"]);
  });

  test("prices per model family with cache multipliers", () => {
    const tokens = {
      inputTokens: 1e6,
      outputTokens: 1e6,
      cacheReadTokens: 1e6,
      cacheCreationTokens: 1e6,
    };
    expect(costUsd("claude-opus-4", tokens)).toBeCloseTo(5 + 25 + 0.5 + 6.25);
    expect(costUsd("claude-haiku-4", tokens)).toBeCloseTo(1 + 5 + 0.1 + 1.25);
    expect(costUsd("mystery", tokens)).toBeCloseTo(3 + 15 + 0.3 + 3.75);
    expect(parseTranscriptMetrics(text).costUsd).toBeGreaterThan(0);
  });

  test("counts an API message once however many lines repeat it", () => {
    const usage = { input_tokens: 1_000_000, output_tokens: 0 };
    const line = (id?: string): string =>
      JSON.stringify({ message: { id, model: "claude-opus-5-5", usage } });
    const repeated = parseTranscriptMetrics([line("m1"), line("m1"), line("m1")].join("\n"));
    expect(repeated).toMatchObject({ turns: 1, inputTokens: 1_000_000 });
    expect(repeated.costUsd).toBeCloseTo(4);
    expect(parseTranscriptMetrics([line(), line()].join("\n")).turns).toBe(2);
  });

  test("an empty transcript yields zeros", () => {
    const metrics = parseTranscriptMetrics("");
    expect(metrics.turns).toBe(0);
    expect(metrics.wallMs).toBe(0);
  });
});

function ticket(
  id: string,
  wave: number,
  wallMs: number,
  peak: number,
  estimate: number | null,
): TicketMetrics {
  return {
    ticket: id,
    wave,
    estimatedPeakTokens: estimate,
    inputTokens: 10,
    outputTokens: 5,
    cacheReadTokens: 100,
    cacheCreationTokens: 0,
    turns: 3,
    peakContext: peak,
    costUsd: 1.5,
    wallMs,
    models: [],
  };
}

describe("aggregateRun", () => {
  const tickets = [
    ticket("A", 1, 60_000, 30_000, 40_000),
    ticket("B", 1, 90_000, 50_000, 40_000),
    ticket("C", 2, 30_000, 20_000, null),
  ];

  test("sums tokens and cost; wave wall is the slowest ticket, run wall the sum of waves", () => {
    const metrics = aggregateRun("r1", tickets);
    expect(metrics.run.costUsd).toBeCloseTo(4.5);
    expect(metrics.run.cacheReadTokens).toBe(300);
    expect(present(metrics.waves.get(1)).wallMs).toBe(90_000);
    expect(present(metrics.waves.get(1)).costUsd).toBeCloseTo(3);
    expect(metrics.run.wallMs).toBe(120_000);
  });

  test("summary flags over-budget tickets and missing estimates", () => {
    const summary = formatMetricsSummary(aggregateRun("r1", tickets));
    expect(summary).toContain("## Metrics — run r1");
    expect(summary).toContain("Wave 2:");
    expect(summary).toMatch(/\| B \| 1 .*\(OVER\)/);
    expect(summary).toMatch(/\| A \| 1 .*\(within\)/);
    expect(summary).toMatch(/\| C \| 2 .*\(no estimate\)/);
  });
});

describe("claude 5 pricing", () => {
  const million = {
    inputTokens: 1e6,
    outputTokens: 1e6,
    cacheReadTokens: 1e6,
    cacheCreationTokens: 1e6,
  };

  test("prices Opus 5.6", () => {
    expect(costUsd("claude-opus-5-6", million)).toBeCloseTo(4 + 20 + 0.2 + 5);
  });

  test("uses the Claude 5 rates and falls back to the family rates", () => {
    expect(costUsd("claude-opus-5-5", million)).toBeCloseTo(4 + 20 + 0.2 + 5);
    expect(costUsd("claude-sonnet-5-5", million)).toBeCloseTo(2 + 10 + 0.2 + 2.5);
    expect(costUsd("claude-haiku-5-5", million)).toBeCloseTo(0.1 + 0.5 + 0.01 + 0.125);
    expect(costUsd("claude-opus-5", million)).toBeCloseTo(5 + 25 + 0.5 + 6.25);
  });
});

describe("specRunIdsFor", () => {
  test("maps a wave run id to its spec run", () => {
    expect(specRunIdsFor("emet1055w1162612")).toEqual(["emet1055w1162612", "spec1055"]);
    expect(specRunIdsFor("spec1055")).toEqual(["spec1055"]);
  });
});

describe("run", () => {
  test("reads events from the git common dir and the subagent transcript from the event", async () => {
    const root = mkdtempSync(path.join(os.tmpdir(), "forge-metrics-"));
    try {
      expect(Bun.spawnSync(["git", "init", "-q", root]).exitCode).toBe(0);
      const runDirectory = path.join(root, ".git", ".emet", "runs", "r1");
      mkdirSync(path.join(runDirectory, "events"), { recursive: true });
      writeFileSync(
        path.join(runDirectory, "tickets.json"),
        JSON.stringify([{ id: "CLA-1", wave: 1, estimatedPeakTokens: 1_000 }]),
      );
      const transcript = path.join(root, "agent-a1.jsonl");
      writeFileSync(
        transcript,
        [
          turn("2026-01-01T00:00:00Z", "claude-opus-5-5", {
            input_tokens: 1_000_000,
            output_tokens: 0,
          }),
          turn("2026-01-01T00:01:00Z", "claude-opus-5-5", {
            input_tokens: 0,
            output_tokens: 1_000_000,
          }),
        ].join("\n"),
      );
      writeFileSync(
        path.join(runDirectory, "events", "CLA-1.json"),
        JSON.stringify({
          runId: "r1",
          ticket: "CLA-1",
          event: "SubagentStop",
          outcome: "allowed",
          at: "2026-01-01T00:02:00Z",
          sessionId: "coordinator",
          branch: null,
          commits: 1,
          agentTranscriptPath: transcript,
        }),
      );
      const lines: string[] = [];
      const originalLog = console.log;
      console.log = (line: string) => void lines.push(line);
      try {
        await run(["--run", "r1", "--root", root, "--json"]);
      } finally {
        console.log = originalLog;
      }
      const parsed: unknown = JSON.parse(lines.join("\n"));
      expect(parsed).toMatchObject({ missing: [] });
      expect(parsed).toHaveProperty("spec.costUsd", expect.closeTo(24));
      expect(parsed).toHaveProperty("worker.0.ticket", "CLA-1");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("run edge cases", () => {
  let root: string;
  let lines: string[];
  let errors: string[];
  let restoreConsole: () => void;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "emet-metrics-edge-"));
    lines = [];
    errors = [];
    process.exitCode = 0;
    const logSpy = spyOn(console, "log").mockImplementation(
      (...args) => void lines.push(args.join(" ")),
    );
    const errorSpy = spyOn(console, "error").mockImplementation(
      (...args) => void errors.push(args.join(" ")),
    );
    restoreConsole = () => {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    };
  });

  afterEach(() => {
    restoreConsole();
    rmSync(root, { recursive: true, force: true });
    process.exitCode = 0;
  });

  function seedRun(tickets: unknown, event?: Record<string, unknown>): void {
    const runDirectory = path.join(root, ".emet", "runs", "r1");
    mkdirSync(path.join(runDirectory, "events"), { recursive: true });
    writeFileSync(path.join(runDirectory, "tickets.json"), JSON.stringify(tickets));
    if (event !== undefined) {
      writeFileSync(path.join(runDirectory, "events", "CLA-1.json"), JSON.stringify(event));
    }
  }

  test("prints usage and exits 2 without a run id", async () => {
    await run([]);
    expect(errors.join("\n")).toContain("usage");
    expect(process.exitCode).toBe(2);
  });

  test("rejects a run id containing a path separator", async () => {
    await run(["--run", "a/b"]);
    expect(process.exitCode).toBe(2);
  });

  test("exits 1 when the run has no tickets.json", async () => {
    await run(["--run", "r1", "--root", root]);
    expect(errors.join("\n")).toContain("no tickets.json");
    expect(process.exitCode).toBe(1);
  });

  test("prints no figures and exits 1 when no transcript exists", async () => {
    seedRun({ tickets: [{ id: "CLA-1", wave: 1 }, { id: 7 }, "x"] });
    await run(["r1", "--root", root]);
    expect(lines).toEqual([]);
    expect(errors.join("\n")).toContain("no transcripts found for r1 (CLA-1)");
    expect(process.exitCode).toBe(1);
  });

  test("treats an event whose transcript file is gone as missing", async () => {
    seedRun([{ id: "CLA-1" }], {
      runId: "r1",
      ticket: "CLA-1",
      event: "SubagentStop",
      outcome: "allowed",
      at: "2026-01-01T00:02:00Z",
      sessionId: "s",
      branch: null,
      commits: 0,
      agentTranscriptPath: path.join(root, "gone.jsonl"),
    });
    await run(["--run", "r1", "--root", root, "--json"]);
    expect(lines).toEqual([]);
    expect(errors.join("\n")).toContain("no transcripts found for r1 (CLA-1)");
  });

  test("exits 1 when a spec has no tickets.json", async () => {
    await run(["--spec", "77", "--root", root]);
    expect(errors.join("\n")).toContain("no tickets.json");
    expect(process.exitCode).toBe(1);
  });

  test("rejects a tickets file that is not an array", async () => {
    seedRun({ nope: true });
    let message = "";
    try {
      await run(["--run", "r1", "--root", root]);
    } catch (error) {
      message = error instanceof Error ? error.message : String(error);
    }
    expect(message).toContain("expected a tickets array");
  });
});

const MINUTE = 60_000;

function at(minute: number): string {
  return new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString();
}

function say(minute: number, stopReason = "tool_use"): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: at(minute),
    message: {
      model: "claude-sonnet-5",
      stop_reason: stopReason,
      usage: { input_tokens: 10, output_tokens: 1 },
    },
  });
}

function call(minute: number, id: string, name: string, input: Record<string, unknown>): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: at(minute),
    message: { content: [{ type: "tool_use", id, name, input }] },
  });
}

function result(minute: number, id: string): string {
  return JSON.stringify({
    type: "user",
    timestamp: at(minute),
    message: { content: [{ type: "tool_result", tool_use_id: id }] },
  });
}

function prompt(minute: number, content: string, kind?: string): string {
  return JSON.stringify({
    type: "user",
    timestamp: at(minute),
    ...(kind === undefined ? {} : { origin: { kind } }),
    message: { content },
  });
}

function writeLines(filePath: string, entries: readonly string[]): void {
  mkdirSync(path.dirname(filePath), { recursive: true });
  writeFileSync(filePath, entries.join("\n"));
}

function build(ticketId: string): Record<string, string> {
  return { agentType: "emet-worker", description: `${ticketId} x` };
}

function note(minute: number): string {
  return JSON.stringify({ type: "system", subtype: "away_summary", timestamp: at(minute) });
}

function spend(minute: number, inputTokens: number, id?: string): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: at(minute),
    message: { id, model: "claude-opus-5-6", usage: { input_tokens: inputTokens } },
  });
}

describe("wall time by cause", () => {
  let root: string;
  let lines: string[];
  let errors: string[];
  let restoreConsole: () => void;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "emet-metrics-cause-"));
    expect(Bun.spawnSync(["git", "init", "-q", root]).exitCode).toBe(0);
    lines = [];
    errors = [];
    process.exitCode = 0;
    const logSpy = spyOn(console, "log").mockImplementation(
      (...args) => void lines.push(args.join(" ")),
    );
    const errorSpy = spyOn(console, "error").mockImplementation(
      (...args) => void errors.push(args.join(" ")),
    );
    restoreConsole = () => {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    };
  });

  afterEach(() => {
    restoreConsole();
    rmSync(root, { recursive: true, force: true });
    process.exitCode = 0;
  });

  function seedAgent(
    session: string,
    name: string,
    meta: Record<string, string>,
    entries: readonly string[],
  ): string {
    const filePath = path.join(root, "projects", session, "subagents", `agent-${name}.jsonl`);
    writeLines(filePath, entries);
    writeFileSync(filePath.replace(/jsonl$/, "meta.json"), JSON.stringify(meta));
    return filePath;
  }

  function seedEvent(runId: string, ticketId: string, transcript: string): void {
    writeLines(path.join(root, ".git", ".emet", "runs", runId, "events", `${ticketId}.json`), [
      JSON.stringify({
        runId,
        ticket: ticketId,
        event: "SubagentStop",
        outcome: "allowed",
        at: at(0),
        sessionId: null,
        branch: null,
        commits: 1,
        agentTranscriptPath: transcript,
      }),
    ]);
  }

  function seedSpec(): void {
    writeLines(path.join(root, ".git", ".emet", "runs", "spec7", "tickets.json"), [
      JSON.stringify([
        { id: "CLA-1", wave: 1 },
        { id: "CLA-2", wave: 2 },
      ]),
    ]);
    const worker = seedAgent("s1", "w1", { agentType: "emet-worker", description: "CLA-1 build" }, [
      prompt(1, "task"),
      call(2, "t1", "Bash", { command: "bun test" }),
      result(5, "t1"),
      call(5, "t2", "Bash", { command: "emet claims --wait --run x" }),
      result(7, "t2"),
      call(7, "t3", "Bash", { command: "gh pr checks 3 --watch" }),
      result(10, "t3"),
      say(11, "end_turn"),
      prompt(31, "please fix F-001"),
      say(33, "end_turn"),
    ]);
    seedEvent("emet7w1100000", "CLA-1", worker);
    seedAgent("s1", "r1", { agentType: "emet-reviewer", description: "Review wave 1" }, [
      prompt(33, "review"),
      say(37, "end_turn"),
    ]);
    seedAgent("s1", "r2", { agentType: "emet-reviewer", description: "Recheck" }, [
      prompt(40, "recheck"),
      say(42, "end_turn"),
    ]);
    writeLines(path.join(root, "projects", "s1.jsonl"), [
      prompt(0, "/emet:run", "human"),
      say(1),
      say(37),
      call(37, "c1", "Bash", { command: "apply-fix" }),
      result(40, "c1"),
      call(42, "c2", "Bash", { command: "emet ci --pr 1 --wait", run_in_background: true }),
      result(42, "c2"),
      say(43, "end_turn"),
      prompt(
        50,
        "<task-notification>\n<tool-use-id>c2</tool-use-id>\n</task-notification>",
        "task-notification",
      ),
      call(50, "c3", "AskUserQuestion", {}),
      result(54, "c3"),
      say(55, "end_turn"),
      prompt(58, "go on", "human"),
    ]);
  }

  function json(): unknown {
    const parsed: unknown = JSON.parse(lines.join("\n"));
    return parsed;
  }

  test("splits a worker's wall time by cause", async () => {
    seedSpec();
    await run(["--run", "emet7w1100000", "--root", root, "--json"]);
    expect(json()).toHaveProperty("worker.0.wallMs", 32 * MINUTE);
    expect(json()).toHaveProperty("worker.0.byCause", {
      implementing: 5 * MINUTE,
      claimWait: 2 * MINUTE,
      ciWait: 3 * MINUTE,
      idle: 20 * MINUTE,
      fixRounds: 2 * MINUTE,
    });
  });

  test("splits wave and spec wall time over coordinator, workers and reviewers", async () => {
    seedSpec();
    await run(["--spec", "7", "--root", root, "--json"]);
    const byCause = {
      implementing: 8 * MINUTE,
      claimWait: 2 * MINUTE,
      ciWait: 10 * MINUTE,
      review: 6 * MINUTE,
      fixRounds: 5 * MINUTE,
      humanWait: 7 * MINUTE,
      idle: 20 * MINUTE,
    };
    expect(json()).toHaveProperty("wave.1.wallMs", 58 * MINUTE);
    expect(json()).toHaveProperty("wave.1.byCause", byCause);
    expect(json()).toHaveProperty("spec.wallMs", 58 * MINUTE);
    expect(json()).toHaveProperty("spec.byCause", byCause);
    expect(json()).not.toHaveProperty("wave.2");
    expect(json()).toHaveProperty("missing", ["CLA-2"]);
  });

  test("treats `--run spec<id>` as the whole spec and prints the cause tables", async () => {
    seedSpec();
    await run(["--run", "spec7", "--root", root]);
    const output = lines.join("\n");
    expect(output).toContain("## Metrics — spec 7");
    expect(output).toMatch(/review 6m00s/);
    expect(output).not.toContain("Wave 2");
    expect(errors.join("\n")).toContain("no transcript found for CLA-2");
  });

  test("says which coordinator transcript is unavailable", async () => {
    seedSpec();
    rmSync(path.join(root, "projects", "s1.jsonl"));
    await run(["--spec", "7", "--root", root, "--json"]);
    expect(json()).toHaveProperty("unavailable", ["coordinator transcript of emet7w1100000"]);
  });

  test("omits the cause split for a transcript format without tool timing", async () => {
    seedSpec();
    const codex = seedAgent("s2", "c1", { agentType: "emet-worker", description: "CLA-2 x" }, [
      JSON.stringify({ type: "turn.completed", timestamp: at(0), usage: { input_tokens: 10 } }),
      JSON.stringify({ type: "turn.completed", timestamp: at(3), usage: { input_tokens: 10 } }),
    ]);
    seedEvent("emet7w2100000", "CLA-2", codex);
    await run(["--run", "emet7w2100000", "--root", root, "--json"], {
      ...claudeHost,
      transcriptFormat: "codex-jsonl",
    });
    expect(json()).toHaveProperty("worker.0.wallMs", 3 * MINUTE);
    expect(json()).toHaveProperty("wave.2.wallMs", 3 * MINUTE);
    expect(json()).not.toHaveProperty("wave.2.byCause");
    expect(json()).not.toHaveProperty("worker.0.byCause");
  });

  test("finds a transcript that moved to another project directory of the session", async () => {
    seedSpec();
    const recorded = path.join(root, "projects", "old", "s3", "subagents", "agent-m1.jsonl");
    seedAgent("moved/s3", "m1", { agentType: "emet-worker", description: "CLA-2 x" }, [
      prompt(0, "task"),
      say(4, "end_turn"),
    ]);
    seedEvent("emet7w2100000", "CLA-2", recorded);
    await run(["--spec", "7", "--root", root, "--json"]);
    expect(json()).toHaveProperty("missing", []);
    expect(json()).toHaveProperty("wave.2.wallMs", 4 * MINUTE);
  });

  test("numbers a wave after the run that dispatched it, not the plan", async () => {
    seedSpec();
    const later = seedAgent("s4", "n1", { agentType: "emet-worker", description: "CLA-2 x" }, [
      prompt(0, "task"),
      say(4, "end_turn"),
    ]);
    seedEvent("emet7w5100000", "CLA-2", later);
    await run(["--run", "emet7w5100000", "--root", root, "--json"]);
    expect(json()).toHaveProperty("worker.0.wave", 5);
    expect(json()).toHaveProperty("wave.5.wallMs", 4 * MINUTE);
  });

  test("leaves out a cause that lasted under a second", async () => {
    seedSpec();
    const quick = seedAgent("s5", "q1", { agentType: "emet-worker", description: "CLA-2 x" }, [
      prompt(0, "task"),
      say(2),
      JSON.stringify({
        type: "user",
        timestamp: new Date(Date.parse(at(2)) + 200).toISOString(),
        origin: { kind: "human" },
        message: { content: "ok" },
      }),
    ]);
    seedEvent("emet7w2100000", "CLA-2", quick);
    await run(["--run", "emet7w2100000", "--root", root, "--json"]);
    expect(json()).toHaveProperty("worker.0.byCause", { implementing: 2 * MINUTE });
  });

  function seedSharedSession(): void {
    seedSpec();
    const review = { agentType: "emet-reviewer", description: "Review" };
    const first = seedAgent("s6", "a1", build("CLA-1"), [prompt(2, "task"), say(10, "end_turn")]);
    const second = seedAgent("s6", "b1", build("CLA-2"), [prompt(22, "task"), say(50, "end_turn")]);
    seedEvent("emet7w1100000", "CLA-1", first);
    seedEvent("emet7w2100000", "CLA-2", second);
    seedAgent("s6", "ra", review, [prompt(12, "review"), say(15, "end_turn")]);
    seedAgent("s6", "rb", review, [prompt(52, "review"), say(54, "end_turn")]);
    writeLines(path.join(root, "projects", "s6.jsonl"), [
      prompt(0, "/emet:run", "human"),
      call(1, "a", "Bash", { command: "emet dispatch --run emet7w1100000" }),
      result(1, "a"),
      call(20, "b", "Bash", { command: "emet dispatch --run emet7w2100000" }),
      result(20, "b"),
      say(55, "end_turn"),
    ]);
  }

  test("gives each run of a shared session only its own window and reviews", async () => {
    seedSharedSession();
    await run(["--spec", "7", "--root", root, "--json"]);
    expect(json()).toHaveProperty("wave.1.wallMs", 20 * MINUTE);
    expect(json()).toHaveProperty("wave.1.byCause.review", 3 * MINUTE);
    expect(json()).toHaveProperty("wave.2.wallMs", 35 * MINUTE);
    expect(json()).toHaveProperty("wave.2.byCause.review", 2 * MINUTE);
    expect(json()).toHaveProperty("spec.wallMs", 55 * MINUTE);
  });

  test("clips a shared session when only one of its runs is asked for", async () => {
    seedSharedSession();
    await run(["--run", "emet7w2100000", "--root", root, "--json"]);
    expect(json()).toHaveProperty("spec.wallMs", 35 * MINUTE);
    expect(json()).toHaveProperty("spec.byCause.review", 2 * MINUTE);
  });

  test("keeps a ticket's retry in the run that dispatched it", async () => {
    seedSharedSession();
    const retry = seedAgent("s6", "a2", { agentType: "emet-worker", description: "CLA-1 x" }, [
      prompt(30, "retry"),
      say(40, "end_turn"),
    ]);
    seedEvent("emet7w2100000", "CLA-1", retry);
    await run(["--spec", "7", "--root", root, "--json"]);
    expect(json()).toHaveProperty("wave.1.wallMs", 20 * MINUTE);
    expect(json()).toHaveProperty("wave.2.wallMs", 35 * MINUTE);
  });

  function seedRoles(): void {
    seedSpec();
    const review = { agentType: "emet-reviewer", description: "Review" };
    const first = seedAgent("s9", "a1", build("CLA-1"), [prompt(2, "task"), spend(10, 100_000)]);
    const second = seedAgent("s9", "b1", build("CLA-2"), [prompt(22, "task"), spend(50, 200_000)]);
    seedEvent("emet7w1100000", "CLA-1", first);
    seedEvent("emet7w2100000", "CLA-2", second);
    seedAgent("s9", "ra", review, [prompt(12, "review"), spend(15, 300_000)]);
    seedAgent("s9", "rb", review, [prompt(52, "review"), spend(54, 400_000)]);
    writeLines(path.join(root, "projects", "s9.jsonl"), [
      prompt(0, "/emet:run", "human"),
      spend(1, 1_000_000, "m1"),
      spend(1, 1_000_000, "m1"),
      call(20, "b", "Bash", { command: "emet dispatch --run emet7w2100000" }),
      result(20, "b"),
      spend(25, 2_000_000, "m2"),
    ]);
  }

  test("reports tokens and cost per role, clipped to the run window", async () => {
    seedRoles();
    await run(["--run", "emet7w2100000", "--root", root, "--json"]);
    expect(json()).toHaveProperty("role.coordinator.inputTokens", 2_000_000);
    expect(json()).toHaveProperty("role.coordinator.costUsd", expect.closeTo(8));
    expect(json()).toHaveProperty("role.worker.inputTokens", 200_000);
    expect(json()).toHaveProperty("role.reviewer.inputTokens", 400_000);
    expect(json()).toHaveProperty("spec.inputTokens", 2_600_000);
    expect(json()).toHaveProperty("wave.2.costUsd", expect.closeTo(10.4));
  });

  test("splits the roles of a spec between its waves and prints a row per role", async () => {
    seedRoles();
    await run(["--spec", "7", "--root", root, "--json"]);
    expect(json()).toHaveProperty("wave.1.inputTokens", 1_400_000);
    expect(json()).toHaveProperty("role.coordinator.inputTokens", 3_000_000);
    expect(json()).toHaveProperty("role.reviewer.inputTokens", 700_000);
    lines = [];
    await run(["--spec", "7", "--root", root]);
    expect(lines.join("\n")).toContain("| coordinator | 3.00M | $12.00 |");
    expect(lines.join("\n")).toContain("| worker | 300.0K | $1.20 |");
    expect(lines.join("\n")).toContain("| reviewer | 700.0K | $2.80 |");
  });

  test("omits the row of a role with no usage behind it", async () => {
    seedRoles();
    rmSync(path.join(root, "projects", "s9.jsonl"));
    await run(["--run", "emet7w2100000", "--root", root, "--json"]);
    expect(json()).not.toHaveProperty("role.coordinator");
    expect(json()).toHaveProperty("role.reviewer.inputTokens", 400_000);
  });

  async function causesOfCommand(command: string): Promise<unknown> {
    seedSpec();
    const worker = seedAgent("s7", "k1", { agentType: "emet-worker", description: "CLA-2 x" }, [
      prompt(0, "task"),
      call(0, "c", "Bash", { command }),
      result(3, "c"),
    ]);
    seedEvent("emet7w2100000", "CLA-2", worker);
    await run(["--run", "emet7w2100000", "--root", root, "--json"]);
    return json();
  }

  test.each([
    "rg 'emet ask' emet/src",
    "python3 -I - <<'EOF'\nprint('emet ask')\nemet ci --wait\nEOF",
    'git commit -m "docs: explain\nemet ci --wait; gh run watch"',
    "echo 'run bun run test:e2e' # emet ask",
  ])("counts a mention of a wait command as implementing: %s", async (command) => {
    expect(await causesOfCommand(command)).toHaveProperty("worker.0.byCause", {
      implementing: 3 * MINUTE,
    });
  });

  test.each([
    ["ciWait", "bun run e2e"],
    ["ciWait", "cd apps/site && timeout 590 bun run --cwd . test:e2e > log 2>&1"],
    ["ciWait", "bunx playwright test"],
    ["ciWait", "out=$(emet ci --pr 3 --wait)"],
    ["ciWait", "bash -c 'gh pr checks 3 --watch'"],
    ["claimWait", "FOO=1 bun emet/bin/emet.ts claims --wait"],
    ["humanWait", "cat <<EOF > q.md\nbody\nEOF\nemet ask --wait"],
  ])("counts an invoked wait command as %s: %s", async (cause, command) => {
    expect(await causesOfCommand(command)).toHaveProperty("worker.0.byCause", {
      [cause]: 3 * MINUTE,
    });
  });

  test("measures wall time on the records that causes are split from", async () => {
    seedSpec();
    const worker = seedAgent("s8", "n1", { agentType: "emet-worker", description: "CLA-2 x" }, [
      note(0),
      prompt(1, "task"),
      say(3),
      call(4, "lost", "Bash", { command: "sleep 1" }),
      say(6),
      note(9),
    ]);
    seedEvent("emet7w2100000", "CLA-2", worker);
    await run(["--run", "emet7w2100000", "--root", root, "--json"]);
    expect(json()).toHaveProperty("worker.0.wallMs", 5 * MINUTE);
    expect(json()).toHaveProperty("worker.0.byCause", {
      implementing: 3 * MINUTE,
      idle: 2 * MINUTE,
    });
  });
});
