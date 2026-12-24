/**
 * `emet self-check` runs every entry of `commands.selfCheck` once, waits for each,
 * keeps their whole output in one log and prints only what failed. Inside a
 * worker worktree it skips the commands that run E2E, which the guard cannot see
 * behind this command.
 *
 *   emet self-check [--json]
 *
 * Exit `0` when every command passed, `1` when any failed, `2` when nothing ran.
 */
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { stripVTControlCharacters } from "node:util";

import { resolveRepoRoot } from "./config";
import { snapshotEnv } from "./env";
import { EmetError, reportCaught } from "./errors";
import { exitCodes } from "./exit-codes";
import { checkWorkerE2e } from "./guard-destructive";
import { CONFIG_FILE, resolveConfigPath, resolveRunDir } from "./names";
import { errorMessage, isObject } from "./narrow";

const LOG_FILE = "self-check.log";
const TAIL_LINES = 40;
const TAIL_BYTES = 32_768;
const MAX_LINE_CHARS = 500;

interface Failure {
  readonly command: string;
  readonly exitCode: number;
  readonly output: string;
}

interface Setup {
  readonly root: string;
  readonly shell: string;
  readonly commands: readonly string[];
  readonly skipped: readonly string[];
}

function usageError(message: string, fix: string): EmetError {
  return new EmetError("usage", message, fix, exitCodes.usage);
}

/** `commands` is prose config that `loadForgeConfig` does not type, so it is read raw. */
function readCommands(root: string): readonly string[] {
  const resolved = resolveConfigPath(root);
  let raw: unknown;
  try {
    raw = resolved === undefined ? undefined : JSON.parse(readFileSync(resolved.path, "utf8"));
  } catch (error: unknown) {
    throw usageError(
      `${CONFIG_FILE} is not valid JSON: ${errorMessage(error)}`,
      "Fix the file, then run again.",
    );
  }
  const listed = isObject(raw) && isObject(raw.commands) ? raw.commands.selfCheck : undefined;
  const commands = Array.isArray(listed)
    ? listed.filter((entry): entry is string => typeof entry === "string" && entry.trim() !== "")
    : [];
  if (!Array.isArray(listed) || commands.length === 0 || commands.length !== listed.length) {
    throw usageError(
      "commands.selfCheck must be a non-empty list of commands",
      `Set commands.selfCheck in ${CONFIG_FILE}.`,
    );
  }
  return commands;
}

async function prepare(): Promise<Setup> {
  const root = await resolveRepoRoot();
  if (root === null)
    throw usageError("not a git repository", "Run it inside the repository to check.");
  const commands = readCommands(root);
  const shell = Bun.which("sh", { PATH: snapshotEnv().PATH ?? "" });
  if (shell === null) throw usageError("no `sh` on PATH", "Add a POSIX shell to PATH.");
  const skipped = commands.filter(
    (command) => checkWorkerE2e(command, process.cwd()).decision === "deny",
  );
  return { root, shell, skipped, commands: commands.filter((entry) => !skipped.includes(entry)) };
}

/** The last lines of what one command appended to the log, starting at byte `start`. */
function readTail(logPath: string, start: number): string {
  const end = statSync(logPath).size;
  const from = Math.max(start, end - TAIL_BYTES);
  const buffer = Buffer.alloc(end - from);
  const descriptor = openSync(logPath, "r");
  try {
    readSync(descriptor, buffer, 0, buffer.length, from);
  } finally {
    closeSync(descriptor);
  }
  return stripVTControlCharacters(buffer.toString("utf8"))
    .trimEnd()
    .split("\n")
    .slice(-TAIL_LINES)
    .map((line) => line.slice(0, MAX_LINE_CHARS))
    .join("\n");
}

/** Runs the commands one after another, so a failure never hides the ones after it. */
async function runCommands(setup: Setup, logPath: string): Promise<Failure[]> {
  const failures: Failure[] = [];
  const log = openSync(logPath, "w");
  try {
    for (const command of setup.commands) {
      const start = statSync(logPath).size;
      const child = Bun.spawn([setup.shell, "-c", command], {
        cwd: setup.root,
        env: snapshotEnv(),
        stdio: ["ignore", log, log],
      });
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: the commands share the log and the working tree
      const exitCode = await child.exited;
      if (exitCode !== 0) failures.push({ command, exitCode, output: readTail(logPath, start) });
    }
  } finally {
    closeSync(log);
  }
  return failures;
}

function printReport(
  logPath: string,
  failures: readonly Failure[],
  skipped: readonly string[],
  json: boolean,
): void {
  const passed = failures.length === 0;
  if (json) {
    console.log(
      JSON.stringify({
        passed,
        log: logPath,
        failures,
        ...(skipped.length === 0 ? {} : { skipped }),
      }),
    );
    return;
  }
  for (const command of skipped) {
    console.log(`skipped, E2E runs at wave integration: ${command}`);
  }
  for (const failure of failures) {
    console.log(`exit ${failure.exitCode}: ${failure.command}\n${failure.output}\n`);
  }
  console.log(`self-check ${passed ? "passed" : "failed"}; log: ${logPath}`);
}

export async function run(argv: string[]): Promise<number> {
  try {
    const setup = await prepare();
    const runDirectory = resolveRunDir(setup.root).path;
    mkdirSync(runDirectory, { recursive: true });
    const logPath = path.join(runDirectory, LOG_FILE);
    const failures = await runCommands(setup, logPath);
    printReport(logPath, failures, setup.skipped, argv.includes("--json"));
    return failures.length === 0 ? exitCodes.success : exitCodes.findings;
  } catch (error: unknown) {
    return reportCaught(error, exitCodes.internal);
  }
}
