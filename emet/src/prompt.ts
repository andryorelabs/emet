/**
 * The prompt adapter: `text`, `select`, `confirm`, `note` and `group` over
 * three modes. `clack` draws `@clack/prompts` on an interactive terminal,
 * `accessible` asks numbered line prompts through `createPrompter` with no
 * redraw, and `none` refuses every prompt with a usage error naming its flag.
 * A closed input, Ctrl+C or Escape resolves as {@link CANCELLED}; the caller
 * then writes nothing and exits with {@link CANCEL_EXIT_CODE}.
 */
import type { Readable, Writable } from "node:stream";
import * as clack from "@clack/prompts";

import { EmetError, type ErrorCode } from "./errors";
import { exitCodes } from "./exit-codes";
import { createPrompter } from "./setup";

/** The value every prompt resolves to when the user cancels or the input closes. */
export const CANCELLED: unique symbol = Symbol("emet.prompt.cancelled");

/** The type of {@link CANCELLED}. */
export type Cancelled = typeof CANCELLED;

/** The exit code of a command whose prompt was cancelled. */
export const CANCEL_EXIT_CODE: number = exitCodes.interrupted;

/**
 * The error code of a prompt refused in `none` mode. A placeholder until the
 * `usage` code exists in `errors.ts`; swap this one constant then.
 */
const PROMPT_USAGE_CODE: ErrorCode = "config-invalid";

/** How prompts are shown: a clack TUI, accessible line prompts, or never. */
export type PromptMode = "clack" | "accessible" | "none";

/** The streams the prompts read from and write to. */
export interface PromptStreams {
  input: Readable;
  output: Writable;
}

/** What every prompt names: its question, the flag that answers it without a prompt, and an optional explanation. */
interface PromptBase {
  message: string;
  flag: string;
  explanation?: string;
}

/** A free-text question. `validate` returns an error message to ask again, or undefined to accept. */
interface TextOptions extends PromptBase {
  defaultValue?: string;
  placeholder?: string;
  validate?: (value: string) => string | undefined;
}

/** One choice of a {@link SelectOptions} list. */
interface SelectChoice<Value extends string> {
  value: Value;
  label?: string;
  hint?: string;
}

/** A single choice out of a list. */
interface SelectOptions<Value extends string> extends PromptBase {
  options: readonly SelectChoice<Value>[];
  initialValue?: Value;
}

/** A yes/no question. */
interface ConfirmOptions extends PromptBase {
  initialValue?: boolean;
}

/** One step of a {@link PromptAdapter.group}: it sees the answers so far. */
type GroupSteps<Results extends Record<string, unknown>> = {
  [Key in keyof Results]: (answers: Partial<Results>) => Promise<Results[Key] | Cancelled>;
};

/** The prompts every command uses, whatever the mode. */
export interface PromptAdapter {
  readonly mode: PromptMode;
  text: (options: TextOptions) => Promise<string | Cancelled>;
  select: <Value extends string>(options: SelectOptions<Value>) => Promise<Value | Cancelled>;
  confirm: (options: ConfirmOptions) => Promise<boolean | Cancelled>;
  note: (title: string, body: string) => Promise<void>;
  group: <Results extends Record<string, unknown>>(
    steps: GroupSteps<Results>,
  ) => Promise<Results | Cancelled>;
  close: () => void;
}

/** Whether `value` is the cancel result of a prompt. */
export function isCancelled(value: unknown): value is Cancelled {
  return value === CANCELLED;
}

/** Runs `steps` in order, stopping at the first cancel. */
async function runGroup<Results extends Record<string, unknown>>(
  steps: GroupSteps<Results>,
): Promise<Results | Cancelled> {
  const answers: Partial<Results> = {};
  for (const key of Object.keys(steps) as (keyof Results)[]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: each step sees the answers before it
    const answer = await steps[key](answers);
    if (isCancelled(answer)) return CANCELLED;
    answers[key] = answer;
  }
  return hasEveryAnswer(answers, steps) ? answers : CANCELLED;
}

/** Whether `answers` holds an answer for every key of `steps`. */
function hasEveryAnswer<Results extends Record<string, unknown>>(
  answers: Partial<Results>,
  steps: GroupSteps<Results>,
): answers is Results {
  return Object.keys(steps).every((key) => key in answers);
}

/** The question text with its explanation on the line below, when there is one. */
function withExplanation(options: PromptBase): string {
  return options.explanation === undefined
    ? options.message
    : `${options.message}\n${options.explanation}`;
}

/** Rejects with the usage error of a prompt refused in `none` mode, naming its flag. */
function refuse(options: PromptBase): Promise<never> {
  return Promise.reject(
    new EmetError(
      PROMPT_USAGE_CODE,
      `${options.message}: no answer and prompts are off; pass ${options.flag}`,
      `pass ${options.flag}`,
      exitCodes.usage,
    ),
  );
}

/** The adapter for `none` mode: every prompt throws a usage error naming its flag. */
function createNoneAdapter(streams: PromptStreams): PromptAdapter {
  return {
    mode: "none",
    text: refuse,
    select: refuse,
    confirm: refuse,
    note: (title, body) => {
      streams.output.write(`${title}\n${body}\n`);
      return Promise.resolve();
    },
    group: runGroup,
    close: () => undefined,
  };
}

/** Watches `input` for its end, aborting `controller` when it closes. */
function watchInputEnd(input: Readable): {
  signal: AbortSignal;
  isClosed: () => boolean;
  stop: () => void;
} {
  const controller = new AbortController();
  const onEnd = (): void => {
    controller.abort();
  };
  if (input.readableEnded || input.destroyed) controller.abort();
  input.once("end", onEnd);
  input.once("close", onEnd);
  return {
    signal: controller.signal,
    isClosed: () => controller.signal.aborted,
    stop: () => {
      input.off("end", onEnd);
      input.off("close", onEnd);
    },
  };
}

/** Maps clack's cancel symbol to {@link CANCELLED}. */
function fromClack<Value extends string | boolean>(value: Value | symbol): Value | Cancelled {
  return typeof value === "symbol" ? CANCELLED : value;
}

/** The adapter for `clack` mode, drawing `@clack/prompts` on `streams`. */
function createClackAdapter(streams: PromptStreams): PromptAdapter {
  const ended = watchInputEnd(streams.input);
  const common = (): { input: Readable; output: Writable; signal: AbortSignal } => ({
    input: streams.input,
    output: streams.output,
    signal: ended.signal,
  });
  return {
    mode: "clack",
    text: async (options) => {
      const validate = options.validate;
      return fromClack<string>(
        await clack.text({
          ...common(),
          message: withExplanation(options),
          ...(options.defaultValue === undefined ? {} : { defaultValue: options.defaultValue }),
          ...(options.placeholder === undefined ? {} : { placeholder: options.placeholder }),
          ...(validate === undefined
            ? {}
            : {
                validate: (value: string | undefined) =>
                  validate(
                    value === undefined || value === "" ? (options.defaultValue ?? "") : value,
                  ),
              }),
        }),
      );
    },
    select: async <Value extends string>(options: SelectOptions<Value>) => {
      const picked = fromClack<string>(
        await clack.select<string>({
          ...common(),
          message: withExplanation(options),
          options: options.options.map((choice) => ({ ...choice })),
          ...(options.initialValue === undefined ? {} : { initialValue: options.initialValue }),
        }),
      );
      return options.options.find((choice) => choice.value === picked)?.value ?? CANCELLED;
    },
    confirm: async (options) =>
      fromClack<boolean>(
        await clack.confirm({
          ...common(),
          message: withExplanation(options),
          ...(options.initialValue === undefined ? {} : { initialValue: options.initialValue }),
        }),
      ),
    note: (title, body) => {
      clack.note(body, title, { output: streams.output });
      return Promise.resolve();
    },
    group: runGroup,
    close: ended.stop,
  };
}

/** The adapter for `accessible` mode: numbered line prompts through `createPrompter`, no redraw. */
function createAccessibleAdapter(streams: PromptStreams): PromptAdapter {
  const ended = watchInputEnd(streams.input);
  let prompter: ReturnType<typeof createPrompter> | undefined;
  const ask = async (question: string): Promise<string | Cancelled> => {
    if (ended.isClosed()) return CANCELLED;
    prompter ??= createPrompter(streams.input, streams.output);
    const answer = await prompter.ask(question);
    return ended.isClosed() && answer === "" ? CANCELLED : answer.trim();
  };
  const say = (line: string): void => {
    streams.output.write(`${line}\n`);
  };

  const text = async (options: TextOptions): Promise<string | Cancelled> => {
    if (options.explanation !== undefined) say(options.explanation);
    const suffix = options.defaultValue === undefined ? "" : ` [${options.defaultValue}]`;
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: ask again until the answer is valid
      const answer = await ask(`${options.message}${suffix}: `);
      if (isCancelled(answer)) return CANCELLED;
      const value = answer === "" ? (options.defaultValue ?? "") : answer;
      const problem = options.validate?.(value);
      if (problem === undefined) return value;
      say(problem);
    }
  };

  const select = async <Value extends string>(
    options: SelectOptions<Value>,
  ): Promise<Value | Cancelled> => {
    if (options.explanation !== undefined) say(options.explanation);
    say(options.message);
    options.options.forEach((choice, index) => {
      const hint = choice.hint === undefined ? "" : ` (${choice.hint})`;
      say(`  ${index + 1}. ${choice.label ?? choice.value}${hint}`);
    });
    const initialIndex = options.options.findIndex(
      (choice) => choice.value === options.initialValue,
    );
    const suffix = initialIndex === -1 ? "" : ` [${initialIndex + 1}]`;
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: ask again until the answer is valid
      const answer = await ask(`Choose 1-${options.options.length}${suffix}: `);
      if (isCancelled(answer)) return CANCELLED;
      const index = answer === "" ? initialIndex : Number(answer) - 1;
      const choice = Number.isInteger(index) ? options.options[index] : undefined;
      if (choice !== undefined) return choice.value;
      say(`Enter a number from 1 to ${options.options.length}.`);
    }
  };

  const confirm = async (options: ConfirmOptions): Promise<boolean | Cancelled> => {
    if (options.explanation !== undefined) say(options.explanation);
    const suffix =
      options.initialValue === true
        ? " [Y/n]"
        : options.initialValue === false
          ? " [y/N]"
          : " [y/n]";
    for (;;) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- sequential on purpose: ask again until the answer is valid
      const answer = await ask(`${options.message}${suffix}: `);
      if (isCancelled(answer)) return CANCELLED;
      const normalized = answer.toLowerCase();
      if (normalized === "" && options.initialValue !== undefined) return options.initialValue;
      if (normalized === "y" || normalized === "yes") return true;
      if (normalized === "n" || normalized === "no") return false;
      say("Answer y or n.");
    }
  };

  return {
    mode: "accessible",
    text,
    select,
    confirm,
    note: (title, body) => {
      say(`${title}\n${body}`);
      return Promise.resolve();
    },
    group: runGroup,
    close: () => {
      ended.stop();
      prompter?.close();
    },
  };
}

/** Creates the prompt adapter for `mode` over `streams`. */
export function createPromptAdapter(mode: PromptMode, streams: PromptStreams): PromptAdapter {
  if (mode === "clack") return createClackAdapter(streams);
  if (mode === "accessible") return createAccessibleAdapter(streams);
  return createNoneAdapter(streams);
}
