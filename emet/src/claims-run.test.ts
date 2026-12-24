import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { listReservations, releaseTicket, run } from "./claims";
import { DEFAULT_FORGE_CONFIG } from "./config";
import { currentExitCode } from "./exit-code";
import { isObject } from "./narrow";
import { present } from "./present";

const IMPOSSIBLE_PID = 999_999_999;

let repo: string;
let previousDirectory: string;
let previousArgv: string[];
let anchor: ReturnType<typeof Bun.spawn> | null = null;

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "claims-run-")));
  Bun.spawnSync(["git", "-C", repo, "init", "-q"]);
  const base: unknown = JSON.parse(
    readFileSync(path.join(import.meta.dir, "..", "..", "emet.config.json"), "utf8"),
  );
  if (!isObject(base) || !isObject(base.ticket)) throw new Error("repo config has no ticket block");
  const config = {
    ...base,
    ticket: { ...base.ticket, idPattern: DEFAULT_FORGE_CONFIG.ticket.idPattern },
  };
  writeFileSync(path.join(repo, "emet.config.json"), JSON.stringify(config));
  previousDirectory = process.cwd();
  previousArgv = process.argv;
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(previousDirectory);
  process.argv = previousArgv;
  process.exitCode = 0;
  anchor?.kill();
  anchor = null;
  rmSync(repo, { recursive: true, force: true });
});

/** Spawns a long-lived process whose command name is `claude`, so it classifies as a live anchor. */
function startLiveAnchor(): number {
  const binary = path.join(repo, "claude");
  copyFileSync(process.execPath, binary);
  anchor = Bun.spawn([binary, "-e", "setTimeout(() => {}, 300000)"], {
    stdout: "ignore",
    stderr: "ignore",
  });
  return anchor.pid;
}

async function runClaims(
  argv: string[],
  timing?: Parameters<typeof run>[1],
): Promise<{ logs: string[]; errors: string[]; code: number }> {
  const logs: string[] = [];
  const errors: string[] = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (line: string) => void logs.push(line);
  console.error = (line: unknown) => void errors.push(String(line));
  process.exitCode = 0;
  try {
    await run(argv, timing);
    return { logs, errors, code: currentExitCode() };
  } finally {
    console.log = originalLog;
    console.error = originalError;
    process.exitCode = 0;
  }
}

function reserveArgs(ticket: string, runId: string, anchorPid: number, extra: string[] = []) {
  return ["--reserve", ticket, "--run", runId, "--anchor", String(anchorPid), ...extra];
}

describe("claims run()", () => {
  test("no mode prints usage and exits 1", async () => {
    const result = await runClaims([]);
    expect(result.code).toBe(1);
    expect(result.errors[0]).toContain("usage: emet claims");
  });

  test("a repository without a config refuses to mutate and exits 2", async () => {
    rmSync(path.join(repo, "emet.config.json"));
    const result = await runClaims(reserveArgs("AO-1", "r1", IMPOSSIBLE_PID));
    expect(result.code).toBe(2);
    expect(result.errors[0]).toContain("emet.config.json");
  });

  test("--list without a config falls back to the defaults", async () => {
    rmSync(path.join(repo, "emet.config.json"));
    const result = await runClaims(["--list"]);
    expect(result.code).toBe(0);
    expect(result.logs).toEqual(["emet:claims — no reservations."]);
  });

  test("outside a git repository it exits 2", async () => {
    const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), "claims-outside-")));
    process.chdir(outside);
    try {
      const result = await runClaims(["--list"]);
      expect(result.code).toBe(2);
      expect(result.errors[0]).toContain("not inside a git repository");
    } finally {
      process.chdir(repo);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  test("a flag without a value is an error", async () => {
    const result = await runClaims(["--reserve", "--run", "r1"]);
    expect(result.code).toBe(1);
    expect(result.errors[0]).toContain("--reserve requires a value");
  });

  test("reserve, list, double-reserve, release round trip", async () => {
    const livePid = startLiveAnchor();
    const reserved = await runClaims(reserveArgs("AO-1", "r1", livePid));
    expect(reserved.code).toBe(0);
    expect(reserved.logs[0]).toBe("emet:claims — reserved AO-1 for run r1.");

    const listed = await runClaims(["--list"]);
    expect(listed.logs).toHaveLength(1);
    expect(listed.logs[0]).toContain("AO-1  run=r1  anchor=" + livePid);

    const again = await runClaims(reserveArgs("AO-1", "r2", livePid));
    expect(again.code).toBe(1);
    expect(again.errors[0]).toContain("AO-1 is already reserved");

    const refused = await runClaims(["--release", "AO-1", "--run", "r2"]);
    expect(refused.code).toBe(1);
    expect(refused.errors[0]).toContain("reserved by run r1, not r2");

    const released = await runClaims(["--release", "AO-1", "--run", "r1"]);
    expect(released.code).toBe(0);
    expect(released.logs[0]).toBe("emet:claims — released AO-1.");
    expect((await runClaims(["--list"])).logs[0]).toBe("emet:claims — no reservations.");
  });

  test("--force releases a reservation held by another run", async () => {
    await runClaims(reserveArgs("AO-2", "r1", IMPOSSIBLE_PID));
    const forced = await runClaims(["--release", "AO-2", "--run", "other", "--force"]);
    expect(forced.code).toBe(0);
    expect((await runClaims(["--list"])).logs[0]).toBe("emet:claims — no reservations.");
  });

  test("overlapping surfaces held by a live run are refused with both globs", async () => {
    const livePid = startLiveAnchor();
    const first = await runClaims(reserveArgs("AO-3", "r1", livePid, ["--surfaces", "src/a/**"]));
    expect(first.code).toBe(0);
    const second = await runClaims(
      reserveArgs("AO-4", "r2", livePid, ["--surfaces", "src/a/b.ts"]),
    );
    expect(second.code).toBe(1);
    expect(second.errors[0]).toContain("overlaps");
    expect(second.errors[0]).toContain("AO-3");
    expect(second.errors[0]).toContain("run r1");
  });

  test("--prune releases dead reservations, honours --dry-run and reports malformed files", async () => {
    await runClaims(reserveArgs("AO-5", "dead-run", IMPOSSIBLE_PID));
    await runClaims(reserveArgs("AO-6", "live-run", startLiveAnchor()));
    const ticketFile = present(
      Array.from(
        new Bun.Glob("**/AO-5.json").scanSync({ cwd: path.join(repo, ".git"), dot: true }),
      )[0],
    );
    const ticketsDirectory = path.dirname(path.join(repo, ".git", ticketFile));
    writeFileSync(path.join(ticketsDirectory, "AO-7.json"), JSON.stringify({ bogus: true }));

    const dry = await runClaims(["--prune", "--dry-run"]);
    expect(dry.logs[0]).toBe("emet:claims — would release 1 dead reservation(s): AO-5.");
    expect(dry.logs[1]).toContain("1 malformed reservation file(s)");
    expect(dry.logs[1]).toContain("AO-7.json");
    expect(existsSync(path.join(ticketsDirectory, "AO-5.json"))).toBe(true);

    const pruned = await runClaims(["--prune"]);
    expect(pruned.logs[0]).toBe("emet:claims — released 1 dead reservation(s): AO-5.");
    expect(existsSync(path.join(ticketsDirectory, "AO-5.json"))).toBe(false);
    expect(existsSync(path.join(ticketsDirectory, "AO-6.json"))).toBe(true);
    expect(existsSync(path.join(ticketsDirectory, "AO-7.json"))).toBe(true);
  });

  test("--prune with nothing to release reports zero", async () => {
    const result = await runClaims(["--prune"]);
    expect(result.logs).toEqual(["emet:claims — released 0 dead reservation(s)."]);
  });
});

function git(...args: string[]): void {
  const identity = ["-c", "user.name=t", "-c", "user.email=t@example.com"];
  const result = Bun.spawnSync(["git", "-C", repo, ...identity, ...args]);
  if (result.exitCode !== 0) throw new Error(result.stderr.toString());
}

function readJson(filePath: string): unknown {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function writeRecord(runId: string, ticket: string, content: string): string {
  const directory = path.join(repo, ".git", ".emet", "runs", runId, "dispatch");
  mkdirSync(directory, { recursive: true });
  const record = path.join(directory, `${ticket}.json`);
  writeFileSync(record, content);
  return record;
}

/** A worker worktree locked for `ticket`, holding the `surface.json` its bootstrap writes. */
function addWorkerWorktree(runId: string, ticket: string, globs: string[]): string {
  git("commit", "-q", "--allow-empty", "-m", "base");
  const worktree = path.join(repo, ".claude", "worktrees", `agent-${ticket}`);
  git("worktree", "add", "-q", "-b", `worktree-agent-${ticket}`, worktree);
  const reason = `emet run=${runId} ticket=${ticket} anchor=1 at=2026-01-01T00:00:00Z`;
  git("worktree", "lock", "--reason", reason, worktree);
  mkdirSync(path.join(worktree, ".emet"), { recursive: true });
  const surface = path.join(worktree, ".emet", "surface.json");
  writeFileSync(surface, JSON.stringify({ surfaces: globs }));
  return surface;
}

async function listedSurfaces(): Promise<unknown> {
  const reservations = await listReservations(path.join(repo, ".git", "emet"));
  return reservations.map((entry) => entry.surfaces);
}

function extendArgs(ticket: string, globs: string, extra: string[] = []) {
  return ["--extend", ticket, "--surfaces", globs, ...extra];
}

describe("claims --extend", () => {
  test("widens the claim, the dispatch record and surface.json together", async () => {
    await runClaims(reserveArgs("AO-1", "r1", IMPOSSIBLE_PID, ["--surfaces", "src/a.ts"]));
    const record = writeRecord("r1", "AO-1", '{"baseline":"abc","surfaces":["src/a.ts"]}');
    const surface = addWorkerWorktree("r1", "AO-1", ["src/a.ts"]);

    const result = await runClaims(extendArgs("AO-1", "src/b.ts,src/a.ts"));

    expect(result.errors).toEqual([]);
    expect(result.code).toBe(0);
    expect(await listedSurfaces()).toEqual([["src/a.ts", "src/b.ts"]]);
    expect(readJson(record)).toEqual({ baseline: "abc", surfaces: ["src/a.ts", "src/b.ts"] });
    expect(readJson(surface)).toEqual({ surfaces: ["src/a.ts", "src/b.ts"] });
  });

  test("widens the claim alone before the ticket is dispatched", async () => {
    await runClaims(reserveArgs("AO-1", "r1", IMPOSSIBLE_PID));
    const result = await runClaims(extendArgs("AO-1", "src/b.ts"));
    expect(result.code).toBe(0);
    expect(result.logs[0]).toContain("no dispatch record");
    expect(result.logs[0]).toContain("no worker worktree");
    expect(await listedSurfaces()).toEqual([["src/b.ts"]]);
  });

  test("an unreadable dispatch record leaves the claim unchanged", async () => {
    await runClaims(reserveArgs("AO-1", "r1", IMPOSSIBLE_PID, ["--surfaces", "src/a.ts"]));
    writeRecord("r1", "AO-1", "{");
    const result = await runClaims(extendArgs("AO-1", "src/b.ts"));
    expect(result.code).toBe(1);
    expect(await listedSurfaces()).toEqual([["src/a.ts"]]);
  });

  test("refuses a ticket without a claim and a claim of another run", async () => {
    const missing = await runClaims(extendArgs("AO-1", "src/b.ts"));
    expect(missing.code).toBe(1);
    expect(missing.errors[0]).toContain("AO-1 is not reserved");

    await runClaims(reserveArgs("AO-1", "r1", IMPOSSIBLE_PID));
    const foreign = await runClaims(extendArgs("AO-1", "src/b.ts", ["--run", "r2"]));
    expect(foreign.code).toBe(1);
    expect(foreign.errors[0]).toContain("reserved by run r1, not r2");
  });

  test("refuses surfaces another live run holds and changes nothing", async () => {
    const livePid = startLiveAnchor();
    await runClaims(reserveArgs("AO-1", "r1", livePid, ["--surfaces", "src/a.ts"]));
    await runClaims(reserveArgs("AO-2", "r2", livePid, ["--surfaces", "src/b.ts"]));
    const result = await runClaims(extendArgs("AO-1", "src/b.ts"));
    expect(result.code).toBe(1);
    expect(result.errors[0]).toContain("AO-2");
    expect(await listedSurfaces()).toContainEqual(["src/a.ts"]);
  });

  test("needs --surfaces", async () => {
    const result = await runClaims(["--extend", "AO-1"]);
    expect(result.code).toBe(1);
    expect(result.errors[0]).toContain("--surfaces requires a value");
  });
});

describe("claims --wait", () => {
  const timing = { pollMs: 10, timeoutMs: 5000 };

  test("reserves once the holder releases", async () => {
    const livePid = startLiveAnchor();
    await runClaims(reserveArgs("AO-1", "r1", livePid));
    const release = Bun.sleep(100).then(() =>
      releaseTicket("AO-1", "r1", { forgeDirectory: path.join(repo, ".git", "emet") }),
    );
    const result = await runClaims(reserveArgs("AO-1", "r2", livePid, ["--wait"]), timing);
    await release;
    expect(result.code).toBe(0);
    expect(result.logs).toEqual(["emet:claims — reserved AO-1 for run r2."]);
    expect(result.errors).toHaveLength(1);
    expect(result.errors[0]).toContain("waiting");
  });

  test("extends once the overlapping claim is released", async () => {
    const livePid = startLiveAnchor();
    await runClaims(reserveArgs("AO-1", "r1", livePid, ["--surfaces", "src/a.ts"]));
    await runClaims(reserveArgs("AO-2", "r2", livePid, ["--surfaces", "src/b.ts"]));
    const release = Bun.sleep(100).then(() =>
      releaseTicket("AO-2", "r2", { forgeDirectory: path.join(repo, ".git", "emet") }),
    );
    const result = await runClaims(extendArgs("AO-1", "src/b.ts", ["--wait"]), timing);
    await release;
    expect(result.code).toBe(0);
    expect(await listedSurfaces()).toEqual([["src/a.ts", "src/b.ts"]]);
  });

  test("gives up with exit 124", async () => {
    const livePid = startLiveAnchor();
    await runClaims(reserveArgs("AO-1", "r1", livePid));
    const result = await runClaims(reserveArgs("AO-1", "r2", livePid, ["--wait"]), {
      pollMs: 10,
      timeoutMs: 30,
    });
    expect(result.code).toBe(124);
    expect(result.errors.at(-1)).toContain("timed out");
  });
});
