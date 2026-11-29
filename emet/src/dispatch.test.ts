import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
  realpathSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { didReserveTicket } from "./claims";
import { currentPidNamespace, readCodexState } from "./codex-process";
import { EXIT_BASE_CHECK_FAILED, EXIT_WAIT_TIMEOUT, run, type DispatchDeps } from "./dispatch";
import { askQuestion } from "./mailbox";
import { isObject } from "./narrow";
import { writeResult } from "./results";
import { acquireSlot } from "./slots";

const FAKE = path.resolve(import.meta.dir, "../../tools/fixtures/fake-codex/codex");
const LIVE_PID = 424_242;
const RUN = "run-a";
const TICKET = "AO-1";
const ALIVE = { isAnchorAliveFn: (pid: number) => pid === LIVE_PID };
const SURFACES = ["src/**"];

let temp: string;
let repo: string;
let forgeDirectory: string;
let slotsDirectory: string;
let sourceHome: string;
let logFile: string;
let baseline: string;

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", ...args], { cwd });
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
  return result.stdout.toString().trim();
}

function deps(script: Record<string, unknown> = {}): DispatchDeps {
  const scriptFile = path.join(temp, "script.json");
  writeFileSync(scriptFile, JSON.stringify(script));
  return {
    forgeDirectory,
    slotsDirectory,
    sourceHome,
    cachePath: path.join(temp, "no-models-cache.json"),
    executable: FAKE,
    env: { FAKE_CODEX_LOG: logFile, FAKE_CODEX_SCRIPT: scriptFile },
  };
}

function writeDispatchRecord(commit: string): void {
  const file = path.join(repo, ".git", ".emet", "runs", RUN, "dispatch", `${TICKET}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ baseline: commit, surfaces: [] }));
}

async function claimAndSlot(): Promise<void> {
  await didReserveTicket(RUN, LIVE_PID, TICKET, forgeDirectory, ALIVE, SURFACES);
  await acquireSlot(2, RUN, LIVE_PID, TICKET, slotsDirectory, ALIVE);
}

function dispatchArguments(extra: string[] = []): string[] {
  const promptFile = path.join(temp, "prompt.md");
  writeFileSync(promptFile, "do the ticket");
  return [
    "--role",
    "worker",
    "--run",
    RUN,
    "--ticket",
    TICKET,
    "--prompt-file",
    promptFile,
    "--root",
    repo,
    ...extra,
  ];
}

function readFirstInvocation(): { argv: string[]; codexHome: unknown } {
  const parsed: unknown = JSON.parse(readFileSync(logFile, "utf8").trim().split("\n")[0] ?? "{}");
  if (!isObject(parsed) || !Array.isArray(parsed.argv)) throw new Error("bad fake log");
  const env = isObject(parsed.env) ? parsed.env : {};
  return { argv: parsed.argv.map(String), codexHome: env.CODEX_HOME };
}

async function waitUntil(condition: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100 && !condition(); attempt++) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- polling on purpose
    await Bun.sleep(50);
  }
  if (!condition()) throw new Error("condition not met in time");
}

beforeEach(() => {
  temp = mkdtempSync(path.join(os.tmpdir(), "emet-dispatch-"));
  repo = path.join(temp, "repo");
  forgeDirectory = path.join(temp, "forge");
  slotsDirectory = path.join(temp, "slots");
  sourceHome = path.join(temp, "codex-source");
  logFile = path.join(temp, "fake.log");
  mkdirSync(repo);
  mkdirSync(sourceHome);
  mkdirSync(slotsDirectory);
  writeFileSync(path.join(sourceHome, "auth.json"), "{}");
  git(repo, "init", "-q", "-b", "develop");
  git(
    repo,
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@t",
    "commit",
    "-q",
    "--allow-empty",
    "-m",
    "init",
  );
  baseline = git(repo, "rev-parse", "HEAD");
  writeDispatchRecord(baseline);
});

afterEach(() => {
  rmSync(temp, { recursive: true, force: true });
});

describe("dispatch worker", () => {
  test("creates the worktree, lock, overlay, rules and state, and starts the fake", async () => {
    await claimAndSlot();
    const before = readdirSync(sourceHome);
    expect(await run(dispatchArguments(), deps())).toBe(0);

    const worktree = path.join(repo, ".emet", "worktrees", `agent-${TICKET}`);
    expect(git(worktree, "rev-parse", "HEAD")).toBe(baseline);
    expect(git(worktree, "rev-parse", "--abbrev-ref", "HEAD")).toBe(`worktree-agent-${TICKET}`);
    expect(git(repo, "worktree", "list", "--porcelain")).toContain(
      `locked emet run=${RUN} ticket=${TICKET} anchor=${LIVE_PID}`,
    );

    const home = path.join(repo, ".emet", "runs", RUN, "codex-home");
    const rules = readFileSync(path.join(home, "rules", "default.rules"), "utf8");
    expect(rules).toContain('pattern = ["git", "push"], decision = "forbidden"');
    expect(existsSync(path.join(home, "hooks.json"))).toBe(true);

    const stateFile = path.join(
      repo,
      ".git",
      ".emet",
      "runs",
      RUN,
      "codex",
      `${TICKET}.state.json`,
    );
    expect(readCodexState(stateFile)?.pid).toBeGreaterThan(0);

    await waitUntil(() => existsSync(logFile));
    const logged = readFirstInvocation();
    const argv = logged.argv;
    expect(argv.slice(0, 3)).toEqual(["exec", "-C", worktree]);
    expect(argv).toContain("model_reasoning_effort=medium");
    expect(argv[argv.indexOf("-s") + 1]).toBe("danger-full-access");
    expect(argv).toContain("--json");
    expect(argv).toContain("--dangerously-bypass-hook-trust");
    expect(argv.at(-1)).toBe("do the ticket");
    expect(argv).not.toContain("ultra");
    expect(logged.codexHome).toBe(home);
    expect(readdirSync(sourceHome)).toEqual(before);
  });

  test("records and prints the thread id as the worker identity", async () => {
    await claimAndSlot();
    const log = spyOn(console, "log").mockReturnValue(undefined);
    const code = await run(
      dispatchArguments(),
      deps({ lines: [{ type: "thread.started", thread_id: "th-7" }] }),
    );
    const printed = String(log.mock.calls.at(-1)?.[0]);
    log.mockRestore();
    expect(code).toBe(0);
    expect(printed).toContain(`dispatched ${TICKET}: pid `);
    expect(printed).toContain("thread th-7");
    const stateFile = path.join(
      repo,
      ".git",
      ".emet",
      "runs",
      RUN,
      "codex",
      `${TICKET}.state.json`,
    );
    const state = readCodexState(stateFile);
    expect(state?.threadId).toBe("th-7");
    const jsonlDirectory = path.join(repo, ".git", ".emet", "runs", RUN, "codex");
    expect(path.join(realpathSync(path.dirname(state?.jsonlPath ?? "")), `${TICKET}.jsonl`)).toBe(
      path.join(realpathSync(jsonlDirectory), `${TICKET}.jsonl`),
    );
  });

  test("passes a configured workspace-write sandbox", async () => {
    writeFileSync(
      path.join(repo, "emet.config.json"),
      JSON.stringify({ agentHost: "codex", codex: { sandbox: "workspace-write" } }),
    );
    await claimAndSlot();
    expect(await run(dispatchArguments(), deps())).toBe(0);
    await waitUntil(() => existsSync(logFile));
    const { argv } = readFirstInvocation();
    expect(argv[argv.indexOf("-s") + 1]).toBe("workspace-write");
  });

  test("passes --model and --effort overrides and refuses ultra", async () => {
    await claimAndSlot();
    const errors = spyOn(console, "error").mockReturnValue(undefined);
    expect(await run(dispatchArguments(["--effort", "ultra"]), deps())).toBe(2);
    errors.mockRestore();
    expect(existsSync(path.join(repo, ".emet", "worktrees"))).toBe(false);

    expect(await run(dispatchArguments(["--model", "m-x", "--effort", "low"]), deps())).toBe(0);
    await waitUntil(() => existsSync(logFile));
    const { argv } = readFirstInvocation();
    expect(argv).toContain("m-x");
    expect(argv).toContain("model_reasoning_effort=low");
  });

  test("exits 1 and creates nothing without a claim or a slot", async () => {
    const errors = spyOn(console, "error").mockReturnValue(undefined);
    expect(await run(dispatchArguments(), deps())).toBe(1);
    await didReserveTicket(RUN, LIVE_PID, TICKET, forgeDirectory, ALIVE);
    expect(await run(dispatchArguments(), deps())).toBe(1);
    errors.mockRestore();
    expect(existsSync(path.join(repo, ".emet", "worktrees"))).toBe(false);
    expect(existsSync(path.join(repo, ".emet", "runs", RUN, "codex-home"))).toBe(false);
  });

  test("exits 1 and creates nothing when the claim has no surfaces", async () => {
    await didReserveTicket(RUN, LIVE_PID, TICKET, forgeDirectory, ALIVE);
    await acquireSlot(2, RUN, LIVE_PID, TICKET, slotsDirectory, ALIVE);
    const errors = spyOn(console, "error").mockReturnValue(undefined);
    expect(await run(dispatchArguments(), deps())).toBe(1);
    const message = String(errors.mock.calls.at(-1)?.[0]);
    errors.mockRestore();
    expect(message).toContain("--surfaces");
    expect(existsSync(path.join(repo, ".emet", "worktrees"))).toBe(false);
  });

  test("exits 42 when the baseline is not a commit", async () => {
    await claimAndSlot();
    writeDispatchRecord("0".repeat(40));
    const errors = spyOn(console, "error").mockReturnValue(undefined);
    expect(await run(dispatchArguments(), deps())).toBe(EXIT_BASE_CHECK_FAILED);
    errors.mockRestore();
    expect(existsSync(path.join(repo, ".emet", "worktrees"))).toBe(false);
  });
});

describe("dispatch --wait", () => {
  test("prints the recorded result status once the worker exits", async () => {
    await claimAndSlot();
    expect(await run(dispatchArguments(), deps())).toBe(0);
    writeResult(path.join(repo, ".git", ".emet", "runs", RUN, "results"), TICKET, {
      status: "DONE",
      reportPath: "r.md",
      risk: "Risk: none",
    });
    const log = spyOn(console, "log").mockReturnValue(undefined);
    const code = await run(["--wait", "--run", RUN, "--ticket", TICKET, "--root", repo]);
    expect(code).toBe(0);
    expect(log.mock.calls.at(-1)?.[0]).toBe("DONE");
    log.mockRestore();
  });

  test("exits 124 on timeout while the worker is still running", async () => {
    await claimAndSlot();
    const sleeper = Bun.spawn(["sleep", "30"]);
    const stateFile = path.join(
      repo,
      ".git",
      ".emet",
      "runs",
      RUN,
      "codex",
      `${TICKET}.state.json`,
    );
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ pid: sleeper.pid }));
    const errors = spyOn(console, "error").mockReturnValue(undefined);
    const code = await run([
      "--wait",
      "--run",
      RUN,
      "--ticket",
      TICKET,
      "--timeout",
      "0",
      "--root",
      repo,
    ]);
    errors.mockRestore();
    sleeper.kill();
    expect(code).toBe(EXIT_WAIT_TIMEOUT);
  });

  function seedForeignWorker(): { jsonlPath: string; stateFile: string } {
    const codexDir = path.join(repo, ".git", ".emet", "runs", RUN, "codex");
    mkdirSync(codexDir, { recursive: true });
    const jsonlPath = path.join(codexDir, `${TICKET}.jsonl`);
    const stateFile = path.join(codexDir, `${TICKET}.state.json`);
    writeFileSync(jsonlPath, `${JSON.stringify({ type: "thread.started", thread_id: "th-3" })}\n`);
    const old = Date.now() / 1000 - 3600;
    utimesSync(jsonlPath, old, old);
    writeFileSync(
      stateFile,
      JSON.stringify({
        pid: process.pid,
        threadId: null,
        startedAt: new Date(0).toISOString(),
        jsonlPath,
        cwd: repo,
        pidNamespace: "pid:[foreign]",
      }),
    );
    return { jsonlPath, stateFile };
  }

  const waitArguments = ["--wait", "--run", RUN, "--ticket", TICKET, "--timeout", "5", "--root"];

  test.skipIf(currentPidNamespace() === null)(
    "a silent worker whose pid is from another namespace is stalled, not running",
    async () => {
      const { stateFile } = seedForeignWorker();
      const errors = spyOn(console, "error").mockReturnValue(undefined);
      expect(await run([...waitArguments, repo])).toBe(1);
      expect(String(errors.mock.calls.at(-1)?.[0])).toContain("stalled");
      errors.mockRestore();
      expect(readCodexState(stateFile)?.threadId).toBe("th-3");
    },
  );

  test("turn.completed in the jsonl ends the wait whatever the pid", async () => {
    const { jsonlPath } = seedForeignWorker();
    appendFileSync(jsonlPath, `${JSON.stringify({ type: "turn.completed" })}\n`);
    writeResult(path.join(repo, ".git", ".emet", "runs", RUN, "results"), TICKET, {
      status: "DONE",
      reportPath: "r.md",
      risk: "Risk: none",
    });
    const log = spyOn(console, "log").mockReturnValue(undefined);
    expect(await run([...waitArguments, repo])).toBe(0);
    expect(log.mock.calls.at(-1)?.[0]).toBe("DONE");
    log.mockRestore();
  });

  function seedLiveWorker(): { sleeper: Bun.Subprocess } {
    const sleeper = Bun.spawn(["sleep", "30"]);
    const stateFile = path.join(
      repo,
      ".git",
      ".emet",
      "runs",
      RUN,
      "codex",
      `${TICKET}.state.json`,
    );
    mkdirSync(path.dirname(stateFile), { recursive: true });
    writeFileSync(stateFile, JSON.stringify({ pid: sleeper.pid }));
    return { sleeper };
  }

  test("reports a question from a live worker instead of waiting or stalling", async () => {
    const { sleeper } = seedLiveWorker();
    askQuestion(RUN, TICKET, "which shape?", { commonDirectory: path.join(repo, ".git") });
    const log = spyOn(console, "log").mockReturnValue(undefined);
    const code = await run([...waitArguments, repo]);
    const printed = String(log.mock.calls.at(-1)?.[0]);
    log.mockRestore();
    sleeper.kill();
    expect(code).toBe(0);
    expect(printed).toBe(`question ${TICKET} 1`);
  });

  test("a done result wins over an open question", async () => {
    const { sleeper } = seedLiveWorker();
    askQuestion(RUN, TICKET, "which shape?", { commonDirectory: path.join(repo, ".git") });
    writeResult(path.join(repo, ".git", ".emet", "runs", RUN, "results"), TICKET, {
      status: "DONE",
      reportPath: "r.md",
      risk: "Risk: none",
    });
    const log = spyOn(console, "log").mockReturnValue(undefined);
    const code = await run([...waitArguments, repo]);
    const printed = String(log.mock.calls.at(-1)?.[0]);
    log.mockRestore();
    sleeper.kill();
    expect(code).toBe(0);
    expect(printed).toBe("DONE");
  });

  test.skipIf(currentPidNamespace() === null)(
    "a silent foreign-namespace worker with an open question is not stalled",
    async () => {
      seedForeignWorker();
      askQuestion(RUN, TICKET, "q", { commonDirectory: path.join(repo, ".git") });
      const log = spyOn(console, "log").mockReturnValue(undefined);
      expect(await run([...waitArguments, repo])).toBe(0);
      expect(String(log.mock.calls.at(-1)?.[0])).toBe(`question ${TICKET} 1`);
      log.mockRestore();
    },
  );

  test("exits 1 when nothing was dispatched", async () => {
    const errors = spyOn(console, "error").mockReturnValue(undefined);
    expect(await run(["--wait", "--run", RUN, "--ticket", TICKET, "--root", repo])).toBe(1);
    errors.mockRestore();
  });
});

async function failure(argv: string[], dispatchDeps?: DispatchDeps) {
  const errors = spyOn(console, "error").mockReturnValue(undefined);
  const code = await run(argv, dispatchDeps ?? deps());
  const messages = errors.mock.calls.map((call) => String(call[0])).join("\n");
  errors.mockRestore();
  return { code, messages };
}

function seedState(pid: number): void {
  const stateFile = path.join(repo, ".git", ".emet", "runs", RUN, "codex", `${TICKET}.state.json`);
  mkdirSync(path.dirname(stateFile), { recursive: true });
  writeFileSync(stateFile, JSON.stringify({ pid }));
}

describe("dispatch worker refusals", () => {
  test("rejects a run or ticket id that is not a plain identifier with exit 2", async () => {
    const { code, messages } = await failure(
      dispatchArguments().map((value) => (value === TICKET ? "AO-1/../x" : value)),
    );
    expect(code).toBe(2);
    expect(messages).toContain("invalid run or ticket id");
  });

  test("rejects a role other than worker with exit 2", async () => {
    const { code, messages } = await failure(
      dispatchArguments().map((value) => (value === "worker" ? "reviewer" : value)),
    );
    expect(code).toBe(2);
    expect(messages).toContain("--role must be worker");
  });

  test("exits 1 without a slot held for a claimed ticket", async () => {
    await didReserveTicket(RUN, LIVE_PID, TICKET, forgeDirectory, ALIVE, SURFACES);
    const { code, messages } = await failure(dispatchArguments());
    expect(code).toBe(1);
    expect(messages).toContain(`no slot held for ${TICKET}`);
  });

  test("exits 1 when the dispatch record is missing", async () => {
    await claimAndSlot();
    rmSync(path.join(repo, ".git", ".emet", "runs", RUN, "dispatch", `${TICKET}.json`));
    const { code, messages } = await failure(dispatchArguments());
    expect(code).toBe(1);
    expect(messages).toContain("no dispatch record");
    expect(existsSync(path.join(repo, ".emet", "worktrees"))).toBe(false);
  });

  test("exits 1 when the dispatch record has no baseline", async () => {
    await claimAndSlot();
    writeFileSync(
      path.join(repo, ".git", ".emet", "runs", RUN, "dispatch", `${TICKET}.json`),
      JSON.stringify({ surfaces: [] }),
    );
    const { code, messages } = await failure(dispatchArguments());
    expect(code).toBe(1);
    expect(messages).toContain("has no baseline");
  });

  test("exits 1 when the worktree directory already exists", async () => {
    await claimAndSlot();
    mkdirSync(path.join(repo, ".emet", "worktrees", `agent-${TICKET}`), { recursive: true });
    const { code, messages } = await failure(dispatchArguments());
    expect(code).toBe(1);
    expect(messages).toContain("worktree already exists");
  });

  test("reports a substituted model when the models cache lacks the configured one", async () => {
    await claimAndSlot();
    const cachePath = path.join(temp, "empty-models-cache.json");
    writeFileSync(cachePath, JSON.stringify({ models: [] }));
    const { code, messages } = await failure(dispatchArguments(), { ...deps(), cachePath });
    expect(code).toBe(0);
    expect(messages).toContain("substituted");
  });

  test("an unexpected failure exits 1 with its message", async () => {
    await claimAndSlot();
    const { code, messages } = await failure(dispatchArguments(), {
      ...deps(),
      sourceHome: repo,
    });
    expect(code).toBe(1);
    expect(messages).toContain("refusing to build a run home inside the source Codex home");
  });
});

describe("dispatch --wait refusals and polling", () => {
  test("rejects an invalid run or ticket id with exit 2", async () => {
    const { code, messages } = await failure([
      "--wait",
      "--run",
      "bad run",
      "--ticket",
      TICKET,
      "--root",
      repo,
    ]);
    expect(code).toBe(2);
    expect(messages).toContain("invalid run or ticket id");
  });

  test("rejects a negative or non-numeric timeout with exit 2", async () => {
    const base = ["--wait", "--run", RUN, "--ticket", TICKET, "--root", repo, "--timeout"];
    const negative = await failure([...base, "-5"]);
    expect(negative.code).toBe(2);
    expect(negative.messages).toContain("invalid --timeout");
    const text = await failure([...base, "soon"]);
    expect(text.code).toBe(2);
  });

  test("a worker that exited without recording a result exits 1", async () => {
    seedState(2_147_483_646);
    const { code, messages } = await failure([
      "--wait",
      "--run",
      RUN,
      "--ticket",
      TICKET,
      "--root",
      repo,
    ]);
    expect(code).toBe(1);
    expect(messages).toContain("exited without a recorded result");
  });

  test("keeps polling a live worker until the timeout", async () => {
    const sleeper = Bun.spawn(["sleep", "30"]);
    seedState(sleeper.pid);
    const startedAt = Date.now();
    const { code, messages } = await failure([
      "--wait",
      "--run",
      RUN,
      "--ticket",
      TICKET,
      "--timeout",
      "1",
      "--root",
      repo,
    ]);
    sleeper.kill();
    expect(code).toBe(EXIT_WAIT_TIMEOUT);
    expect(messages).toContain("timed out");
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(900);
  });
});

describe("dispatch stub", () => {
  test("prints usage and exits 2", async () => {
    const spy = spyOn(console, "error").mockReturnValue(undefined);
    expect(await run([])).toBe(2);
    expect(spy.mock.calls[0]?.[0]).toContain("usage: emet dispatch");
    spy.mockRestore();
  });
});
