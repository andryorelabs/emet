import { afterEach, beforeEach, describe, expect, test, spyOn } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { claudeHost } from "./agenthost-claude";
import { codexHost } from "./agenthost-codex";
import { DEFAULT_CODEX_CONFIG, DEFAULT_FORGE_CONFIG, ForgeConfigError } from "./config";
import { appendEvent, readJournalSegments } from "./journal";
import {
  defaultRunner,
  hasLaunchResult,
  launchSettingsFor,
  resolveWaveContext,
  run,
  launchWave,
  waveSessionName,
  type CommandResult,
  type CommandRunner,
  type LaunchRequest,
} from "./launch";
import { errorMessage } from "./narrow";
import { readPhase } from "./phase";

async function rejectionOf(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected the promise to reject");
}

const REQUEST: LaunchRequest = {
  specId: "AO-1880",
  wave: 2,
  repoRoot: "/repo",
  launcher: "auto",
  permissionMode: "bypassPermissions",
};

const OK_EMPTY: CommandResult = { exitCode: 0, stdout: "", stderr: "" };

function json(value: unknown): CommandResult {
  return { exitCode: 0, stdout: JSON.stringify(value), stderr: "" };
}

/**
 * Scripted runner: matches on the leading words of the command so a test
 * states only the calls it cares about. `agents` is queried twice per launch
 * (before and after `claude --bg`), so it takes a queue of responses.
 */
function scriptedRunner(script: {
  agents: CommandResult[];
  launch?: CommandResult;
  orcaStatus?: CommandResult;
  orcaCreate?: CommandResult | CommandResult[];
  orcaList?: CommandResult;
}) {
  const calls: string[][] = [];
  const agentQueue = [...script.agents];
  const createQueue = Array.isArray(script.orcaCreate) ? [...script.orcaCreate] : null;
  const runner: CommandRunner = (command) => {
    calls.push([...command]);
    const key = command.slice(0, 3).join(" ");
    if (key === "claude agents --json") {
      return Promise.resolve(agentQueue.shift() ?? json([]));
    }
    if (command[0] === "claude" && command[1] === "--bg") {
      return Promise.resolve(script.launch ?? OK_EMPTY);
    }
    if (key === "orca status --json") {
      return Promise.resolve(
        script.orcaStatus ?? { exitCode: 127, stdout: "", stderr: "not found" },
      );
    }
    if (key === "orca worktree list") {
      return Promise.resolve(script.orcaList ?? { exitCode: 127, stdout: "", stderr: "" });
    }
    if (key === "orca terminal close") {
      return Promise.resolve(OK_EMPTY);
    }
    if (key === "orca terminal create") {
      if (createQueue !== null) return Promise.resolve(createQueue.shift() ?? json({ ok: true }));
      return Promise.resolve(
        (Array.isArray(script.orcaCreate) ? undefined : script.orcaCreate) ?? json({ ok: true }),
      );
    }
    return Promise.reject(new Error(`unscripted command: ${command.join(" ")}`));
  };
  return { runner, calls };
}

let journalRoot: string;
let previousStateDir: string | undefined;

beforeEach(() => {
  previousStateDir = process.env.EMET_STATE_DIR;
  journalRoot = mkdtempSync(path.join(os.tmpdir(), "emet-launch-journal-"));
  process.env.EMET_STATE_DIR = path.join(journalRoot, "state");
});

afterEach(() => {
  if (previousStateDir === undefined) Reflect.deleteProperty(process.env, "EMET_STATE_DIR");
  else process.env.EMET_STATE_DIR = previousStateDir;
  rmSync(journalRoot, { recursive: true, force: true });
});

describe("launch journal", () => {
  test("a confirmed launch writes an auto launch.result", async () => {
    const { runner } = scriptedRunner({ agents: [json([]), STARTED] });
    await launchWave({ ...REQUEST, launcher: "bg" }, runner);
    const events = readJournalSegments().events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      kind: "launch.result",
      origin: "auto",
      data: {
        spec: "AO-1880",
        wave: 2,
        name: "emet-AO-1880-w2",
        outcome: "started",
        via: "launch",
      },
    });
  });

  test("a refused launch writes nothing", async () => {
    const { runner } = scriptedRunner({ agents: [json([{ name: "emet-AO-1880-w2" }])] });
    await rejectionOf(launchWave(REQUEST, runner));
    expect(readJournalSegments().events).toEqual([]);
  });

  test("an unwritable journal does not fail the launch", async () => {
    const blocker = path.join(journalRoot, "blocker");
    writeFileSync(blocker, "file");
    process.env.EMET_STATE_DIR = blocker;
    const { runner } = scriptedRunner({ agents: [json([]), STARTED] });
    const outcome = await launchWave({ ...REQUEST, launcher: "bg" }, runner);
    expect(outcome.name).toBe("emet-AO-1880-w2");
  });

  test("hasLaunchResult matches on spec and, when known, wave", () => {
    appendEvent({
      kind: "launch.result",
      repo: "/repo",
      origin: "auto",
      data: { spec: "7", wave: 2 },
    });
    expect(hasLaunchResult({ spec: "7", wave: 2 })).toBe(true);
    expect(hasLaunchResult({ spec: "7", wave: null })).toBe(true);
    expect(hasLaunchResult({ spec: "7", wave: 3 })).toBe(false);
    expect(hasLaunchResult({ spec: "8", wave: 2 })).toBe(false);
    expect(hasLaunchResult({ spec: null, wave: null })).toBe(false);
  });

  test("hasLaunchResult ignores a failed launch", () => {
    appendEvent({
      kind: "launch.result",
      repo: "/repo",
      origin: "auto",
      data: { spec: "9", wave: 1, outcome: "failed" },
    });
    expect(hasLaunchResult({ spec: "9", wave: 1 })).toBe(false);
  });

  test("hasLaunchResult ignores a launch.result from another repo", () => {
    appendEvent({
      kind: "launch.result",
      repo: "/repo-a",
      origin: "auto",
      data: { spec: "7", wave: 2 },
    });
    expect(hasLaunchResult({ spec: "7", wave: 2, repo: "/repo-a" })).toBe(true);
    expect(hasLaunchResult({ spec: "7", wave: 2, repo: "/repo-b" })).toBe(false);
  });

  test("hasLaunchResult matches a launch recorded from another worktree of the repo", async () => {
    const main = path.join(journalRoot, "main");
    const linked = path.join(journalRoot, "linked");
    const git = (...args: string[]) => Bun.spawnSync(["git", "-C", main, ...args]);
    Bun.spawnSync(["git", "init", "-q", main]);
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "i");
    git("worktree", "add", "-q", "--detach", linked);
    const { runner } = scriptedRunner({ agents: [json([]), STARTED] });
    await launchWave({ ...REQUEST, repoRoot: main, launcher: "bg" }, runner);
    const context = { spec: REQUEST.specId, wave: REQUEST.wave, repo: linked };
    expect(hasLaunchResult(context)).toBe(true);
    git("worktree", "remove", "--force", linked);
    git("worktree", "add", "-q", "--detach", linked);
    expect(hasLaunchResult({ ...context, repo: main })).toBe(true);
  });

  test("resolveWaveContext reads spec and wave from the run id when no phase exists", () => {
    expect(resolveWaveContext(journalRoot, "emet621w2233041")).toEqual({
      spec: "621",
      wave: 2,
      repo: journalRoot,
    });
    expect(resolveWaveContext(journalRoot, "r1")).toEqual({
      spec: null,
      wave: null,
      repo: journalRoot,
    });
    expect(resolveWaveContext(journalRoot)).toEqual({
      spec: null,
      wave: null,
      repo: journalRoot,
    });
  });
});

const STARTED = json([{ id: "abc12345", name: "emet-AO-1880-w2" }]);
const REACHABLE = json({
  ok: true,
  result: { app: { desktopWindowStatus: "available" }, runtime: { reachable: true } },
});

describe("waveSessionName", () => {
  test("matches the name the phases doc tells users to attach to", () => {
    expect(waveSessionName("AO-1880", 3)).toBe("emet-AO-1880-w3");
  });
});

describe("launchWave", () => {
  test("auto opens an Orca tab when the runtime is reachable, without TERM_PROGRAM", async () => {
    const previous = process.env.TERM_PROGRAM;
    delete process.env.TERM_PROGRAM;
    try {
      const { runner, calls } = scriptedRunner({
        agents: [json([]), STARTED],
        orcaStatus: REACHABLE,
      });
      const outcome = await launchWave(REQUEST, runner);

      expect(outcome.orcaTab.opened).toBe(true);
      expect(outcome.id).toBe("abc12345");
      expect(outcome.attach).toBe("claude attach emet-AO-1880-w2");
      const create = calls.find((c) => c[0] === "orca" && c[2] === "create");
      expect(create).toContain("path:/repo");
      expect(create).toContain(
        `bash -c '${Bun.which("claude") ?? "claude"} attach emet-AO-1880-w2'`,
      );
    } finally {
      if (previous !== undefined) process.env.TERM_PROGRAM = previous;
    }
  });

  test("writes the dispatch phase once the session is up", async () => {
    const repoRoot = mkdtempSync(path.join(os.tmpdir(), "emet-launch-phase-"));
    try {
      const { runner } = scriptedRunner({ agents: [json([]), STARTED], orcaStatus: REACHABLE });
      await launchWave({ ...REQUEST, repoRoot }, runner);
      const record = readPhase(repoRoot);
      expect(record?.phase).toBe("dispatch");
      expect(record?.wave).toBe(2);
      expect(record?.spec).toBe("AO-1880");
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });

  test("launches the wave with the configured permission mode", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
    });
    await launchWave({ ...REQUEST, permissionMode: "acceptEdits" }, runner);

    const launch = calls.find((c) => c[0] === "claude" && c[1] === "--bg");
    expect(launch).toEqual([
      "claude",
      "--bg",
      "--name",
      "emet-AO-1880-w2",
      "--permission-mode",
      "acceptEdits",
      "/emet:run --dispatch AO-1880",
    ]);
  });

  test("auto skips the tab when the Orca runtime is not reachable", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: json({ ok: true, result: { runtime: { reachable: false } } }),
    });
    const outcome = await launchWave(REQUEST, runner);

    expect(outcome.orcaTab.opened).toBe(false);
    expect(calls.some((c) => c[0] === "orca" && c[2] === "create")).toBe(false);
  });

  test("auto skips the tab when the orca CLI is missing", async () => {
    const { runner } = scriptedRunner({ agents: [json([]), STARTED] });
    const outcome = await launchWave(REQUEST, runner);

    expect(outcome.orcaTab.opened).toBe(false);
    expect(outcome.orcaTab.reason).toContain("unavailable");
  });

  test("bg never touches orca", async () => {
    const { runner, calls } = scriptedRunner({ agents: [json([]), STARTED] });
    const outcome = await launchWave({ ...REQUEST, launcher: "bg" }, runner);

    expect(outcome.orcaTab.opened).toBe(false);
    expect(calls.some((c) => c[0] === "orca")).toBe(false);
  });

  test("orca skips the status check and always tries to open the tab", async () => {
    const { runner, calls } = scriptedRunner({ agents: [json([]), STARTED] });
    const outcome = await launchWave({ ...REQUEST, launcher: "orca" }, runner);

    expect(outcome.orcaTab.opened).toBe(true);
    expect(calls.some((c) => c[0] === "orca" && c[1] === "status")).toBe(false);
  });

  test("a failed tab does not fail the launch", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaCreate: { exitCode: 1, stdout: "", stderr: "no window" },
    });
    const outcome = await launchWave(REQUEST, runner);

    expect(outcome.name).toBe("emet-AO-1880-w2");
    expect(outcome.orcaTab.opened).toBe(false);
    expect(outcome.orcaTab.reason).toContain("no window");
  });

  test("an earlier wave of the same spec does not block the next wave", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([{ id: "old", name: "forge-AO-1880-w1" }]), STARTED],
    });
    const outcome = await launchWave({ ...REQUEST, launcher: "bg" }, runner);

    expect(outcome.name).toBe("emet-AO-1880-w2");
    expect(calls.some((c) => c[0] === "claude" && c[1] === "--bg")).toBe(true);
  });

  test("a session of the requested wave blocks the launch", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([{ id: "old", name: "forge-AO-1880-w2" }])],
    });

    expect(await rejectionOf(launchWave(REQUEST, runner))).toBeInstanceOf(ForgeConfigError);
    expect(calls.some((c) => c[0] === "claude" && c[1] === "--bg")).toBe(false);
  });

  test("a later wave of the same spec blocks the launch", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([{ id: "old", name: "emet-AO-1880-w3" }])],
    });

    expect(await rejectionOf(launchWave(REQUEST, runner))).toBeInstanceOf(ForgeConfigError);
    expect(calls.some((c) => c[0] === "claude" && c[1] === "--bg")).toBe(false);
  });

  test("a same-spec session with an unreadable wave blocks the launch", async () => {
    const { runner } = scriptedRunner({
      agents: [json([{ id: "old", name: "emet-AO-1880-manual" }])],
    });

    expect(await rejectionOf(launchWave(REQUEST, runner))).toBeInstanceOf(ForgeConfigError);
  });

  test("another spec with a shared prefix does not block the launch", async () => {
    const { runner } = scriptedRunner({
      agents: [json([{ id: "x", name: "emet-AO-18800-w1" }]), STARTED],
    });
    const outcome = await launchWave({ ...REQUEST, launcher: "bg" }, runner);

    expect(outcome.name).toBe("emet-AO-1880-w2");
  });

  test("fails when claude --bg exits non-zero", async () => {
    const { runner } = scriptedRunner({
      agents: [json([])],
      launch: { exitCode: 1, stdout: "", stderr: "workspace not trusted" },
    });

    expect(errorMessage(await rejectionOf(launchWave(REQUEST, runner)))).toContain(
      "workspace not trusted",
    );
  });

  test("fails when the session never shows up in claude agents", async () => {
    const { runner } = scriptedRunner({ agents: [json([]), json([])] });

    expect(errorMessage(await rejectionOf(launchWave(REQUEST, runner)))).toContain(
      "no session named",
    );
  });
});

describe("launchSettingsFor", () => {
  test("uses the Claude host and the handoff settings by default", () => {
    const settings = launchSettingsFor(DEFAULT_FORGE_CONFIG);
    expect(settings.host).toBe(claudeHost);
    expect(settings.launcher).toBe(DEFAULT_FORGE_CONFIG.handoff.launcher);
    expect(settings.permissionMode).toBe(DEFAULT_FORGE_CONFIG.handoff.permissionMode);
  });

  test("uses the Codex host, no Orca tab and the configured sandbox on Codex", () => {
    const settings = launchSettingsFor({ ...DEFAULT_FORGE_CONFIG, agentHost: "codex" });
    expect(settings.host).toBe(codexHost);
    expect(settings.launcher).toBe("bg");
    expect(settings.permissionMode).toBe("danger-full-access");
  });

  test("passes a configured workspace-write sandbox on Codex", () => {
    const settings = launchSettingsFor({
      ...DEFAULT_FORGE_CONFIG,
      agentHost: "codex",
      codex: { ...DEFAULT_CODEX_CONFIG, sandbox: "workspace-write" },
    });
    expect(settings.permissionMode).toBe("workspace-write");
  });
});

describe("orca decisions on unreadable output", () => {
  test("auto skips the tab when orca status is not JSON", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: { exitCode: 0, stdout: "not json", stderr: "" },
    });
    const outcome = await launchWave(REQUEST, runner);
    expect(outcome.orcaTab.opened).toBe(false);
    expect(outcome.orcaTab.reason).toContain("not JSON");
  });

  test("auto skips the tab when orca status has no runtime object", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: json({ ok: true }),
    });
    const outcome = await launchWave(REQUEST, runner);
    expect(outcome.orcaTab.opened).toBe(false);
    expect(outcome.orcaTab.reason).toContain("not reachable");
  });

  test("a tab whose create output is not JSON is reported as not opened", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaCreate: { exitCode: 0, stdout: "oops", stderr: "" },
    });
    const outcome = await launchWave(REQUEST, runner);
    expect(outcome.orcaTab).toEqual({
      opened: false,
      reason: "orca terminal create output was not JSON",
      worktree: "/repo",
      surface: null,
    });
  });

  test("a tab whose create output has ok=false is reported as not opened", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaCreate: json({ ok: false }),
    });
    const outcome = await launchWave(REQUEST, runner);
    expect(outcome.orcaTab).toEqual({
      opened: false,
      reason: "orca terminal create returned ok=false",
      worktree: "/repo",
      surface: null,
    });
  });
});

function worktreeList(rows: readonly { path: string; isMainWorktree: boolean }[]): CommandResult {
  return json({ ok: true, result: { worktrees: rows } });
}

function createdTab(surface: string, handle = "term_1"): CommandResult {
  return json({ ok: true, result: { terminal: { handle, surface } } });
}

describe("orca tab on a managed worktree", () => {
  const nested = { ...REQUEST, repoRoot: "/code/emet/.claude/worktrees/x" };
  const mainRows = [{ path: "/code/emet", isMainWorktree: true }];

  test("maps an unmanaged repo root to the main worktree that contains it", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaList: worktreeList(mainRows),
      orcaCreate: createdTab("foreground"),
    });
    const outcome = await launchWave(nested, runner);
    const create = calls.find((c) => c[0] === "orca" && c[2] === "create");
    expect(create).toContain("path:/code/emet");
    expect(outcome.orcaTab).toEqual({
      opened: true,
      reason: "orca tab created",
      worktree: "/code/emet",
      surface: "foreground",
    });
  });

  test("prefers the deepest main worktree and ignores unreadable rows", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaList: json({
        ok: true,
        result: {
          worktrees: [
            { path: "/code", isMainWorktree: true },
            { path: "/code/emet", isMainWorktree: true },
            { path: "/code/emet-linked", isMainWorktree: false },
            { isMainWorktree: true },
          ],
        },
      }),
    });
    await launchWave(nested, runner);
    expect(calls.find((c) => c[0] === "orca" && c[2] === "create")).toContain("path:/code/emet");
  });

  test("falls back to the repo root when the worktree list is not JSON", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaList: { exitCode: 0, stdout: "nope", stderr: "" },
    });
    await launchWave(nested, runner);
    expect(calls.find((c) => c[0] === "orca" && c[2] === "create")).toContain(
      `path:${nested.repoRoot}`,
    );
  });

  test("keeps the repo root when Orca manages it", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaList: worktreeList([...mainRows, { path: nested.repoRoot, isMainWorktree: false }]),
    });
    await launchWave(nested, runner);
    expect(calls.find((c) => c[0] === "orca" && c[2] === "create")).toContain(
      `path:${nested.repoRoot}`,
    );
  });

  test("reports not opened without creating a tab when no worktree contains the root", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaList: worktreeList([{ path: "/other", isMainWorktree: true }]),
    });
    const outcome = await launchWave(nested, runner);
    expect(outcome.orcaTab.opened).toBe(false);
    expect(outcome.orcaTab.worktree).toBeNull();
    expect(calls.some((c) => c[0] === "orca" && c[2] === "create")).toBe(false);
  });

  test("a background surface closes the tab and retries once with --focus", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaCreate: [createdTab("background"), createdTab("foreground", "term_2")],
    });
    const outcome = await launchWave(REQUEST, runner);
    const creates = calls.filter((c) => c[0] === "orca" && c[2] === "create");
    expect(creates).toHaveLength(2);
    expect(creates[0]).not.toContain("--focus");
    expect(creates[1]).toContain("--focus");
    const close = calls.find((c) => c[0] === "orca" && c[2] === "close");
    expect(close).toContain("term_1");
    expect(outcome.orcaTab.opened).toBe(true);
    expect(outcome.orcaTab.surface).toBe("foreground");
  });

  test("a second background surface is not opened and warns on stderr without a third try", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaCreate: [createdTab("background"), createdTab("background", "term_2")],
    });
    const warnings: unknown[][] = [];
    const original = console.error;
    console.error = (...args: unknown[]) => {
      warnings.push(args);
    };
    try {
      const outcome = await launchWave(REQUEST, runner);
      expect(outcome.orcaTab.opened).toBe(false);
      expect(outcome.orcaTab.surface).toBe("background");
    } finally {
      console.error = original;
    }
    expect(calls.filter((c) => c[0] === "orca" && c[2] === "create")).toHaveLength(2);
    expect(String(warnings[0]?.[0])).toContain("no visible Orca tab");
  });

  const BLOCKED = json({
    ok: true,
    result: { app: { desktopWindowStatus: "blocked" }, runtime: { reachable: true } },
  });

  test("auto still tries terminal create when the desktop window is blocked", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: BLOCKED,
      orcaCreate: createdTab("foreground"),
    });
    const outcome = await launchWave(REQUEST, runner);
    expect(calls.some((c) => c[0] === "orca" && c[2] === "create")).toBe(true);
    expect(outcome.orcaTab.opened).toBe(true);
  });

  test("a failed create on a blocked window is silent and the launch succeeds", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: BLOCKED,
      orcaCreate: { exitCode: 1, stdout: "", stderr: "e".repeat(5000) },
    });
    const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
    const outcome = await launchWave(REQUEST, runner);
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
    expect(outcome.id).toBe("abc12345");
    expect(outcome.orcaTab.opened).toBe(false);
    expect(readJournalSegments().events[0]?.data).toMatchObject({ outcome: "started" });
  });

  test("auto skips the tab when there is no desktop window at all", async () => {
    const { runner, calls } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: json({
        ok: true,
        result: { app: { desktopWindowStatus: "none" }, runtime: { reachable: true } },
      }),
    });
    const outcome = await launchWave(REQUEST, runner);
    expect(outcome.orcaTab.reason).toContain("none");
    expect(calls.some((c) => c[0] === "orca" && c[2] === "create")).toBe(false);
  });

  test("the journal records the orcaTab outcome", async () => {
    const { runner } = scriptedRunner({
      agents: [json([]), STARTED],
      orcaStatus: REACHABLE,
      orcaCreate: createdTab("foreground"),
    });
    await launchWave(REQUEST, runner);
    expect(readJournalSegments().events[0]?.data.orcaTab).toMatchObject({
      opened: true,
      surface: "foreground",
    });
  });
});

describe("defaultRunner", () => {
  test("captures stdout, stderr and the exit code", async () => {
    const result = await defaultRunner(["sh", "-c", "echo out; echo err >&2; exit 3"]);
    expect(result).toEqual({ exitCode: 3, stdout: "out\n", stderr: "err\n" });
  });

  test("runs in the requested directory", async () => {
    const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-launch-cwd-")));
    try {
      const result = await defaultRunner(["pwd"], { cwd: directory });
      expect(result.stdout.trim()).toBe(directory);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("reports exit 127 when the binary does not exist", async () => {
    const result = await defaultRunner(["emet-no-such-binary-xyz"]);
    expect(result.exitCode).toBe(127);
    expect(result.stderr.length).toBeGreaterThan(0);
  });
});

describe("run", () => {
  const originalCwd = process.cwd();
  const originalExitCode = process.exitCode;
  const originalLog = console.log;
  const originalError = console.error;
  let logs: string[];
  let errors: string[];
  let directory = "";

  beforeEach(() => {
    logs = [];
    errors = [];
    console.log = (...parts: unknown[]) => {
      logs.push(parts.join(" "));
    };
    console.error = (...parts: unknown[]) => {
      errors.push(parts.join(" "));
    };
    process.exitCode = 0;
    directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-launch-run-")));
  });

  afterEach(() => {
    process.chdir(originalCwd);
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = originalExitCode;
    rmSync(directory, { recursive: true, force: true });
  });

  function enterRepo(): void {
    const result = Bun.spawnSync(["git", "init", "-q", directory]);
    if (result.exitCode !== 0) throw new Error("git init failed");
    process.chdir(directory);
  }

  test.each([[[]], [["AO-1880", "--help"]]])("%j prints the usage and exits 2", async (argv) => {
    await run(argv);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("usage: emet launch");
  });

  test.each([
    [["--wave", "2"]],
    [["AO-1880"]],
    [["AO-1880", "--wave", "0"]],
    [["AO-1880", "--wave", "1.5"]],
    [["AO-1880", "--wave", "x"]],
  ])("%j is rejected as a usage error with exit 2", async (argv) => {
    await run(argv);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("usage: emet launch");
  });

  test("exits 2 outside a git repository", async () => {
    process.chdir(directory);
    await run(["AO-1880", "--wave", "2"]);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("not inside a git repository");
  });

  test("launches the wave and prints the outcome as JSON", async () => {
    enterRepo();
    const { runner, calls } = scriptedRunner({ agents: [json([]), STARTED] });
    await run(["AO-1880", "--wave", "2"], runner);
    expect(process.exitCode).toBe(0);
    const printed: unknown = JSON.parse(logs.join("\n"));
    expect(printed).toMatchObject({ name: "emet-AO-1880-w2", id: "abc12345" });
    expect(calls.some((c) => c[0] === "claude" && c[1] === "--bg")).toBe(true);
  });

  test("exits 2 when a session for the spec already exists", async () => {
    enterRepo();
    const { runner } = scriptedRunner({ agents: [json([{ id: "o", name: "emet-AO-1880-w2" }])] });
    await run(["AO-1880", "--wave", "2"], runner);
    expect(process.exitCode).toBe(2);
    expect(errors.join("\n")).toContain("already exists");
  });

  test("exits 1 when claude fails to start", async () => {
    enterRepo();
    const { runner } = scriptedRunner({
      agents: [json([])],
      launch: { exitCode: 1, stdout: "", stderr: "workspace not trusted" },
    });
    await run(["AO-1880", "--wave", "2"], runner);
    expect(process.exitCode).toBe(1);
    expect(errors.join("\n")).toContain("workspace not trusted");
  });
});
