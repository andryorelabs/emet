import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { COMMANDS, findCommand, outcomeCode, type FlagSpec } from "./commands";

function shapes(name: string): { name: string; value: boolean }[] {
  return (findCommand(name)?.flags ?? []).map((flag) => ({ name: flag.name, value: flag.value }));
}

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
    const flags = shapes("init");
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
    expect(shapes("claims")).toContainEqual({ name: "--release", value: true });
    expect(shapes("init")).toContainEqual({ name: "--after-spec", value: true });
    expect(shapes("slots")).toContainEqual({ name: "--release", value: false });
  });
});

describe("journal commands", () => {
  test("insights declares its flags", () => {
    const flags = shapes("insights");
    expect(flags).toContainEqual({ name: "--since", value: true });
    expect(flags).toContainEqual({ name: "--repo", value: true });
    expect(flags).toContainEqual({ name: "--json", value: false });
    expect(flags).toContainEqual({ name: "--all", value: false });
    expect(flags).toContainEqual({ name: "--mark-baseline", value: false });
  });

  test("spec-branch declares its flags", () => {
    const flags = shapes("spec-branch");
    expect(flags).toContainEqual({ name: "--spec", value: true });
    expect(flags).toContainEqual({ name: "--tickets", value: true });
    expect(flags).toContainEqual({ name: "--force", value: false });
  });

  test("run declares --json and status declares --brief", () => {
    expect(shapes("run")).toContainEqual({ name: "--json", value: false });
    expect(shapes("status")).toContainEqual({ name: "--brief", value: false });
  });

  test("memory declares its flags", () => {
    const flags = shapes("memory");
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
    expect(shapes("promote")).toEqual([
      { name: "--spec", value: true },
      { name: "--dry-run", value: false },
      { name: "--no-promote", value: false },
      { name: "--hold", value: false },
    ]);
  });

  test("deploy-check takes no flags", () => {
    expect(shapes("deploy-check")).toEqual([]);
  });

  test("fleet declares its flags", () => {
    expect(flagNames("fleet")).toEqual(["--root", "--repos", "--feature", "--dry-run", "--json"]);
    expect(shapes("fleet")).toContainEqual({ name: "--root", value: true });
    expect(shapes("fleet")).toContainEqual({ name: "--dry-run", value: false });
  });

  test("setup declares its flags", () => {
    expect(shapes("setup")).toEqual([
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
    expect(shapes("uninstall")).toEqual([
      { name: "--dry-run", value: false },
      { name: "--yes", value: false },
      { name: "--purge", value: false },
      { name: "--json", value: false },
    ]);
  });
});

describe("self", () => {
  test("declares its flags", () => {
    expect(shapes("self")).toEqual([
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
    expect(shapes("config")).toEqual([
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
    expect(shapes("whats-new")).toEqual([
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

describe("flags declared for later behaviour", () => {
  test.each([
    ["preflight", "--wait", false],
    ["metrics", "--spec", true],
    ["review", "--run", true],
    ["review", "--spec", true],
    ["review", "--head", true],
    ["review", "--reject", true],
    ["claims", "--extend", true],
    ["claims", "--wait", false],
    ["review-package", "--per-ticket", false],
    ["insights", "--audit", false],
    ["approve", "--quick", false],
  ])("%s declares %s", (command, name, value) => {
    expect(shapes(command)).toContainEqual({ name, value });
  });
});

const exampleText = (name: string): string => (findCommand(name)?.examples ?? []).join("\n");

const flagDescription = (command: string, flag: string): string =>
  findCommand(command)?.flags.find((entry) => entry.name === flag)?.description ?? "";

describe("help matches behaviour", () => {
  test("approve takes files", () => {
    expect(exampleText("approve")).toContain("--spec spec.md --tickets tickets.json");
    expect(flagDescription("approve", "--spec")).toContain("file");
    expect(flagDescription("approve", "--tickets")).toContain("file");
  });

  test("validate shows the markdown spec form", () => {
    expect(exampleText("validate")).toContain("--file spec.md --tickets tickets.json");
  });

  test("chain --wave is the wave to launch", () => {
    expect(flagDescription("chain", "--wave")).toContain("launch");
    expect(exampleText("chain")).toContain("--wave 2 --ticket");
  });
});

describe("registry help metadata", () => {
  test("every command has a group, examples and a description on every flag", () => {
    const gaps: string[] = [];
    for (const command of COMMANDS) {
      if (command.group === undefined) gaps.push(`${command.name}: group`);
      if (command.hidden === undefined) gaps.push(`${command.name}: hidden`);
      if ((command.examples ?? []).length === 0) gaps.push(`${command.name}: examples`);
      for (const flag of command.flags) {
        if ((flag.description ?? "").trim().length === 0) {
          gaps.push(`${command.name} ${flag.name}: description`);
        }
      }
    }
    expect(gaps).toEqual([]);
  });

  test("a command shows at most three examples and every example names the command", () => {
    for (const command of COMMANDS) {
      const examples = command.examples ?? [];
      expect(examples.length).toBeLessThanOrEqual(3);
      for (const example of examples) expect(example.startsWith(`emet ${command.name}`)).toBe(true);
    }
  });

  test("closed-value flags list their values", () => {
    expect(findCommand("init")?.flags.find((flag) => flag.name === "--tracker")?.values).toEqual([
      "linear",
      "github",
      "local",
    ]);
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
