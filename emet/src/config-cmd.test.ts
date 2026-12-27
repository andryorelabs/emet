import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { run, runConfig, type ConfigContext } from "./config-cmd";
import { CANCELLED, type PromptAdapter } from "./prompt";

const FIXTURE = new URL("../../emet.config.json", import.meta.url).pathname;

let root: string;
let stdout: string[];
let stderr: string[];
let logSpy: { mockRestore: () => void };
let errorSpy: { mockRestore: () => void };

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "emet-config-cmd-"));
  copyFileSync(FIXTURE, path.join(root, "emet.config.json"));
  stdout = [];
  stderr = [];
  logSpy = spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    stdout.push(parts.join(" "));
  });
  errorSpy = spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    stderr.push(parts.join(" "));
  });
});

afterEach(() => {
  logSpy.mockRestore();
  errorSpy.mockRestore();
  rmSync(root, { recursive: true, force: true });
});

function configPath(): string {
  return path.join(root, "emet.config.json");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function readJson(): Record<string, unknown> {
  return asRecord(JSON.parse(readFileSync(configPath(), "utf8")));
}

function fileHash(): string {
  return createHash("sha256").update(readFileSync(configPath())).digest("hex");
}

function context(overrides: Partial<ConfigContext> = {}): ConfigContext {
  return { root, adapter: null, json: false, dryRun: false, ...overrides };
}

describe("get", () => {
  test("prints a scalar, a list and the default of an unset key", async () => {
    expect(await runConfig(["get", "repo.trunk"], context())).toBe(0);
    expect(stdout.at(-1)).toBe("develop");
    expect(await runConfig(["get", "schema.ownedPaths"], context())).toBe(0);
    expect(stdout.at(-1)).toBe("");
    expect(await runConfig(["get", "landing.unit"], context())).toBe(0);
    expect(stdout.at(-1)).toBe("spec");
  });

  test("prints JSON and rejects unknown or missing keys", async () => {
    await runConfig(["get", "repo.trunk"], context({ json: true }));
    expect(JSON.parse(stdout.at(-1) ?? "")).toMatchObject({ key: "repo.trunk", value: "develop" });
    expect(await runConfig(["get", "nope"], context())).toBe(2);
    expect(await runConfig(["get"], context())).toBe(2);
  });

  test("fails without a repo or a config", async () => {
    expect(await runConfig(["get", "repo.trunk"], context({ root: null }))).toBe(2);
    rmSync(configPath());
    expect(await runConfig(["get", "repo.trunk"], context())).toBe(2);
    expect(stderr.join("\n")).toContain("emet init");
  });
});

describe("set", () => {
  test("writes the change and nothing else", async () => {
    const before = readJson();
    expect(await runConfig(["set", "landing.mode=merge", "repo.trunk=main"], context())).toBe(0);
    const after = readJson();
    expect(after).toEqual({
      ...before,
      repo: { ...asRecord(before.repo), trunk: "main" },
      landing: { ...asRecord(before.landing), mode: "merge" },
    });
    expect(stdout.join("\n")).toContain('+     "trunk": "main",');
  });

  test("--dry-run prints the diff and leaves the file byte-identical", async () => {
    const hash = fileHash();
    expect(await runConfig(["set", "repo.trunk=main"], context({ dryRun: true }))).toBe(0);
    expect(fileHash()).toBe(hash);
    expect(stdout.join("\n")).toContain("Dry run");
  });

  test("--json reports the change", async () => {
    await runConfig(["set", "repo.trunk=main"], context({ json: true, dryRun: true }));
    expect(JSON.parse(stdout.join("\n"))).toMatchObject({
      changed: ["repo.trunk"],
      dryRun: true,
      written: false,
    });
  });

  test("an unchanged value reports no changes", async () => {
    const hash = fileHash();
    expect(await runConfig(["set", "repo.trunk=develop"], context())).toBe(0);
    expect(stdout.at(-1)).toBe("No changes.");
    expect(fileHash()).toBe(hash);
  });

  test("an invalid enum value exits 2, lists the allowed values and writes nothing", async () => {
    const hash = fileHash();
    expect(await runConfig(["set", "tracker.kind=nope"], context())).toBe(2);
    expect(stderr.join("\n")).toContain("linear, github, local");
    expect(fileHash()).toBe(hash);
  });

  test("the config loader can refuse a value the catalog accepts", async () => {
    const hash = fileHash();
    expect(await runConfig(["set", "ticket.branchPrefix=Not Valid!"], context())).toBe(2);
    expect(fileHash()).toBe(hash);
  });

  test("malformed arguments exit 2", async () => {
    expect(await runConfig(["set"], context())).toBe(2);
    expect(await runConfig(["set", "repo.trunk"], context())).toBe(2);
    expect(await runConfig(["set", "repo.trunk=x"], context({ root: null }))).toBe(2);
  });
});

describe("explain", () => {
  test("lists every section with its keys", async () => {
    expect(await runConfig(["explain"], context())).toBe(0);
    const text = stdout.join("\n");
    expect(text).toContain("Tracker:");
    expect(text).toContain("concurrency.waveSize");
  });

  test("describes a key and a section", async () => {
    await runConfig(["explain", "landing.mode"], context());
    const text = stdout.join("\n");
    expect(text).toContain("Allowed values: pr, merge");
    expect(text).toContain("Default: pr");
    expect(text).toContain("Example: emet config set landing.mode=merge");
    stdout.length = 0;
    await runConfig(["explain", "landing"], context());
    expect(stdout.join("\n")).toContain("landing.unit");
  });

  test("prints JSON and rejects unknown targets", async () => {
    await runConfig(["explain"], context({ json: true }));
    expect(asRecord(JSON.parse(stdout.join("\n"))).sections).toHaveLength(6);
    stdout.length = 0;
    await runConfig(["explain", "repo.trunk"], context({ json: true }));
    expect(asRecord(JSON.parse(stdout.join("\n"))).path).toBe("repo.trunk");
    stdout.length = 0;
    await runConfig(["explain", "landing"], context({ json: true }));
    expect(asRecord(JSON.parse(stdout.join("\n"))).section).toBe("landing");
    expect(await runConfig(["explain", "nope"], context())).toBe(2);
  });
});

describe("usage", () => {
  test("no subcommand without prompts and an unknown subcommand exit 2", async () => {
    expect(await runConfig([], context())).toBe(2);
    expect(await runConfig(["bogus"], context())).toBe(2);
  });
});

/** An adapter that answers from a script, in order. */
function scriptedAdapter(
  answers: readonly unknown[],
  notes: string[] = [],
): { adapter: PromptAdapter; asked: string[] } {
  const queue = [...answers];
  const asked: string[] = [];
  const next = (message: string): unknown => {
    asked.push(message);
    return queue.shift() ?? CANCELLED;
  };
  const adapter: PromptAdapter = {
    mode: "clack",
    text: (options) => {
      const answer = next(options.message);
      if (typeof answer === "string") options.validate?.(answer);
      return Promise.resolve(typeof answer === "string" ? answer : CANCELLED);
    },
    select: <Value extends string>(options: { message: string }) => {
      const answer = next(options.message);
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the script supplies the option values
      return Promise.resolve(typeof answer === "string" ? (answer as Value) : CANCELLED);
    },
    confirm: (options) => {
      const answer = next(options.message);
      return Promise.resolve(typeof answer === "boolean" ? answer : CANCELLED);
    },
    note: (title: string, body: string) => {
      notes.push(`${title}\n${body}`);
      return Promise.resolve();
    },
    group: () => Promise.reject(new Error("unused")),
    close: () => undefined,
  };
  return { adapter, asked };
}

describe("menu", () => {
  test("a wizard session writes the same file as config set of the same keys", async () => {
    const wizardRoot = root;
    const notes: string[] = [];
    const { adapter } = scriptedAdapter(
      [
        "branches",
        "main",
        "origin",
        "cla",
        "landing",
        "merge",
        "wave",
        "merge",
        true,
        true,
        "review",
        true,
      ],
      notes,
    );
    expect(await runConfig([], context({ adapter }))).toBe(0);
    expect(notes.at(0)).toContain("emet.config.json");
    const wizardText = readFileSync(configPath(), "utf8");

    rmSync(configPath());
    copyFileSync(FIXTURE, configPath());
    await runConfig(
      [
        "set",
        "repo.trunk=main",
        "repo.remote=origin",
        "ticket.branchPrefix=cla",
        "landing.mode=merge",
        "landing.unit=wave",
        "landing.specMergeMethod=merge",
      ],
      context(),
    );
    expect(wizardRoot).toBe(root);
    expect(readFileSync(configPath(), "utf8").length).toBeGreaterThan(0);
    expect(wizardText).toBe(readFileSync(configPath(), "utf8"));
  });

  test("opening Landing and changing one key matches config set and keeps the afterSpec rule list", async () => {
    const before = readJson();
    const { adapter } = scriptedAdapter([
      "landing",
      "merge",
      "spec",
      "squash",
      true,
      true,
      "review",
      true,
    ]);
    expect(await runConfig([], context({ adapter }))).toBe(0);
    const menuText = readFileSync(configPath(), "utf8");
    expect(asRecord(readJson().handoff).afterSpec).toEqual(asRecord(before.handoff).afterSpec);

    rmSync(configPath());
    copyFileSync(FIXTURE, configPath());
    await runConfig(["set", "landing.mode=merge"], context());
    expect(readFileSync(configPath(), "utf8")).toBe(menuText);
  });

  test("get prints a rule list as JSON", async () => {
    expect(await runConfig(["get", "handoff.afterSpec"], context())).toBe(0);
    expect(JSON.parse(stdout.at(-1) ?? "")).toEqual(asRecord(readJson().handoff).afterSpec);
  });

  test("quit and declining the save write nothing", async () => {
    const hash = fileHash();
    expect(await runConfig([], context({ adapter: scriptedAdapter(["quit"]).adapter }))).toBe(0);
    const declined = scriptedAdapter(["tracker", "local", "review", false, "quit"]);
    expect(await runConfig([], context({ adapter: declined.adapter }))).toBe(0);
    expect(fileHash()).toBe(hash);
  });

  test("review with no changes notes it and returns to the menu", async () => {
    const notes: string[] = [];
    const { adapter } = scriptedAdapter(["review", "quit"], notes);
    expect(await runConfig([], context({ adapter }))).toBe(0);
    expect(notes[0]).toContain("No changes");
  });

  test("cancel exits 130 and writes nothing", async () => {
    const hash = fileHash();
    expect(await runConfig([], context({ adapter: scriptedAdapter([]).adapter }))).toBe(130);
    expect(await runConfig([], context({ adapter: scriptedAdapter(["tracker"]).adapter }))).toBe(
      130,
    );
    expect(
      await runConfig(
        [],
        context({ adapter: scriptedAdapter(["tracker", "local", "review"]).adapter }),
      ),
    ).toBe(130);
    expect(fileHash()).toBe(hash);
  });

  test("the menu needs a config and a repo", async () => {
    rmSync(configPath());
    expect(await runConfig([], context({ adapter: scriptedAdapter(["quit"]).adapter }))).toBe(2);
  });
});

function host(isTTY: boolean, env: Record<string, string> = {}): Parameters<typeof run>[1] {
  const stdin = Object.assign(new PassThrough(), { isTTY, setRawMode: () => undefined });
  stdin.end();
  return { stdin, stdout: { isTTY }, stderr: Object.assign(new PassThrough(), { isTTY }), env };
}

describe("run", () => {
  test("a non-interactive run explains a key", async () => {
    expect(await run(["explain", "repo.trunk", "--json"], host(false))).toBe(0);
    expect(stdout.join("\n")).toContain("repo.trunk");
  });

  test("closed stdin in the menu is a cancel, in clack and accessible mode", async () => {
    const hash = fileHash();
    expect(await run([], host(true))).toBe(130);
    expect(await run([], host(true, { ACCESSIBLE: "1" }))).toBe(130);
    expect(fileHash()).toBe(hash);
  });
});
