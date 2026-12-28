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

import { findCommand } from "./commands";
import { isObject } from "./narrow";
import { run } from "./selfcheck";
import { useBarePath } from "./test-preload";

let repo: string;
const originalCwd = process.cwd();
let logSpy: ReturnType<typeof spyOn<Console, "log">>;
let errorSpy: ReturnType<typeof spyOn<Console, "error">>;

const printed = (): string => logSpy.mock.calls.flat().join("\n");
const reported = (): string => errorSpy.mock.calls.flat().join("\n");
const logPath = (): string => path.join(repo, ".emet", "self-check.log");

function firstOutput(): string {
  const report: unknown = JSON.parse(printed());
  const failures = isObject(report) && Array.isArray(report.failures) ? report.failures : [];
  const first: unknown = failures[0];
  return isObject(first) && typeof first.output === "string" ? first.output : "";
}

function configure(commands: unknown): void {
  writeFileSync(path.join(repo, "emet.config.json"), JSON.stringify({ version: 1, commands }));
}

/** Creates a repository whose trunk has one commit and no config. */
async function initRepo(directory: string): Promise<void> {
  await Bun.$`git init --quiet -b main ${directory}`;
  await Bun.$`git -C ${directory} config user.email t@example.com`;
  await Bun.$`git -C ${directory} config user.name T`;
  await Bun.$`git -C ${directory} commit --quiet --allow-empty -m start`;
}

async function commitConfig(): Promise<void> {
  await Bun.$`git add emet.config.json`;
  await Bun.$`git commit --quiet -m config`;
}

beforeEach(async () => {
  repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-selfcheck-")));
  await initRepo(repo);
  process.chdir(repo);
  logSpy = spyOn(console, "log").mockImplementation(() => undefined);
  errorSpy = spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
  process.chdir(originalCwd);
  rmSync(repo, { recursive: true, force: true });
});

describe("emet self-check", () => {
  test("in a worker worktree it skips the commands that run E2E", async () => {
    repo = path.join(repo, ".claude", "worktrees", "agent-a1b2c3");
    await initRepo(repo);
    process.chdir(repo);
    configure({ selfCheck: ["echo ran >> count", "echo e2e >> count; bun run test:e2e"] });

    expect(await run([])).toBe(0);

    expect(readFileSync(path.join(repo, "count"), "utf8")).toBe("ran\n");
    expect(printed()).toContain("skipped, E2E runs at wave integration: echo e2e >> count");
  });

  test("runs trunk's commands when the checkout's config differs", async () => {
    configure({ selfCheck: ["echo trunk >> count"] });
    await commitConfig();
    await Bun.$`git checkout --quiet -b feat/wave`;
    configure({ selfCheck: ["true"] });
    await commitConfig();

    expect(await run([])).toBe(0);

    expect(readFileSync(path.join(repo, "count"), "utf8")).toBe("trunk\n");
  });

  test("a passing run prints only the log path and keeps the output in the log", async () => {
    configure({ selfCheck: ["echo quiet-output"] });

    expect(await run([])).toBe(0);

    expect(printed()).toBe(`self-check passed; log: ${logPath()}`);
    expect(readFileSync(logPath(), "utf8")).toContain("quiet-output");
  });

  test("runs every command once and prints only the failing ones", async () => {
    configure({
      selfCheck: [
        "echo run >> count; echo passing-noise",
        "echo to-stdout; echo to-stderr >&2; exit 4",
        "echo after >> count",
      ],
    });

    expect(await run([])).toBe(1);

    expect(readFileSync(path.join(repo, "count"), "utf8")).toBe("run\nafter\n");
    expect(printed()).toContain("exit 4: echo to-stdout");
    expect(printed()).toContain("to-stdout\nto-stderr");
    expect(printed()).not.toContain("passing-noise\n");
    expect(printed()).toContain(`log: ${logPath()}`);
  });

  test("shows the last 40 lines of a failure without color codes", async () => {
    configure({
      selfCheck: [
        String.raw`i=1; while [ $i -le 100 ]; do printf '\033[31mline-%s\033[0m\n' $i; i=$((i+1)); done; false`,
      ],
    });

    await run(["--json"]);

    const lines = firstOutput().split("\n");
    expect(lines).toHaveLength(40);
    expect(lines[0]).toBe("line-61");
    expect(lines.at(-1)).toBe("line-100");
  });

  test("caps a very long output line", async () => {
    configure({ selfCheck: ["printf '%040000d' 0; false"] });

    await run(["--json"]);

    expect(firstOutput()).toHaveLength(500);
  });

  test("--json reports the result, the log path and the failures", async () => {
    configure({ selfCheck: ["true", "echo boom; exit 2"] });

    expect(await run(["--json"])).toBe(1);

    expect(JSON.parse(printed())).toEqual({
      passed: false,
      log: logPath(),
      failures: [{ command: "echo boom; exit 2", exitCode: 2, output: "boom" }],
    });
  });

  test("runs from the repo root when started in a subdirectory", async () => {
    configure({ selfCheck: ["test -f emet.config.json"] });
    await Bun.$`mkdir sub`;
    process.chdir(path.join(repo, "sub"));

    expect(await run([])).toBe(0);
  });

  test.each([
    ["no config", undefined],
    ["no commands", {}],
    ["an empty list", { selfCheck: [] }],
    ["a non-string entry", { selfCheck: [1] }],
  ])("is a usage error with %s", async (_label, commands) => {
    if (commands !== undefined) configure(commands);

    expect(await run([])).toBe(2);

    expect(reported()).toContain("commands.selfCheck");
    expect(existsSync(logPath())).toBe(false);
  });

  test("is a usage error on a config that is not JSON", async () => {
    writeFileSync(path.join(repo, "emet.config.json"), "{");

    expect(await run([])).toBe(2);

    expect(reported()).toContain("not valid JSON");
  });

  test("is a usage error outside a git repository", async () => {
    rmSync(path.join(repo, ".git"), { recursive: true, force: true });
    const previousCeiling = process.env.GIT_CEILING_DIRECTORIES;
    process.env.GIT_CEILING_DIRECTORIES = path.dirname(repo);

    try {
      expect(await run([])).toBe(2);
    } finally {
      if (previousCeiling === undefined)
        Reflect.deleteProperty(process.env, "GIT_CEILING_DIRECTORIES");
      else process.env.GIT_CEILING_DIRECTORIES = previousCeiling;
    }

    expect(reported()).toContain("not a git repository");
  });

  test("leaves the log alone when there is no shell to run the commands", async () => {
    configure({ selfCheck: ["true"] });
    const restorePath = useBarePath();

    try {
      expect(await run([])).toBe(2);
    } finally {
      restorePath();
    }

    expect(existsSync(logPath())).toBe(false);
  });

  test("is registered with --json", () => {
    expect(findCommand("self-check")?.flags.map((flag) => flag.name)).toEqual(["--json"]);
  });
});
