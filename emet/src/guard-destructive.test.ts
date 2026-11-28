import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  checkDestructiveCommand,
  checkEditSurface,
  findDestructiveOperation,
} from "./guard-destructive";

const DENIED = [
  "git reset --hard HEAD~1",
  "git -C /x reset --hard",
  "git clean -fd",
  "git clean --force -d",
  "git push --force origin main",
  "git push -f",
  "git push origin +main",
  "git branch -D feature",
  "git branch -d -f feature",
  "git branch -f -d feature",
  "git branch -df feature",
  "git branch --delete --force feature",
  "git branch --force --delete feature",
  "git branch -d --force feature",
  "rm -rf node_modules",
  "rm -r dir",
  "rm --recursive dir",
  "env FOO=1 git reset --hard",
  "sudo rm -rf /tmp/x",
  "timeout 10 git push --force",
  "echo a | xargs rm -r",
  `sh -c "git clean -fdx"`,
  `bash -c 'cd x && git branch -D y'`,
  `cat <<EOF | sh\nls\nrm -rf build\nEOF`,
  'psql -c "DROP TABLE users"',
  'psql -c "drop table users"',
  "echo ok; TRUNCATE TABLE logs",
];
const ALLOWED = [
  "git reset --soft HEAD~1",
  "git reset HEAD file",
  "git clean -n",
  "git push origin feature",
  "git push --force-with-lease",
  "git branch -d merged",
  "git branch -f moved HEAD~1",
  "git branch --format=%(refname) --delete merged",
  "git branch -a",
  "rm file.txt",
  "rm -f file.txt",
  "truncate -s 0 file.log",
  'echo "git reset --hard is dangerous"',
  'git commit -m "docs: explain rm -r and DROP TABLE"',
  'grep -rn "git push --force" docs',
  "ls -la && bun test",
  "rg DROP src",
];

describe("destructive commands", () => {
  for (const command of DENIED) {
    test(`denies ${JSON.stringify(command)}`, () => {
      expect(findDestructiveOperation(command)).not.toBeNull();
      expect(checkDestructiveCommand({ tool_name: "Bash", tool_input: { command } }).decision).toBe(
        "deny",
      );
    });
  }
  for (const command of ALLOWED) {
    test(`allows ${JSON.stringify(command)}`, () => {
      expect(findDestructiveOperation(command)).toBeNull();
    });
  }
  test("names the emet binary when it denies", () => {
    const verdict = checkDestructiveCommand({
      tool_name: "Bash",
      tool_input: { command: "git clean -fd" },
    });
    expect(verdict.decision === "deny" ? verdict.reason : "").toMatch(/^emet guard: /);
  });
  test("points a denied forced branch delete at emet cleanup", () => {
    const verdict = checkDestructiveCommand({
      tool_name: "Bash",
      tool_input: { command: ["git", "branch", "-D", "fix/landed"].join(" ") },
    });
    expect(verdict.decision === "deny" ? verdict.reason : "").toContain(
      "`emet cleanup` deletes the branches whose pull request merged",
    );
  });
  test("offers no alternative for a rule that has none", () => {
    const verdict = checkDestructiveCommand({
      tool_name: "Bash",
      tool_input: { command: "git clean -fd" },
    });
    expect(verdict.decision === "deny" ? verdict.reason : "").toEndWith(
      "Use a non-destructive alternative, or ask the user to run it.",
    );
  });
  test("ignores non-Bash tools", () => {
    expect(
      checkDestructiveCommand({ tool_name: "Read", tool_input: { command: "rm -rf /" } }).decision,
    ).toBe("allow");
  });
});

function withSurfaceFile(content: string, run: (root: string) => void): void {
  const root = mkdtempSync(path.join(os.tmpdir(), "emet-surface-file-"));
  try {
    mkdirSync(path.join(root, ".emet"));
    writeFileSync(path.join(root, ".emet", "surface.json"), content);
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const decideIn = (cwd: string, file_path: string) =>
  checkEditSurface({ tool_name: "Write", cwd, tool_input: { file_path } }).decision;

describe("edit surfaces", () => {
  const surface = { root: "/repo", globs: ["emet/src/guard*.ts", "emet/bin/emet.ts"] };
  const load = () => surface;
  const edit = (
    file_path: string,
    loader: (cwd: string) => { root: string; globs: string[] } | null = load,
  ) =>
    checkEditSurface({ tool_name: "Edit", cwd: "/repo", tool_input: { file_path } }, loader)
      .decision;

  test("allows inside, denies outside", () => {
    expect(edit("/repo/emet/src/guard.ts")).toBe("allow");
    expect(edit("emet/bin/emet.ts")).toBe("allow");
    expect(edit("/repo/emet/src/claims.ts")).toBe("deny");
    expect(edit("/etc/passwd")).toBe("deny");
    expect(edit("/repo/../other/x.ts")).toBe("deny");
  });
  test("allows the OS temp dir but still denies other outside paths", () => {
    expect(edit(path.join(os.tmpdir(), "claude-1000", "scratchpad", "x.md"))).toBe("allow");
    expect(edit("/home/other/x.ts")).toBe("deny");
  });
  test("always allows .emet and legacy .forge notes", () => {
    expect(edit("/repo/.emet/handoff-CLA-30.md")).toBe("allow");
    expect(edit("/repo/.forge/handoff-CLA-30.md")).toBe("allow");
  });
  test("names the emet binary when it denies", () => {
    const verdict = checkEditSurface(
      { tool_name: "Edit", cwd: "/repo", tool_input: { file_path: "/repo/emet/src/claims.ts" } },
      load,
    );
    expect(verdict.decision === "deny" ? verdict.reason : "").toMatch(/^emet guard: /);
  });
  for (const runDirectory of [".emet", ".forge"]) {
    test(`reads the surface file from ${runDirectory}/surface.json`, () => {
      const root = mkdtempSync(path.join(os.tmpdir(), "emet-surface-test-"));
      try {
        mkdirSync(path.join(root, runDirectory));
        writeFileSync(
          path.join(root, runDirectory, "surface.json"),
          JSON.stringify({ surfaces: ["allowed.ts"] }),
        );
        const decide = (file_path: string) =>
          checkEditSurface({ tool_name: "Write", cwd: root, tool_input: { file_path } }).decision;
        expect(decide("allowed.ts")).toBe("allow");
        expect(decide("other.ts")).toBe("deny");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  }
  describe("literal paths with route-segment brackets and parentheses", () => {
    const routeSurface = {
      root: "/repo",
      globs: [
        "src/app/[locale]/admin/(dashboard)/x.tsx",
        "src/app/[[...slug]]/page.tsx",
        "src/routes/\\[id\\]/**",
        "lib/**",
      ],
    };
    const editRoute = (file_path: string) => edit(file_path, () => routeSurface);

    test("allows a write to a surface path listed literally", () => {
      expect(editRoute("src/app/[locale]/admin/(dashboard)/x.tsx")).toBe("allow");
      expect(editRoute("/repo/src/app/[[...slug]]/page.tsx")).toBe("allow");
    });
    test("does not widen a bracket segment into a character class", () => {
      expect(editRoute("src/app/l/admin/(dashboard)/x.tsx")).toBe("deny");
      expect(editRoute("src/app/e/admin/(dashboard)/x.tsx")).toBe("deny");
      expect(editRoute("src/app/[locale]/admin/dashboard/x.tsx")).toBe("deny");
      expect(editRoute("src/app/s/page.tsx")).toBe("deny");
    });
    test("keeps real globs working, including already escaped brackets", () => {
      expect(editRoute("lib/deep/nested/file.ts")).toBe("allow");
      expect(editRoute("src/routes/[id]/page.svelte")).toBe("allow");
      expect(editRoute("src/routes/i/page.svelte")).toBe("deny");
    });
  });
  test("no surface file means no restriction", () => {
    expect(edit("/repo/anything.ts", () => null)).toBe("allow");
  });
  describe("surface file discovery", () => {
    test("accepts a bare array of globs", () => {
      withSurfaceFile(JSON.stringify(["only.ts", 7]), (root) => {
        expect(decideIn(root, "only.ts")).toBe("allow");
        expect(decideIn(root, "other.ts")).toBe("deny");
      });
    });
    test("treats unreadable or malformed files as no restriction", () => {
      withSurfaceFile("{not json", (root) => {
        expect(decideIn(root, "anything.ts")).toBe("allow");
      });
      withSurfaceFile(JSON.stringify({ surfaces: "nope" }), (root) => {
        expect(decideIn(root, "anything.ts")).toBe("allow");
      });
      withSurfaceFile(JSON.stringify("text"), (root) => {
        expect(decideIn(root, "anything.ts")).toBe("allow");
      });
    });
    test("walks up from a nested directory to find the file", () => {
      withSurfaceFile(JSON.stringify({ surfaces: ["sub/ok.ts"] }), (root) => {
        const nested = path.join(root, "sub", "deeper");
        mkdirSync(nested, { recursive: true });
        expect(decideIn(nested, path.join(root, "sub", "ok.ts"))).toBe("allow");
        expect(decideIn(nested, path.join(root, "sub", "no.ts"))).toBe("deny");
      });
    });
    test("stops at the filesystem root when no surface file exists", () => {
      expect(decideIn("/", "x.ts")).toBe("allow");
    });
  });
});

describe("leading command word", () => {
  test("a command made only of wrappers and assignments is not destructive", () => {
    expect(findDestructiveOperation("FOO=1 sudo -u root")).toBeNull();
  });
});

const bash = (command: string) =>
  checkDestructiveCommand({ tool_name: "Bash", tool_input: { command } }).decision;

describe("review regressions", () => {
  test("allows commit and PR bodies that mention destructive commands", () => {
    expect(
      bash(
        "git commit -m \"$(cat <<'EOF'\nfeat: x\n\n- Deny git reset --hard, DROP TABLE\nEOF\n)\"",
      ),
    ).toBe("allow");
    expect(bash("gh pr create --body \"$(cat <<'EOF'\ndenies git push --force\nEOF\n)\"")).toBe(
      "allow",
    );
  });
  test("ignores patterns inside grep, rg and jq arguments and plain heredoc bodies", () => {
    expect(bash('grep "git reset --hard" file')).toBe("allow");
    expect(bash('cat f | grep "a; git reset --hard" x')).toBe("allow");
    expect(bash("rg 'rm -rf' src | wc -l")).toBe("allow");
    expect(bash(`jq '.x | "git reset --hard"' f.json`)).toBe("allow");
    expect(bash("cat > notes.md <<'EOF'\nrun git reset --hard\nEOF")).toBe("allow");
    expect(bash('echo ok; bash -c "git reset --hard"')).toBe("deny");
  });
  test("still denies destructive heredoc bodies fed to a shell", () => {
    expect(bash("sh <<EOF\ngit reset --hard\nEOF")).toBe("deny");
  });
  test("denies destructive heredoc bodies fed to any interpreter", () => {
    expect(bash("python3 - <<EOF\nimport os\nos.system('rm -rf build')\nEOF")).toBe("deny");
    expect(bash("node <<EOF\nrequire('child_process').execSync('git reset --hard')\nEOF")).toBe(
      "deny",
    );
    expect(bash("perl <<'EOF'\nsystem('git push --force');\nEOF")).toBe("deny");
    expect(bash("ruby <<EOF\n`rm -rf x`\nEOF")).toBe("deny");
  });
  test("denies heredoc bodies behind sudo, env, docker exec and ssh wrappers", () => {
    expect(bash("sudo -u bob bash <<EOF\nrm -rf /srv/app\nEOF")).toBe("deny");
    expect(bash("env FOO=1 bash <<EOF\ngit reset --hard\nEOF")).toBe("deny");
    expect(bash("docker exec -i c sh <<EOF\nrm -rf /data\nEOF")).toBe("deny");
    expect(bash("ssh host <<EOF\ngit clean -fd\nEOF")).toBe("deny");
    expect(bash("kubectl exec -i pod -- sh <<EOF\nrm -rf /data\nEOF")).toBe("deny");
  });
  test("denies a data heredoc piped into an interpreter", () => {
    expect(bash("cat <<EOF | python3 -\nimport shutil; shutil.rmtree('x')  # rm -rf x\nEOF")).toBe(
      "deny",
    );
  });
  test("skips heredoc bodies only for commands that read them as data", () => {
    expect(bash("tee notes.md <<'EOF'\nrun git reset --hard\nEOF")).toBe("allow");
    expect(bash("cat <<'EOF' | tee notes.md\nrun git reset --hard\nEOF")).toBe("allow");
    expect(bash("git commit -F - <<'EOF'\nfix: deny rm -rf in heredocs\nEOF")).toBe("allow");
    expect(bash("<<'EOF' > notes.md\nrun git push --force\nEOF")).toBe("allow");
    expect(bash("cat<<EOF >> notes.md\nDROP TABLE users\nEOF")).toBe("allow");
  });
  test("denies destructive heredoc bodies not opened by the first command", () => {
    expect(bash("echo hi; bash <<EOF\nrm -rf x\nEOF")).toBe("deny");
    expect(bash("git commit --allow-empty -m x; bash <<EOF\nrm -rf x\nEOF")).toBe("deny");
    expect(bash("gh api x; bash <<EOF\ngit push --force\nEOF")).toBe("deny");
    expect(bash("grep . <<EOF | sh\nrm -rf x\nEOF")).toBe("deny");
  });
  test("denies path-qualified, escaped and substituted rm", () => {
    expect(bash("/bin/rm -rf x")).toBe("deny");
    expect(bash("\\rm -rf x")).toBe("deny");
    expect(bash("echo $(rm -rf x)")).toBe("deny");
    expect(bash('echo "rm -rf x" | sh')).toBe("deny");
  });
});
