import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { claudeHost, resolveAgentHost } from "./agenthost";
import { DEFAULT_FORGE_CONFIG, type ForgeConfig } from "./config";
import {
  createLiveSessionCheck,
  emptyDeletionLog,
  findMergedPullRequest,
  mergedSweepScope,
  parseLocalBranches,
  parseMergedPullRequest,
  planMergedBranch,
  planMergedBranchSweep,
  protectedBranchNames,
  sweepMergedBranches,
} from "./mergedpr";

const TIP = "a".repeat(40);

describe("parseMergedPullRequest", () => {
  test("returns the pull request whose head commit is the tip", () => {
    const stdout = JSON.stringify([
      { number: 7, headRefOid: "b".repeat(40) },
      { number: 9, headRefOid: TIP },
    ]);
    expect(parseMergedPullRequest(stdout, TIP)).toBe(9);
  });

  test("returns null when no pull request has that head commit", () => {
    const stdout = JSON.stringify([{ number: 7, headRefOid: "b".repeat(40) }]);
    expect(parseMergedPullRequest(stdout, TIP)).toBeNull();
    expect(parseMergedPullRequest("[]", TIP)).toBeNull();
  });

  test("returns null for output it cannot interpret", () => {
    expect(parseMergedPullRequest("not json", TIP)).toBeNull();
    expect(parseMergedPullRequest('{"number":1}', TIP)).toBeNull();
    expect(parseMergedPullRequest(`[null, 3, {"headRefOid":"${TIP}"}]`, TIP)).toBeNull();
  });
});

describe("findMergedPullRequest", () => {
  test("asks for the branch and matches on the tip", async () => {
    const asked: string[] = [];
    const found = await findMergedPullRequest("fix/x", TIP, (branch) => {
      asked.push(branch);
      return Promise.resolve({
        exitCode: 0,
        stdout: JSON.stringify([{ number: 12, headRefOid: TIP }]),
      });
    });
    expect(found).toBe(12);
    expect(asked).toEqual(["fix/x"]);
  });

  test("answers null when gh exits non-zero or throws", async () => {
    const failing = await findMergedPullRequest("fix/x", TIP, () =>
      Promise.resolve({ exitCode: 1, stdout: JSON.stringify([{ number: 12, headRefOid: TIP }]) }),
    );
    expect(failing).toBeNull();
    const throwing = await findMergedPullRequest("fix/x", TIP, () =>
      Promise.reject(new Error("gh missing")),
    );
    expect(throwing).toBeNull();
  });
});

describe("findMergedPullRequest with the real gh runner", () => {
  test("asks the gh on PATH and matches the tip", async () => {
    const binDirectory = mkdtempSync(path.join(os.tmpdir(), "mergedpr-gh-"));
    const fakeGh = path.join(binDirectory, "gh");
    writeFileSync(fakeGh, `#!/bin/sh\necho '[{"number": 77, "headRefOid": "${TIP}"}]'\n`);
    chmodSync(fakeGh, 0o755);
    const originalPath = process.env.PATH;
    process.env.PATH = `${binDirectory}:${originalPath ?? ""}`;
    try {
      expect(await findMergedPullRequest("fix/x", TIP)).toBe(77);
      expect(await findMergedPullRequest("fix/x", "b".repeat(40))).toBeNull();
    } finally {
      process.env.PATH = originalPath;
      rmSync(binDirectory, { recursive: true, force: true });
    }
  });
});

describe("parseLocalBranches", () => {
  test("reads name and commit per line and skips blanks", () => {
    expect(parseLocalBranches(`main\t${TIP}\torigin/main\nfix/x\t${"b".repeat(40)}\t\n\n`)).toEqual(
      [
        { name: "main", sha: TIP, upstream: "origin/main" },
        { name: "fix/x", sha: "b".repeat(40), upstream: null },
      ],
    );
  });
});

describe("protectedBranchNames", () => {
  test("holds trunk, the default branch, the main checkout and the current branch", () => {
    expect([...protectedBranchNames("develop", "main", "develop", "fix/x")].toSorted()).toEqual([
      "develop",
      "fix/x",
      "main",
    ]);
    expect([...protectedBranchNames("develop", null, null, null)]).toEqual(["develop"]);
  });
});

describe("planMergedBranch", () => {
  const entry = {
    directory: "/r/.claude/worktrees/w1-integration",
    branch: "test/x",
    lockedReason: null,
  };
  const base = {
    branch: "test/x",
    pullRequest: 5,
    isAgentWorktree: true,
    isDirty: false,
    liveSession: null,
  };

  test("deletes a branch nothing has checked out", () => {
    expect(planMergedBranch({ ...base, entry: undefined })).toEqual({
      action: "delete",
      branch: "test/x",
      pullRequest: 5,
    });
  });

  test("removes a clean, unlocked agent worktree with its branch", () => {
    expect(planMergedBranch({ ...base, entry })).toEqual({
      action: "remove-worktree",
      branch: "test/x",
      pullRequest: 5,
      directory: entry.directory,
    });
  });

  test("keeps a branch checked out outside the agent worktree directory", () => {
    const plan = planMergedBranch({ ...base, entry, isAgentWorktree: false });
    expect(plan.action).toBe("keep");
    expect(plan).toMatchObject({
      reason: `${entry.directory}: checked out outside the agent worktree directory`,
    });
  });

  test("keeps a locked worktree, and a dirty one", () => {
    const locked = planMergedBranch({ ...base, entry: { ...entry, lockedReason: "held" } });
    expect(locked).toMatchObject({
      action: "keep",
      reason: `${entry.directory}: worktree is locked`,
    });
    const dirty = planMergedBranch({ ...base, entry, isDirty: true });
    expect(dirty).toMatchObject({
      action: "keep",
      reason: `${entry.directory}: worktree has uncommitted changes`,
    });
  });
});

function listing(stdout: string, exitCode = 0) {
  return () => Promise.resolve({ exitCode, stdout, stderr: "" });
}

describe("createLiveSessionCheck", () => {
  test("names a directory that is, or contains, a session's working directory", async () => {
    const check = createLiveSessionCheck(
      claudeHost,
      listing(JSON.stringify([{ cwd: "/w/a" }, { cwd: "/w/b/deep/er" }])),
    );
    expect(await check("/w/a")).toBe("working directory of a live session");
    expect(await check("/w/b")).toBe("working directory of a live session");
    expect(await check("/w/a-sibling")).toBeNull();
    expect(await check("/w/a/nested")).toBeNull();
  });

  test("keeps the caller's own working directory", async () => {
    const check = createLiveSessionCheck(claudeHost, listing("[]"));
    expect(await check(process.cwd())).toBe("working directory of a live session");
  });

  test("an unreadable list keeps every directory", async () => {
    const unreadable = "live sessions could not be read";
    for (const runner of [
      listing("[]", 1),
      listing("not json"),
      listing("{}"),
      listing('[{"name":"no cwd"}]'),
      () => Promise.reject(new Error("no claude")),
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: one runner at a time
      expect(await createLiveSessionCheck(claudeHost, runner)("/w/a")).toBe(unreadable);
    }
  });

  test("a Codex session recorded in the worktree is live, with no claude needed", async () => {
    const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mergedpr-codex-")));
    try {
      const check = createLiveSessionCheck(resolveAgentHost("codex"), listing("", 127));
      expect(await check(directory)).toBeNull();
      const sessions = path.join(directory, ".emet", "runs", "s1", "sessions");
      mkdirSync(sessions, { recursive: true });
      writeFileSync(path.join(sessions, "s1.json"), "{}");
      writeFileSync(
        path.join(sessions, "s1.state.json"),
        JSON.stringify({
          pid: process.pid,
          threadId: "t",
          jsonlPath: path.join(sessions, "s1.jsonl"),
          cwd: directory,
        }),
      );
      expect(await check(directory)).toBe("working directory of a live session");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

/** A lookup that knows the merged pull requests by branch name and head commit. */
function mergedPullRequests(known: Record<string, { number: number; sha: string }>) {
  return (branch: string, tipSha: string): Promise<number | null> => {
    const match = known[branch];
    return Promise.resolve(match?.sha === tipSha ? match.number : null);
  };
}

const noLiveSession = (): Promise<string | null> => Promise.resolve(null);

describe("merged branch sweep against a real repository", () => {
  const originalDirectory = process.cwd();
  const originalExitCode = process.exitCode;
  let repo: string;
  let logSpy: { mockRestore: () => void; mock: { calls: unknown[][] } };

  const config: ForgeConfig = {
    ...DEFAULT_FORGE_CONFIG,
    repo: { ...DEFAULT_FORGE_CONFIG.repo, trunk: "develop", remote: "origin" },
    ticket: { ...DEFAULT_FORGE_CONFIG.ticket, branchPrefix: "cla" },
    landing: { ...DEFAULT_FORGE_CONFIG.landing, mode: "pr" },
  };

  function git(...args: string[]): string {
    const result = Bun.spawnSync(["git", "-C", repo, ...args]);
    if (result.exitCode !== 0)
      throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
    return result.stdout.toString().trim();
  }

  function commitOn(branch: string, file: string): string {
    git("checkout", "-q", "-b", branch, "develop");
    writeFileSync(path.join(repo, file), `${branch}\n`);
    git("add", ".");
    git("commit", "-q", "-m", branch);
    const sha = git("rev-parse", "HEAD");
    git("checkout", "-q", "develop");
    return sha;
  }

  function branchNames(): string[] {
    return git("branch", "--format=%(refname:short)")
      .split("\n")
      .filter((name) => name.length > 0)
      .toSorted();
  }

  function printed(): string {
    return logSpy.mock.calls.map((call) => String(call[0])).join("\n");
  }

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "mergedpr-")));
    git("init", "-q", "-b", "develop");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    git("config", "commit.gpgsign", "false");
    writeFileSync(path.join(repo, "file.txt"), "base\n");
    git("add", ".");
    git("commit", "-q", "-m", "base");
    mkdirSync(path.join(repo, ".claude", "worktrees"), { recursive: true });
    process.chdir(repo);
    process.exitCode = 0;
    logSpy = spyOn(console, "log").mockReturnValue(undefined);
  });

  afterEach(() => {
    logSpy.mockRestore();
    process.chdir(originalDirectory);
    process.exitCode = originalExitCode ?? 0;
    rmSync(repo, { recursive: true, force: true });
  });

  test("deletes a squash-merged branch after trunk moved on", async () => {
    const sha = commitOn("test/raise-coverage", "a.txt");
    writeFileSync(path.join(repo, "a.txt"), "squashed and then changed again\n");
    git("add", ".");
    git("commit", "-q", "-m", "squash, then more work on trunk");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: mergedPullRequests({ "test/raise-coverage": { number: 457, sha } }),
    });

    expect(branchNames()).toEqual(["develop"]);
    expect(result.deleted).toEqual(["test/raise-coverage (PR #457 merged)"]);
    expect(printed()).toContain("Deleted 1 branch(es) whose pull request merged:");
    expect(process.exitCode).toBe(0);
  });

  test("keeps a branch whose tip is not the merged head commit", async () => {
    const sha = commitOn("fix/extra-local-commit", "a.txt");
    git("checkout", "-q", "fix/extra-local-commit");
    writeFileSync(path.join(repo, "b.txt"), "not pushed\n");
    git("add", ".");
    git("commit", "-q", "-m", "local only");
    git("checkout", "-q", "develop");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: mergedPullRequests({ "fix/extra-local-commit": { number: 1, sha } }),
    });

    expect(branchNames()).toEqual(["develop", "fix/extra-local-commit"]);
    expect(result.deleted).toEqual([]);
  });

  test("keeps everything when the lookup finds nothing", async () => {
    commitOn("chore/open-pr", "a.txt");
    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: () => Promise.resolve(null),
    });
    expect(branchNames()).toEqual(["chore/open-pr", "develop"]);
    expect(result).toEqual({ deleted: [], scaffolds: [], kept: [], failures: [] });
    expect(printed()).toBe("");
  });

  test("deletes a host scaffold branch that trunk already contains", async () => {
    git("branch", "worktree-release-notes");
    git("branch", "feature-without-commits");
    writeFileSync(path.join(repo, "a.txt"), "trunk moved on\n");
    git("add", ".");
    git("commit", "-q", "-m", "more work on trunk");

    const result = await sweepMergedBranches({
      config: { ...config, landing: { ...DEFAULT_FORGE_CONFIG.landing, mode: "merge" } },
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: () => Promise.resolve(null),
    });

    expect(branchNames()).toEqual(["develop", "feature-without-commits"]);
    expect(result.scaffolds).toEqual(["worktree-release-notes"]);
    expect(printed()).toContain("Deleted 1 host scaffold branch(es) already in develop:");
  });

  test("keeps a scaffold branch that holds a commit, is checked out or tracks an upstream", async () => {
    commitOn("worktree-with-work", "a.txt");
    git("branch", "worktree-checked-out");
    const directory = path.join(repo, ".claude", "worktrees", "checked-out");
    git("worktree", "add", "-q", directory, "worktree-checked-out");
    git("branch", "worktree-tracking");
    git("branch", "-q", "--set-upstream-to", "develop", "worktree-tracking");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: () => Promise.resolve(null),
    });

    expect(result.scaffolds).toEqual([]);
    expect(branchNames()).toEqual([
      "develop",
      "worktree-checked-out",
      "worktree-tracking",
      "worktree-with-work",
    ]);
  });

  test("keeps the scaffold branch of a worktree that is still alive on another branch", async () => {
    git("branch", "worktree-release-notes");
    commitOn("docs/release-notes", "a.txt");
    const directory = path.join(repo, ".claude", "worktrees", "release-notes");
    git("worktree", "add", "-q", directory, "docs/release-notes");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: () => Promise.resolve(null),
    });

    expect(result.scaffolds).toEqual([]);
    expect(branchNames()).toEqual(["develop", "docs/release-notes", "worktree-release-notes"]);
  });

  test("a dry run reports the scaffold branch and leaves it", async () => {
    git("branch", "worktree-release-notes");
    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: true,
      findMergedPullRequest: () => Promise.resolve(null),
    });
    expect(result.scaffolds).toEqual(["worktree-release-notes"]);
    expect(branchNames()).toEqual(["develop", "worktree-release-notes"]);
    expect(printed()).toContain("Would delete 1 host scaffold branch(es) already in develop:");
  });

  test("never considers trunk, the current branch, or worker and scaffold branches", async () => {
    const current = commitOn("fix/current", "a.txt");
    const worker = commitOn("cla-12-some-ticket", "b.txt");
    const scaffold = commitOn("worktree-agent-abc", "c.txt");
    git("checkout", "-q", "fix/current");
    const asked: string[] = [];

    await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: (branch) => {
        asked.push(branch);
        return Promise.resolve(1);
      },
    });

    expect(asked).toEqual([]);
    expect(branchNames()).toEqual([
      "cla-12-some-ticket",
      "develop",
      "fix/current",
      "worktree-agent-abc",
    ]);
    expect([current, worker, scaffold].every((sha) => sha.length === 40)).toBe(true);
  });

  test("removes a clean integration worktree together with its branch", async () => {
    const sha = commitOn("test/integration", "a.txt");
    const directory = path.join(repo, ".claude", "worktrees", "emet1w1-integration");
    git("worktree", "add", "-q", directory, "test/integration");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: mergedPullRequests({ "test/integration": { number: 3, sha } }),
    });

    expect(branchNames()).toEqual(["develop"]);
    expect(git("worktree", "list", "--porcelain")).not.toContain("emet1w1-integration");
    expect(result.deleted).toEqual([`test/integration (PR #3 merged, with worktree ${directory})`]);
  });

  test("keeps a dirty worktree, a locked one and one outside the agent directory", async () => {
    const dirtySha = commitOn("test/dirty", "a.txt");
    const lockedSha = commitOn("test/locked", "b.txt");
    const outsideSha = commitOn("test/outside", "c.txt");
    const dirty = path.join(repo, ".claude", "worktrees", "dirty");
    const locked = path.join(repo, ".claude", "worktrees", "locked");
    const outside = path.join(repo, "elsewhere");
    git("worktree", "add", "-q", dirty, "test/dirty");
    git("worktree", "add", "-q", locked, "test/locked");
    git("worktree", "add", "-q", outside, "test/outside");
    writeFileSync(path.join(dirty, "uncommitted.txt"), "work\n");
    git("worktree", "lock", locked, "--reason", "someone holds this");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: mergedPullRequests({
        "test/dirty": { number: 1, sha: dirtySha },
        "test/locked": { number: 2, sha: lockedSha },
        "test/outside": { number: 3, sha: outsideSha },
      }),
    });

    expect(branchNames()).toEqual(["develop", "test/dirty", "test/locked", "test/outside"]);
    expect(result.deleted).toEqual([]);
    expect(result.kept).toEqual([
      `test/dirty (PR #1 merged) — ${dirty}: worktree has uncommitted changes`,
      `test/locked (PR #2 merged) — ${locked}: worktree is locked`,
      `test/outside (PR #3 merged) — ${outside}: checked out outside the agent worktree directory`,
    ]);
    git("worktree", "unlock", locked);
  });

  async function sweepOneWorktree(liveSession: () => Promise<string | null>) {
    const sha = commitOn("test/integration", "a.txt");
    const directory = path.join(repo, ".claude", "worktrees", "coordinator");
    git("worktree", "add", "-q", directory, "test/integration");
    writeFileSync(path.join(repo, ".git", "info", "exclude"), ".emet/\n");
    mkdirSync(path.join(directory, ".emet"));
    writeFileSync(path.join(directory, ".emet", "review.json"), "ledger");
    const deletions = emptyDeletionLog();
    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      dryRun: false,
      liveSession,
      deletions,
      findMergedPullRequest: mergedPullRequests({ "test/integration": { number: 3, sha } }),
    });
    return { directory, result, deletions };
  }

  test("keeps and reports a merged clean worktree a live session works in", async () => {
    const { directory, result, deletions } = await sweepOneWorktree(() =>
      Promise.resolve("working directory of a live session"),
    );

    expect(existsSync(path.join(directory, ".emet", "review.json"))).toBe(true);
    expect(branchNames()).toEqual(["develop", "test/integration"]);
    const line = `test/integration (PR #3 merged) — ${directory}: working directory of a live session`;
    expect(result.kept).toEqual([line]);
    expect(printed()).toContain(line);
    expect(deletions).toEqual({ paths: [], branches: [], archives: [] });
  });

  test("archives .emet before removing a worktree and logs every deletion", async () => {
    const { directory, deletions } = await sweepOneWorktree(noLiveSession);

    expect(existsSync(directory)).toBe(false);
    expect(deletions.paths).toEqual([directory]);
    expect(deletions.branches).toEqual(["test/integration"]);
    const archiveRoot = path.join(repo, ".git", ".emet", "archive");
    const [name = ""] = readdirSync(archiveRoot);
    expect(name).toStartWith("coordinator-");
    expect(deletions.archives).toEqual([path.join(archiveRoot, name)]);
    expect(readFileSync(path.join(archiveRoot, name, ".emet", "review.json"), "utf8")).toBe(
      "ledger",
    );
  });

  test("keeps the worktree when its records cannot be archived", async () => {
    mkdirSync(path.join(repo, ".git", ".emet"));
    writeFileSync(path.join(repo, ".git", ".emet", "archive"), "in the way");

    const { directory, result, deletions } = await sweepOneWorktree(noLiveSession);

    expect(existsSync(path.join(directory, ".emet", "review.json"))).toBe(true);
    expect(branchNames()).toContain("test/integration");
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toContain("could not archive");
    expect(deletions.paths).toEqual([]);
  });

  test("a run scope deletes only that run's and its spec's merged branches", async () => {
    const otherSpecSha = commitOn("spec/20", "a.txt");
    const ownSpecSha = commitOn("spec/10", "b.txt");
    const ownWaveSha = commitOn("spec/10-w2", "c.txt");
    const ownIntegrationSha = commitOn("test/own", "d.txt");
    const unattributedSha = commitOn("fix/unattributed", "e.txt");
    const similarSha = commitOn("spec/100", "f.txt");
    git("branch", "worktree-notes");
    const other = path.join(repo, ".claude", "worktrees", "emet20w1101010-integration");
    const own = path.join(repo, ".claude", "worktrees", "emet10w1101010-integration");
    git("worktree", "add", "-q", other, "spec/20");
    git("worktree", "add", "-q", own, "test/own");
    const lookup = mergedPullRequests({
      "spec/20": { number: 1, sha: otherSpecSha },
      "spec/10": { number: 2, sha: ownSpecSha },
      "spec/10-w2": { number: 3, sha: ownWaveSha },
      "test/own": { number: 4, sha: ownIntegrationSha },
      "fix/unattributed": { number: 5, sha: unattributedSha },
      "spec/100": { number: 6, sha: similarSha },
    });

    await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      scope: mergedSweepScope("emet10w2202020"),
      findMergedPullRequest: lookup,
    });

    expect(branchNames()).toEqual([
      "develop",
      "fix/unattributed",
      "spec/100",
      "spec/20",
      "worktree-notes",
    ]);
    expect(existsSync(other)).toBe(true);
    expect(existsSync(own)).toBe(false);
  });

  test("a run id that names no spec scopes the sweep to that id alone", () => {
    expect(mergedSweepScope("session_abc")).toEqual({ runId: "session_abc", spec: null });
    expect(mergedSweepScope("emet10w2202020")).toEqual({ runId: "emet10w2202020", spec: "10" });
    expect(mergedSweepScope("emetAO-12w1202020").spec).toBe("AO-12");
    expect(mergedSweepScope("spec10").spec).toBe("10");
  });

  test("reports a branch it cannot delete as a failure and sets the exit code", async () => {
    const sha = commitOn("chore/stuck", "a.txt");
    git("branch", "worktree-stuck");
    writeFileSync(path.join(repo, ".git", "refs", "heads", "chore", "stuck.lock"), "");
    writeFileSync(path.join(repo, ".git", "refs", "heads", "worktree-stuck.lock"), "");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: mergedPullRequests({ "chore/stuck": { number: 9, sha } }),
    });

    expect(result.deleted).toEqual([]);
    expect(result.scaffolds).toEqual([]);
    expect(result.failures).toHaveLength(2);
    expect(result.failures.some((failure) => failure.startsWith("chore/stuck"))).toBe(true);
    expect(result.failures.some((failure) => failure.startsWith("worktree-stuck"))).toBe(true);
    expect(printed()).toContain("failed to delete 2 branch(es)");
    expect(process.exitCode).toBe(1);
  });

  test("a scaffold branch the sweep already deleted is not reported twice", async () => {
    git("branch", "worktree-docs");
    const sha = git("rev-parse", "worktree-docs");

    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: true,
      findMergedPullRequest: mergedPullRequests({ "worktree-docs": { number: 5, sha } }),
    });

    expect(result.deleted).toEqual(["worktree-docs (PR #5 merged)"]);
    expect(result.scaffolds).toEqual([]);
  });

  test("a dry run reports the branch and deletes nothing", async () => {
    const sha = commitOn("chore/release", "a.txt");
    const result = await sweepMergedBranches({
      config,
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: true,
      findMergedPullRequest: mergedPullRequests({ "chore/release": { number: 8, sha } }),
    });
    expect(branchNames()).toEqual(["chore/release", "develop"]);
    expect(result.deleted).toEqual(["chore/release (PR #8 merged)"]);
    expect(printed()).toContain("Would delete 1 branch(es) whose pull request merged:");
  });

  test("plans nothing when landing is a local merge", async () => {
    commitOn("chore/release", "a.txt");
    const plans = await planMergedBranchSweep({
      config: { ...config, landing: { ...DEFAULT_FORGE_CONFIG.landing, mode: "merge" } },
      host: claudeHost,
      liveSession: noLiveSession,
      dryRun: false,
      findMergedPullRequest: () => Promise.resolve(1),
    });
    expect(plans).toEqual([]);
  });
});
