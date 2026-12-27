import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { decide, isEnvFault, run, type GateInput } from "./gate";

const clean: GateInput = {
  verifyOk: true,
  tier: "medium",
  openFindings: [],
  evidenceGap: null,
  reviewRoundsUsed: 1,
  reviewRoundsCap: 2,
  ci: "pass",
  integration: "none",
  onHold: "fix-and-continue",
  fixRoundsUsed: 0,
  fixRoundsCap: 2,
  integrationFailures: 0,
  ciEnvFaults: 0,
  attemptsUsed: 1,
  workerAttempts: 2,
  envFault: false,
  autoChain: false,
  wavesRemaining: 0,
  landingUnit: "wave",
  fullSuiteConfigured: false,
  irreversible: [],
};

describe("isEnvFault", () => {
  test("exit 126 and 127 are env faults", () => {
    expect(isEnvFault(126, "")).toBe(true);
    expect(isEnvFault(127, "")).toBe(true);
  });
  test("provider outage patterns are env faults", () => {
    expect(isEnvFault(1, "API Error: 529 overloaded_error")).toBe(true);
    expect(isEnvFault(1, "ECONNRESET while calling provider")).toBe(true);
  });
  test("an ordinary test failure is not", () => {
    expect(isEnvFault(1, "3 tests failed")).toBe(false);
    expect(isEnvFault(0, "")).toBe(false);
  });
});

describe("decide", () => {
  test("clean ticket merges", () => {
    expect(decide(clean).decision).toBe("merge");
  });

  test("env fault holds without charging an attempt", () => {
    const result = decide({ ...clean, verifyOk: false, envFault: true, attemptsUsed: 2 });
    expect(result.decision).toBe("hold");
    expect(result.chargeAttempt).toBe(false);
  });

  test("failed verify with attempts left holds and charges", () => {
    const result = decide({ ...clean, verifyOk: false });
    expect(result.decision).toBe("hold");
    expect(result.chargeAttempt).toBe(true);
  });

  test("exhausted ticket is deferred with the label", () => {
    const result = decide({ ...clean, verifyOk: false, attemptsUsed: 2 });
    expect(result.decision).toBe("defer");
    expect(result.label).toBe("emet:deferred");
  });

  test("missing verify record holds", () => {
    expect(decide({ ...clean, verifyOk: null }).decision).toBe("hold");
  });

  test("a gap in the review evidence holds a ticket that is otherwise clean", () => {
    const result = decide({ ...clean, evidenceGap: "no review ledger", autoChain: true });
    expect(result).toEqual({
      decision: "hold",
      reasons: ["no review ledger"],
      chargeAttempt: false,
    });
  });

  test("open blocker holds while rounds remain, stops at the cap", () => {
    const open = [{ severity: "blocker" as const, kind: "patch" as const }];
    const stopMode = { ...clean, onHold: "stop" as const, openFindings: open };
    expect(decide(stopMode).decision).toBe("hold");
    expect(decide(stopMode).next).toBeUndefined();
    expect(decide({ ...stopMode, reviewRoundsUsed: 2 }).decision).toBe("stop");
  });

  test("open major blocks high tier only", () => {
    const open = [{ severity: "major" as const, kind: "patch" as const }];
    expect(decide({ ...clean, openFindings: open }).decision).toBe("merge");
    expect(decide({ ...clean, tier: "high", openFindings: open }).decision).toBe("hold");
  });

  test("CI red, pending or absent holds", () => {
    expect(decide({ ...clean, ci: "fail" }).decision).toBe("hold");
    expect(decide({ ...clean, ci: "pending" }).decision).toBe("hold");
    expect(decide({ ...clean, ci: "none" }).decision).toBe("hold");
  });

  test("red integration suite never merges or chains", () => {
    const result = decide({
      ...clean,
      integration: "fail",
      integrationFailures: 2,
      autoChain: true,
      wavesRemaining: 2,
    });
    expect(result.decision).toBe("stop");
    expect(result.reasons.join(" ")).toContain("integration");
  });

  test("landing per spec chains a non-final wave with no integration result", () => {
    const base = { ...clean, landingUnit: "spec" as const, autoChain: true, wavesRemaining: 1 };
    expect(decide(base).decision).toBe("chain");
    expect(decide(base).reasons.join(" ")).toContain("deferred to the final landing");
    expect(decide({ ...base, integration: "pending" }).decision).toBe("hold");
    expect(decide({ ...base, integration: "fail" }).decision).toBe("hold");
    expect(decide({ ...base, autoChain: false }).decision).toBe("merge");
  });

  test("the final landing per spec holds until the configured full suite has a result", () => {
    const final = { ...clean, landingUnit: "spec" as const, fullSuiteConfigured: true };
    const held = decide(final);
    expect(held.decision).toBe("hold");
    expect(held.reasons.join(" ")).toContain("integration result is missing");
    expect(decide({ ...final, integration: "pass" }).decision).toBe("merge");
    expect(decide({ ...final, fullSuiteConfigured: false }).decision).toBe("merge");
    expect(decide({ ...final, landingUnit: "wave" }).decision).toBe("merge");
    expect(decide({ ...final, autoChain: true, wavesRemaining: 1 }).decision).toBe("chain");
  });

  test("chain needs autoChain, a passing integration suite and waves remaining", () => {
    const base = { ...clean, autoChain: true, wavesRemaining: 1 };
    expect(decide({ ...base, integration: "pass" }).decision).toBe("chain");
    expect(decide({ ...base, integration: "none" }).decision).toBe("merge");
    expect(decide({ ...base, integration: "pass", wavesRemaining: 0 }).decision).toBe("merge");
    expect(decide({ ...base, integration: "pass", autoChain: false }).decision).toBe("merge");
  });

  test("open patch findings hold for a fix round while rounds remain", () => {
    const openFindings = [
      { severity: "blocker" as const, kind: "patch" as const },
      { severity: "critical" as const, kind: "patch" as const },
    ];
    const result = decide({ ...clean, openFindings });
    expect(result).toMatchObject({ decision: "hold", next: "fix-findings", chargeAttempt: false });
    expect(decide({ ...clean, openFindings, fixRoundsUsed: 1 }).next).toBe("fix-findings");
  });

  test("an open intent_gap finding stops", () => {
    const openFindings = [{ severity: "minor" as const, kind: "intent_gap" as const }];
    expect(decide({ ...clean, openFindings }).decision).toBe("stop");
  });

  test("exhausted fix rounds with a blocking finding stop", () => {
    const openFindings = [{ severity: "blocker" as const, kind: "patch" as const }];
    const result = decide({ ...clean, openFindings, fixRoundsUsed: 2 });
    expect(result.decision).toBe("stop");
    expect(result.reasons.join(" ")).toContain("fix rounds exhausted");
  });

  test("first integration failure reruns failed specs, second stops", () => {
    const first = decide({ ...clean, integration: "fail", integrationFailures: 1 });
    expect(first).toMatchObject({ decision: "hold", next: "rerun-failed-specs" });
    expect(decide({ ...clean, integration: "fail", integrationFailures: 2 }).decision).toBe("stop");
  });

  test("integration failure stops at once under onHold stop", () => {
    const result = decide({
      ...clean,
      onHold: "stop",
      integration: "fail",
      integrationFailures: 1,
    });
    expect(result.decision).toBe("stop");
  });

  test("a CI env-fault holds for a rerun, twice in a row reports infrastructure", () => {
    const first = decide({ ...clean, ci: "env-fault", ciEnvFaults: 1 });
    expect(first).toMatchObject({ decision: "hold", next: "rerun-ci", chargeAttempt: false });
    const second = decide({ ...clean, ci: "env-fault", ciEnvFaults: 2 });
    expect(second).toMatchObject({
      decision: "hold",
      next: "report-infrastructure",
      chargeAttempt: false,
    });
  });

  test("pending integration suite holds", () => {
    expect(decide({ ...clean, integration: "pending" }).decision).toBe("hold");
  });
});

describe("gate attempt persistence", () => {
  test("run() records a charged attempt and eventually defers", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "gate-"));
    const runDir = path.join(root, ".emet", "runs", "r1");
    mkdirSync(path.join(runDir, "verify"), { recursive: true });
    writeFileSync(path.join(runDir, "verify", "CLA-1.json"), JSON.stringify({ ok: false }));
    const previous = process.cwd();
    process.chdir(root);
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (line: string) => void logs.push(line);
    try {
      await run(["CLA-1", "--run", "r1"]);
      expect(JSON.parse(logs[0] ?? "")).toMatchObject({ decision: "hold" });
      expect(
        JSON.parse(readFileSync(path.join(runDir, "attempts", "CLA-1.json"), "utf8")),
      ).toMatchObject({ count: 1 });
    } finally {
      console.log = originalLog;
      process.chdir(previous);
    }
  });
});

describe("gate on a legacy-only run dir", () => {
  test("run() reads and writes run state under .forge when .emet is absent", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "gate-"));
    const runDir = path.join(root, ".forge", "runs", "r1");
    mkdirSync(path.join(runDir, "verify"), { recursive: true });
    writeFileSync(path.join(runDir, "verify", "CLA-1.json"), JSON.stringify({ ok: false }));
    const previous = process.cwd();
    process.chdir(root);
    const logs: string[] = [];
    const originalLog = console.log;
    console.log = (line: string) => void logs.push(line);
    try {
      await run(["CLA-1", "--run", "r1"]);
      expect(JSON.parse(logs[0] ?? "")).toMatchObject({ decision: "hold" });
      expect(
        JSON.parse(readFileSync(path.join(runDir, "attempts", "CLA-1.json"), "utf8")),
      ).toMatchObject({ count: 1 });
    } finally {
      console.log = originalLog;
      process.chdir(previous);
    }
  });
});

async function runGateIn(root: string): Promise<void> {
  const previous = process.cwd();
  process.chdir(root);
  const originalLog = console.log;
  console.log = () => undefined;
  try {
    await run(["CLA-1", "--run", "r1"]);
  } finally {
    console.log = originalLog;
    process.chdir(previous);
  }
}

function makeRoot(): string {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "gate-phase-")));
  const runDir = path.join(root, ".emet", "runs", "r1");
  mkdirSync(path.join(runDir, "verify"), { recursive: true });
  writeFileSync(path.join(runDir, "verify", "CLA-1.json"), JSON.stringify({ ok: false }));
  return root;
}

describe("gate phase file", () => {
  test("writes the checking phase", async () => {
    const { readPhase } = await import("./phase");
    const root = makeRoot();
    await runGateIn(root);
    expect(readPhase(root)?.phase).toBe("checking");
  });

  test("an unwritable phase file does not change the exit code", async () => {
    const root = makeRoot();
    mkdirSync(path.join(root, ".emet", "phase.json"), { recursive: true });
    const previousExit = process.exitCode;
    await runGateIn(root);
    expect(process.exitCode ?? 0).toBe(previousExit ?? 0);
  });
});

describe("pre-existing and user option findings", () => {
  const blocker = { severity: "blocker" as const, kind: "patch" as const };

  test("a pre-existing blocker does not hold and the reason counts it", () => {
    const result = decide({ ...clean, openFindings: [{ ...blocker, preexisting: true }] });
    expect(result.decision).toBe("merge");
    expect(result.reasons.join(" ")).toContain("1 pre-existing finding(s) ignored");
  });

  test("a pre-existing intent_gap does not stop", () => {
    const openFindings = [
      { severity: "minor" as const, kind: "intent_gap" as const, preexisting: true },
    ];
    expect(decide({ ...clean, openFindings }).decision).toBe("merge");
  });

  test("a minor userOption finding holds for a fix round at tier medium", () => {
    const openFindings = [{ severity: "minor" as const, kind: "patch" as const, userOption: "S2" }];
    expect(decide({ ...clean, openFindings })).toMatchObject({
      decision: "hold",
      next: "fix-findings",
    });
  });

  test("a pre-existing userOption finding still blocks", () => {
    const openFindings = [
      { severity: "nit" as const, kind: "patch" as const, userOption: "S2", preexisting: true },
    ];
    const result = decide({ ...clean, openFindings });
    expect(result).toMatchObject({ decision: "hold", next: "fix-findings" });
    expect(result.reasons.join(" ")).not.toContain("ignored");
  });

  test("a userOption finding stops once fix rounds are exhausted", () => {
    const openFindings = [{ severity: "minor" as const, kind: "patch" as const, userOption: "S2" }];
    expect(decide({ ...clean, openFindings, fixRoundsUsed: 2 }).decision).toBe("stop");
  });

  test("a userOption finding holds under onHold stop", () => {
    const openFindings = [{ severity: "nit" as const, kind: "patch" as const, userOption: "S2" }];
    expect(decide({ ...clean, onHold: "stop", openFindings }).decision).toBe("hold");
  });
});

describe("irreversible changes", () => {
  const held = { ...clean, irreversible: ["db/migrations/1.sql"] };

  test("unit wave stops a clean ticket and names the file, even with waves left", () => {
    const result = decide({ ...held, autoChain: true, integration: "pass", wavesRemaining: 2 });
    expect(result.decision).toBe("stop");
    expect(result.reasons.join(" ")).toContain("db/migrations/1.sql");
  });

  test("unit spec leaves the hold to the final landing", () => {
    expect(decide({ ...held, landingUnit: "spec" }).decision).toBe("merge");
  });

  test("a red check is reported before the hold", () => {
    expect(decide({ ...held, ci: "fail" }).decision).toBe("hold");
  });
});

async function runGate(): Promise<{ out: string; err: string }> {
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const error = spyOn(console, "error").mockImplementation(() => undefined);
  await run(["CLA-1", "--run", "r1", "--ci", "pass"]);
  const out = log.mock.calls.map((call) => String(call[0])).join("\n");
  const err = error.mock.calls.map((call) => String(call[0])).join("\n");
  log.mockRestore();
  error.mockRestore();
  process.exitCode = 0;
  return { out, err };
}

describe("irreversible changes from the repository", () => {
  let root = "";
  let previousDirectory = "";
  let previousStateDir: string | undefined;

  function git(...args: string[]): string {
    const result = Bun.spawnSync(["git", "-C", root, ...args]);
    if (result.exitCode !== 0) throw new Error(result.stderr.toString());
    return result.stdout.toString().trim();
  }

  function write(name: string, content: string): void {
    mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    writeFileSync(path.join(root, name), content);
  }

  function commitFile(name: string, content: string): void {
    write(name, content);
    git("add", name);
    git("commit", "-q", "-m", `add ${name}`);
  }

  function setUp(holdIrreversible: boolean): void {
    commitFile(
      "emet.config.json",
      JSON.stringify({ version: 1, landing: { unit: "wave", holdIrreversible } }),
    );
    git("checkout", "-q", "-b", "wave");
  }

  function recordEvidence(irreversible: unknown): void {
    const head = git("rev-parse", "HEAD");
    const base = git("rev-parse", "main");
    write(".emet/runs/r1/verify/CLA-1.json", JSON.stringify({ ok: true }));
    write(
      ".emet/runs/r1/assess.json",
      JSON.stringify({ tier: "medium", head, base, irreversible }),
    );
    write(
      ".emet/review/CLA-1.json",
      JSON.stringify({ rounds: 1, fixRounds: 0, head, base, findings: [] }),
    );
  }

  beforeEach(() => {
    root = realpathSync(mkdtempSync(path.join(tmpdir(), "gate-held-")));
    previousDirectory = process.cwd();
    previousStateDir = process.env.EMET_STATE_DIR;
    process.env.EMET_STATE_DIR = path.join(root, ".emet", "state");
    process.chdir(root);
    git("init", "-q", "-b", "main");
    git("config", "user.email", "t@example.com");
    git("config", "user.name", "T");
  });

  afterEach(() => {
    process.chdir(previousDirectory);
    if (previousStateDir === undefined) delete process.env.EMET_STATE_DIR;
    else process.env.EMET_STATE_DIR = previousStateDir;
    rmSync(root, { recursive: true, force: true });
  });

  test("stops on the files the assess record names", async () => {
    setUp(true);
    commitFile("src/app.ts", "export const a = 1;\n");
    recordEvidence(["src/reset.ts"]);
    const { out } = await runGate();
    expect(out).toContain('"decision":"stop"');
    expect(out).toContain("src/reset.ts");
  });

  test("stops on a migration the record missed", async () => {
    setUp(true);
    commitFile("db/migrations/1.sql", "CREATE TABLE a (id int);\n");
    recordEvidence([]);
    const { out } = await runGate();
    expect(out).toContain('"decision":"stop"');
    expect(out).toContain("db/migrations/1.sql");
  });

  test("merges when trunk turns the hold off", async () => {
    setUp(false);
    commitFile("db/migrations/1.sql", "CREATE TABLE a (id int);\n");
    recordEvidence(["db/migrations/1.sql"]);
    expect((await runGate()).out).toContain('"decision":"merge"');
  });

  test("a held change a person merged no longer stops", async () => {
    setUp(true);
    commitFile("db/migrations/1.sql", "CREATE TABLE a (id int);\n");
    recordEvidence(["db/migrations/1.sql"]);
    git("checkout", "-q", "main");
    git("merge", "-q", "--no-ff", "-m", "merged by a person", "wave");
    expect((await runGate()).out).toContain('"decision":"merge"');
  });

  test("a record without a file list is malformed", async () => {
    setUp(true);
    recordEvidence(undefined);
    expect((await runGate()).err).toContain("malformed assess record");
  });
});
