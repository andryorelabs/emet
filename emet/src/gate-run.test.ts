import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { run } from "./gate";
import { appendEvent, readJournalSegments } from "./journal";
import { isObject } from "./narrow";

interface Captured {
  logs: string[];
  errors: string[];
  exitCode: number | string | null | undefined;
}

let root: string;
let runDirectory: string;
let previousDirectory: string;
let previousStateDir: string | undefined;

beforeEach(() => {
  previousStateDir = process.env.EMET_STATE_DIR;
  process.env.EMET_STATE_DIR = path.join(
    realpathSync(mkdtempSync(path.join(tmpdir(), "gate-state-"))),
    "state",
  );
  root = realpathSync(mkdtempSync(path.join(tmpdir(), "gate-run-")));
  runDirectory = path.join(root, ".emet", "runs", "r1");
  mkdirSync(path.join(runDirectory, "verify"), { recursive: true });
  previousDirectory = process.cwd();
  process.chdir(root);
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  commitFile("README.md", "start\n");
  for (const runId of ["r1", "emet700w1111111", "emet700w2111111"]) assessed("medium", { runId });
  reviewed();
});

afterEach(() => {
  const stateRoot = path.dirname(process.env.EMET_STATE_DIR ?? "");
  if (previousStateDir === undefined) Reflect.deleteProperty(process.env, "EMET_STATE_DIR");
  else process.env.EMET_STATE_DIR = previousStateDir;
  if (stateRoot.includes("gate-state-")) rmSync(stateRoot, { recursive: true, force: true });
  process.chdir(previousDirectory);
  process.exitCode = 0;
  rmSync(root, { recursive: true, force: true });
});

function writeJson(file: string, value: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(value));
}

function git(...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", root, ...args]);
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

function commitFile(file: string, content: string): string {
  writeFileSync(path.join(root, file), content);
  git("add", file);
  git("commit", "-q", "-m", `change ${file}`);
  return git("rev-parse", "HEAD");
}

function assessed(
  tier: string,
  options: { runId?: string; head?: string; base?: string } = {},
): void {
  const { runId = "r1", head = git("rev-parse", "HEAD") } = options;
  const { base = git("rev-parse", "main") } = options;
  writeJson(path.join(root, ".emet", "runs", runId, "assess.json"), {
    tier,
    head,
    base,
    irreversible: [],
  });
}

function ledgerPath(ticket = "CLA-1"): string {
  return path.join(root, ".emet", "review", `${ticket}.json`);
}

function reviewed(ledger: Record<string, unknown> = {}, ticket = "CLA-1"): void {
  writeJson(ledgerPath(ticket), {
    rounds: 1,
    fixRounds: 0,
    head: git("rev-parse", "HEAD"),
    findings: [],
    ...ledger,
  });
}

async function runGate(argv: string[]): Promise<Captured> {
  const captured: Captured = { logs: [], errors: [], exitCode: undefined };
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (line: string) => void captured.logs.push(line);
  console.error = (line: string) => void captured.errors.push(line);
  process.exitCode = 0;
  try {
    await run(argv);
    captured.exitCode = process.exitCode;
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = 0;
  }
  return captured;
}

function dispatchRun(runId: string, atSeconds: number): void {
  const runs = path.join(root, ".emet", "runs", runId);
  const record = path.join(runs, "dispatch", "CLA-1.json");
  writeJson(record, {});
  utimesSync(record, atSeconds, atSeconds);
  writeJson(path.join(runs, "verify", "CLA-1.json"), { ok: true });
}

describe("gate run() journal", () => {
  test("a merge decision is journaled without an intervention", async () => {
    writeJson(path.join(root, ".emet", "runs", "emet700w1111111", "verify", "CLA-1.json"), {
      ok: true,
    });
    const result = await runGate(["CLA-1", "--run", "emet700w1111111", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "merge" });
    const events = readJournalSegments().events;
    expect(events.map((event) => event.kind)).toEqual(["gate.decision"]);
    expect(events[0]?.data).toMatchObject({ ticket: "CLA-1", decision: "merge", tier: "medium" });
    expect(events[0]?.runId).toBe("emet700w1111111");
  });

  test("a stop decision with nothing launching the wave records an intervention", async () => {
    writeJson(path.join(root, ".emet", "runs", "emet700w1111111", "verify", "CLA-1.json"), {
      ok: true,
    });
    const args = ["CLA-1", "--run", "emet700w1111111", "--ci", "pass", "--integration", "fail"];
    await runGate(args);
    await runGate(args);
    const kinds = readJournalSegments().events.map((event) => event.kind);
    expect(kinds).toEqual(["gate.decision", "gate.decision", "intervention"]);
    expect(readJournalSegments().events[2]?.origin).toBe("human");
  });

  test("no intervention is written once a launch.result exists for the spec", async () => {
    appendEvent({
      kind: "launch.result",
      repo: root,
      origin: "auto",
      data: { spec: "700", wave: 1, name: "emet-700-w1", outcome: "started" },
    });
    writeJson(path.join(root, ".emet", "runs", "emet700w1111111", "verify", "CLA-1.json"), {
      ok: true,
    });
    const args = ["CLA-1", "--run", "emet700w1111111", "--ci", "pass", "--integration", "fail"];
    await runGate(args);
    await runGate(args);
    const kinds = readJournalSegments().events.map((event) => event.kind);
    expect(kinds).toEqual(["launch.result", "gate.decision", "gate.decision"]);
  });

  test("a later wave continued by hand and stopped records an intervention", async () => {
    appendEvent({
      kind: "launch.result",
      repo: root,
      origin: "auto",
      data: { spec: "700", wave: 1, name: "emet-700-w1", outcome: "started" },
    });
    writeJson(path.join(root, ".emet", "runs", "emet700w2111111", "verify", "CLA-1.json"), {
      ok: true,
    });
    const args = ["CLA-1", "--run", "emet700w2111111", "--ci", "pass", "--integration", "fail"];
    await runGate(args);
    await runGate(args);
    const kinds = readJournalSegments().events.map((event) => event.kind);
    expect(kinds).toEqual(["launch.result", "gate.decision", "gate.decision", "intervention"]);
  });

  test("--no-record writes no event", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    await runGate(["CLA-1", "--run", "r1", "--ci", "pass", "--no-record"]);
    expect(readJournalSegments().events).toEqual([]);
  });

  test("an unwritable journal leaves the output and exit code unchanged", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const blocker = path.join(root, "blocker");
    writeFileSync(blocker, "file");
    process.env.EMET_STATE_DIR = blocker;
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(result.exitCode).toBe(0);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "merge" });
  });
});

describe("gate run()", () => {
  test("a missing ticket prints usage and exits 2", async () => {
    const result = await runGate([]);
    expect(result.exitCode).toBe(2);
    expect(result.errors).toHaveLength(1);
    expect(result.logs).toEqual([]);
  });

  test("a flag in place of the ticket exits 2", async () => {
    const result = await runGate(["--run", "r1"]);
    expect(result.exitCode).toBe(2);
  });

  test("an unknown tier is rejected", async () => {
    const result = await runGate(["CLA-1", "--run", "r1", "--tier", "extreme"]);
    expect(result.exitCode).toBe(2);
    expect(result.errors[0]).toContain("--tier must be passive|medium|high");
  });

  test("an invalid ci state is rejected", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "maybe"]);
    expect(result.exitCode).toBe(2);
    expect(result.errors[0]).toContain("--ci must be pass|fail|pending|none|env-fault");
  });

  test("a run that cannot be inferred asks for --run", async () => {
    const result = await runGate(["CLA-1"]);
    expect(result.exitCode).toBe(2);
    expect(result.errors[0]).toContain("cannot infer run for CLA-1");
  });

  test("a single dispatched run is inferred from the dispatch record", async () => {
    writeJson(path.join(runDirectory, "dispatch", "CLA-1.json"), {});
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const result = await runGate(["CLA-1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "merge" });
  });

  test("the newest open run is inferred among several", async () => {
    dispatchRun("old", 1000);
    dispatchRun("new", 2000);
    dispatchRun("newest-closed", 3000);
    writeJson(path.join(root, ".emet", "runs", "newest-closed", "closed.json"), {});
    await runGate(["CLA-1", "--ci", "pass"]);
    expect(readJournalSegments().events[0]?.runId).toBe("new");
  });

  test("several closed runs and none open ask for --run", async () => {
    for (const runId of ["a", "b"]) {
      dispatchRun(runId, 1000);
      writeJson(path.join(root, ".emet", "runs", runId, "closed.json"), {});
    }
    const result = await runGate(["CLA-1"]);
    expect(result.exitCode).toBe(2);
    expect(result.errors[0]).toContain("cannot infer run for CLA-1");
  });

  test("landing per spec answers chain with --integration none", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const args = ["CLA-1", "--run", "r1", "--ci", "pass", "--integration", "none"];
    const perSpec = await runGate([...args, "--waves-remaining", "1"]);
    expect(JSON.parse(perSpec.logs[0] ?? "")).toMatchObject({ decision: "chain" });
    writeJson(path.join(root, "emet.config.json"), { landing: { unit: "wave" } });
    const perWave = await runGate([...args, "--waves-remaining", "1"]);
    expect(JSON.parse(perWave.logs[0] ?? "")).toMatchObject({ decision: "merge" });
  });

  test("the final landing holds without the full suite result, except in a quick run", async () => {
    writeJson(path.join(root, "emet.config.json"), {
      commands: { fullSuite: { run: "bun run test" } },
    });
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const args = ["CLA-1", "--run", "r1", "--ci", "pass"];
    const perSpec = await runGate(args);
    expect(JSON.parse(perSpec.logs[0] ?? "")).toMatchObject({ decision: "hold" });
    writeJson(path.join(runDirectory, "approval.json"), { mode: "quick" });
    const quick = await runGate(args);
    expect(JSON.parse(quick.logs[0] ?? "")).toMatchObject({ decision: "merge" });
  });

  test("an unsafe run id is rejected", async () => {
    const result = await runGate(["CLA-1", "--run", "../evil"]);
    expect(result.exitCode).toBe(2);
    expect(result.errors[0]).toContain("invalid run or ticket id");
  });

  test("green verify and ci merge", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "merge",
      chargeAttempt: false,
    });
  });

  test("an open blocker in the review ledger holds the ticket", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    writeJson(path.join(root, ".emet", "review", "CLA-1.json"), {
      rounds: 0,
      findings: [
        { status: "open", severity: "blocker" },
        { status: "closed", severity: "blocker" },
        { status: "open", severity: "bogus" },
        "not an object",
      ],
    });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "hold",
      reasons: [expect.stringContaining("1 open")],
    });
  });

  test("an open blocker in the shared ledger beats a clean copy in the checkout", async () => {
    Bun.spawnSync(["git", "init", "-q", root]);
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    writeJson(path.join(root, ".emet", "review", "CLA-1.json"), { rounds: 1, findings: [] });
    writeJson(path.join(root, ".git", ".emet", "review", "CLA-1.json"), {
      rounds: 1,
      findings: [{ status: "open", severity: "blocker" }],
    });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "hold" });
  });

  test("a ledger without a findings array counts as no findings", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    writeJson(path.join(root, ".emet", "review", "CLA-1.json"), {
      rounds: 1,
      head: git("rev-parse", "HEAD"),
    });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "merge" });
  });

  test("an env output file with an outage pattern holds without charging", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: false });
    const envOutput = path.join(root, "env.txt");
    writeFileSync(envOutput, "API Error: 529 overloaded_error");
    const result = await runGate([
      "CLA-1",
      "--run",
      "r1",
      "--env-exit",
      "1",
      "--env-output",
      envOutput,
    ]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "hold",
      chargeAttempt: false,
    });
    expect(existsSync(path.join(runDirectory, "attempts", "CLA-1.json"))).toBe(false);
  });

  test("a stored attempt count is read back and exhausts the budget", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: false });
    writeJson(path.join(runDirectory, "attempts", "CLA-1.json"), { count: 99 });
    const result = await runGate(["CLA-1", "--run", "r1"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "defer" });
  });

  test("a stored attempt record without a count is treated as zero", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: false });
    writeJson(path.join(runDirectory, "attempts", "CLA-1.json"), { other: true });
    const result = await runGate(["CLA-1", "--run", "r1"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "hold",
      chargeAttempt: true,
    });
  });

  test("--no-record leaves the attempt counter untouched", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: false });
    const result = await runGate(["CLA-1", "--run", "r1", "--no-record"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ chargeAttempt: true });
    expect(existsSync(path.join(runDirectory, "attempts", "CLA-1.json"))).toBe(false);
  });

  test("a charged attempt is persisted with the incremented count", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: false });
    await runGate(["CLA-1", "--run", "r1", "--attempts", "0"]);
    expect(
      JSON.parse(readFileSync(path.join(runDirectory, "attempts", "CLA-1.json"), "utf8")),
    ).toEqual({ count: 1 });
  });

  test("open patch findings hold with next fix-findings by default", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    writeJson(path.join(root, ".emet", "review", "CLA-1.json"), {
      rounds: 0,
      findings: [
        { status: "open", severity: "blocker", kind: "patch" },
        { status: "open", severity: "critical" },
      ],
    });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "hold",
      next: "fix-findings",
    });
  });

  test("a ledger fixRounds at the cap stops, an unknown kind reads as patch", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    writeJson(path.join(root, ".emet", "review", "CLA-1.json"), {
      rounds: 0,
      fixRounds: 2,
      findings: [{ status: "open", severity: "blocker", kind: "weird" }],
    });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "stop" });
  });

  test("two env-fault runs escalate, and a pass resets the counter", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const counters = path.join(runDirectory, "checks", "CLA-1.json");
    const first = await runGate(["CLA-1", "--run", "r1", "--ci", "env-fault"]);
    expect(JSON.parse(first.logs[0] ?? "")).toMatchObject({ next: "rerun-ci" });
    expect(JSON.parse(readFileSync(counters, "utf8"))).toMatchObject({ ciEnvFaults: 1 });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "env-fault"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ next: "report-infrastructure" });
    await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(readFileSync(counters, "utf8"))).toMatchObject({ ciEnvFaults: 0 });
  });

  test("a pending run between two env-faults does not reset the counter", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    await runGate(["CLA-1", "--run", "r1", "--ci", "env-fault"]);
    await runGate(["CLA-1", "--run", "r1", "--ci", "pending"]);
    const third = await runGate(["CLA-1", "--run", "r1", "--ci", "env-fault"]);
    expect(JSON.parse(third.logs[0] ?? "")).toMatchObject({ next: "report-infrastructure" });
  });

  test("integration fails twice then stops, a pass resets, --no-record skips", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    const counters = path.join(runDirectory, "checks", "CLA-1.json");
    const args = ["CLA-1", "--run", "r1", "--ci", "pass", "--integration"];
    const first = await runGate([...args, "fail"]);
    expect(JSON.parse(first.logs[0] ?? "")).toMatchObject({ next: "rerun-failed-specs" });
    const result = await runGate([...args, "fail"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "stop" });
    await runGate([...args, "pass"]);
    expect(JSON.parse(readFileSync(counters, "utf8"))).toMatchObject({ integrationFailures: 0 });
    rmSync(counters);
    await runGate([...args, "fail", "--no-record"]);
    expect(existsSync(counters)).toBe(false);
  });

  test("gate.onHold stop in the config restores the review-rounds behavior", async () => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    writeJson(path.join(root, ".emet", "review", "CLA-1.json"), {
      rounds: 5,
      findings: [{ status: "open", severity: "blocker", kind: "patch" }],
    });
    writeJson(path.join(root, "emet.config.json"), { gate: { onHold: "stop" } });
    const result = await runGate(["CLA-1", "--run", "r1", "--ci", "pass"]);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "stop" });
  });
});

describe("gate review evidence", () => {
  const args = ["CLA-1", "--run", "r1", "--ci", "pass"];

  async function decision(argv: string[] = args): Promise<{ decision: string; reason: string }> {
    const result = await runGate(argv);
    expect(result.errors).toEqual([]);
    const parsed: unknown = JSON.parse(result.logs[0] ?? "");
    if (!isObject(parsed) || !Array.isArray(parsed.reasons)) throw new Error("no decision printed");
    return { decision: String(parsed.decision), reason: parsed.reasons.join("; ") };
  }

  beforeEach(() => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
    git("checkout", "-q", "-b", "feat/wave");
    commitFile("a.ts", "one\n");
    assessed("medium");
    reviewed();
  });

  test("a medium ticket without a review ledger holds", async () => {
    rmSync(ledgerPath());
    const result = await decision();
    expect(result.decision).toBe("hold");
    expect(result.reason).toContain("no review ledger for CLA-1");
  });

  test("a ledger that holds only a ruling is not a review", async () => {
    reviewed({ rounds: 0 });
    expect((await decision()).reason).toContain("no review ledger");
  });

  test("a passive tier needs no ledger, but only for the assessed commit", async () => {
    rmSync(ledgerPath());
    assessed("passive");
    expect((await decision()).decision).toBe("merge");
    commitFile("b.ts", "later\n");
    const moved = await decision();
    expect(moved.decision).toBe("hold");
    expect(moved.reason).toContain("run emet assess again");
  });

  test("--tier cannot lower the recorded tier", async () => {
    assessed("high");
    reviewed({ findings: [{ status: "open", severity: "major" }] });
    const result = await decision([...args, "--tier", "passive"]);
    expect(result.decision).toBe("hold");
    expect(result.reason).toContain("at tier high");
  });

  test("--tier can raise the recorded tier", async () => {
    rmSync(ledgerPath());
    assessed("passive");
    expect((await decision([...args, "--tier", "medium"])).reason).toContain("no review ledger");
  });

  test("a run without an assess record holds, whatever --tier says", async () => {
    rmSync(path.join(runDirectory, "assess.json"));
    const result = await decision([...args, "--tier", "passive"]);
    expect(result.decision).toBe("hold");
    expect(result.reason).toContain("no assess record for run r1");
  });

  test("a malformed assess record is an error, not a decision", async () => {
    assessed("medium", { head: "feat/wave" });
    const result = await runGate(args);
    expect(result.exitCode).toBe(2);
    expect(result.errors[0]).toContain("malformed assess record");
  });

  test("a ledger written before the reviewed commit was recorded holds", async () => {
    reviewed({ head: undefined });
    const result = await decision();
    expect(result.decision).toBe("hold");
    expect(result.reason).toContain("names no reviewed commit");
  });

  test("a commit after the review holds until a recheck covers it", async () => {
    commitFile("a.ts", "two\n");
    const moved = await decision();
    expect(moved.decision).toBe("hold");
    expect(moved.reason).toContain("HEAD moved");
    reviewed({ fixRounds: 1 });
    expect((await decision()).decision).toBe("merge");
  });

  test("a recheck recorded on another ticket of the wave covers the fix", async () => {
    commitFile("a.ts", "two\n");
    reviewed({ fixRounds: 1 }, "CLA-2");
    writeFileSync(ledgerPath("CLA-3"), "not json");
    expect((await decision()).decision).toBe("merge");
  });

  test("a rejected finding does not block", async () => {
    reviewed({ findings: [{ status: "rejected", severity: "blocker", rejectReason: "wrong" }] });
    expect((await decision()).decision).toBe("merge");
  });

  test("integration and trunk-sync merges do not move HEAD", async () => {
    git("checkout", "-q", "-b", "spec/7", "main");
    git("merge", "-q", "--no-ff", "-m", "integrate", "feat/wave");
    git("checkout", "-q", "main");
    commitFile("trunk.ts", "trunk\n");
    git("checkout", "-q", "spec/7");
    git("merge", "-q", "--no-ff", "-m", "sync", "main");
    expect((await decision()).decision).toBe("merge");
  });

  test("a merge that carries its own edit moves HEAD", async () => {
    git("checkout", "-q", "-b", "spec/7", "main");
    git("merge", "-q", "--no-ff", "--no-commit", "feat/wave");
    writeFileSync(path.join(root, "a.ts"), "edited in the merge\n");
    git("add", "a.ts");
    git("commit", "-q", "-m", "integrate");
    expect((await decision()).reason).toContain("HEAD moved");
  });

  test("a squash landing still holds the reviewed work; a trunk without it does not", async () => {
    git("checkout", "-q", "main");
    const before = await decision();
    expect(before.decision).toBe("hold");
    expect(before.reason).toContain("does not hold the reviewed commit");
    git("merge", "-q", "--squash", "feat/wave");
    git("commit", "-q", "-m", "squashed");
    expect((await decision()).decision).toBe("merge");
  });

  test("a later passive wave does not move HEAD for an earlier ticket", async () => {
    const head = commitFile("notes.md", "docs\n");
    assessed("passive", { runId: "r2", head });
    expect((await decision()).decision).toBe("merge");
  });

  test("a later reviewed wave does not move HEAD for an earlier passive ticket", async () => {
    git("checkout", "-q", "-b", "spec/7", "main");
    rmSync(ledgerPath());
    commitFile("notes.md", "docs\n");
    assessed("passive");
    const tip = git("rev-parse", "HEAD");
    commitFile("b.ts", "code\n");
    assessed("medium", { runId: "r2", base: tip });
    reviewed({ base: tip }, "CLA-2");
    expect((await decision()).decision).toBe("merge");
  });

  test.each([
    ["passive assessment", "passive"],
    ["review", "medium"],
  ])("a later %s covers only its own range", async (_label, tier) => {
    const unreviewed = commitFile("b.ts", "eval(x)\n");
    expect((await decision()).decision).toBe("hold");
    commitFile("notes.md", "docs\n");
    assessed(tier, { runId: "r2", base: unreviewed });
    if (tier === "medium") reviewed({ base: unreviewed }, "CLA-2");
    const result = await decision();
    expect(result.decision).toBe("hold");
    expect(result.reason).toContain("HEAD moved");
  });

  test("assessing only the last commit as passive does not replace the review", async () => {
    rmSync(ledgerPath());
    const base = git("rev-parse", "HEAD");
    commitFile("notes.md", "docs\n");
    assessed("passive", { base });
    expect((await decision()).decision).toBe("hold");
  });

  test("a passive base outside this history vouches for nothing", async () => {
    rmSync(ledgerPath());
    const base = git("commit-tree", "HEAD^{tree}", "-m", "same content, other history");
    commitFile("notes.md", "docs\n");
    assessed("passive", { base });
    expect((await decision()).decision).toBe("hold");
  });

  test("outside a repository with commits nothing can be proven", async () => {
    rmSync(path.join(root, ".git"), { recursive: true });
    expect((await decision()).reason).toContain("HEAD cannot be resolved");
  });
});

function commitOnWave(trunkConfig: object, waveConfig: object): void {
  commitFile("emet.config.json", JSON.stringify(trunkConfig));
  git("checkout", "-q", "-b", "feat/wave");
  commitFile("emet.config.json", JSON.stringify(waveConfig));
  assessed("medium");
  reviewed();
}

describe("gate policy from the trusted base", () => {
  const args = ["CLA-1", "--run", "r1", "--ci", "pass"];

  beforeEach(() => {
    writeJson(path.join(runDirectory, "verify", "CLA-1.json"), { ok: true });
  });

  test("a wave cannot raise its own budgets", async () => {
    commitOnWave({ budgets: { fixRounds: 1 } }, { budgets: { fixRounds: 9 } });
    reviewed({ fixRounds: 1, findings: [{ status: "open", severity: "blocker" }] });
    const result = await runGate(args);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({ decision: "stop" });
    expect(result.errors.join(" ")).toContain("differs from main");
  });

  test("a wave that names its own branch as trunk gets no decision", async () => {
    commitOnWave(
      { commands: { fullSuite: { run: "bun run test" } } },
      { repo: { trunk: "feat/wave" } },
    );
    commitFile("later.ts", "unreviewed\n");
    const result = await runGate(args);
    expect(result.exitCode).toBe(2);
    expect(result.logs).toEqual([]);
    expect(result.errors.join(" ")).toContain("main still names itself");
  });

  test("a wave that names a third branch holding its config gets no decision", async () => {
    commitOnWave({ commands: { fullSuite: { run: "bun run test" } } }, { repo: { trunk: "side" } });
    git("branch", "side");
    commitFile("later.ts", "unreviewed\n");
    const result = await runGate(args);
    expect(result.exitCode).toBe(2);
    expect(result.logs).toEqual([]);
  });

  test("a wave that names another remote gets no decision", async () => {
    commitOnWave({ commands: { fullSuite: { run: "bun run test" } } }, { repo: { remote: "x" } });
    git("update-ref", "refs/remotes/origin/main", "main");
    git("branch", "x/main");
    commitFile("later.ts", "unreviewed\n");
    const result = await runGate(args);
    expect(result.exitCode).toBe(2);
    expect(result.logs).toEqual([]);
    expect(result.errors.join(" ")).toContain("origin/main still names itself");
  });

  test("a wave cannot remove the full suite the final landing needs", async () => {
    commitOnWave({ commands: { fullSuite: { run: "bun run test" } } }, { commands: {} });
    const result = await runGate(args);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "hold",
      reasons: [expect.stringContaining("integration result is missing")],
    });
  });

  test("merge mode reads local trunk, not the remote's", async () => {
    commitOnWave({ landing: { mode: "merge" }, gate: { onHold: "stop" } }, {});
    git("update-ref", "refs/remotes/origin/main", "main~1");
    reviewed({ rounds: 9, findings: [{ status: "open", severity: "blocker" }] });
    writeJson(path.join(root, "emet.config.json"), { landing: { mode: "merge" } });
    const result = await runGate(args);
    expect(JSON.parse(result.logs[0] ?? "")).toMatchObject({
      decision: "stop",
      reasons: [expect.stringContaining("review rounds exhausted")],
    });
  });

  test("an invalid config on trunk is an error", async () => {
    commitFile("emet.config.json", "{");
    git("checkout", "-q", "-b", "feat/wave");
    commitFile("emet.config.json", "{}");
    const result = await runGate(args);
    expect(result.exitCode).toBe(2);
    expect(result.logs).toEqual([]);
    expect(result.errors.join(" ")).toContain("main:emet.config.json is not valid JSON");
  });
});
