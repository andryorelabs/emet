import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";

import { resolveRepoRoot, loadForgeConfig } from "./config";
import {
  CONFIG_CATALOG,
  SECTIONS,
  findKey,
  type ConfigKeySpec,
  type Section,
} from "./config-catalog";
import {
  applyPatch,
  readConfig,
  readPath,
  renderDiff,
  serializeConfig,
  validateKeyValue,
  writeConfig,
  type ConfigPatch,
  type RawConfig,
} from "./config-edit";
import { snapshotEnv, type Env } from "./env";
import { exitCodes } from "./exit-codes";
import { resolveMode, type ModeStreams } from "./mode";
import { CONFIG_FILE } from "./names";
import {
  CANCELLED,
  CANCEL_EXIT_CODE,
  type Cancelled,
  createPromptAdapter,
  isCancelled,
  type PromptAdapter,
  type PromptMode,
} from "./prompt";

/** What `emet config` needs from its host: the repo and, when a person can answer, a prompt adapter. */
export interface ConfigContext {
  readonly root: string | null;
  readonly adapter: PromptAdapter | null;
  readonly json: boolean;
  readonly dryRun: boolean;
}

const USAGE = [
  "usage: emet config                       open the section menu (interactive terminal)",
  "       emet config get <key>             print the current value of a key",
  "       emet config set <key>=<value>...  change keys [--dry-run] [--json]",
  "       emet config explain [<key>|<section>]",
].join("\n");

const SECTION_LABELS: Readonly<Record<Section, string>> = {
  tracker: "Tracker",
  branches: "Branches",
  landing: "Landing",
  selfCheck: "Self-check",
  schema: "Schema",
  concurrency: "Concurrency",
};

const SECTION_BLURBS: Readonly<Record<Section, string>> = {
  tracker: "Where this repository's tickets live.",
  branches: "The trunk, the remote and the worker branch names.",
  landing: "How finished waves reach the trunk.",
  selfCheck: "What workers run before they call a change done.",
  schema: "Files only one worker per wave may touch.",
  concurrency: "How many workers run at once.",
};

function keysOf(section: Section): readonly ConfigKeySpec[] {
  return CONFIG_CATALOG.filter((spec) => spec.section === section);
}

/** A config value as the text `config set` takes and `config get` prints. */
function valueText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.every((item) => typeof item === "string")
      ? value.join(",")
      : JSON.stringify(value);
  }
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** The value of `spec` in `config`, falling back to the catalog default when the file does not set it. */
function currentValue(config: RawConfig, spec: ConfigKeySpec): unknown {
  return readPath(config, spec.path) ?? spec.default;
}

function fail(lines: readonly string[]): number {
  for (const line of lines) console.error(line);
  return exitCodes.usage;
}

function printJson(data: unknown): void {
  console.log(JSON.stringify(data, null, 2));
}

/** Loads the patched config through the real config loader, in a scratch directory, and returns why it refuses it. */
async function loaderRejection(config: RawConfig): Promise<string | undefined> {
  const scratch = mkdtempSync(path.join(os.tmpdir(), "emet-config-"));
  try {
    writeFileSync(path.join(scratch, CONFIG_FILE), serializeConfig(config));
    const loaded = await loadForgeConfig(scratch);
    if (loaded.status === "ok") return undefined;
    return loaded.status === "malformed"
      ? loaded.reason.replaceAll(scratch, ".")
      : "config vanished";
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function loadExisting(root: string | null): RawConfig | number {
  if (root === null) return fail(["emet config: not inside a git repository"]);
  const config = readConfig(root);
  if (config === undefined) {
    return fail([`emet config: no ${CONFIG_FILE} in ${root}`, "Try: emet init"]);
  }
  return config;
}

function runGet(args: readonly string[], context: ConfigContext): number {
  const [keyName] = args;
  if (keyName === undefined) return fail(["usage: emet config get <key>"]);
  const spec = findKey(keyName);
  if (spec === undefined) return fail([`unknown key "${keyName}"`, "Try: emet config explain"]);
  const config = loadExisting(context.root);
  if (typeof config === "number") return config;
  const value = currentValue(config, spec);
  if (context.json) printJson({ key: spec.path, value, default: spec.default });
  else console.log(valueText(value));
  return exitCodes.success;
}

function parsePairs(args: readonly string[]): ConfigPatch | string {
  const patch: Record<string, string> = {};
  for (const token of args) {
    const separator = token.indexOf("=");
    if (separator <= 0) return `expected <key>=<value>, got "${token}"`;
    patch[token.slice(0, separator)] = token.slice(separator + 1);
  }
  return patch;
}

async function runSet(args: readonly string[], context: ConfigContext): Promise<number> {
  if (args.length === 0)
    return fail(["usage: emet config set <key>=<value>... [--dry-run] [--json]"]);
  const patch = parsePairs(args);
  if (typeof patch === "string") return fail([patch]);
  const config = loadExisting(context.root);
  if (typeof config === "number") return config;
  const applied = applyPatch(config, patch);
  if (!applied.ok) return fail(applied.errors);
  const rejection = await loaderRejection(applied.config);
  if (rejection !== undefined) return fail([rejection]);
  const diff = renderDiff(config, applied.config);
  if (!context.dryRun && context.root !== null && diff.length > 0)
    writeConfig(context.root, applied.config);
  if (context.json) {
    printJson({
      changed: applied.changed,
      dryRun: context.dryRun,
      written: !context.dryRun && diff.length > 0,
      diff,
    });
  } else {
    console.log(diff.length === 0 ? "No changes." : diff);
    if (context.dryRun) console.log("Dry run: nothing written.");
  }
  return exitCodes.success;
}

function describeKey(spec: ConfigKeySpec): string[] {
  const allowed = spec.values === undefined ? "" : spec.values.join(", ");
  return [
    `${spec.path} (${spec.label})`,
    `  What it is: ${spec.explanation}`,
    `  What it changes: ${spec.effect}`,
    `  Type: ${spec.type}`,
    ...(allowed.length > 0 ? [`  Allowed values: ${allowed}`] : []),
    `  Default: ${valueText(spec.default) || "(empty)"}`,
    `  Example: emet config set ${spec.path}=${spec.example}`,
    `  Docs: ${spec.docs}`,
  ];
}

function describeSection(section: Section): string[] {
  return [
    `${SECTION_LABELS[section]}: ${SECTION_BLURBS[section]}`,
    ...keysOf(section).map((spec) => `  ${spec.path}  ${spec.label}`),
  ];
}

function runExplain(args: readonly string[], context: ConfigContext): number {
  const [target] = args;
  if (target === undefined) {
    const lines = SECTIONS.flatMap((section) => describeSection(section));
    if (context.json)
      printJson({ sections: SECTIONS.map((section) => ({ section, keys: keysOf(section) })) });
    else console.log(lines.join("\n"));
    return exitCodes.success;
  }
  const spec = findKey(target);
  if (spec !== undefined) {
    if (context.json) printJson(spec);
    else console.log(describeKey(spec).join("\n"));
    return exitCodes.success;
  }
  const section = SECTIONS.find((name) => name === target);
  if (section === undefined) {
    return fail([`unknown key or section "${target}"`, `sections: ${SECTIONS.join(", ")}`]);
  }
  if (context.json) printJson({ section, keys: keysOf(section) });
  else
    console.log(
      keysOf(section)
        .flatMap((key) => describeKey(key).concat(""))
        .join("\n")
        .trimEnd(),
    );
  return exitCodes.success;
}

async function askKey(
  adapter: PromptAdapter,
  spec: ConfigKeySpec,
  config: RawConfig,
): Promise<string | Cancelled> {
  const current = valueText(currentValue(config, spec));
  const flag = `emet config set ${spec.path}=<value>`;
  const base = { message: spec.label, flag, explanation: `${spec.explanation} ${spec.effect}` };
  if (spec.type === "enum" && spec.values !== undefined) {
    const answer = await adapter.select({
      ...base,
      options: spec.values.map((value) => ({ value })),
      ...(spec.values.includes(current) ? { initialValue: current } : {}),
    });
    return isCancelled(answer) ? CANCELLED : answer;
  }
  if (spec.type === "boolean") {
    const answer = await adapter.confirm({ ...base, initialValue: current === "true" });
    return isCancelled(answer) ? CANCELLED : String(answer);
  }
  const answer = await adapter.text({
    ...base,
    defaultValue: current,
    placeholder: spec.example,
    validate: (value) => validateKeyValue(spec, value),
  });
  return isCancelled(answer) ? CANCELLED : answer;
}

async function editSection(
  adapter: PromptAdapter,
  section: Section,
  config: RawConfig,
): Promise<ConfigPatch | Cancelled> {
  const patch: Record<string, string> = {};
  for (const spec of keysOf(section)) {
    const current = valueText(currentValue(config, spec));
    const unrepresentable =
      spec.type === "enum" &&
      spec.values !== undefined &&
      readPath(config, spec.path) !== undefined &&
      !spec.values.includes(current);
    if (unrepresentable) {
      console.log(
        `${spec.path} keeps its current value (${current}); use \`emet config set\` to replace it.`,
      );
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: one question at a time
    const answer = await askKey(adapter, spec, config);
    if (isCancelled(answer)) return CANCELLED;
    if (answer !== current) patch[spec.path] = answer;
  }
  return patch;
}

function sectionSummary(section: Section, config: RawConfig): string {
  const values = keysOf(section).map(
    (spec) => `${spec.path.split(".").pop()}=${valueText(currentValue(config, spec)) || "-"}`,
  );
  return `${values.join(" ")} | ${SECTION_BLURBS[section]}`;
}

type MenuChoice = Section | "review" | "quit";

async function reviewAndSave(
  adapter: PromptAdapter,
  root: string,
  base: RawConfig,
  pending: ConfigPatch,
): Promise<number | null> {
  const applied = applyPatch(base, pending);
  if (!applied.ok) return fail(applied.errors);
  const diff = renderDiff(base, applied.config);
  if (diff.length === 0) {
    await adapter.note("Review", "No changes to save.");
    return null;
  }
  const rejection = await loaderRejection(applied.config);
  if (rejection !== undefined) return fail([rejection]);
  await adapter.note(`Changes to ${CONFIG_FILE}`, diff);
  const confirmed = await adapter.confirm({
    message: `Write ${CONFIG_FILE}?`,
    flag: "emet config set <key>=<value>",
    initialValue: true,
  });
  if (isCancelled(confirmed)) return CANCEL_EXIT_CODE;
  if (!confirmed) return null;
  writeConfig(root, applied.config);
  return exitCodes.success;
}

async function runMenu(adapter: PromptAdapter, root: string, base: RawConfig): Promise<number> {
  let pending: ConfigPatch = {};
  for (;;) {
    const applied = applyPatch(base, pending);
    const view = applied.ok ? applied.config : base;
    // oxlint-disable-next-line eslint/no-await-in-loop -- the menu is an interactive loop
    const choice = await adapter.select<MenuChoice>({
      message: "emet config",
      flag: "emet config set <key>=<value>",
      options: [
        ...SECTIONS.map((section) => ({
          value: section as MenuChoice,
          label: SECTION_LABELS[section],
          hint: sectionSummary(section, view),
        })),
        { value: "review" as const, label: "Review & save", hint: "show the diff and write" },
        { value: "quit" as const, label: "Quit", hint: "leave without saving" },
      ],
    });
    if (isCancelled(choice)) return CANCEL_EXIT_CODE;
    if (choice === "quit") return exitCodes.success;
    if (choice === "review") {
      // oxlint-disable-next-line eslint/no-await-in-loop -- the menu is an interactive loop
      const outcome = await reviewAndSave(adapter, root, base, pending);
      if (outcome !== null) return outcome;
      continue;
    }
    // oxlint-disable-next-line eslint/no-await-in-loop -- the menu is an interactive loop
    const edited = await editSection(adapter, choice, view);
    if (isCancelled(edited)) return CANCEL_EXIT_CODE;
    pending = Object.assign({}, pending, edited);
  }
}

/** Runs `emet config` against `context`; testable without a terminal or a git repo. */
export async function runConfig(argv: readonly string[], context: ConfigContext): Promise<number> {
  const [subcommand, ...rest] = argv.filter((token) => !token.startsWith("--"));
  switch (subcommand) {
    case "get":
      return runGet(rest, context);
    case "set":
      return runSet(rest, context);
    case "explain":
      return runExplain(rest, context);
    case undefined: {
      if (context.adapter === null) return fail(["emet config: prompts are off", USAGE]);
      const config = loadExisting(context.root);
      if (typeof config === "number") return config;
      return runMenu(context.adapter, context.root ?? "", config);
    }
    default:
      return fail([`unknown subcommand "${subcommand}"`, USAGE]);
  }
}

/** The terminal streams `run` reads; `process` satisfies it. */
export interface ConfigHost extends ModeStreams {
  readonly stdin: ModeStreams["stdin"] & Readable;
  readonly stderr: ModeStreams["stderr"] & Writable;
  readonly env?: Env;
}

function promptModeFor(env: Readonly<Record<string, string | undefined>>): PromptMode {
  return Reflect.get(env, "ACCESSIBLE") === "1" ? "accessible" : "clack";
}

/** Entry point for `emet config [get|set|explain] [--dry-run] [--json]`. */
export async function run(argv: string[], host: ConfigHost = process): Promise<number> {
  const env = host.env ?? snapshotEnv();
  const mode = resolveMode(argv, env, host);
  const adapter = mode.interactive
    ? createPromptAdapter(promptModeFor(env), { input: host.stdin, output: host.stderr })
    : null;
  try {
    return await runConfig(argv, {
      root: await resolveRepoRoot(),
      adapter,
      json: mode.format === "json",
      dryRun: argv.includes("--dry-run"),
    });
  } finally {
    adapter?.close();
  }
}
