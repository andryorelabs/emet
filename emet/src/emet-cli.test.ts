import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { COMMANDS } from "./commands";
import { unknownFlags } from "./flags";

const repoRoot = path.join(import.meta.dir, "..", "..");

function parseEnvelope(text: string): unknown {
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

const entry = path.join(import.meta.dir, "..", "bin", "emet.ts");

function runCli(args: string[]): { stdout: string; stderr: string; exitCode: number | null } {
  const result = Bun.spawnSync(["bun", entry, ...args], {
    env: { ...process.env, NO_COLOR: "1" },
  });
  return {
    stdout: result.stdout.toString(),
    stderr: result.stderr.toString(),
    exitCode: result.exitCode,
  };
}

describe("emet --help", () => {
  test("help --all lists exactly the COMMANDS registry names", () => {
    const result = runCli(["help", "--all"]);
    const listed = result.stdout
      .split("\n")
      .filter((line) => /^ {2}\S/.test(line) && !line.startsWith("  emet "))
      .map((line) => line.trim().split(/\s+/)[0] ?? "");
    const registered = COMMANDS.map((command) => command.name);
    const missing = registered.filter((name) => !listed.includes(name));
    const extra = listed.filter((name) => !registered.includes(name));
    expect({ missing, extra }).toEqual({ missing: [], extra: [] });
  });
});

describe("emet CLI", () => {
  test("--version prints the bare version", () => {
    const result = runCli(["--version"]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("0.0.0-dev\n");
  });

  test("--version --json prints one ok envelope", () => {
    const result = runCli(["--version", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(parseEnvelope(result.stdout)).toEqual({
      ok: true,
      data: { version: "0.0.0-dev" },
      error: null,
    });
  });

  test("an unknown flag exits 2 and names the flag", () => {
    const result = runCli(["status", "--bogus"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("--bogus");
  });

  test("an unknown flag under --json is one failure envelope", () => {
    const result = runCli(["status", "--bogus", "--json"]);
    expect(result.exitCode).toBe(2);
    expect(parseEnvelope(result.stdout)).toMatchObject({ ok: false, error: { code: "usage" } });
  });

  test("setup accepts --notice with --data-dir", () => {
    const dataDirectory = mkdtempSync(path.join(tmpdir(), "emet-setup-"));
    try {
      const result = runCli(["setup", "--notice", "--data-dir", dataDirectory]);
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain("unknown flag");
    } finally {
      rmSync(dataDirectory, { recursive: true, force: true });
    }
  });

  test("every emet command in hooks.json uses only declared flags", () => {
    const hookConfig = readFileSync(path.join(repoRoot, "hooks", "hooks.json"), "utf8");
    const commands = [
      ...hookConfig.matchAll(/bin\/emet\\"\s+([a-z-]+)((?:\s+[^"\\]+|\s+\\"[^"\\]*\\")*)/g),
    ];
    expect(commands.length).toBeGreaterThan(0);
    for (const [, name, rest] of commands) {
      const spec = COMMANDS.find((command) => command.name === name);
      expect(spec).toBeDefined();
      if (spec === undefined) continue;
      const argv = (rest ?? "").trim().split(/\s+/).filter(Boolean);
      expect(unknownFlags(spec, argv)).toEqual([]);
    }
  });

  test("an unknown command exits 2", () => {
    expect(runCli(["nope"]).exitCode).toBe(2);
  });

  test("a mistyped command prints one line with the closest command and emet help", () => {
    const result = runCli(["doctr"]);
    expect(result.exitCode).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe(
      '✗ unknown command "doctr"\nTry: Did you mean emet doctor? Run `emet help`.\n',
    );
  });

  test("a mistyped command under --json is one failure envelope with the suggestion", () => {
    const result = runCli(["doctr", "--json"]);
    expect(result.exitCode).toBe(2);
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "usage", fix: "Did you mean emet doctor? Run `emet help`." },
    });
  });

  test("root help groups human commands, hides plumbing and ends with the docs link", () => {
    const result = runCli(["--help"]);
    expect(result.exitCode).toBe(0);
    for (const title of ["Set up", "Work", "Maintain"])
      expect(result.stdout).toContain(`${title}\n`);
    expect(result.stdout).not.toContain("  claims ");
    expect(result.stdout).toContain("emet help --all");
    expect(result.stdout).toContain("https://emet.andryore.dev");
    expect(runCli(["help"]).stdout).toBe(result.stdout);
  });

  test("help <command> equals <command> --help and --json returns the same data", () => {
    const viaHelp = runCli(["help", "init"]);
    const viaFlag = runCli(["init", "--help"]);
    expect(viaHelp.exitCode).toBe(0);
    expect(viaHelp.stdout).toBe(viaFlag.stdout);
    expect(viaHelp.stdout).toContain("--tracker <linear|github|local>");
    const json = parseEnvelope(runCli(["init", "--help", "--json"]).stdout);
    expect(json).toMatchObject({ ok: true, data: { name: "init", usage: viaHelp.stdout } });
    expect(parseEnvelope(runCli(["help", "init", "--json"]).stdout)).toEqual(json);
  });

  test("help <command> for a command with its own help never runs the command", () => {
    for (const name of ["map", "status", "land"]) {
      const viaHelp = runCli(["help", name]);
      expect(viaHelp.stdout).toBe(runCli([name, "--help"]).stdout);
      expect(viaHelp.stdout).toContain("usage:");
    }
  });

  test("help for an unknown command suggests like the dispatcher does", () => {
    const result = runCli(["help", "doctr"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Did you mean emet doctor?");
  });

  test("--help --json wraps the usage in an envelope", () => {
    const result = runCli(["--help", "--json"]);
    expect(result.exitCode).toBe(0);
    expect(parseEnvelope(result.stdout)).toMatchObject({ ok: true });
    expect(result.stdout).toContain("usage: emet <command>");
  });

  test("every command answers --help with exit 0", () => {
    for (const command of COMMANDS.filter(
      (spec) => !["launch", "lock-reason", "dispatch"].includes(spec.name),
    )) {
      const result = runCli([command.name, "--help"]);
      expect(result.exitCode).toBe(0);
    }
  });

  test("a command's stdout is captured into the envelope under --json", () => {
    const result = runCli(["skill-path", "no-such-skill-xyz", "--json"]);
    expect(result.exitCode).toBe(1);
    expect(parseEnvelope(result.stdout)).toMatchObject({ ok: false, error: { code: "findings" } });
  });

  test("SIGINT during a blocking command exits 130", async () => {
    const child = Bun.spawn(["bun", entry, "guard"], {
      env: { ...process.env, NO_COLOR: "1" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const killTimer = setTimeout(() => {
      child.kill("SIGKILL");
    }, 15_000);
    try {
      await Bun.sleep(1500);
      expect(child.killed).toBe(false);
      child.kill("SIGINT");
      const exitCode = await child.exited;
      expect(exitCode).toBe(130);
    } finally {
      clearTimeout(killTimer);
      child.kill("SIGKILL");
    }
  }, 20_000);
});

describe("emet self update --auto --child", () => {
  test("is accepted by the self command", () => {
    const home = mkdtempSync(path.join(tmpdir(), "emet-child-"));
    try {
      const result = Bun.spawnSync(["bun", entry, "self", "update", "--auto", "--child", "check"], {
        env: { ...process.env, NO_COLOR: "1", HOME: home },
      });
      expect({ code: result.exitCode, stderr: result.stderr.toString() }).toEqual({
        code: 0,
        stderr: "",
      });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("global --yes and --no-input", () => {
  test.each(["--yes", "--no-input"])(
    "%s is accepted by a command that does not declare it",
    (flag) => {
      const home = mkdtempSync(path.join(tmpdir(), "emet-global-"));
      try {
        const result = Bun.spawnSync(["bun", entry, "self", "update", flag], {
          env: { ...process.env, NO_COLOR: "1", HOME: home },
        });
        expect({ code: result.exitCode, stderr: result.stderr.toString() }).toEqual({
          code: 0,
          stderr: "",
        });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  );
});

describe("value flags without a value", () => {
  test("a value flag with no value is a usage error with exit 2", () => {
    const result = runCli(["init", "--tracker"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("✗ --tracker needs a value");
    expect(result.stderr).toContain("Try:");
  });

  test("a value flag followed by another flag is a usage error under --json", () => {
    const result = runCli(["init", "--tracker", "--json"]);
    expect(result.exitCode).toBe(2);
    expect(parseEnvelope(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "invalid-flag-value", reason: "missing-flag-value" },
    });
  });
  test("init --tracker nope exits 2 with the allowed values and no stack frame", () => {
    const result = runCli(["init", "--tracker", "nope"]);
    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("linear|github|local");
    expect(result.stderr).not.toMatch(/^\s+at .+\(.+:\d+:\d+\)/m);
    expect(result.stderr).not.toMatch(/^\s+at \S+:\d+:\d+$/m);
  });

  test("init --tracker nope --json carries the real message and a semantic reason", () => {
    const result = runCli(["init", "--tracker", "nope", "--json"]);
    expect(result.exitCode).toBe(2);
    const envelope = parseEnvelope(result.stdout);
    expect(JSON.stringify(envelope)).toContain("must be one of");
    expect(JSON.stringify(envelope)).not.toMatch(/"reason":\s*"exit-/);
  });

  test.skipIf(process.platform === "darwin")(
    "a failing interactive command prints no banner before the error",
    () => {
      const stripped = new Set([
        "CLAUDECODE",
        "CODEX_SANDBOX",
        "CODEX_THREAD_ID",
        "CODEX_CI",
        "AI_AGENT",
        "CI",
      ]);
      const env: Record<string, string> = { NO_COLOR: "1" };
      for (const [name, value] of Object.entries(process.env)) {
        if (value !== undefined && !stripped.has(name)) env[name] = value;
      }
      const scriptArgs =
        process.platform === "darwin"
          ? ["script", "-q", "/dev/null", "bun", entry, "init", "--tracker", "nope"]
          : ["script", "-qec", `bun ${entry} init --tracker nope`, "/dev/null"];
      const result = Bun.spawnSync(scriptArgs, { env: env, stdin: new Blob(["x"]) });
      const output = result.stdout.toString();
      const failIndex = output.indexOf("\u2717");
      expect(failIndex).toBeGreaterThanOrEqual(0);
      expect(output.slice(0, failIndex)).not.toContain("workflow for Claude Code");
    },
  );
});

describe("command.end", () => {
  test("insights --audit lists a command that exited non-zero", () => {
    expect(runCli(["status", "--bogus"]).exitCode).toBe(2);
    const audit = runCli(["insights", "--audit", "--all"]);
    expect(audit.exitCode).toBe(0);
    expect(audit.stdout).toContain("status exit=2 code=usage");
  });
});
