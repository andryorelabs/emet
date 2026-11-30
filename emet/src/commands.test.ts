import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { COMMANDS, commandHelp, findCommand, outcomeCode, type FlagSpec } from "./commands";

describe("COMMANDS", () => {
  test("names are unique and every command has a summary", () => {
    const names = COMMANDS.map((command) => command.name);
    expect(new Set(names).size).toBe(names.length);
    for (const command of COMMANDS) expect(command.summary.length).toBeGreaterThan(0);
  });

  test("flag names start with a dash and are unique per command", () => {
    for (const command of COMMANDS) {
      const names = command.flags.map((flag: FlagSpec) => flag.name);
      expect(new Set(names).size).toBe(names.length);
      for (const name of names) expect(name.startsWith("-")).toBe(true);
    }
  });

  test("findCommand resolves a known name and rejects an unknown one", () => {
    expect(findCommand("claims")?.name).toBe("claims");
    expect(findCommand("nope")).toBeUndefined();
  });

  test("init declares a flag per question plus the consent and dry-run flags", () => {
    const flags = findCommand("init")?.flags ?? [];
    for (const name of [
      "--tracker",
      "--linear-team",
      "--linear-project",
      "--trunk",
      "--check-cmd",
      "--after-spec",
      "--schema-paths",
    ]) {
      expect(flags).toContainEqual({ name, value: true });
    }
    for (const name of ["--yes", "--no-input", "--dry-run", "--force"]) {
      expect(flags).toContainEqual({ name, value: false });
    }
  });

  test("claims and slots declare --release with their own arity", () => {
    expect(findCommand("claims")?.flags).toContainEqual({ name: "--release", value: true });
    expect(findCommand("init")?.flags).toContainEqual({ name: "--after-spec", value: true });
    expect(findCommand("slots")?.flags).toContainEqual({ name: "--release", value: false });
  });
});

describe("journal commands", () => {
  test("insights declares its flags", () => {
    const flags = findCommand("insights")?.flags ?? [];
    expect(flags).toContainEqual({ name: "--since", value: true });
    expect(flags).toContainEqual({ name: "--repo", value: true });
    expect(flags).toContainEqual({ name: "--json", value: false });
    expect(flags).toContainEqual({ name: "--all", value: false });
    expect(flags).toContainEqual({ name: "--mark-baseline", value: false });
  });

  test("spec-branch declares its flags", () => {
    const flags = findCommand("spec-branch")?.flags ?? [];
    expect(flags).toContainEqual({ name: "--spec", value: true });
    expect(flags).toContainEqual({ name: "--tickets", value: true });
    expect(flags).toContainEqual({ name: "--force", value: false });
  });

  test("run declares --json and status declares --brief", () => {
    expect(findCommand("run")?.flags).toContainEqual({ name: "--json", value: false });
    expect(findCommand("status")?.flags).toContainEqual({ name: "--brief", value: false });
  });

  test("memory declares its flags", () => {
    const flags = findCommand("memory")?.flags ?? [];
    expect(flags).toContainEqual({ name: "--json", value: false });
    for (const name of ["--limit", "--key", "--run", "--outcome"]) {
      expect(flags).toContainEqual({ name, value: true });
    }
  });
});

describe("outcomeCode", () => {
  test("maps documented per-command outcomes", () => {
    expect(outcomeCode("ask", 3)).toBe("slice-timeout");
    expect(outcomeCode("ask", 4)).toBe("expired");
    expect(outcomeCode("review-package", 3)).toBe("bad-range");
  });

  test("names the failure of a command whose exit 1 is not findings", () => {
    expect(outcomeCode("review-run", 1)).toBe("review-run-failed");
    expect(outcomeCode("verify", 1)).toBe("verify-failed");
    expect(outcomeCode("review", 1)).toBe("findings");
  });

  test("maps the shared exit codes", () => {
    expect(outcomeCode("status", 1)).toBe("findings");
    expect(outcomeCode("status", 2)).toBe("usage");
    expect(outcomeCode("status", 3)).toBe("internal");
    expect(outcomeCode("status", 9)).toBe("exit-9");
  });
});

const flagNames = (name: string): string[] =>
  findCommand(name)?.flags.map((flag) => flag.name) ?? [];

describe("promote, deploy-check, fleet and setup", () => {
  test("promote declares its flags", () => {
    expect(findCommand("promote")?.flags).toEqual([
      { name: "--spec", value: true },
      { name: "--dry-run", value: false },
      { name: "--no-promote", value: false },
      { name: "--hold", value: false },
    ]);
  });

  test("deploy-check takes no flags", () => {
    expect(findCommand("deploy-check")?.flags).toEqual([]);
  });

  test("fleet declares its flags", () => {
    expect(flagNames("fleet")).toEqual(["--root", "--repos", "--feature", "--dry-run", "--json"]);
    expect(findCommand("fleet")?.flags).toContainEqual({ name: "--root", value: true });
    expect(findCommand("fleet")?.flags).toContainEqual({ name: "--dry-run", value: false });
  });

  test("setup declares its flags", () => {
    expect(findCommand("setup")?.flags).toEqual([
      { name: "--yes", value: false },
      { name: "--with", value: true },
      { name: "--list", value: false },
      { name: "--notice", value: false },
      { name: "--data-dir", value: true },
      { name: "--json", value: false },
      { name: "--dry-run", value: false },
      { name: "--restore", value: true },
    ]);
  });

  test("uninstall declares its flags", () => {
    expect(findCommand("uninstall")?.flags).toEqual([
      { name: "--dry-run", value: false },
      { name: "--yes", value: false },
      { name: "--purge", value: false },
      { name: "--json", value: false },
    ]);
  });
});

describe("self", () => {
  test("declares its flags", () => {
    expect(findCommand("self")?.flags).toEqual([
      { name: "--dry-run", value: false },
      { name: "--force", value: false },
      { name: "--from", value: true },
      { name: "--auto", value: false },
      { name: "--child", value: true },
    ]);
  });

  test("runs the self module, which prints usage for an unknown subcommand", async () => {
    const errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
    try {
      expect(await findCommand("self")?.run(["bogus"])).toBe(2);
      expect(String(errorSpy.mock.calls[0]?.[0])).toContain("usage: emet self install");
    } finally {
      errorSpy.mockRestore();
    }
  });
});

describe("config", () => {
  test("declares its flags", () => {
    expect(findCommand("config")?.flags).toEqual([
      { name: "--dry-run", value: false },
      { name: "--json", value: false },
      { name: "--yes", value: false },
      { name: "--no-input", value: false },
    ]);
  });

  test("runs the config module, which explains a key without a terminal", async () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => undefined);
    try {
      expect(await findCommand("config")?.run(["explain", "repo.trunk", "--no-input"])).toBe(0);
      expect(String(logSpy.mock.calls[0]?.[0])).toContain("repo.trunk");
    } finally {
      logSpy.mockRestore();
    }
  });
});

describe("whats-new", () => {
  test("declares its flags", () => {
    expect(findCommand("whats-new")?.flags).toEqual([
      { name: "--hook", value: false },
      { name: "--data-dir", value: true },
    ]);
  });
});

describe("ci, chain and the new flags", () => {
  test("registers ci and chain with their flags", () => {
    for (const flag of ["--pr", "--wait", "--rerun-flakes", "--timeout-minutes"]) {
      expect(flagNames("ci")).toContain(flag);
    }
    for (const flag of ["--spec", "--wave", "--ci", "--waves-remaining"]) {
      expect(flagNames("chain")).toContain(flag);
    }
  });

  test("review takes --recheck and tracker takes --pr and --reason", () => {
    expect(flagNames("review")).toContain("--recheck");
    expect(flagNames("tracker")).toContain("--pr");
    expect(flagNames("tracker")).toContain("--reason");
  });
});

describe("commandHelp", () => {
  test("lists the command flags and the global flags", () => {
    const spec = findCommand("handoff");
    if (spec === undefined) throw new Error("handoff is not registered");
    const help = commandHelp(spec);
    expect(help).toContain("usage: emet handoff");
    expect(help).toContain("--check <value>");
    expect(help).toContain("--json");
  });
});

const SAFE_TO_RUN_BARE = [
  "skill-path",
  "handoff",
  "launch",
  "lock-reason",
  "assess",
  "surfaces",
  "verify",
  "review-package",
  "review-run",
  "dispatch",
  "results",
  "materialize-log",
  "gate",
  "validate",
  "spec-merge",
  "approve",
  "review",
];

describe("command entry points", () => {
  let workingDirectory: string;
  const originalCwd = process.cwd();
  const originalArgv = [...process.argv];
  const originalExitCode = process.exitCode;

  beforeEach(() => {
    workingDirectory = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-commands-")));
    process.chdir(workingDirectory);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    process.argv = originalArgv;
    process.exitCode = originalExitCode ?? 0;
    rmSync(workingDirectory, { recursive: true, force: true });
  });

  test("a bare run of an argument-checking command reaches its module and settles", async () => {
    const quiet = [
      spyOn(console, "log").mockImplementation(() => undefined),
      spyOn(console, "error").mockImplementation(() => undefined),
    ];
    try {
      for (const name of SAFE_TO_RUN_BARE) {
        const command = findCommand(name);
        if (command === undefined) throw new Error(`${name} is not registered`);
        // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: each run mutates process-wide state
        await command.run([]).catch(() => undefined);
      }
    } finally {
      for (const spy of quiet) spy.mockRestore();
    }
  });
});
