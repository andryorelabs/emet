import { readEnv, type Env } from "./env";

/** What decides whether output may carry ANSI color. */
export interface ColorInput {
  env: Env;
  isTTY: boolean;
  noColorFlag: boolean;
}

/**
 * Whether to emit color. Precedence: `--no-color`, then `NO_COLOR`, then
 * `FORCE_COLOR` (any value but empty or `0`), then `TERM=dumb`, then the TTY.
 */
export function isColorEnabled(input: ColorInput): boolean {
  if (input.noColorFlag) return false;
  if (readEnv("NO_COLOR", input.env)) return false;
  const forced = readEnv("FORCE_COLOR", input.env);
  if (forced !== undefined && forced !== "0") return true;
  if (readEnv("TERM", input.env) === "dumb") return false;
  return input.isTTY;
}

/** The one set of status symbols every command uses. */
export const symbols = {
  ok: "✓",
  fail: "✗",
  warn: "!",
  update: "↑",
  info: "◇",
  active: "◆",
} as const;

const ANSI_CODES = { red: 31, green: 32, yellow: 33, cyan: 36, dim: 90 } as const;

/** Wraps `text` in the ANSI color when `enabled`, and returns it untouched otherwise. */
export function paint(text: string, color: keyof typeof ANSI_CODES, enabled: boolean): string {
  if (!enabled || text === "") return text;
  return `\u001b[${ANSI_CODES[color]}m${text}\u001b[0m`;
}
