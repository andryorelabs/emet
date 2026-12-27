import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { readJournalSegments } from "./journal";
import { isObject } from "./narrow";
import {
  loadTrustedRepoConfig,
  readSpecBranchState,
  run,
  specBranchName,
  waveBranchName,
} from "./specbranch";

let repo = "";
let stateRoot = "";
let originalCwd = "";
let originalStateDir: string | undefined;

function git(cwd: string, ...args: string[]): string {
  const result = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "pipe" });
  if (result.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

function commitFile(name: string, content: string): void {
  writeFileSync(path.join(repo, name), content);
  git(repo, "add", name);
  git(repo, "commit", "-q", "-m", `add ${name}`);
}

function makeWaveBranch(spec: string, wave: number, file: string): void {
  git(repo, "checkout", "-q", "-b", waveBranchName(spec, wave), specBranchName(spec));
  commitFile(file, `${file}\n`);
  git(repo, "checkout", "-q", "main");
}

async function runCapturing(argv: string[]): Promise<{ code: number; out: string; err: string }> {
  const log = spyOn(console, "log").mockImplementation(() => undefined);
  const error = spyOn(console, "error").mockImplementation(() => undefined);
  const code = await run(argv);
  const out = log.mock.calls.map((call) => String(call[0])).join("\n");
  const err = error.mock.calls.map((call) => String(call[0])).join("\n");
  log.mockRestore();
  error.mockRestore();
  return { code, out, err };
}

interface ParsedState {
  branch: string;
  tip: string;
  behindTrunk: number;
  waves: { wave: number; tickets: string[] }[];
}

function parseState(text: string): ParsedState {
  const value: unknown = JSON.parse(text);
  if (!isObject(value)) throw new Error("not an object");
  return { branch: "", tip: "", behindTrunk: 0, waves: [], ...value };
}

async function integrateWave(wave: number, tickets: string): Promise<void> {
  makeWaveBranch("7", wave, `w${wave}.txt`);
  const result = await runCapturing([
    "integrate",
    "--spec",
    "7",
    "--wave",
    String(wave),
    "--branch",
    waveBranchName("7", wave),
    "--tickets",
    tickets,
  ]);
  expect(result.code).toBe(0);
}

beforeEach(() => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-specbranch-")));
  stateRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-specbranch-state-")));
  originalCwd = process.cwd();
  originalStateDir = process.env.EMET_STATE_DIR;
  process.env.EMET_STATE_DIR = stateRoot;
  git(repo, "init", "-q", "-b", "main");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "commit.gpgsign", "false");
  commitFile("README.md", "hi\n");
  process.chdir(repo);
});

afterEach(() => {
  process.chdir(originalCwd);
  if (originalStateDir === undefined) delete process.env.EMET_STATE_DIR;
  else process.env.EMET_STATE_DIR = originalStateDir;
  rmSync(repo, { recursive: true, force: true });
  rmSync(stateRoot, { recursive: true, force: true });
});

describe("branch names", () => {
  test("derive from the spec id", () => {
    expect(specBranchName("7")).toBe("spec/7");
    expect(waveBranchName("7", 2)).toBe("spec/7-w2");
  });
});

describe("ensure", () => {
  test("creates spec/<id> from trunk, writes branch.json and is idempotent", async () => {
    const first = await runCapturing(["ensure", "--spec", "7"]);
    expect(first.code).toBe(0);
    expect(git(repo, "rev-parse", "spec/7")).toBe(git(repo, "rev-parse", "main"));
    const file = path.join(repo, ".emet", "specs", "7", "branch.json");
    expect(JSON.parse(readFileSync(file, "utf8"))).toMatchObject({ spec: "7", waves: [] });
    expect((await runCapturing(["ensure", "--spec", "7"])).code).toBe(0);
  });

  test("refuses when another spec's branch is checked out, naming it", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    git(repo, "checkout", "-q", "spec/7");
    const result = await runCapturing(["ensure", "--spec", "8"]);
    expect(result.code).not.toBe(0);
    expect(result.err).toContain("spec 7");
    expect(git(repo, "branch", "--list", "spec/8")).toBe("");
  });
});

describe("integrate and status", () => {
  test("two waves make two merge commits with trailers and status lists both", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    await integrateWave(1, "a,b");
    await integrateWave(2, "c");
    const merges = git(repo, "log", "--merges", "--format=%H", "main..spec/7").split("\n");
    expect(merges).toHaveLength(2);
    const trailers = git(
      repo,
      "log",
      "-1",
      "--format=%(trailers:key=Emet-Tickets,valueonly)",
      "spec/7",
    );
    expect(trailers).toBe("c");
    const status = await runCapturing(["status", "--spec", "7"]);
    const parsed = parseState(status.out);
    expect(parsed.branch).toBe("spec/7");
    expect(parsed.tip).toBe(git(repo, "rev-parse", "spec/7"));
    expect(parsed.behindTrunk).toBe(0);
    expect(parsed.waves.map((entry) => [entry.wave, entry.tickets])).toEqual([
      [1, ["a", "b"]],
      [2, ["c"]],
    ]);
    const events = readJournalSegments({ directory: path.join(stateRoot, "journal") }).events;
    expect(events.filter((entry) => entry.kind === "spec.integrate")).toHaveLength(2);
  });

  test("status rebuilds branch.json from trailers after a crash", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    await integrateWave(1, "a,b");
    const file = path.join(repo, ".emet", "specs", "7", "branch.json");
    rmSync(file);
    const state = await readSpecBranchState(repo, "7");
    expect(state?.waves.map((entry) => entry.wave)).toEqual([1]);
    expect(existsSync(file)).toBe(true);
    expect(parseState(readFileSync(file, "utf8")).waves[0]?.tickets).toEqual(["a", "b"]);
  });

  test("a conflicting wave is refused and leaves spec/<id> untouched", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    await integrateWave(1, "a");
    git(repo, "checkout", "-q", "-b", "spec/7-w2", "main");
    commitFile("w1.txt", "different\n");
    const before = git(repo, "rev-parse", "spec/7");
    const result = await runCapturing([
      "integrate",
      "--spec",
      "7",
      "--wave",
      "2",
      "--tickets",
      "b",
    ]);
    expect(result.code).toBe(1);
    expect(git(repo, "rev-parse", "spec/7")).toBe(before);
  });

  test("status on a missing branch answers exists:false and exits 0", async () => {
    const result = await runCapturing(["status", "--spec", "9"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.out)).toEqual({
      spec: "9",
      branch: "spec/9",
      exists: false,
      waves: [],
    });
  });
});

describe("dispatcher", () => {
  test("abandon without --force is refused and keeps the branch", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    const result = await runCapturing(["abandon", "--spec", "7"]);
    expect(result.code).toBe(1);
    expect(result.err).not.toContain("not implemented");
    expect(git(repo, "rev-parse", "--verify", "spec/7")).not.toBe("");
  });

  test("sync and land are routed to their implementations", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    const sync = await runCapturing(["sync", "--spec", "7"]);
    const land = await runCapturing(["land", "--spec", "7"]);
    expect(sync.err).not.toContain("not implemented");
    expect(land.err).not.toContain("not implemented");
  });

  test("unknown subcommand and missing --spec are usage errors", async () => {
    expect((await runCapturing(["bogus", "--spec", "7"])).code).toBe(2);
    expect((await runCapturing(["status"])).code).toBe(2);
  });
});

function writeConfig(remote: string, mode: "pr" | "merge"): void {
  writeFileSync(
    path.join(repo, "emet.config.json"),
    JSON.stringify({
      version: 1,
      repo: { trunk: "main", remote },
      ticket: { idPattern: "^X-\\d+$", branchPrefix: "x" },
      landing: { mode },
    }),
  );
}

function makeBareRemote(name: string): string {
  const bare = realpathSync(mkdtempSync(path.join(os.tmpdir(), `emet-specbranch-${name}-`)));
  git(bare, "init", "-q", "--bare", "-b", "main");
  return bare;
}

const INTEGRATE_WAVE_ONE = ["integrate", "--spec", "7", "--wave", "1", "--tickets", "X-1"];

async function withHolder(body: (holder: string) => Promise<void>): Promise<void> {
  const parent = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-specbranch-holder-")));
  const holder = path.join(parent, "wt");
  git(repo, "worktree", "add", "-q", holder, "spec/7");
  try {
    await body(holder);
  } finally {
    git(repo, "worktree", "remove", "--force", holder);
    rmSync(parent, { recursive: true, force: true });
  }
}

describe("remote and checkout handling", () => {
  test("pr mode forks spec/<id> from the remote trunk, not a stale local one", async () => {
    const bare = makeBareRemote("trunk");
    try {
      writeConfig("origin", "pr");
      git(repo, "remote", "add", "origin", bare);
      git(repo, "push", "-q", "origin", "main");
      commitFile("ahead.txt", "ahead\n");
      git(repo, "push", "-q", "origin", "main");
      git(repo, "update-ref", "refs/heads/main", "HEAD~1");
      git(repo, "fetch", "-q", "origin");
      const result = await runCapturing(["ensure", "--spec", "7"]);
      expect(result.code).toBe(0);
      expect(git(repo, "rev-parse", "spec/7")).toBe(git(repo, "rev-parse", "origin/main"));
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("integrate pushes to the configured remote, not origin", async () => {
    const bare = makeBareRemote("upstream");
    try {
      writeConfig("upstream", "merge");
      git(repo, "remote", "add", "upstream", bare);
      await runCapturing(["ensure", "--spec", "7"]);
      await integrateWave(1, "X-1");
      expect(git(bare, "rev-parse", "spec/7")).toBe(git(repo, "rev-parse", "spec/7"));
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("a retry after a failed push pushes instead of reporting success", async () => {
    const bare = makeBareRemote("retry");
    const missing = path.join(os.tmpdir(), "emet-specbranch-missing-remote");
    try {
      writeConfig("origin", "merge");
      git(repo, "remote", "add", "origin", missing);
      await runCapturing(["ensure", "--spec", "7"]);
      makeWaveBranch("7", 1, "w1.txt");
      const args = ["integrate", "--spec", "7", "--wave", "1", "--tickets", "X-1"];
      expect((await runCapturing(args)).code).toBe(1);
      git(repo, "remote", "set-url", "origin", bare);
      expect((await runCapturing(args)).code).toBe(0);
      expect(git(bare, "rev-parse", "spec/7")).toBe(git(repo, "rev-parse", "spec/7"));
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("integrate works when a clean linked worktree holds spec/<id>", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    makeWaveBranch("7", 1, "w1.txt");
    await withHolder(async (holder) => {
      const result = await runCapturing(INTEGRATE_WAVE_ONE);
      expect(result.code).toBe(0);
      expect(git(holder, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "spec/7"));
      expect(git(holder, "status", "--porcelain")).toBe("");
      expect(existsSync(path.join(holder, "w1.txt"))).toBe(true);
      expect(existsSync(path.join(repo, "w1.txt"))).toBe(false);
    });
  });

  test("integrate refuses a dirty linked holder and leaves the branch alone", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    makeWaveBranch("7", 1, "w1.txt");
    await withHolder(async (holder) => {
      writeFileSync(path.join(holder, "README.md"), "dirty\n");
      const before = git(repo, "rev-parse", "spec/7");
      const result = await runCapturing(INTEGRATE_WAVE_ONE);
      expect(result.code).toBe(1);
      expect(result.err).toContain("not clean");
      expect(result.err).toContain(holder);
      expect(git(repo, "rev-parse", "spec/7")).toBe(before);
    });
  });

  test.each([
    ["untracked", ""],
    ["ignored", "w1.txt\n"],
  ])("integrate never overwrites an %s file in the holder", async (_kind, exclude) => {
    await runCapturing(["ensure", "--spec", "7"]);
    makeWaveBranch("7", 1, "w1.txt");
    writeFileSync(path.join(repo, ".git", "info", "exclude"), exclude);
    await withHolder(async (holder) => {
      writeFileSync(path.join(holder, "w1.txt"), "mine\n");
      const before = git(repo, "rev-parse", "spec/7");
      const result = await runCapturing(INTEGRATE_WAVE_ONE);
      expect(result.code).toBe(1);
      expect(readFileSync(path.join(holder, "w1.txt"), "utf8")).toBe("mine\n");
      expect(git(repo, "rev-parse", "spec/7")).toBe(before);
    });
  });

  test("ensure is not blocked by another spec held in another worktree", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    await withHolder(async (holder) => {
      expect((await runCapturing(["ensure", "--spec", "8"])).code).toBe(0);
      process.chdir(holder);
      const fromHolder = await runCapturing(["ensure", "--spec", "9"]);
      process.chdir(repo);
      expect(fromHolder.code).toBe(1);
      expect(fromHolder.err).toContain("spec 7");
    });
  });

  test("a failed push says the merge is local and how to rerun", async () => {
    writeConfig("origin", "merge");
    git(repo, "remote", "add", "origin", path.join(os.tmpdir(), "emet-specbranch-no-remote"));
    await runCapturing(["ensure", "--spec", "7"]);
    makeWaveBranch("7", 1, "w1.txt");
    const result = await runCapturing(INTEGRATE_WAVE_ONE);
    expect(result.code).toBe(1);
    expect(result.err).toContain("the merge is local");
    expect(result.err).toContain("emet spec-branch integrate --spec 7 --wave 1 --tickets X-1");
  });
});

function commitConfig(config: Record<string, unknown>): void {
  commitFile("emet.config.json", JSON.stringify({ version: 1, ...config }));
}

async function refusal(): Promise<string> {
  try {
    const { trunk } = await loadTrustedRepoConfig(repo);
    return `accepted ${trunk}`;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

describe("loadTrustedRepoConfig", () => {
  test("reads local trunk in merge mode, not the checked-out spec branch", async () => {
    commitConfig({ landing: { mode: "merge", specMergeMethod: "squash" } });
    git(repo, "checkout", "-q", "-b", "spec/7");
    commitConfig({ landing: { mode: "merge", specMergeMethod: "merge" } });
    const { config, trunk, note } = await loadTrustedRepoConfig(repo);
    expect(trunk).toBe("main");
    expect(config.landing.specMergeMethod).toBe("squash");
    expect(note).toContain("differs from main");
  });

  test("reads the remote trunk in pr mode, not a local commit ahead of it", async () => {
    const bare = makeBareRemote("trusted");
    try {
      commitConfig({ pr: { autoMerge: false } });
      git(repo, "remote", "add", "origin", bare);
      git(repo, "push", "-q", "origin", "main");
      git(repo, "fetch", "-q", "origin");
      commitConfig({ pr: { autoMerge: true } });
      const { config, trunk, note } = await loadTrustedRepoConfig(repo);
      expect(trunk).toBe("origin/main");
      expect(config.pr.autoMerge).toBe(false);
      expect(note).toContain("differs from origin/main");
    } finally {
      rmSync(bare, { recursive: true, force: true });
    }
  });

  test("follows the base when it names another trunk than the checkout", async () => {
    commitConfig({ repo: { trunk: "develop" }, landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "develop");
    commitConfig({
      repo: { trunk: "develop" },
      landing: { mode: "merge" },
      pr: { autoMerge: false },
    });
    git(repo, "checkout", "-q", "-b", "spec/7");
    commitConfig({ repo: { trunk: "main" }, landing: { mode: "merge" } });
    const { config, trunk } = await loadTrustedRepoConfig(repo);
    expect(trunk).toBe("develop");
    expect(config.pr.autoMerge).toBe(false);
  });

  test("refuses a wave that names its own branch as trunk, locally or on the remote", async () => {
    commitConfig({ pr: { autoMerge: false } });
    git(repo, "checkout", "-q", "-b", "wave");
    commitConfig({ repo: { trunk: "wave" }, pr: { autoMerge: true } });
    expect(await refusal()).toContain("main still names itself");
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "update-ref", "refs/remotes/origin/wave", "wave");
    expect(await refusal()).toContain("origin/main still names itself");
    git(repo, "checkout", "-q", "--detach");
    expect(await refusal()).toContain("origin/main still names itself");
  });

  test("refuses a third branch that holds the wave's config", async () => {
    commitConfig({ commands: { fullSuite: { run: "true" } } });
    git(repo, "checkout", "-q", "-b", "wave");
    commitConfig({ repo: { trunk: "side" } });
    git(repo, "branch", "side");
    commitFile("later.ts", "later\n");
    expect(await refusal()).toContain("main still names itself");
  });

  test("anchors on the remote's default branch, whatever remote the wave names", async () => {
    commitConfig({ repo: { trunk: "develop" } });
    git(repo, "checkout", "-q", "-b", "develop");
    commitFile("a.ts", "a\n");
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "update-ref", "refs/remotes/origin/develop", "develop");
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
    git(repo, "checkout", "-q", "-b", "wave");
    expect(await refusal()).toBe("accepted origin/develop");
    commitConfig({ repo: { trunk: "side", remote: "elsewhere" } });
    git(repo, "branch", "side");
    commitFile("later.ts", "later\n");
    expect(await refusal()).toContain("develop still names itself");
  });

  test("refuses when the trunk the default branch names moved to another, or is gone", async () => {
    commitConfig({ repo: { trunk: "develop" }, landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "develop");
    commitConfig({ repo: { trunk: "next" }, landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "next");
    expect(await refusal()).toBe("accepted next");
    git(repo, "checkout", "-q", "-b", "side");
    commitConfig({ repo: { trunk: "side" }, landing: { mode: "merge" } });
    expect(await refusal()).toContain("develop names next");
    git(repo, "branch", "-D", "develop");
    expect(await refusal()).toContain("main names develop");
  });

  test("without a config on the default branch, a former trunk that names itself still counts", async () => {
    git(repo, "checkout", "-q", "-b", "develop");
    commitConfig({ repo: { trunk: "develop" }, landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "wave");
    commitConfig({ repo: { trunk: "side" }, landing: { mode: "merge" } });
    git(repo, "branch", "side");
    commitFile("later.ts", "later\n");
    expect(await refusal()).toContain("develop still names itself");
  });

  test("refuses a spec branch as trunk from a wave branch", async () => {
    commitConfig({ landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "spec/7");
    commitConfig({ repo: { trunk: "spec/7" }, landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "spec/7-w2");
    commitFile("a.ts", "a\n");
    expect(await refusal()).toContain("main still names itself");
  });

  test("refuses through a trunk name that is not a branch", async () => {
    commitConfig({ landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "wave");
    commitConfig({ repo: { trunk: "HEAD" }, landing: { mode: "merge" } });
    expect(await refusal()).toContain("main still names itself");
  });

  test("accepts a new trunk once the former one names it, or the remote's default does", async () => {
    commitConfig({ landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "develop");
    commitConfig({ repo: { trunk: "develop" }, landing: { mode: "merge" } });
    expect(await refusal()).toContain("main still names itself");
    git(repo, "update-ref", "refs/remotes/origin/develop", "develop");
    git(repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    expect(await refusal()).toBe("accepted develop");
    git(repo, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    git(repo, "branch", "-f", "main", "develop");
    expect(await refusal()).toBe("accepted develop");
  });

  test("accepts the first config of a repo, whatever trunk it names", async () => {
    git(repo, "checkout", "-q", "-b", "develop");
    commitConfig({ repo: { trunk: "develop" }, landing: { mode: "merge" } });
    expect(await refusal()).toBe("accepted develop");
    git(repo, "branch", "-m", "main", "legacy");
    expect(await refusal()).toBe("accepted develop");
  });

  test("refuses a wave that names another remote, whether its ref is a local branch or fetched", async () => {
    commitConfig({ commands: { fullSuite: { run: "true" } } });
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "checkout", "-q", "-b", "wave");
    commitConfig({ repo: { remote: "x" } });
    git(repo, "branch", "x/main");
    commitFile("later.ts", "later\n");
    expect(await refusal()).toContain("origin/main still names itself");
    git(repo, "branch", "-D", "x/main");
    git(repo, "update-ref", "refs/remotes/x/main", "wave~1");
    expect(await refusal()).toContain("origin/main still names itself");
  });

  test("without a config on the default branch, another remote is refused too", async () => {
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    git(repo, "checkout", "-q", "-b", "develop");
    commitConfig({ repo: { trunk: "develop" } });
    git(repo, "update-ref", "refs/remotes/origin/develop", "develop");
    git(repo, "checkout", "-q", "-b", "wave");
    commitConfig({ repo: { trunk: "develop", remote: "x" } });
    git(repo, "update-ref", "refs/remotes/x/develop", "wave");
    expect(await refusal()).toContain("origin/develop still names itself");
  });

  test.each(["heads", "tags"])(
    "refuses a ref under %s that shadows the remote trunk",
    async (namespace) => {
      commitConfig({ commands: { fullSuite: { run: "true" } } });
      git(repo, "update-ref", "refs/remotes/origin/main", "main");
      git(repo, "checkout", "-q", "-b", "wave");
      commitConfig({});
      git(repo, "update-ref", `refs/${namespace}/origin/main`, "wave");
      expect(await refusal()).toContain("does not resolve to the trunk branch");
    },
  );

  test("accepts a remote other than origin, and a trunk that moved to it", async () => {
    commitConfig({ repo: { remote: "upstream" } });
    git(repo, "update-ref", "refs/remotes/upstream/main", "main");
    git(repo, "checkout", "-q", "-b", "wave");
    expect(await refusal()).toBe("accepted upstream/main");
    git(repo, "symbolic-ref", "refs/remotes/upstream/HEAD", "refs/remotes/upstream/main");
    expect(await refusal()).toBe("accepted upstream/main");
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    expect(await refusal()).toBe("accepted upstream/main");
  });

  test("merge mode ignores the remote and a remote trunk left behind", async () => {
    commitConfig({});
    git(repo, "update-ref", "refs/remotes/origin/main", "main");
    commitConfig({ repo: { remote: "upstream" }, landing: { mode: "merge" } });
    git(repo, "checkout", "-q", "-b", "wave");
    expect(await refusal()).toBe("accepted main");
  });

  test("has no note when the checkout agrees with trunk", async () => {
    commitConfig({ landing: { mode: "merge" } });
    expect((await loadTrustedRepoConfig(repo)).note).toBeUndefined();
  });
});

describe("refusals and usage errors", () => {
  test("integrate without a spec branch says to run ensure", async () => {
    const result = await runCapturing([
      "integrate",
      "--spec",
      "7",
      "--wave",
      "1",
      "--tickets",
      "a",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("ensure");
  });

  test("integrate refuses a missing wave branch and an already merged one", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    const missing = await runCapturing([
      "integrate",
      "--spec",
      "7",
      "--wave",
      "1",
      "--tickets",
      "a",
    ]);
    expect(missing.code).toBe(1);
    expect(missing.err).toContain("does not exist");
    git(repo, "branch", waveBranchName("7", 1), specBranchName("7"));
    const merged = await runCapturing([
      "integrate",
      "--spec",
      "7",
      "--wave",
      "1",
      "--tickets",
      "a",
    ]);
    expect(merged.code).toBe(1);
    expect(merged.err).toContain("already merged");
  });

  test("integrate refuses a dirty checked out spec branch", async () => {
    await runCapturing(["ensure", "--spec", "7"]);
    makeWaveBranch("7", 1, "w1.txt");
    git(repo, "checkout", "-q", "spec/7");
    writeFileSync(path.join(repo, "README.md"), "dirty\n");
    const result = await runCapturing([
      "integrate",
      "--spec",
      "7",
      "--wave",
      "1",
      "--tickets",
      "a",
    ]);
    expect(result.code).toBe(1);
    expect(result.err).toContain("not clean");
  });

  test("ensure on an invalid branch name and on a missing trunk are refused", async () => {
    expect((await runCapturing(["ensure", "--spec", "bad name"])).code).toBe(1);
    git(repo, "branch", "-m", "main", "renamed");
    const noTrunk = await runCapturing(["ensure", "--spec", "7"]);
    expect(noTrunk.code).toBe(1);
  });

  test("bad flags are usage errors and --help prints the usage", async () => {
    expect((await runCapturing(["integrate", "--spec"])).code).toBe(2);
    expect(
      (await runCapturing(["integrate", "--spec", "7", "--wave", "x", "--tickets", "a"])).code,
    ).toBe(2);
    expect(
      (await runCapturing(["integrate", "--spec", "7", "--wave", "1", "--tickets", ","])).code,
    ).toBe(2);
    const help = await runCapturing(["--help"]);
    expect(help.code).toBe(0);
    expect(help.out).toContain("usage: emet spec-branch");
  });
});
