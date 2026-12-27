import {
  afterEach,
  beforeEach,
  describe,
  expect,
  mock,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { writeApproval } from "./approve";
import { didReserveTicket } from "./claims";
import { appendEvent, readJournalSegments } from "./journal";
import { resolveApprovalDirectory, run } from "./preflight";
import { markRunClosed } from "./runs";
import { acquireSlot } from "./slots";

const IMPOSSIBLE_PID = 999_999_999;

setDefaultTimeout(60_000);

function runGit(directory: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "t",
      GIT_AUTHOR_EMAIL: "t@example.com",
      GIT_COMMITTER_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.com",
    },
  }).trim();
}

interface Fixture {
  repo: string;
  stateDir: string;
  home: string;
  logs: string[];
  errors: string[];
  spawned: ReturnType<typeof Bun.spawn>[];
  claudePid: () => number;
  writeConfig: (config: Record<string, unknown>) => void;
  addWorktree: (name: string, branch: string, lockReason?: string) => string;
  lockReason: (runId: string, ticket: string, anchor: number, slug?: string) => string;
}

function useFixture(): Fixture {
  const fixture: Fixture = {
    repo: "",
    stateDir: "",
    home: "",
    logs: [],
    errors: [],
    spawned: [],
    claudePid: () => {
      const binDirectory = path.join(fixture.home, "bin");
      mkdirSync(binDirectory, { recursive: true });
      const link = path.join(binDirectory, "claude");
      const bashPath = Bun.which("bash");
      if (bashPath === null) throw new Error("bash is not on PATH");
      if (!existsSync(link)) copyFileSync(bashPath, link);
      const child = Bun.spawn([link, "-c", "while :; do sleep 1; done"], {
        stdout: "ignore",
        stderr: "ignore",
      });
      fixture.spawned.push(child);
      return child.pid;
    },
    writeConfig: (config) => {
      writeFileSync(
        path.join(fixture.repo, "emet.config.json"),
        JSON.stringify({ version: 1, landing: { mode: "merge", unit: "wave" }, ...config }),
      );
    },
    addWorktree: (name, branch, lockReason) => {
      const directory = path.join(fixture.repo, ".claude", "worktrees", `agent-${name}`);
      runGit(fixture.repo, "worktree", "add", "-q", "-b", branch, directory, "main");
      if (lockReason !== undefined)
        runGit(fixture.repo, "worktree", "lock", "--reason", lockReason, directory);
      return directory;
    },
    lockReason: (runId, ticket, anchor, slug = "coordinator-slug") =>
      `emet run=${runId} ticket=${ticket} anchor=${anchor} slug=${slug} at=2026-01-01T00:00:00.000Z`,
  };
  const originalCwd = process.cwd();
  const originalArgv = process.argv;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    fixture.repo = realpathSync(mkdtempSync(path.join(tmpdir(), "preflight-run-")));
    fixture.stateDir = mkdtempSync(path.join(tmpdir(), "preflight-state-"));
    fixture.home = mkdtempSync(path.join(tmpdir(), "preflight-home-"));
    fixture.logs = [];
    fixture.errors = [];
    fixture.spawned = [];
    runGit(fixture.repo, "init", "-q", "-b", "main");
    fixture.writeConfig({});
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", "init");
    process.chdir(fixture.repo);
    process.env.EMET_STATE_DIR = fixture.stateDir;
    process.env.EMET_SKIP_DEPENDENCY_CHECKS = "1";
    process.env.HOME = fixture.home;
    Reflect.deleteProperty(process.env, "EMET_MAX_LIVE_WORKERS");
    process.exitCode = 0;
    spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
      fixture.logs.push(parts.join(" "));
    });
    spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
      fixture.errors.push(parts.join(" "));
    });
  });

  afterEach(() => {
    mock.restore();
    for (const child of fixture.spawned) child.kill();
    process.chdir(originalCwd);
    process.argv = originalArgv;
    for (const key of Object.keys(process.env)) {
      if (!(key in originalEnv)) Reflect.deleteProperty(process.env, key);
    }
    Object.assign(process.env, originalEnv);
    process.exitCode = 0;
    rmSync(fixture.repo, { recursive: true, force: true });
    rmSync(fixture.stateDir, { recursive: true, force: true });
    rmSync(fixture.home, { recursive: true, force: true });
  });

  return fixture;
}

describe("preflight run (full gate)", () => {
  const fixture = useFixture();

  test("passes on a clean trunk checkout and reports slot and dependency counts", async () => {
    fixture.writeConfig({ concurrency: { maxLiveWorkers: 16 } });
    await run([]);
    expect(process.exitCode).toBe(0);
    expect(fixture.errors).toEqual([]);
    const summary = fixture.logs.join("\n");
    expect(summary).toContain("emet preflight OK — no required files configured");
    expect(summary).toContain("16/16 worker slots free");
    expect(summary).toContain("codebase map is stale");
    expect(summary).toContain("declares no tracker.kind");
  });

  test("lists required files that are missing and required commands that are not on PATH", async () => {
    fixture.writeConfig({
      preflight: {
        requiredFiles: [{ path: "NEEDED.md", why: "workers read it" }],
        requiredCommands: ["definitely-not-a-real-command-545"],
      },
    });
    await run([]);
    expect(process.exitCode).toBe(1);
    const output = fixture.errors.join("\n");
    expect(output).toContain("NEEDED.md is missing at the repo root — workers read it");
    expect(output).toContain(
      "preflight.requiredCommands not on PATH: definitely-not-a-real-command-545.",
    );
  });

  test("summarises present required files on success", async () => {
    writeFileSync(path.join(fixture.repo, "NEEDED.md"), "x");
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", "needed");
    fixture.writeConfig({
      preflight: { requiredFiles: [{ path: "NEEDED.md", why: "w" }], requiredCommands: [] },
    });
    runGit(fixture.repo, "commit", "-q", "-am", "config");
    await run([]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("NEEDED.md present");
  });

  test("fails the gate for an unknown --approval run", async () => {
    await run(["--approval", "no-such-run"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("approval:");
  });

  async function approveRunWithMode(runId: string, mode?: "quick"): Promise<void> {
    const directory = await resolveApprovalDirectory(runId, fixture.repo);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, "spec.md"),
      "- **S1**: does a thing. Scenario: when x then y.\n",
    );
    writeFileSync(
      path.join(directory, "tickets.json"),
      JSON.stringify([{ id: "T1", covers: ["S1"], surfaces: ["a.ts"], wave: 1 }]),
    );
    writeApproval({
      approvalPath: path.join(directory, "approval.json"),
      specPath: path.join(directory, "spec.md"),
      ticketsPath: path.join(directory, "tickets.json"),
      ...(mode === undefined ? {} : { mode }),
    });
  }

  test("a Quick run reports no spec-branch fork-base failure under landing.unit spec", async () => {
    fixture.writeConfig({ landing: { mode: "merge", unit: "spec" } });
    mkdirSync(path.join(fixture.repo, ".claude"), { recursive: true });
    writeFileSync(
      path.join(fixture.repo, ".claude", "settings.json"),
      JSON.stringify({ worktree: { baseRef: "fresh" } }),
    );
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", "config");
    await approveRunWithMode("spec900", "quick");
    await run(["--run", "spec900"]);
    expect(fixture.errors.join("\n")).not.toContain('landing.unit is "spec"');
  });

  test("a Quick run gated through --approval reports no spec-branch fork-base failure", async () => {
    fixture.writeConfig({ landing: { mode: "merge", unit: "spec" } });
    mkdirSync(path.join(fixture.repo, ".claude"), { recursive: true });
    writeFileSync(
      path.join(fixture.repo, ".claude", "settings.json"),
      JSON.stringify({ worktree: { baseRef: "fresh" } }),
    );
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", "config");
    await approveRunWithMode("spec902", "quick");
    await run(["--approval", "spec902"]);
    expect(fixture.errors.join("\n")).not.toContain('landing.unit is "spec"');
  });

  test("a non-quick run still reports the spec-branch fork-base failure under landing.unit spec", async () => {
    fixture.writeConfig({ landing: { mode: "merge", unit: "spec" } });
    mkdirSync(path.join(fixture.repo, ".claude"), { recursive: true });
    writeFileSync(
      path.join(fixture.repo, ".claude", "settings.json"),
      JSON.stringify({ worktree: { baseRef: "fresh" } }),
    );
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", "config");
    await approveRunWithMode("spec901");
    await run(["--run", "spec901"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain('landing.unit is "spec"');
  });

  async function approveRun(runId: string): Promise<void> {
    const directory = await resolveApprovalDirectory(runId, fixture.repo);
    mkdirSync(directory, { recursive: true });
    writeFileSync(
      path.join(directory, "spec.md"),
      "- **S1**: does a thing. Scenario: when x then y.\n",
    );
    writeFileSync(
      path.join(directory, "tickets.json"),
      JSON.stringify([{ id: "T1", covers: ["S1"], surfaces: ["a.ts"], wave: 1 }]),
    );
    writeApproval({
      approvalPath: path.join(directory, "approval.json"),
      specPath: path.join(directory, "spec.md"),
      ticketsPath: path.join(directory, "tickets.json"),
    });
  }

  test("journals a human run.start when no launch.result exists for the spec", async () => {
    await approveRun("emet700w1111111");
    await run(["--approval", "emet700w1111111"]);
    expect(process.exitCode).toBe(0);
    const starts = readJournalSegments().events.filter((event) => event.kind === "run.start");
    expect(starts).toHaveLength(1);
    expect(starts[0]?.origin).toBe("human");
    expect(starts[0]?.runId).toBe("emet700w1111111");
    expect(starts[0]?.data.spec).toBe("700");
  });

  test("journals an auto run.start when a launch.result exists for the spec", async () => {
    await approveRun("emet700w1111111");
    appendEvent({
      kind: "launch.result",
      repo: fixture.repo,
      origin: "auto",
      data: { spec: "700", wave: 1, name: "emet-700-w1", outcome: "started" },
    });
    await run(["--approval", "emet700w1111111"]);
    const start = readJournalSegments().events.find((event) => event.kind === "run.start");
    expect(start?.origin).toBe("auto");
  });

  test("writes no run.start without --approval", async () => {
    await run([]);
    expect(readJournalSegments().events).toEqual([]);
  });

  test("fails when docs/agents still carries a TODO marker", async () => {
    mkdirSync(path.join(fixture.repo, "docs", "agents"), { recursive: true });
    writeFileSync(path.join(fixture.repo, "docs", "agents", "emet.md"), "TODO(forge): fill in\n");
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", "docs");
    await run([]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("docs/agents/ still has 1");
  });

  test("fails when HEAD is not trunk or a descendant of it", async () => {
    runGit(fixture.repo, "checkout", "-q", "--orphan", "elsewhere");
    runGit(fixture.repo, "commit", "-q", "--allow-empty", "-m", "unrelated");
    await run([]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("HEAD (elsewhere) is not main");
  });

  test("fails when Phase 5 records are untracked on trunk", async () => {
    writeFileSync(path.join(fixture.repo, "GLOSSARY.md"), "# terms\n");
    await run([]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("Phase 5 records are not on main: GLOSSARY.md");
  });

  test("warns about an orphaned worktree-agent scaffold branch without failing", async () => {
    runGit(fixture.repo, "branch", "worktree-agent-gone");
    await run([]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("Orphaned worktree-agent-* scaffold branches");
    expect(fixture.logs.join("\n")).toContain("worktree-agent-gone");
  });

  test("fails with a clear message when every worker slot is held by a live run", async () => {
    fixture.writeConfig({ concurrency: { maxLiveWorkers: 1 } });
    runGit(fixture.repo, "commit", "-q", "-am", "config");
    const anchor = fixture.claudePid();
    expect(await acquireSlot(1, "holder-run", anchor, "CLA-1")).toBe(0);
    await run([]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("No free worker slots at all: 0 free out of 1");
  });

  test("warns when fewer slots are free than a wave needs", async () => {
    fixture.writeConfig({ concurrency: { maxLiveWorkers: 2, waveSize: 4 } });
    runGit(fixture.repo, "commit", "-q", "-am", "config");
    const anchor = fixture.claudePid();
    expect(await acquireSlot(2, "holder-run", anchor, "CLA-1")).toBe(0);
    await run([]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain(
      "only 1/2 worker slot(s) free — this wave can dispatch at most 1 of its usual 4",
    );
    expect(fixture.logs.join("\n")).toContain("1/2 worker slots free");
  });

  test("blocks dispatch on an unusable tracker dependency unless skipped", async () => {
    fixture.writeConfig({ tracker: { kind: "github" } });
    runGit(fixture.repo, "commit", "-q", "-am", "config");
    Reflect.deleteProperty(process.env, "EMET_SKIP_DEPENDENCY_CHECKS");
    const gitOnly = path.join(fixture.home, "git-only");
    mkdirSync(gitOnly, { recursive: true });
    symlinkSync(realpathSync("/usr/bin/git"), path.join(gitOnly, "git"));
    process.env.PATH = gitOnly;
    await run([]);
    expect(process.exitCode).toBe(1);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("gh CLI not found on PATH");
  });
});

describe("preflight run (worktree entries)", () => {
  const fixture = useFixture();

  test("classifies every worktree shape into the right bucket", async () => {
    const deadReason = fixture.lockReason("run-dead", "CLA-1", IMPOSSIBLE_PID);
    fixture.addWorktree("dead", "worktree-agent-dead", deadReason);

    const anchor = fixture.claudePid();
    fixture.addWorktree(
      "live",
      "worktree-agent-live",
      fixture.lockReason("run-live", "CLA-3", anchor),
    );

    fixture.addWorktree(
      "closed",
      "worktree-agent-closed",
      fixture.lockReason("run-closed", "CLA-4", anchor),
    );
    await markRunClosed("run-closed");

    const detached = path.join(fixture.repo, ".claude", "worktrees", "agent-detached");
    runGit(fixture.repo, "worktree", "add", "-q", "--detach", detached, "main");

    fixture.addWorktree("foreign", "feature-foreign");
    fixture.addWorktree("unowned", "ticket-9-unowned");

    await run(["--run", "run-me"]);

    const output = [...fixture.logs, ...fixture.errors].join("\n");
    expect(output).toContain("agent-dead (worktree-agent-dead): dead — reclaimable");
    expect(output).toContain("agent-live (worktree-agent-live): live — owned by run run-live");
    expect(output).toContain("agent-closed (worktree-agent-closed): closed — run run-closed");
    expect(output).toContain("agent-foreign (feature-foreign): foreign worktree");
    expect(output).toContain("agent-unowned (ticket-9-unowned): ");
    expect(output).toContain("agent-detached: detached, no branch");
    expect(process.exitCode).toBe(1);
  });

  test("warns, without failing, about another run's detached worktree", async () => {
    const directory = path.join(fixture.repo, ".claude", "worktrees", "agent-theirs");
    runGit(fixture.repo, "worktree", "add", "-q", "--detach", directory, "main");
    const reason = fixture.lockReason("run-other", "CLA-13", IMPOSSIBLE_PID);
    runGit(fixture.repo, "worktree", "lock", "--reason", reason, directory);
    await run(["--run", "run-me"]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain(
      "agent-theirs: detached, no branch — owned by run run-other",
    );
  });

  test("still fails on this run's own detached worktree", async () => {
    const directory = path.join(fixture.repo, ".claude", "worktrees", "agent-own");
    runGit(fixture.repo, "worktree", "add", "-q", "--detach", directory, "main");
    const reason = fixture.lockReason("run-me", "CLA-14", IMPOSSIBLE_PID);
    runGit(fixture.repo, "worktree", "lock", "--reason", reason, directory);
    await run(["--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("agent-own: detached, no branch");
  });

  test("fails on this run's own live leftover and names the cleanup command", async () => {
    const anchor = fixture.claudePid();
    fixture.addWorktree(
      "mine",
      "worktree-agent-mine",
      fixture.lockReason("run-me", "CLA-5", anchor),
    );
    await run(["--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain('run "emet cleanup --run run-me" to clear it');
  });

  test("reports a landed-clean unowned worktree as safe to clean", async () => {
    fixture.addWorktree("merged", "ticket-12-merged");
    await run([]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("agent-merged (ticket-12-merged)");
  });
});

describe("preflight run (failure exits)", () => {
  const fixture = useFixture();

  test("exits 2 outside a git repository", async () => {
    const outside = realpathSync(mkdtempSync(path.join(tmpdir(), "preflight-outside-")));
    process.chdir(outside);
    try {
      await run([]);
    } finally {
      process.chdir(fixture.repo);
      rmSync(outside, { recursive: true, force: true });
    }
    expect(process.exitCode).toBe(2);
    expect(fixture.errors.join("\n")).toContain("not inside a git repository");
  });

  test("exits 2 when emet.config.json is missing", async () => {
    rmSync(path.join(fixture.repo, "emet.config.json"));
    await run([]);
    expect(process.exitCode).toBe(2);
    expect(fixture.errors.join("\n")).toContain("emet init");
  });

  test("exits 1 and prints the error for an unexpected failure", async () => {
    const blocker = path.join(fixture.stateDir, "not-a-directory");
    writeFileSync(blocker, "file");
    process.env.EMET_STATE_DIR = blocker;
    await run([]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors).toHaveLength(1);
    expect(String(fixture.errors[0])).toMatch(/ENOTDIR|EEXIST|not a directory/i);
  });
});

describe("preflight run --post-dispatch", () => {
  const fixture = useFixture();

  test("without --run passes on a clean repo and says it is not scoped", async () => {
    await run(["--post-dispatch"]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("no --run given, so not scoped to any one dispatch");
  });

  test("without --run fails on an unlocked agent worktree past the deadline", async () => {
    const directory = fixture.addWorktree("stray", "worktree-agent-stray");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(directory, old, old);
    await run(["--post-dispatch"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("emet preflight --post-dispatch failed");
  });

  test("with --run and no expectation data flags the lack of data when worktrees exist", async () => {
    const anchor = fixture.claudePid();
    fixture.addWorktree(
      "other",
      "ticket-7-other",
      fixture.lockReason("run-other", "CLA-7", anchor),
    );
    await run(["--post-dispatch", "--run", "run-me"]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("0 of run run-me's worktree(s) were attributed");
  });

  test("with --run reports the checked count when this run's worktrees are present", async () => {
    const anchor = fixture.claudePid();
    fixture.addWorktree("mine", "ticket-8-mine", fixture.lockReason("run-me", "CLA-8", anchor));
    await run(["--post-dispatch", "--run", "run-me", "--expect", "1"]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("1 of run run-me's worktree(s) checked");
  });

  test("fails when --expect exceeds the attributed worktrees and no candidate exists", async () => {
    await run(["--post-dispatch", "--run", "run-me", "--expect", "2"]);
    expect(process.exitCode).toBe(1);
    const output = fixture.errors.join("\n");
    expect(output).toContain("Expected 2 locked worktree(s) for run run-me");
    expect(output).toContain("No unlocked candidate worktrees were found either");
  });

  test("names the unlocked candidate past the deadline when a worktree is missing", async () => {
    const directory = fixture.addWorktree("stray", "worktree-agent-stray");
    const old = new Date(Date.now() - 10 * 60_000);
    utimesSync(directory, old, old);
    await run(["--post-dispatch", "--run", "run-me", "--expect", "1"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("may be the missing one(s)");
  });

  test("fails when a worktree's branch does not match its own lock's ticket", async () => {
    const anchor = fixture.claudePid();
    fixture.addWorktree(
      "wrong",
      "worktree-agent-wrong",
      fixture.lockReason("run-me", "CLA-6", anchor),
    );
    await run(["--post-dispatch", "--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("but its own lock names ticket CLA-6");
  });

  test("derives the expected tickets from this run's slot holdings", async () => {
    const anchor = fixture.claudePid();
    expect(await acquireSlot(4, "run-me", anchor, "CLA-9")).toBe(0);
    await run(["--post-dispatch", "--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    const output = fixture.errors.join("\n");
    expect(output).toContain("(tickets: CLA-9; missing: CLA-9)");
    expect(output).toContain("Expected 1 locked worktree(s) for run run-me");
  });

  test("fails when a claimed ticket's worktree directory was removed", async () => {
    const anchor = fixture.claudePid();
    expect(await didReserveTicket("run-me", anchor, "CLA-10")).toBe(true);
    const directory = fixture.addWorktree(
      "gone",
      "ticket-10-gone",
      fixture.lockReason("run-me", "CLA-10", anchor),
    );
    rmSync(directory, { recursive: true, force: true });
    await run(["--post-dispatch", "--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    const output = fixture.errors.join("\n");
    expect(output).toContain("CLA-10");
    expect(output).toContain(directory);
    expect(output).toContain("re-dispatch");
  });

  test("fails when a slot-holding ticket's worktree directory was removed", async () => {
    const anchor = fixture.claudePid();
    expect(await acquireSlot(4, "run-me", anchor, "CLA-11")).toBe(0);
    const directory = fixture.addWorktree(
      "vanished",
      "ticket-11-vanished",
      fixture.lockReason("run-me", "CLA-11", anchor),
    );
    rmSync(directory, { recursive: true, force: true });
    await run(["--post-dispatch", "--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toMatch(/CLA-11 .*re-dispatch/);
  });

  test("ignores a removed worktree whose ticket holds no claim or slot", async () => {
    const anchor = fixture.claudePid();
    const directory = fixture.addWorktree(
      "landed",
      "ticket-12-landed",
      fixture.lockReason("run-me", "CLA-12", anchor),
    );
    rmSync(directory, { recursive: true, force: true });
    await run(["--post-dispatch", "--run", "run-me"]);
    expect(process.exitCode).toBe(0);
    expect(fixture.errors.join("\n")).not.toContain("re-dispatch");
  });

  test("--wait passes once a worker that had not checked out its branch does", async () => {
    const anchor = fixture.claudePid();
    const directory = fixture.addWorktree(
      "slow",
      "worktree-agent-slow",
      fixture.lockReason("run-me", "CLA-8", anchor),
    );
    const checkout = Bun.sleep(1000).then(() =>
      runGit(directory, "checkout", "-q", "-b", "ticket-8-slow"),
    );
    await run(["--post-dispatch", "--wait", "--run", "run-me", "--expect", "1"]);
    await checkout;
    expect(fixture.errors).toEqual([]);
    expect(process.exitCode).toBe(0);
    expect(fixture.logs.join("\n")).toContain("1 of run run-me's worktree(s) checked");
  });

  test("--wait fails at once on a mismatch that no bootstrap step would fix", async () => {
    const anchor = fixture.claudePid();
    fixture.addWorktree("wrong", "ticket-9-wrong", fixture.lockReason("run-me", "CLA-6", anchor));
    await run(["--post-dispatch", "--wait", "--run", "run-me"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("but its own lock names ticket CLA-6");
  });
});

describe("preflight run (spec branch Phase 5 records)", () => {
  const fixture = useFixture();

  function commitAdr(name: string): void {
    mkdirSync(path.join(fixture.repo, "docs", "adr"), { recursive: true });
    writeFileSync(path.join(fixture.repo, "docs", "adr", name), "adr");
    runGit(fixture.repo, "add", "-A");
    runGit(fixture.repo, "commit", "-q", "-m", name);
  }

  function useLandingUnit(unit: "spec" | "wave"): void {
    fixture.writeConfig({ landing: { mode: "merge", unit } });
    runGit(fixture.repo, "commit", "-q", "--allow-empty", "-am", "config");
  }

  test("accepts an ADR integrated by a no-ff merge on spec/42", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42-w1");
    commitAdr("0001-x.md");
    runGit(fixture.repo, "switch", "-q", "spec/42");
    runGit(fixture.repo, "merge", "-q", "--no-ff", "-m", "integrate", "spec/42-w1");
    await run(["--run", "emet42w1135700"]);
    expect(fixture.errors.join("\n")).not.toContain("Phase 5 records");
  });

  test("reports an ADR committed directly on spec/42", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    commitAdr("0001-x.md");
    await run(["--approval", "spec42"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain(
      "Phase 5 records were committed directly on spec/42: docs/adr/0001-x.md — land them on main and run `emet spec-branch sync --spec 42`.",
    );
  });

  test("reports an untracked ADR on spec/42", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    mkdirSync(path.join(fixture.repo, "docs", "adr"), { recursive: true });
    writeFileSync(path.join(fixture.repo, "docs", "adr", "0002-y.md"), "adr");
    await run(["--run", "emet42w1135700"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain(
      "Phase 5 records differ from spec/42: docs/adr/0002-y.md — commit them through a wave or discard them.",
    );
  });

  function integrateAdrOnSpecBranch(): void {
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42-w1");
    commitAdr("0001-x.md");
    runGit(fixture.repo, "switch", "-q", "spec/42");
    runGit(fixture.repo, "merge", "-q", "--no-ff", "-m", "integrate", "spec/42-w1");
  }

  test("accepts earlier waves' records at the spec tip from another checkout", async () => {
    useLandingUnit("spec");
    integrateAdrOnSpecBranch();
    runGit(fixture.repo, "switch", "-q", "-c", "coordinator");
    await run(["--run", "emet42w2135700"]);
    expect(fixture.errors.join("\n")).not.toContain("Phase 5 records");
  });

  test("reports only the record that differs from the spec tip in another checkout", async () => {
    useLandingUnit("spec");
    integrateAdrOnSpecBranch();
    runGit(fixture.repo, "switch", "-q", "-c", "coordinator");
    writeFileSync(path.join(fixture.repo, "docs", "adr", "0002-y.md"), "adr");
    await run(["--run", "emet42w2135700"]);
    expect(fixture.errors.join("\n")).toContain(
      "Phase 5 records are not on main: docs/adr/0002-y.md —",
    );
  });

  test("reports a record committed directly on spec/42 from another checkout", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    commitAdr("0001-x.md");
    runGit(fixture.repo, "switch", "-q", "-c", "coordinator");
    await run(["--run", "emet42w2135700"]);
    expect(fixture.errors.join("\n")).toContain(
      "Phase 5 records were committed directly on spec/42: docs/adr/0001-x.md",
    );
  });

  test("keeps the trunk comparison under landing.unit wave", async () => {
    useLandingUnit("wave");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    commitAdr("0001-x.md");
    await run(["--run", "emet42w1135700"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("Phase 5 records are not on main");
  });

  test("keeps the trunk comparison on a wave branch and without a run", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42-w2");
    commitAdr("0001-x.md");
    await run(["--run", "emet42w2135700"]);
    expect(fixture.errors.join("\n")).toContain("Phase 5 records are not on main");
    fixture.errors.length = 0;
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    await run([]);
    expect(fixture.errors.join("\n")).toContain("Phase 5 records are not on main");
  });

  test("fails when spec/42 is ahead of HEAD, with a fix that works while another worktree holds it", async () => {
    useLandingUnit("spec");
    integrateAdrOnSpecBranch();
    runGit(fixture.repo, "switch", "-q", "main");
    const holder = path.join(mkdtempSync(path.join(tmpdir(), "preflight-holder-")), "spec");
    runGit(fixture.repo, "worktree", "add", "-q", holder, "spec/42");
    await run(["--run", "emet42w2135700"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain(
      "HEAD (main) is not at the tip of spec/42 — dispatch from the spec tip so workers contain earlier waves. Fix: git switch --detach spec/42",
    );
    runGit(fixture.repo, "switch", "-q", "--detach", "spec/42");
    fixture.errors.length = 0;
    await run(["--run", "emet42w2135700"]);
    expect(fixture.errors.join("\n")).not.toContain("tip of spec/42");
  });

  test("fails when HEAD is ahead of spec/42", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "branch", "spec/42");
    runGit(fixture.repo, "commit", "-q", "--allow-empty", "-m", "ahead");
    await run(["--run", "emet42w1135700"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("HEAD (main) is not at the tip of spec/42");
  });

  test("ignores the spec tip under landing.unit wave", async () => {
    useLandingUnit("wave");
    runGit(fixture.repo, "branch", "spec/42");
    runGit(fixture.repo, "commit", "-q", "--allow-empty", "-m", "ahead");
    await run(["--run", "emet42w1135700"]);
    expect(fixture.errors.join("\n")).not.toContain("tip of spec/42");
  });

  test("names spec-branch sync when trunk moved past spec/42", async () => {
    useLandingUnit("spec");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    runGit(fixture.repo, "switch", "-q", "main");
    runGit(fixture.repo, "commit", "-q", "--allow-empty", "-m", "trunk moves");
    runGit(fixture.repo, "switch", "-q", "spec/42");
    await run(["--run", "emet42w1135700"]);
    expect(process.exitCode).toBe(1);
    expect(fixture.errors.join("\n")).toContain("Fix: emet spec-branch sync --spec 42");
  });

  test("compares against the remote trunk under landing.mode pr", async () => {
    const remote = mkdtempSync(path.join(tmpdir(), "preflight-remote-"));
    runGit(remote, "init", "-q", "--bare", "-b", "main");
    runGit(fixture.repo, "remote", "add", "origin", remote);
    fixture.writeConfig({ landing: { mode: "pr", unit: "spec" } });
    runGit(fixture.repo, "commit", "-q", "--allow-empty", "-am", "config");
    runGit(fixture.repo, "push", "-q", "origin", "main");
    runGit(fixture.repo, "fetch", "-q", "origin");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42");
    runGit(fixture.repo, "switch", "-q", "-c", "spec/42-w1");
    commitAdr("0001-x.md");
    runGit(fixture.repo, "switch", "-q", "spec/42");
    runGit(fixture.repo, "merge", "-q", "--no-ff", "-m", "integrate", "spec/42-w1");
    await run(["--run", "emet42w1135700"]);
    expect(fixture.errors.join("\n")).not.toContain("Phase 5 records");
    commitAdr("0002-y.md");
    await run(["--run", "emet42w1135700"]);
    expect(fixture.errors.join("\n")).toContain(
      "Phase 5 records were committed directly on spec/42: docs/adr/0002-y.md — land them on origin/main and run `emet spec-branch sync --spec 42`.",
    );
  });
});
