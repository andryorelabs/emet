#!/usr/bin/env bun
/**
 * `emet` — the global CLI dispatcher for `/emet`'s repo-side machinery.
 *
 * Historically these were nine separate `scripts/forge-*.ts` files living
 * inside `andryore-dev`, invoked via `bun run forge:<name>` aliases in that
 * repo's own `package.json`. Extracted here so `/emet` can run in *any* git
 * repo, not just one with those scripts and aliases already installed — see
 * the README for the full rationale.
 *
 * Each subcommand module still reads its own arguments off `process.argv`
 * internally (unchanged from the original scripts) and now additionally
 * exports an async `run(argv: string[])` that stages `argv` onto
 * `process.argv` before delegating — see any module's own `run()` doc
 * comment (e.g. `../src/claims.ts`) for why that's safe here: this process
 * runs exactly one subcommand per invocation, so mutating the global once,
 * before any subcommand logic reads it, cannot race a sibling call.
 *
 * Exit codes are meaningful across every subcommand (a change from the
 * original per-repo scripts, which returned `1` for both "found problems"
 * and "crashed"): `0` clean, `1` findings to act on, `2` config/usage error
 * (the tool never actually ran), `3` internal error.
 */

import os from "node:os";
import path from "node:path";
import { format } from "node:util";

import { EMET_VERSION } from "../src/assets";
import { isColorEnabled } from "../src/color";
import {
  COMMANDS,
  COMMANDS_WITH_BANNER,
  COMMANDS_WITH_OWN_HELP,
  findCommand,
  outcomeCode,
  type CommandSpec,
} from "../src/commands";
import { failureEnvelope, stringifySorted, successEnvelope, type Envelope } from "../src/envelope";
import {
  EmetError,
  exitCodeFor,
  renderError,
  takeReportedError,
  toEmetError,
  type NextStep,
} from "../src/errors";
import { currentExitCode } from "../src/exit-code";
import { exitCodes } from "../src/exit-codes";
import { parseGlobalFlags, unknownFlags, type GlobalFlags } from "../src/flags";
import {
  commandHelpData,
  renderCommandHelp,
  renderRootHelp,
  rootHelpData,
  suggestCommand,
} from "../src/help";
import { resolveMode, type Mode } from "../src/mode";
import { stateDir } from "../src/names";
import { detectEmetPlugin } from "../src/plugin-detect";
import { readInstallState } from "../src/self-install";
import { readStagedUpdate, updateNotice, type SlotBlocker } from "../src/update-notice";

/** What a command run left behind: its exit code and, under `--json`, the stdout it printed. */
interface CommandOutcome {
  readonly exitCode: number;
  readonly stdout: string;
}

/**
 * Writes the brand banner to stderr, only on an interactive terminal and never
 * with `--json`.
 */
async function printBanner(mode: Mode): Promise<void> {
  const { bannerFor } = await import("../src/banner");
  const banner = bannerFor(mode, process.stderr, process.env);
  if (banner !== null) process.stderr.write(banner);
}

function emitEnvelope(envelope: Envelope): void {
  process.stdout.write(`${stringifySorted(envelope)}\n`);
}

function parseCaptured(text: string): unknown {
  const trimmed = text.trim();
  if (trimmed.length === 0) return null;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return trimmed;
  }
}

/**
 * Runs `body` with stdout captured and returns what it printed. Stdout is
 * restored before this returns or throws, so the caller can print the envelope.
 */
async function withCapturedStdout(body: () => Promise<void>): Promise<string> {
  const chunks: string[] = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  const originalLog = console.log;
  process.stdout.write = (chunk: string | Uint8Array): boolean => {
    chunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
    return true;
  };
  console.log = (...parts: unknown[]): void => {
    chunks.push(`${format(...parts)}\n`);
  };
  try {
    await body();
  } finally {
    process.stdout.write = originalWrite;
    console.log = originalLog;
  }
  return chunks.join("");
}

async function runCommand(
  spec: CommandSpec,
  commandArgs: string[],
  json: boolean,
): Promise<CommandOutcome> {
  let returned: number | undefined;
  const execute = async (): Promise<void> => {
    const result = await spec.run(commandArgs);
    returned = typeof result === "number" ? result : undefined;
  };
  let stdout = "";
  if (json) stdout = await withCapturedStdout(execute);
  else await execute();
  return { exitCode: typeof returned === "number" ? returned : currentExitCode(), stdout };
}

function reportOutcome(
  spec: CommandSpec,
  outcome: CommandOutcome,
  reported: EmetError | undefined,
): void {
  process.exitCode = outcome.exitCode;
  const data = parseCaptured(outcome.stdout);
  if (outcome.exitCode === exitCodes.success) {
    emitEnvelope(successEnvelope(data));
    return;
  }
  if (reported !== undefined) {
    emitEnvelope(failureEnvelope(reported, data));
    return;
  }
  emitEnvelope({
    ok: false,
    data,
    error: {
      code: outcomeCode(spec.name, outcome.exitCode),
      message: `emet ${spec.name} exited with code ${outcome.exitCode}`,
      fix: "Re-run without --json to read the full output.",
      reason: `exit-${outcome.exitCode}`,
      next: [{ command: "emet", argv: [spec.name] }],
    },
  });
}

function reportUsageError(
  mode: Mode,
  message: string,
  fix: string,
  reason: string,
  code: "usage" | "invalid-flag-value" = "usage",
  next: readonly NextStep[] = [{ command: "emet", argv: ["help"] }],
): void {
  const error = new EmetError(code, message, fix, exitCodes.usage, { reason, next });
  process.exitCode = exitCodes.usage;
  if (mode.format === "json") emitEnvelope(failureEnvelope(error));
  else console.error(renderError(error, mode, { color: stderrColor() }));
}

function stderrColor(): boolean {
  return isColorEnabled({
    env: process.env,
    isTTY: process.stderr.isTTY,
    noColorFlag: process.argv.includes("--no-color"),
  });
}

/** The first value flag of `spec` that `args` names without a value, or undefined. */
function valuelessFlag(spec: CommandSpec, args: readonly string[]): string | undefined {
  const valueFlags = new Set(spec.flags.filter((flag) => flag.value).map((flag) => flag.name));
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index] ?? "";
    if (token === "--") return undefined;
    if (!valueFlags.has(token)) continue;
    const following = args[index + 1];
    if (following === undefined || following.startsWith("--")) return token;
    index += 1;
  }
  return undefined;
}

async function listSlotBlockers(): Promise<readonly SlotBlocker[]> {
  const { listOccupiedSlots } = await import("../src/slots");
  const entries = await listOccupiedSlots(path.join(stateDir(), "slots"));
  return entries
    .filter((entry) => entry.verdict !== "dead")
    .map((entry) => ({
      slot: entry.index,
      ticket: entry.holder.ticket,
      repo: path.basename(entry.holder.repoRoot),
    }));
}

async function printUpdateNotice(mode: Mode): Promise<void> {
  const plugin = detectEmetPlugin(os.homedir());
  const standalone = readInstallState(os.homedir())?.mode === "standalone";
  const notice = await updateNotice({
    current: EMET_VERSION,
    mode,
    env: process.env,
    plugin: plugin.claude || plugin.codex || !standalone,
    staged: mode.interactive ? await readStagedUpdate(os.homedir(), listSlotBlockers) : null,
    now: new Date(),
    cacheFile: path.join(stateDir(), "update-check.json"),
  });
  if (notice !== null) console.error(notice);
}

/** Prints the root help; `all` adds the plumbing commands. */
async function printRootHelp(flags: GlobalFlags, mode: Mode, all: boolean): Promise<void> {
  await printBanner(mode);
  if (flags.json) emitEnvelope(successEnvelope(rootHelpData(COMMANDS, mode, all)));
  else process.stdout.write(renderRootHelp(COMMANDS, mode, all));
}

/** Handles the invocations that name no command; true when it fully handled `head`. */
async function handleTopLevel(
  head: string | undefined,
  rest: readonly string[],
  flags: GlobalFlags,
  mode: Mode,
): Promise<boolean> {
  if (head === undefined) {
    reportUsageError(mode, "no command given", "Run `emet help`.", "no-command");
    return true;
  }
  if (head === "--version" || head === "-v") {
    if (flags.json) emitEnvelope(successEnvelope({ version: EMET_VERSION }));
    else console.log(EMET_VERSION);
    return true;
  }
  if (head === "--help" || head === "-h") {
    await printRootHelp(flags, mode, rest.includes("--all"));
    return true;
  }
  return false;
}

function reportUnknownCommand(name: string, mode: Mode): void {
  const suggestions = suggestCommand(name, COMMANDS);
  const hint =
    suggestions.length > 0
      ? `Did you mean ${suggestions.map((suggestion) => `emet ${suggestion}`).join(", ")}? `
      : "";
  reportUsageError(
    mode,
    `unknown command "${name}"`,
    `${hint}Run \`emet help\`.`,
    "unknown-command",
  );
}

async function runHelp(spec: CommandSpec, commandArgs: string[], json: boolean): Promise<void> {
  if (COMMANDS_WITH_OWN_HELP.has(spec.name) && !json) {
    const outcome = await runCommand(spec, commandArgs, false);
    process.exitCode = outcome.exitCode;
    return;
  }
  if (json) emitEnvelope(successEnvelope(commandHelpData(spec)));
  else process.stdout.write(renderCommandHelp(spec));
}

/** `emet help [--all | <command>]`: the same output as `--help` on the root or the command. */
async function runHelpCommand(
  rest: readonly string[],
  flags: GlobalFlags,
  mode: Mode,
): Promise<void> {
  const name = rest.slice(rest.indexOf("help") + 1).find((token) => !token.startsWith("-"));
  if (name === undefined) {
    await printRootHelp(flags, mode, rest.includes("--all"));
    return;
  }
  const spec = findCommand(name);
  if (spec === undefined) {
    reportUnknownCommand(name, mode);
    return;
  }
  await runHelp(spec, ["--help"], flags.json);
}

/** Global flags the dispatcher forwards to a command only when that command declares them. */
const GLOBAL_PASSTHROUGH_FLAGS: ReadonlySet<string> = new Set(["--json", "--yes", "--no-input"]);

async function main(): Promise<void> {
  const { flags, rest } = parseGlobalFlags(process.argv.slice(2));
  const mode = resolveMode(process.argv.slice(2), process.env, process);
  if (flags.noColor) process.env.NO_COLOR = "1";
  const head = rest.find((token) => token !== "--json");

  if (head === "help") {
    await runHelpCommand(rest, flags, mode);
    return;
  }
  if (await handleTopLevel(head, rest, flags, mode)) return;
  const spec = head === undefined ? undefined : findCommand(head);
  if (head === undefined || spec === undefined) {
    reportUnknownCommand(String(head), mode);
    return;
  }

  const headIndex = rest.indexOf(head);
  const declaredFlags = new Set(spec.flags.map((flag) => flag.name));
  const commandArgs = rest.filter(
    (token, index) =>
      index !== headIndex && (!GLOBAL_PASSTHROUGH_FLAGS.has(token) || declaredFlags.has(token)),
  );

  if (flags.help) {
    await runHelp(spec, commandArgs, flags.json);
    return;
  }

  const startedAt = Date.now();
  try {
    const errorCode = await dispatch(spec, commandArgs, flags, mode);
    await recordCommandEnd(spec.name, commandArgs, errorCode, startedAt);
  } catch (error: unknown) {
    process.exitCode = exitCodeFor(error);
    const { code } = toEmetError(error, exitCodes.internal);
    await recordCommandEnd(spec.name, commandArgs, code, startedAt);
    throw error;
  }
}

/**
 * Journals how a command ended. A successful `guard` is left out: it runs on
 * every tool call and would push every other event out of the journal.
 */
async function recordCommandEnd(
  command: string,
  args: readonly string[],
  errorCode: string | null,
  startedAt: number,
): Promise<void> {
  const exitCode = Number(process.exitCode ?? exitCodes.success);
  if (command === "guard" && exitCode === exitCodes.success) return;
  const durationMs = Date.now() - startedAt;
  const { resolveRepoRoot } = await import("../src/config");
  const { appendCommandEnd } = await import("../src/journal");
  const repo = (await resolveRepoRoot()) ?? process.cwd();
  appendCommandEnd({ command, args, repo, exitCode, errorCode, durationMs });
}

/** Validates the flags and runs the command; returns the error code of a non-zero exit. */
async function dispatch(
  spec: CommandSpec,
  commandArgs: string[],
  flags: GlobalFlags,
  mode: Mode,
): Promise<string | null> {
  const unknown = unknownFlags(spec, commandArgs);
  if (unknown.length > 0) {
    const named = unknown.join(", ");
    const fix = `Run \`emet ${spec.name} --help\` for the accepted flags.`;
    reportUsageError(mode, `unknown flag ${named}`, fix, "unknown-flag", "usage", [
      { command: "emet", argv: [spec.name, "--help"] },
    ]);
    return "usage";
  }

  const valueless = valuelessFlag(spec, commandArgs);
  if (valueless !== undefined) {
    reportUsageError(
      mode,
      `${valueless} needs a value`,
      `Pass a value, for example \`${valueless} <value>\`, or run \`emet ${spec.name} --help\`.`,
      "missing-flag-value",
      "invalid-flag-value",
      [{ command: "emet", argv: [spec.name, "--help"] }],
    );
    return "invalid-flag-value";
  }

  const outcome = await runCommand(spec, commandArgs, flags.json);
  if (COMMANDS_WITH_BANNER.has(spec.name) && outcome.exitCode === exitCodes.success) {
    await printBanner(mode);
  }
  const reported = takeReportedError();
  if (flags.json) reportOutcome(spec, outcome, reported);
  else process.exitCode = outcome.exitCode;
  if (spec.name !== "guard") await printUpdateNotice(mode);
  if (outcome.exitCode === exitCodes.success) return null;
  return reported?.code ?? outcomeCode(spec.name, outcome.exitCode);
}

process.once("SIGINT", () => {
  process.exit(exitCodes.interrupted);
});

try {
  await main();
} catch (error: unknown) {
  const { flags } = parseGlobalFlags(process.argv.slice(2));
  process.exitCode = exitCodeFor(error);
  if (flags.json) {
    emitEnvelope(failureEnvelope(error));
  } else {
    const mode = resolveMode(process.argv.slice(2), process.env, process);
    const wrapped = toEmetError(error, exitCodes.internal);
    console.error(renderError(wrapped, mode, { verbose: flags.verbose, color: stderrColor() }));
  }
}
