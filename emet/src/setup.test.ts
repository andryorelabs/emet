import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";

import { isObject } from "./narrow";
import {
  MASCOT_PLUGIN_ID,
  SETUP_CATALOG,
  createCatalog,
  askNothing,
  createPrompter,
  noticeMarkerPath,
  realSetupEnv,
  run,
  runSetup,
  restoreSetupItem,
  showNoticeOnce,
  summarizeResults,
  appArmorProfileMessage,
  findAgentBrowserChrome,
  type SetupEnv,
  type SetupItem,
} from "./setup";
import { readLedger } from "./setupledger";
import { useBarePath } from "./test-preload";

const originalExitCode = process.exitCode;
let directory = "";

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "emet-setup-"));
});

afterEach(() => {
  process.exitCode = originalExitCode;
  rmSync(directory, { recursive: true, force: true });
});

interface FakeEnv extends SetupEnv {
  calls: string[][];
  logs: string[];
  downloads: string[];
}

function fakeEnv(
  overrides: Partial<SetupEnv> & { exitCodes?: Record<string, number> } = {},
): FakeEnv {
  const calls: string[][] = [];
  const logs: string[] = [];
  const downloads: string[] = [];
  const { exitCodes: codes = {}, ...rest } = overrides;
  return {
    calls,
    logs,
    downloads,
    commandExists: () => Promise.resolve(true),
    run: (argv) => {
      calls.push([...argv]);
      return Promise.resolve(codes[argv.join(" ")] ?? 0);
    },
    probe: (argv) => {
      calls.push([...argv]);
      return Promise.resolve(codes[argv.join(" ")] ?? 0);
    },
    capture: () => Promise.resolve(""),
    pathExists: () => false,
    readFile: () => undefined,
    writeFile: () => undefined,
    listDirectory: () => [],
    download: (url, destination) => {
      downloads.push(`${url} -> ${destination}`);
      return Promise.resolve();
    },
    log: (line) => {
      logs.push(line);
    },
    now: () => new Date("2026-11-19T00:00:00.000Z"),
    homeDir: directory,
    ...rest,
  };
}

const ask = (): Promise<string> => Promise.reject(new Error("must not prompt"));

function noop(): void {
  return undefined;
}

async function failureOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error: unknown) {
    return error instanceof Error ? error.message : String(error);
  }
  return "";
}

function parseObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed)) throw new TypeError("not an object");
  return parsed;
}

function itemOf(catalog: readonly SetupItem[], id: string): SetupItem {
  const found = catalog.find((item) => item.id === id);
  if (found === undefined) throw new Error(`no item ${id}`);
  return found;
}

function stubItem(
  id: SetupItem["id"],
  behaviour: { present?: boolean; fail?: boolean; defaultOn?: boolean },
) {
  const installed: string[] = [];
  const item: SetupItem = {
    id,
    label: id,
    defaultOn: behaviour.defaultOn ?? false,
    detect: () => Promise.resolve(behaviour.present === true),
    install: () => {
      installed.push(id);
      return behaviour.fail === true ? Promise.reject(new Error("boom")) : Promise.resolve([]);
    },
    plan: () => Promise.resolve([{ kind: "run", description: `install ${id}` }]),
  };
  return { item, installed };
}

const firecrawlAddArgv = (...chrome: string[]): string[] => [
  "claude",
  "mcp",
  "add",
  "firecrawl-local",
  "--scope",
  "user",
  "-e",
  "FIRECRAWL_CLOUD=search",
  ...chrome,
  "--",
  "firecrawl-local",
  "mcp",
  "--public-only",
];
const removeArgv = ["claude", "mcp", "remove", "firecrawl-local", "-s", "user"];

describe("createCatalog", () => {
  test("lists the nine items with mattpocock-skills as the only default", () => {
    const catalog = createCatalog(fakeEnv());
    expect(catalog.map((item) => item.id)).toEqual([
      "mattpocock-skills",
      "engram",
      "agent-browser",
      "context7",
      "firecrawl-local",
      "mascot",
      "orca-pet",
      "gh-auth",
      "claude-settings",
    ]);
    expect(catalog.filter((item) => item.defaultOn).map((item) => item.id)).toEqual([
      "mattpocock-skills",
    ]);
  });

  test("plugin items detect through claude plugin list and install via the marketplace", async () => {
    const env = fakeEnv({
      capture: () => Promise.resolve(`❯ ${MASCOT_PLUGIN_ID}\n  Status: enabled\n`),
    });
    const catalog = createCatalog(env);
    expect(await itemOf(catalog, "mascot").detect()).toBe(true);
    expect(await itemOf(catalog, "mattpocock-skills").detect()).toBe(false);
    await itemOf(catalog, "mattpocock-skills").install();
    await itemOf(catalog, "mascot").install();
    expect(env.calls.map((call) => call.slice(0, 4).join(" "))).toEqual([
      "claude plugin marketplace add",
      "claude plugin install mattpocock-skills@claude-plugins-official",
      "claude plugin marketplace add",
      "claude plugin install emet-mascot@emet-marketplace",
    ]);
  });

  test("a failed plugin install throws while a failed marketplace add does not", async () => {
    const env = fakeEnv({ exitCodes: { "claude plugin install emet-mascot@emet-marketplace": 1 } });
    expect(await failureOf(itemOf(createCatalog(env), "mascot").install())).toContain("exited 1");
  });

  test("engram installs through brew then runs engram setup claude-code", async () => {
    const env = fakeEnv();
    const engram = itemOf(createCatalog(env), "engram");
    expect(await engram.detect()).toBe(false);
    await engram.install();
    expect(env.calls).toEqual([
      ["brew", "install", "gentleman-programming/tap/engram"],
      ["engram", "setup", "claude-code", "--protocol=slim"],
    ]);
  });

  test("engram plan passes the slim protocol and the firecrawl-local label states its cost", async () => {
    const catalog = createCatalog(fakeEnv());
    const steps = await itemOf(catalog, "engram").plan();
    expect(JSON.stringify(steps)).toContain("--protocol=slim");
    expect(itemOf(catalog, "firecrawl-local").label).toContain("always loads");
  });

  test("engram is present only when the binary and the plugin are both found", async () => {
    const withPlugin = fakeEnv({
      capture: () => Promise.resolve("❯ engram@engram\n  Status: enabled\n"),
    });
    expect(await itemOf(createCatalog(withPlugin), "engram").detect()).toBe(true);
    const withoutBinary = fakeEnv({
      commandExists: () => Promise.resolve(false),
      capture: () => Promise.resolve("❯ engram@engram\n  Status: enabled\n"),
    });
    expect(await itemOf(createCatalog(withoutBinary), "engram").detect()).toBe(false);
  });

  test("engram without brew fails with a pointer to the install docs", async () => {
    const env = fakeEnv({ commandExists: () => Promise.resolve(false) });
    expect(await failureOf(itemOf(createCatalog(env), "engram").install())).toContain(
      "INSTALLATION.md",
    );
    expect(env.calls).toEqual([]);
  });

  test("agent-browser installs unpinned then downloads the browser without --with-deps", async () => {
    const env = fakeEnv({ commandExists: () => Promise.resolve(false) });
    const item = itemOf(createCatalog(env), "agent-browser");
    expect(item.defaultOn).toBe(false);
    expect(await item.detect()).toBe(false);
    await item.install();
    expect(env.calls).toEqual([
      ["bun", "add", "-g", "agent-browser@latest"],
      ["agent-browser", "install"],
      ["agent-browser", "doctor"],
    ]);
    expect(
      await itemOf(createCatalog(fakeEnv({ pathExists: () => true })), "agent-browser").detect(),
    ).toBe(true);
    expect(await itemOf(createCatalog(fakeEnv()), "agent-browser").detect()).toBe(false);
  });

  test("agent-browser writes the config only when missing and never overwrites it", async () => {
    const writes: [string, string][] = [];
    const fresh = fakeEnv({ writeFile: (target, content) => writes.push([target, content]) });
    await itemOf(createCatalog(fresh), "agent-browser").install();
    expect(writes).toEqual([
      [
        path.join(directory, ".agent-browser", "config.json"),
        `{\n  "contentBoundaries": true,\n  "maxOutput": 50000\n}\n`,
      ],
    ]);
    const existing: [string, string][] = [];
    const present = fakeEnv({
      pathExists: () => true,
      writeFile: (target, content) => existing.push([target, content]),
    });
    await itemOf(createCatalog(present), "agent-browser").install();
    expect(existing).toEqual([]);
  });

  test("agent-browser only warns when doctor fails and still installs", async () => {
    const env = fakeEnv({ exitCodes: { "agent-browser doctor": 1 } });
    await itemOf(createCatalog(env), "agent-browser").install();
    expect(env.logs.join("\n")).toContain("`agent-browser doctor`");
    const results = await runSetup(
      { yes: false, with: ["agent-browser"], tty: false },
      { catalog: createCatalog(env), ask },
    );
    expect(results.find((result) => result.id === "agent-browser")?.status).toBe("installed");
  });

  test("context7 installs unpinned, then sets up Claude and Codex when codex is on PATH", async () => {
    const env = fakeEnv();
    await itemOf(createCatalog(env), "context7").install();
    expect(env.calls).toEqual([
      ["bun", "add", "-g", "ctx7@latest"],
      ["ctx7", "setup", "--cli", "--claude", "--yes"],
      ["ctx7", "setup", "--cli", "--codex", "--yes"],
    ]);
  });

  test("context7 skips the Codex step when codex is absent", async () => {
    const env = fakeEnv({ commandExists: (name) => Promise.resolve(name !== "codex") });
    await itemOf(createCatalog(env), "context7").install();
    expect(env.calls).toEqual([
      ["bun", "add", "-g", "ctx7@latest"],
      ["ctx7", "setup", "--cli", "--claude", "--yes"],
    ]);
  });

  test("context7 logs the command to run when a ctx7 setup step fails", async () => {
    const env = fakeEnv({ exitCodes: { "ctx7 setup --cli --claude --yes": 1 } });
    expect(await failureOf(itemOf(createCatalog(env), "context7").install())).toContain("exited 1");
    expect(env.logs.join("\n")).toContain("`ctx7 setup --cli --claude --yes`");
    expect(env.calls).toHaveLength(2);
  });

  test("context7 logs the Codex command when the Codex step fails", async () => {
    const env = fakeEnv({ exitCodes: { "ctx7 setup --cli --codex --yes": 1 } });
    await failureOf(itemOf(createCatalog(env), "context7").install());
    expect(env.logs.join("\n")).toContain("`ctx7 setup --cli --codex --yes`");
  });

  test("context7 fails without a setup log when the package install fails", async () => {
    const env = fakeEnv({ exitCodes: { "bun add -g ctx7@latest": 1 } });
    expect(await failureOf(itemOf(createCatalog(env), "context7").install())).toContain("exited 1");
    expect(env.calls).toEqual([["bun", "add", "-g", "ctx7@latest"]]);
    expect(env.logs).toEqual([]);
  });

  test("context7 is detected only with ctx7 on PATH and the find-docs skill present", async () => {
    const skillPath = path.join(directory, ".claude", "skills", "find-docs", "SKILL.md");
    const both = fakeEnv({ pathExists: (target) => target === skillPath });
    expect(await itemOf(createCatalog(both), "context7").detect()).toBe(true);
    const noSkill = fakeEnv();
    expect(await itemOf(createCatalog(noSkill), "context7").detect()).toBe(false);
    const noBinary = fakeEnv({
      commandExists: () => Promise.resolve(false),
      pathExists: () => true,
    });
    expect(await itemOf(createCatalog(noBinary), "context7").detect()).toBe(false);
  });

  test("firecrawl-local installs the crate when the binary is missing, then replaces the registration", async () => {
    const env = fakeEnv({
      commandExists: (name) => Promise.resolve(name === "cargo"),
    });
    await itemOf(createCatalog(env), "firecrawl-local").install();
    expect(env.calls).toEqual([
      ["cargo", "install", "firecrawl-local"],
      removeArgv,
      firecrawlAddArgv(),
    ]);
    expect(env.logs.join("\n")).toContain("FIRECRAWL_CHROME_PATH");
  });

  test("firecrawl-local skips cargo when the binary exists and ignores a failing remove", async () => {
    const env = fakeEnv({ exitCodes: { [removeArgv.join(" ")]: 1 } });
    await itemOf(createCatalog(env), "firecrawl-local").install();
    expect(env.calls).toEqual([removeArgv, firecrawlAddArgv()]);
  });

  test("firecrawl-local passes the numerically newest agent-browser Chrome", async () => {
    const browsers = path.join(directory, ".agent-browser", "browsers");
    const env = fakeEnv({
      listDirectory: () => ["chrome-99.0.1", "chrome-158.0.8127.36", "notes"],
      pathExists: () => true,
    });
    expect(findAgentBrowserChrome(env)).toBe(path.join(browsers, "chrome-158.0.8127.36", "chrome"));
    await itemOf(createCatalog(env), "firecrawl-local").install();
    expect(env.calls[1]).toEqual(
      firecrawlAddArgv(
        "-e",
        `FIRECRAWL_CHROME_PATH=${path.join(browsers, "chrome-158.0.8127.36", "chrome")}`,
      ),
    );
    expect(env.logs.join("\n")).not.toContain("optional");
  });

  test("findAgentBrowserChrome returns undefined without a downloaded Chrome", () => {
    expect(findAgentBrowserChrome(fakeEnv())).toBeUndefined();
    expect(
      findAgentBrowserChrome(
        fakeEnv({ listDirectory: () => ["chrome-1.0"], pathExists: () => false }),
      ),
    ).toBeUndefined();
  });

  test("firecrawl-local prints the AppArmor profile and sudo commands without running sudo", async () => {
    const env = fakeEnv({
      listDirectory: () => ["chrome-158.0.1"],
      pathExists: () => true,
      readFile: () => "1\n",
    });
    const item = itemOf(createCatalog(env), "firecrawl-local");
    const results = await runSetup(
      { yes: false, with: ["firecrawl-local"], tty: false },
      { catalog: [item], ask },
    );
    const logs = env.logs.join("\n");
    expect(logs).toContain("emet-agent-browser-chrome");
    expect(logs).toContain("flags=(unconfined)");
    expect(logs).toContain("userns,");
    expect(logs).toContain("sudo tee /etc/apparmor.d/emet-agent-browser-chrome");
    expect(logs).toContain("sudo apparmor_parser -r /etc/apparmor.d/emet-agent-browser-chrome");
    expect(logs).toContain("Firecrawl Local never runs Chrome without its sandbox");
    expect(env.calls.flat()).not.toContain("sudo");
    expect(results.find((result) => result.id === "firecrawl-local")?.status).toBe("installed");
  });

  test("firecrawl-local prints no AppArmor guidance when the file reads 0, is missing, or no Chrome exists", async () => {
    const envs = [
      fakeEnv({
        listDirectory: () => ["chrome-1.0"],
        pathExists: () => true,
        readFile: () => "0\n",
      }),
      fakeEnv({ listDirectory: () => ["chrome-1.0"], pathExists: () => true }),
      fakeEnv({ readFile: () => "1\n" }),
    ];
    await Promise.all(envs.map((env) => itemOf(createCatalog(env), "firecrawl-local").install()));
    for (const env of envs) expect(env.logs.join("\n")).not.toContain("emet-agent-browser-chrome");
  });

  test("appArmorProfileMessage targets the chrome glob under the home directory", () => {
    expect(appArmorProfileMessage("/home/me").join("\n")).toContain(
      "/home/me/.agent-browser/browsers/chrome-*/chrome flags=(unconfined)",
    );
  });

  test("firecrawl-local fails pointing to rustup when cargo is missing and runs nothing", async () => {
    const env = fakeEnv({ commandExists: () => Promise.resolve(false) });
    expect(await failureOf(itemOf(createCatalog(env), "firecrawl-local").install())).toContain(
      "https://rustup.rs",
    );
    expect(env.calls).toEqual([]);
  });

  test("firecrawl-local stops before registering when cargo install fails", async () => {
    const env = fakeEnv({
      exitCodes: { "cargo install firecrawl-local": 101 },
      commandExists: (name) => Promise.resolve(name === "cargo"),
    });
    expect(await failureOf(itemOf(createCatalog(env), "firecrawl-local").install())).toContain(
      "exited 101",
    );
    expect(env.calls).toEqual([["cargo", "install", "firecrawl-local"]]);
  });

  test("firecrawl-local is detected only with the binary and a FIRECRAWL_CLOUD=search registration", async () => {
    const search = fakeEnv({
      capture: () => Promise.resolve("Environment:\n  FIRECRAWL_CLOUD=search"),
    });
    expect(await itemOf(createCatalog(search), "firecrawl-local").detect()).toBe(true);
    const older = fakeEnv({ capture: () => Promise.resolve("  FIRECRAWL_CLOUD=off") });
    expect(await itemOf(createCatalog(older), "firecrawl-local").detect()).toBe(false);
    const unregistered = fakeEnv({ capture: () => Promise.resolve("No MCP server found") });
    expect(await itemOf(createCatalog(unregistered), "firecrawl-local").detect()).toBe(false);
    const noBinary = fakeEnv({
      commandExists: () => Promise.resolve(false),
      capture: () => Promise.resolve("FIRECRAWL_CLOUD=search"),
    });
    expect(await itemOf(createCatalog(noBinary), "firecrawl-local").detect()).toBe(false);
  });

  test("agent-browser fails with detail when the package install fails", async () => {
    const env = fakeEnv({ exitCodes: { "bun add -g agent-browser@latest": 1 } });
    expect(await failureOf(itemOf(createCatalog(env), "agent-browser").install())).toContain(
      "exited 1",
    );
    expect(env.calls).toEqual([["bun", "add", "-g", "agent-browser@latest"]]);
  });

  test("agent-browser logs the command to run when the browser download fails", async () => {
    const env = fakeEnv({ exitCodes: { "agent-browser install": 1 } });
    expect(await failureOf(itemOf(createCatalog(env), "agent-browser").install())).toContain(
      "agent-browser install",
    );
    expect(env.logs.join("\n")).toContain("`agent-browser install`");
  });

  test("orca-pet downloads both bundle files and tells the user to import them", async () => {
    const env = fakeEnv();
    const pet = itemOf(createCatalog(env), "orca-pet");
    expect(await pet.detect()).toBe(false);
    await pet.install();
    expect(env.downloads).toHaveLength(2);
    expect(env.downloads[0]).toContain("pet.json");
    expect(env.downloads[1]).toContain("spritesheet.webp");
    expect(env.logs[0]).toContain("Import");
    const present = fakeEnv({ pathExists: () => true });
    expect(await itemOf(createCatalog(present), "orca-pet").detect()).toBe(true);
  });

  test("gh-auth detects with gh auth status and installs with gh auth login", async () => {
    const env = fakeEnv({ exitCodes: { "gh auth status": 1 } });
    const ghAuth = itemOf(createCatalog(env), "gh-auth");
    expect(await ghAuth.detect()).toBe(false);
    await ghAuth.install();
    expect(env.calls).toEqual([
      ["gh", "auth", "status"],
      ["gh", "auth", "login"],
    ]);
  });

  test("claude-settings backs up, prints the backup path and then detects as present", async () => {
    const settingsPath = path.join(directory, ".claude", "settings.json");
    const env = fakeEnv();
    const settings = itemOf(createCatalog(env), "claude-settings");
    expect(await settings.detect()).toBe(false);
    await settings.install();
    expect(env.logs[0]).toContain("Created");
    expect(await settings.detect()).toBe(true);
    expect(parseObject(readFileSync(settingsPath, "utf8")).model).toBe("opusplan");
    writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));
    await settings.install();
    expect(env.logs[1]).toContain("Backed up");
    expect(env.logs[1]).toContain(".bak-2026-11-19T00-00-00-000Z");
  });
});

function realFileEnv() {
  const writes: string[] = [];
  const env = fakeEnv({
    readFile: (target) => (existsSync(target) ? readFileSync(target, "utf8") : undefined),
    pathExists: (target) => existsSync(target),
    writeFile: (target) => writes.push(target),
  });
  return { env, writes };
}

function backupFiles(home: string): string[] {
  return readdirSync(path.join(home, ".claude"))
    .filter((name) => name.includes(".bak-"))
    .map((name) => path.join(home, ".claude", name));
}

describe("plan parity with install", () => {
  const settingsRelative = path.join(".claude", "settings.json");

  const itemIds = [
    "mattpocock-skills",
    "engram",
    "agent-browser",
    "context7",
    "firecrawl-local",
    "mascot",
    "orca-pet",
    "gh-auth",
    "claude-settings",
  ] as const;

  for (const id of itemIds) {
    test(`${id}: install runs and writes exactly what plan lists`, async () => {
      mkdirSync(path.join(directory, ".claude"), { recursive: true });
      writeFileSync(
        path.join(directory, settingsRelative),
        JSON.stringify({ model: "sonnet", permissions: { deny: ["Bash(rm -rf:*)"] } }),
      );
      const { env, writes } = realFileEnv();
      const item = itemOf(createCatalog(env), id);
      const planned = await item.plan();
      expect(env.calls).toEqual([]);
      expect(writes).toEqual([]);
      await item.install();
      const plannedRuns = planned.filter((step) => step.kind === "run").map((s) => s.description);
      expect(env.calls.map((call) => call.join(" "))).toEqual(plannedRuns);
      const plannedWrites = planned.filter((step) => step.kind === "write");
      const effects = [
        ...writes,
        ...env.downloads.map((line) => line.split(" -> ")[1] ?? ""),
        ...(id === "claude-settings"
          ? [path.join(directory, settingsRelative), ...backupFiles(directory)]
          : []),
      ];
      expect(plannedWrites).toHaveLength(effects.length);
      for (const effect of effects) {
        expect(plannedWrites.some((step) => step.description.startsWith(effect))).toBe(true);
      }
    });
  }

  test("plan notes a missing brew and a missing cargo instead of throwing", async () => {
    const env = fakeEnv({ commandExists: () => Promise.resolve(false) });
    const catalog = createCatalog(env);
    expect((await itemOf(catalog, "engram").plan())[0]?.kind).toBe("note");
    expect((await itemOf(catalog, "firecrawl-local").plan())[0]?.kind).toBe("note");
  });

  test("claude-settings plan fails naming the path of an unreadable settings file", async () => {
    const settingsPath = path.join(directory, settingsRelative);
    const env = fakeEnv({ readFile: () => "{not json" });
    expect(await failureOf(itemOf(createCatalog(env), "claude-settings").plan())).toContain(
      settingsPath,
    );
  });
});

const fixedNow = () => new Date("2026-01-02T03:04:05.000Z");

function ledgerFileOf(): string {
  return path.join(directory, "state", "setup-ledger.json");
}

function writeSettings(body: unknown): string {
  mkdirSync(path.join(directory, ".claude"), { recursive: true });
  const settingsPath = path.join(directory, ".claude", "settings.json");
  writeFileSync(settingsPath, JSON.stringify(body));
  return settingsPath;
}

const ledgerFile = ledgerFileOf;
const settingsFile = () => path.join(directory, ".claude", "settings.json");

describe("setup ledger", () => {
  const none = { yes: false, with: [], tty: false };

  test("an installed claude-settings records the previous model and only the deny rules it added", async () => {
    const settingsPath = writeSettings({
      model: "sonnet",
      permissions: { deny: ["Bash(rm -rf:*)"] },
    });
    const { env } = realFileEnv();
    env.homeDir = directory;
    const results = await runSetup(
      { ...none, with: ["claude-settings"] },
      { catalog: createCatalog(env), ask, ledgerFile: ledgerFileOf(), now: fixedNow },
    );
    expect(results.find((result) => result.id === "claude-settings")?.status).toBe("installed");
    const [entry] = readLedger(ledgerFileOf());
    expect(entry?.id).toBe("claude-settings");
    expect(entry?.at).toBe("2026-01-02T03:04:05.000Z");
    const [record] = entry?.undo ?? [];
    expect(record).toMatchObject({
      kind: "claude-settings",
      settingsPath,
      previousModel: "sonnet",
      setModel: "opusplan",
    });
    expect(record?.kind === "claude-settings" ? record.addedDeny : []).toHaveLength(3);
  });

  test("an already-present item records nothing and a second install keeps the first before-state", async () => {
    const { item } = stubItem("engram", { present: true });
    await runSetup(
      { ...none, with: ["engram"] },
      { catalog: [item], ask, ledgerFile: ledgerFileOf() },
    );
    expect(readLedger(ledgerFileOf())).toEqual([]);
    const first: SetupItem = {
      ...item,
      detect: () => Promise.resolve(false),
      install: () => Promise.resolve([{ kind: "plugin", pluginId: "first" }]),
    };
    const second: SetupItem = {
      ...first,
      install: () => Promise.resolve([{ kind: "plugin", pluginId: "second" }]),
    };
    for (const candidate of [first, second]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose
      await runSetup(
        { ...none, with: ["engram"] },
        { catalog: [candidate], ask, ledgerFile: ledgerFileOf() },
      );
    }
    expect(readLedger(ledgerFileOf())).toHaveLength(1);
    expect(readLedger(ledgerFileOf())[0]?.undo).toEqual([{ kind: "plugin", pluginId: "first" }]);
  });

  test("a failed item and a dry run write no ledger", async () => {
    const failing = stubItem("engram", { fail: true });
    await runSetup(
      { ...none, with: ["engram"] },
      { catalog: [failing.item], ask, ledgerFile: ledgerFileOf() },
    );
    const fine = stubItem("mascot", {});
    await runSetup(
      { ...none, with: ["mascot"], dryRun: true },
      { catalog: [fine.item], ask, ledgerFile: ledgerFileOf() },
    );
    expect(existsSync(ledgerFileOf())).toBe(false);
  });

  test("a malformed ledger fails the setup naming its path before any install", async () => {
    mkdirSync(path.dirname(ledgerFileOf()), { recursive: true });
    writeFileSync(ledgerFileOf(), "{nope");
    const { item, installed } = stubItem("engram", {});
    const failure = await failureOf(
      runSetup({ ...none, with: ["engram"] }, { catalog: [item], ask, ledgerFile: ledgerFileOf() }),
    );
    expect(failure).toContain(ledgerFileOf());
    expect(installed).toEqual([]);
  });

  test("each item records its undo: plugins, packages, files", async () => {
    const env = fakeEnv({
      commandExists: (name) => Promise.resolve(name !== "firecrawl-local"),
    });
    env.homeDir = directory;
    const catalog = createCatalog(env);
    const undoOf = (id: string) => itemOf(catalog, id).install();
    expect(await undoOf("mascot")).toEqual([{ kind: "plugin", pluginId: MASCOT_PLUGIN_ID }]);
    expect(await undoOf("context7")).toEqual([
      { kind: "global-package", manager: "bun", name: "ctx7" },
    ]);
    expect(await undoOf("engram")).toEqual([
      { kind: "global-package", manager: "brew", name: "gentleman-programming/tap/engram" },
      { kind: "plugin", pluginId: "engram@engram" },
    ]);
    expect(await undoOf("agent-browser")).toEqual([
      { kind: "global-package", manager: "bun", name: "agent-browser" },
      { kind: "files", paths: [path.join(directory, ".agent-browser", "config.json")] },
    ]);
    expect(await undoOf("orca-pet")).toEqual([
      {
        kind: "files",
        paths: ["pet.json", "spritesheet.webp"].map((file) =>
          path.join(directory, ".emet", "orca-pet", "emet", file),
        ),
      },
    ]);
    expect(await undoOf("gh-auth")).toEqual([]);
    expect(await undoOf("firecrawl-local")).toEqual([
      { kind: "global-package", manager: "cargo", name: "firecrawl-local" },
      { kind: "mcp-entry", name: "firecrawl-local", previousEntry: null },
    ]);
  });

  test("firecrawl-local reads the existing registration before it runs the remove", async () => {
    const entry = { type: "stdio", command: "firecrawl-local", env: { FIRECRAWL_CLOUD: "off" } };
    writeFileSync(
      path.join(directory, ".claude.json"),
      JSON.stringify({ mcpServers: { "firecrawl-local": entry } }),
    );
    const order: string[] = [];
    const env = fakeEnv({
      readFile: (target) => {
        order.push("read");
        return existsSync(target) ? readFileSync(target, "utf8") : undefined;
      },
      run: (argv) => {
        order.push(argv.slice(0, 3).join(" "));
        return Promise.resolve(0);
      },
    });
    env.homeDir = directory;
    const undo = await itemOf(createCatalog(env), "firecrawl-local").install();
    expect(undo).toEqual([{ kind: "mcp-entry", name: "firecrawl-local", previousEntry: entry }]);
    expect(order.indexOf("read")).toBeLessThan(order.indexOf("claude mcp remove"));
  });
});

async function setupSettings(body: unknown): Promise<FakeEnv> {
  mkdirSync(path.join(directory, ".claude"), { recursive: true });
  writeFileSync(settingsFile(), JSON.stringify(body));
  const { env } = realFileEnv();
  env.homeDir = directory;
  await runSetup(
    { yes: false, with: ["claude-settings"], tty: false },
    { catalog: createCatalog(env), ask, ledgerFile: ledgerFile() },
  );
  return env;
}

describe("restoreSetupItem", () => {
  test("claude-settings restores the model, keeps user rules, then has nothing left to restore", async () => {
    const env = await setupSettings({
      model: "sonnet",
      permissions: { deny: ["Read(./secrets)"] },
    });
    expect(await restoreSetupItem("claude-settings", env, ledgerFile())).toBe("restored");
    const restored = parseObject(readFileSync(settingsFile(), "utf8"));
    expect(restored.model).toBe("sonnet");
    expect(restored.permissions).toEqual({ deny: ["Read(./secrets)"] });
    expect(readLedger(ledgerFile())).toEqual([]);
    expect(await restoreSetupItem("claude-settings", env, ledgerFile())).toBe("nothing-to-restore");
    expect(env.logs).toContain("nothing to restore for claude-settings");
  });

  test("claude-settings keeps a model changed since setup and warns", async () => {
    const env = await setupSettings({ model: "sonnet" });
    writeFileSync(settingsFile(), JSON.stringify({ model: "haiku" }));
    await restoreSetupItem("claude-settings", env, ledgerFile());
    expect(parseObject(readFileSync(settingsFile(), "utf8")).model).toBe("haiku");
    expect(env.logs.some((line) => line.startsWith("warning:") && line.includes("haiku"))).toBe(
      true,
    );
  });

  test("firecrawl-local removes the registration and re-adds the recorded one", async () => {
    const entry = { type: "stdio", command: "firecrawl-local", env: { FIRECRAWL_CLOUD: "off" } };
    writeFileSync(
      path.join(directory, ".claude.json"),
      JSON.stringify({ mcpServers: { "firecrawl-local": entry } }),
    );
    const { env } = realFileEnv();
    env.homeDir = directory;
    await runSetup(
      { yes: false, with: ["firecrawl-local"], tty: false },
      { catalog: createCatalog(env), ask, ledgerFile: ledgerFile() },
    );
    env.calls.length = 0;
    expect(await restoreSetupItem("firecrawl-local", env, ledgerFile())).toBe("restored");
    expect(env.calls.map((call) => call.join(" "))).toEqual([
      "claude mcp remove firecrawl-local -s user",
      `claude mcp add-json firecrawl-local ${JSON.stringify(entry)} -s user`,
    ]);
    expect(readLedger(ledgerFile())).toEqual([]);
  });

  test("a failing undo keeps the ledger entry and reports failed", async () => {
    const env = await setupSettings({});
    writeFileSync(settingsFile(), "{broken");
    expect(await restoreSetupItem("claude-settings", env, ledgerFile())).toBe("failed");
    expect(readLedger(ledgerFile())).toHaveLength(1);
    expect(env.logs.join("\n")).toContain(settingsFile());
  });

  test("an id that is not restorable is unknown", async () => {
    const env = fakeEnv();
    expect(await restoreSetupItem("context7", env, ledgerFile())).toBe("unknown-id");
  });
});

describe("runSetup dry run", () => {
  test("reports planned steps for missing items and already-present for the rest, installing nothing", async () => {
    const missing = stubItem("engram", {});
    const present = stubItem("mascot", { present: true });
    const results = await runSetup(
      { yes: false, with: ["engram", "mascot"], tty: false, dryRun: true },
      { catalog: [missing.item, present.item], ask },
    );
    expect(results).toEqual([
      {
        id: "engram",
        status: "planned",
        planned: [{ kind: "run", description: "install engram" }],
      },
      { id: "mascot", status: "already-present" },
    ]);
    expect(missing.installed).toEqual([]);
  });
});

describe("runSetup", () => {
  const none = { yes: false, with: [], tty: false };

  test("without a TTY, --yes or --with it installs nothing", async () => {
    const { item, installed } = stubItem("engram", {});
    const results = await runSetup(none, { catalog: [item], ask });
    expect(results).toEqual([{ id: "engram", status: "skipped" }]);
    expect(installed).toEqual([]);
  });

  test("the prompter is released before the first install runs", async () => {
    const order: string[] = [];
    const { item } = stubItem("engram", {});
    const watched: SetupItem = {
      ...item,
      install: () => {
        order.push("install");
        return Promise.resolve([]);
      },
    };
    await runSetup(
      { ...none, with: ["engram"] },
      {
        catalog: [watched],
        ask,
        release: () => {
          order.push("release");
        },
      },
    );
    expect(order).toEqual(["release", "install"]);
  });

  test("--with installs exactly the named items and never asks", async () => {
    const first = stubItem("engram", {});
    const second = stubItem("mascot", {});
    const results = await runSetup(
      { ...none, with: ["engram"] },
      { catalog: [first.item, second.item], ask },
    );
    expect(results.map((result) => result.status)).toEqual(["installed", "skipped"]);
    expect(second.installed).toEqual([]);
  });

  test("--yes installs the default-on items only", async () => {
    const defaults = stubItem("mattpocock-skills", { defaultOn: true });
    const optional = stubItem("engram", {});
    const results = await runSetup(
      { ...none, yes: true },
      { catalog: [defaults.item, optional.item], ask },
    );
    expect(results.map((result) => result.status)).toEqual(["installed", "skipped"]);
  });

  test("an item already present is reported without installing", async () => {
    const { item, installed } = stubItem("engram", { present: true });
    const results = await runSetup({ ...none, with: ["engram"] }, { catalog: [item], ask });
    expect(results).toEqual([{ id: "engram", status: "already-present" }]);
    expect(installed).toEqual([]);
  });

  test("one failure does not stop the remaining steps", async () => {
    const failing = stubItem("engram", { fail: true });
    const after = stubItem("mascot", {});
    const results = await runSetup(
      { ...none, with: ["engram", "mascot"] },
      { catalog: [failing.item, after.item], ask },
    );
    expect(results).toEqual([
      { id: "engram", status: "failed", detail: "boom" },
      { id: "mascot", status: "installed" },
    ]);
  });

  test("an unknown name in --with is reported as failed", async () => {
    const { item } = stubItem("engram", {});
    const results = await runSetup({ ...none, with: ["nope"] }, { catalog: [item], ask });
    expect(results).toContainEqual({ id: "nope", status: "failed", detail: "unknown item" });
  });

  test("with a TTY it prompts per item, honouring defaults and answers", async () => {
    const defaults = stubItem("mattpocock-skills", { defaultOn: true });
    const optional = stubItem("engram", {});
    const declined = stubItem("mascot", { defaultOn: true });
    const accepted = stubItem("gh-auth", {});
    const answers = ["", "", "n", "YES"];
    const questions: string[] = [];
    const results = await runSetup(
      { yes: false, with: [], tty: true },
      {
        catalog: [defaults.item, optional.item, declined.item, accepted.item],
        ask: (question) => {
          questions.push(question);
          return Promise.resolve(answers.shift() ?? "");
        },
      },
    );
    expect(results.map((result) => result.status)).toEqual([
      "installed",
      "skipped",
      "skipped",
      "installed",
    ]);
    expect(questions[0]).toContain("[Y/n]");
    expect(questions[1]).toContain("[y/N]");
  });
});

describe("interactive setup and summary", () => {
  test("an already installed item is not prompted for and reports already-present", async () => {
    const present = stubItem("engram", { present: true });
    const missing = stubItem("mascot", {});
    const questions: string[] = [];
    const results = await runSetup(
      { yes: false, with: [], tty: true },
      {
        catalog: [present.item, missing.item],
        ask: (question) => {
          questions.push(question);
          return Promise.resolve("y");
        },
      },
    );
    expect(questions).toHaveLength(1);
    expect(results.map((result) => result.status)).toEqual(["already-present", "installed"]);
    expect(present.installed).toEqual([]);
  });

  test("summarizeResults counts each status in a fixed order", () => {
    expect(
      summarizeResults([
        { id: "a", status: "failed" },
        { id: "b", status: "installed" },
        { id: "c", status: "already-present" },
        { id: "d", status: "installed" },
      ]),
    ).toBe("Summary: 2 installed, 1 already present, 1 failed");
    expect(summarizeResults([])).toBe("Summary: nothing to do");
  });
});

describe("createPrompter", () => {
  test("reads answers line by line and returns empty text at end of input", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const written: string[] = [];
    output.on("data", (chunk: Buffer) => written.push(chunk.toString()));
    const prompter = createPrompter(input, output);
    input.write("y\n");
    input.end("n\n");
    expect(await prompter.ask("first? ")).toBe("y");
    expect(await prompter.ask("second? ")).toBe("n");
    expect(await prompter.ask("third? ")).toBe("");
    prompter.close();
    expect(written.join("")).toBe("first? second? third? ");
  });
});

describe("notice", () => {
  test("marker lives under the data directory, falling back to ~/.emet", () => {
    expect(noticeMarkerPath("/data", "/home/x")).toBe("/data/setup-notice-shown");
    expect(noticeMarkerPath("", "/home/x")).toBe("/home/x/.emet/setup-notice-shown");
    expect(noticeMarkerPath(undefined, "/home/x")).toBe("/home/x/.emet/setup-notice-shown");
  });

  test("prints once, writes the marker and stays quiet afterwards", () => {
    const marker = path.join(directory, "data", "setup-notice-shown");
    const lines: string[] = [];
    const log = (line: string) => {
      lines.push(line);
    };
    expect(showNoticeOnce(marker, log)).toBe(true);
    expect(existsSync(marker)).toBe(true);
    expect(showNoticeOnce(marker, log)).toBe(false);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("/emet:setup");
    expect(lines[0]).toContain("context7");
    expect(lines[0]).toContain("Firecrawl Local");
  });
});

describe("realSetupEnv", () => {
  test("run returns the exit code and 127 for a missing binary", async () => {
    expect(await realSetupEnv.run(["true"])).toBe(0);
    expect(await realSetupEnv.run(["false"])).toBe(1);
    expect(await realSetupEnv.run(["emet-no-such-binary-xyz"])).toBe(127);
  });

  test("probe returns the exit code without printing", async () => {
    expect(await realSetupEnv.probe(["true"])).toBe(0);
    expect(await realSetupEnv.probe(["false"])).toBe(1);
    expect(await realSetupEnv.probe(["emet-no-such-binary-xyz"])).toBe(127);
  });

  test("capture returns stdout and an empty string for a missing binary", async () => {
    expect((await realSetupEnv.capture(["echo", "hi"])).trim()).toBe("hi");
    expect(await realSetupEnv.capture(["emet-no-such-binary-xyz"])).toBe("");
  });

  test("commandExists, pathExists, now, log and homeDir are wired to the host", async () => {
    expect(await realSetupEnv.commandExists("sh")).toBe(true);
    expect(realSetupEnv.pathExists(directory)).toBe(true);
    expect(realSetupEnv.now()).toBeInstanceOf(Date);
    expect(realSetupEnv.homeDir).toBe(os.homedir());
    const spy = spyOn(console, "log").mockImplementation(noop);
    realSetupEnv.log("hello");
    expect(spy).toHaveBeenCalledWith("hello");
    spy.mockRestore();
  });

  test("download writes the response body and rejects a failing status", async () => {
    const server = Bun.serve({
      port: 0,
      fetch: (request) =>
        new URL(request.url).pathname === "/ok"
          ? new Response("payload")
          : new Response("no", { status: 404 }),
    });
    try {
      const destination = path.join(directory, "deep", "file.txt");
      await realSetupEnv.download(`${server.url.href}ok`, destination);
      expect(readFileSync(destination, "utf8")).toBe("payload");
      expect(
        await failureOf(realSetupEnv.download(`${server.url.href}missing`, destination)),
      ).toContain("404");
    } finally {
      await server.stop(true);
    }
  });

  test("the real catalog has the nine items", () => {
    expect(SETUP_CATALOG).toHaveLength(9);
  });
});

function capture() {
  const out: string[] = [];
  const errors: string[] = [];
  const log = spyOn(console, "log").mockImplementation((...parts: unknown[]) => {
    out.push(parts.join(" "));
  });
  const error = spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
    errors.push(parts.join(" "));
  });
  return {
    out,
    errors,
    restore: () => {
      log.mockRestore();
      error.mockRestore();
    },
  };
}

describe("realSetupEnv file access", () => {
  let scratch: string;

  beforeEach(() => {
    scratch = mkdtempSync(path.join(os.tmpdir(), "emet-setup-files-"));
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  test("writeFile creates missing parent directories and readFile reads the content back", () => {
    const target = path.join(scratch, "nested", "deeper", "config.json");
    realSetupEnv.writeFile(target, '{"a":1}\n');
    expect(realSetupEnv.readFile(target)).toBe('{"a":1}\n');
  });

  test("readFile returns undefined for a missing file", () => {
    expect(realSetupEnv.readFile(path.join(scratch, "missing.txt"))).toBeUndefined();
  });

  test("listDirectory lists entries and returns an empty list for a missing scratch", () => {
    writeFileSync(path.join(scratch, "entry.txt"), "x");
    expect(realSetupEnv.listDirectory(scratch)).toEqual(["entry.txt"]);
    expect(realSetupEnv.listDirectory(path.join(scratch, "missing"))).toEqual([]);
  });

  test("findAgentBrowserChrome treats versions that differ only by trailing zeros as equal", () => {
    const browsers = path.join(scratch, ".agent-browser", "browsers");
    realSetupEnv.writeFile(path.join(browsers, "chrome-1.0", "chrome"), "");
    realSetupEnv.writeFile(path.join(browsers, "chrome-1.0.0", "chrome"), "");
    const found = findAgentBrowserChrome({ ...realSetupEnv, homeDir: scratch });
    expect(found?.startsWith(browsers)).toBe(true);
  });
});

describe("run", () => {
  let restorePath: (() => void) | undefined;

  beforeEach(() => {
    restorePath = useBarePath();
  });
  afterEach(() => {
    restorePath?.();
  });

  test("without a TTY and without --with it installs nothing and prints the catalog", async () => {
    const output = capture();
    await run([]);
    output.restore();
    const text = output.out.join("\n");
    expect(text).toContain("mattpocock-skills");
    expect(text).toContain("claude-settings");
    expect(process.exitCode).toBe(originalExitCode);
  });

  test("--list --json prints an envelope with the catalog", async () => {
    const output = capture();
    await run(["--list", "--json"]);
    output.restore();
    const parsed = parseObject(output.out.join("\n"));
    expect(Array.isArray(parsed.catalog)).toBe(true);
    expect("ok" in parsed).toBe(false);
  });

  test("--with an unknown item reports failed and exits 1", async () => {
    const output = capture();
    await run(["--with", "nope"]);
    output.restore();
    expect(output.out.join("\n")).toContain("failed\tnope: unknown item");
    expect(process.exitCode).toBe(1);
  });

  test("--with an unknown item under --json prints the results envelope", async () => {
    const output = capture();
    await run(["--with", "nope", "--json"]);
    expect(Array.isArray(parseObject(output.out.join("\n")).results)).toBe(true);
    expect(output.out.join("\n")).toContain('"detail": "unknown item"');
  });

  test("--dry-run prints the planned steps, changes no file and exits 0", async () => {
    mkdirSync(path.join(directory, ".claude"), { recursive: true });
    const settingsPath = path.join(directory, ".claude", "settings.json");
    const claudeJsonPath = path.join(directory, ".claude.json");
    const settingsBefore = `${JSON.stringify({ model: "sonnet" }, null, 2)}\n`;
    const claudeJsonBefore = `${JSON.stringify({ mcpServers: {} })}\n`;
    writeFileSync(settingsPath, settingsBefore);
    writeFileSync(claudeJsonPath, claudeJsonBefore);
    const originalHome = realSetupEnv.homeDir;
    realSetupEnv.homeDir = directory;
    process.exitCode = 0;
    const output = capture();
    try {
      await run(["--dry-run", "--with", "claude-settings,firecrawl-local"]);
    } finally {
      output.restore();
      realSetupEnv.homeDir = originalHome;
    }
    const text = output.out.join("\n");
    expect(text).toContain("planned\tclaude-settings");
    expect(text).toContain("planned\tfirecrawl-local");
    expect(text).toContain("claude mcp add firecrawl-local");
    expect(readFileSync(settingsPath, "utf8")).toBe(settingsBefore);
    expect(readFileSync(claudeJsonPath, "utf8")).toBe(claudeJsonBefore);
    expect(readdirSync(path.join(directory, ".claude"))).toEqual(["settings.json"]);
    expect(process.exitCode).toBe(0);
  });

  test("--dry-run --json prints the planned steps in the results envelope", async () => {
    const originalHome = realSetupEnv.homeDir;
    realSetupEnv.homeDir = directory;
    const output = capture();
    try {
      await run(["--dry-run", "--json", "--with", "claude-settings"]);
    } finally {
      output.restore();
      realSetupEnv.homeDir = originalHome;
    }
    const parsed = parseObject(output.out.join("\n"));
    expect(output.out.join("\n")).toContain('"status": "planned"');
    expect(output.out.join("\n")).toContain('"kind": "write"');
    expect(Array.isArray(parsed.results)).toBe(true);
  });

  test("--notice prints the notice once under --data-dir", async () => {
    const output = capture();
    try {
      await run(["--notice", "--data-dir", directory]);
      await run(["--notice", "--data-dir", directory]);
    } finally {
      output.restore();
    }
    expect(output.out).toHaveLength(1);
    expect(parseObject(output.out[0] ?? "").systemMessage).toContain("/emet:setup");
    expect(existsSync(path.join(directory, "setup-notice-shown"))).toBe(true);
  });

  test("an unexpected error exits 2 and reports on stderr, also under --json", async () => {
    const blocker = path.join(directory, "file");
    writeFileSync(blocker, "x");
    const dataDirectory = path.join(blocker, "child");
    const output = capture();
    try {
      await run(["--notice", "--data-dir", dataDirectory]);
      expect(process.exitCode).toBe(2);
      await run(["--notice", "--data-dir", dataDirectory, "--json"]);
    } finally {
      output.restore();
    }
    expect(output.errors).toHaveLength(2);
    expect(output.out.every((line) => !line.startsWith("{"))).toBe(true);
  });

  describe("--restore", () => {
    let stateDirectory = "";
    let originalState: string | undefined;
    let originalHome = "";

    beforeEach(() => {
      stateDirectory = path.join(directory, "state");
      originalState = process.env.EMET_STATE_DIR;
      process.env.EMET_STATE_DIR = stateDirectory;
      originalHome = realSetupEnv.homeDir;
      realSetupEnv.homeDir = directory;
    });
    afterEach(() => {
      if (originalState === undefined) delete process.env.EMET_STATE_DIR;
      else process.env.EMET_STATE_DIR = originalState;
      realSetupEnv.homeDir = originalHome;
    });

    test("setup then --restore returns the settings, and a second --restore exits 1", async () => {
      mkdirSync(path.join(directory, ".claude"), { recursive: true });
      const settingsPath = path.join(directory, ".claude", "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({ model: "sonnet", permissions: { deny: ["Read(./secrets)"] } }),
      );
      const output = capture();
      try {
        await run(["--with", "claude-settings"]);
        expect(existsSync(path.join(stateDirectory, "setup-ledger.json"))).toBe(true);
        await run(["--restore", "claude-settings"]);
        expect(process.exitCode).not.toBe(1);
        const restored = parseObject(readFileSync(settingsPath, "utf8"));
        expect(restored.model).toBe("sonnet");
        expect(restored.permissions).toEqual({ deny: ["Read(./secrets)"] });
        await run(["--restore", "claude-settings"]);
      } finally {
        output.restore();
      }
      expect(output.out).toContain("nothing to restore for claude-settings");
      expect(process.exitCode).toBe(1);
    });

    test("an unknown id exits 2", async () => {
      const output = capture();
      try {
        await run(["--restore", "context7"]);
      } finally {
        output.restore();
      }
      expect(process.exitCode).toBe(2);
    });

    test("a malformed ledger exits 2 naming its path", async () => {
      mkdirSync(stateDirectory, { recursive: true });
      writeFileSync(path.join(stateDirectory, "setup-ledger.json"), "{nope");
      const output = capture();
      try {
        await run(["--restore", "claude-settings"]);
      } finally {
        output.restore();
      }
      expect(output.errors.join("\n")).toContain("setup-ledger.json");
      expect(process.exitCode).toBe(2);
    });
  });

  test("askNothing answers every question with an empty string", async () => {
    expect(await askNothing()).toBe("");
  });
});
