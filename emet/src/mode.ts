import { isColorEnabled } from "./color";
import type { Env } from "./env";

/** How a command may talk to the person (or tool) on the other end. */
export interface Mode {
  /** True only when a human can answer a prompt: no flag, CI or agent overrides it and both stdin and stderr are TTYs. */
  readonly interactive: boolean;
  readonly format: "text" | "json";
  /** Whether stdout may carry ANSI color. */
  readonly color: boolean;
  /** `ask` prompts, `assume-yes` accepts every default, `refuse` declines without prompting. */
  readonly consent: "ask" | "assume-yes" | "refuse";
  /** The environment variable that revealed an agent host, or null. */
  readonly agent: string | null;
}

/** The terminal state `resolveMode` reads; `process` satisfies it. */
export interface ModeStreams {
  readonly stdin: { readonly isTTY?: boolean };
  readonly stdout: { readonly isTTY?: boolean };
  readonly stderr: { readonly isTTY?: boolean };
}

const AGENT_VARIABLES = [
  "CLAUDECODE",
  "CODEX_SANDBOX",
  "CODEX_THREAD_ID",
  "CODEX_CI",
  "AI_AGENT",
] as const;

const CI_VARIABLE = "CI";

function isTruthy(value: string | undefined): boolean {
  return value !== undefined && value !== "" && value !== "0" && value.toLowerCase() !== "false";
}

function detectAgent(env: Env): string | null {
  return AGENT_VARIABLES.find((name) => isTruthy(env[name])) ?? null;
}

function isInteractive(argv: readonly string[], env: Env, streams: ModeStreams): boolean {
  if (argv.includes("--yes") || argv.includes("--no-input") || argv.includes("--json")) {
    return false;
  }
  if (isTruthy(env[CI_VARIABLE]) || detectAgent(env) !== null) return false;
  return streams.stdin.isTTY === true && streams.stderr.isTTY === true;
}

function consentFor(argv: readonly string[], interactive: boolean): Mode["consent"] {
  if (argv.includes("--yes") && !argv.includes("--no-input")) return "assume-yes";
  return interactive ? "ask" : "refuse";
}

/**
 * The one decision about interaction, format, color and consent. Precedence:
 * `--yes`, `--no-input` and `--json`; then `CI`; then a detected agent; then
 * stdin or stderr not being a TTY. `--no-input` outranks `--yes` for consent.
 */
export function resolveMode(argv: readonly string[], env: Env, streams: ModeStreams): Mode {
  const interactive = isInteractive(argv, env, streams);
  return {
    interactive,
    format: argv.includes("--json") ? "json" : "text",
    color: isColorEnabled({
      env,
      isTTY: streams.stdout.isTTY === true,
      noColorFlag: argv.includes("--no-color"),
    }),
    consent: consentFor(argv, interactive),
    agent: detectAgent(env),
  };
}
