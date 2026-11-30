import { isColorEnabled, paint, symbols } from "./color";
import { snapshotEnv } from "./env";
import { exitCodes } from "./exit-codes";
import { resolveMode, type Mode } from "./mode";

/** Stable, machine-readable identifier for a class of `emet` error. */
export type ErrorCode =
  | "land-usage"
  | "land-refused"
  | "tracker-usage"
  | "tracker-refused"
  | "cleanup-usage"
  | "dispatch-failed"
  | "config-invalid"
  | "migration-conflict"
  | "usage"
  | "refused"
  | "invalid-flag-value"
  | "internal";

/** One command the person can run next: the display `command` and its split `argv`. */
export interface NextStep {
  readonly command: string;
  readonly argv: readonly string[];
}

/** Optional extras of an `EmetError`: a stable `reason` and the commands to try next. */
export interface EmetErrorDetails {
  readonly reason?: string;
  readonly next?: readonly NextStep[];
}

/** Base class of every module-local `emet` error: a stable code, a fix hint and an exit code. */
export class EmetError extends Error {
  readonly code: ErrorCode;
  readonly fix: string;
  readonly exitCode: number;
  readonly reason: string;
  readonly next: readonly NextStep[];

  constructor(
    code: ErrorCode,
    message: string,
    fix: string,
    exitCode: number = exitCodes.internal,
    details: EmetErrorDetails = {},
  ) {
    super(message);
    this.name = new.target.name;
    this.code = code;
    this.fix = fix;
    this.exitCode = exitCode;
    this.reason = details.reason ?? code;
    this.next = details.next ?? [];
  }
}

/**
 * Maps a thrown value to a process exit code.
 * @returns The `EmetError` exit code, or the internal-error code for anything else.
 */
export function exitCodeFor(thrown: unknown): number {
  return thrown instanceof EmetError ? thrown.exitCode : exitCodes.internal;
}

const MAX_ERROR_LINES = 8;

/** Options of `renderError`. */
export interface RenderErrorOptions {
  /** Append the stack after the message block. */
  readonly verbose?: boolean;
  /** Color the symbol; defaults to `mode.color`. */
  readonly color?: boolean;
}

function tryLine(error: EmetError): string {
  const [first] = error.next;
  if (error.fix !== "" || first === undefined) return `Try: ${error.fix}`;
  return `Try: ${[first.command, ...first.argv].join(" ")}`;
}

/**
 * Renders an error in the one shape: `✗ <what failed>`, the cause, then `Try:`,
 * in at most eight lines, with no stack unless `verbose`.
 */
export function renderError(
  error: EmetError,
  mode: Mode,
  options: RenderErrorOptions = {},
): string {
  const color = options.color ?? mode.color;
  const [what = "", ...cause] = error.message.split("\n");
  const body = [
    `${paint(symbols.fail, "red", color)} ${what}`,
    ...cause.filter((line) => line.trim() !== ""),
  ].slice(0, MAX_ERROR_LINES - 1);
  const lines = [...body, tryLine(error)];
  if (options.verbose === true && error.stack !== undefined) lines.push(error.stack);
  return lines.join("\n");
}

/** Wraps any thrown value as an `EmetError`; an `EmetError` passes through. */
export function toEmetError(thrown: unknown, fallbackExitCode: number): EmetError {
  if (thrown instanceof EmetError) return thrown;
  const message = thrown instanceof Error ? thrown.message : String(thrown);
  const wrapped = new EmetError(
    "internal",
    message,
    "Re-run with --verbose and report the stack.",
    fallbackExitCode,
  );
  if (thrown instanceof Error && thrown.stack !== undefined) wrapped.stack = thrown.stack;
  return wrapped;
}

let lastReportedError: EmetError | undefined;

/** The error `reportCaught` last printed, cleared on read, so the envelope can carry it. */
export function takeReportedError(): EmetError | undefined {
  const reported = lastReportedError;
  lastReportedError = undefined;
  return reported;
}

/**
 * Prints a caught value to stderr in the one error shape and returns the exit code
 * to set: the `EmetError`'s own, or `fallbackExitCode` for anything else.
 */
export function reportCaught(thrown: unknown, fallbackExitCode: number): number {
  const argv = process.argv.slice(2);
  const mode = resolveMode(argv, snapshotEnv(), process);
  const error = toEmetError(thrown, fallbackExitCode);
  lastReportedError = error;
  const color = isColorEnabled({
    env: snapshotEnv(),
    isTTY: process.stderr.isTTY,
    noColorFlag: argv.includes("--no-color"),
  });
  const verbose = argv.includes("--verbose");
  console.error(renderError(error, mode, { verbose, color }));
  return error.exitCode;
}
