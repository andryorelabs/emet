/**
 * The `emet init` questions. Every question has a flag; a flag answered on the
 * command line is never asked. The wizard only collects answers: writing,
 * the summary and the confirmation live in `init.ts`.
 */
import type { AfterSpecMode, TrackerKind } from "./config";
import { findKey } from "./config-catalog";
import { CANCELLED, isCancelled, type Cancelled, type PromptAdapter } from "./prompt";

/** What `emet init` writes, one field per question. */
export interface InitAnswers {
  readonly tracker: TrackerKind;
  readonly linearTeam: string | null;
  readonly linearProject: string | null;
  readonly trunk: string;
  readonly checkCommands: readonly string[];
  readonly afterSpec: AfterSpecMode;
  readonly schemaPaths: readonly string[];
}

/** The tracker kinds `--tracker` accepts, in the order the wizard lists them. */
export const TRACKER_CHOICES: readonly TrackerKind[] = ["linear", "github", "local"];

/** The after-spec modes `--after-spec` accepts. */
export const AFTER_SPEC_CHOICES: readonly AfterSpecMode[] = ["release", "promote", "none"];

/** The separator of the check commands in the wizard's single text answer. */
const CHECK_SEPARATOR = ";";

/** The catalog explanation of `path`, with what changing it changes. */
function explanationOf(path: string): string {
  const spec = findKey(path);
  return spec === undefined ? "" : `${spec.explanation} ${spec.effect}`;
}

/** Splits a comma or semicolon separated answer into trimmed, non-empty items. */
export function splitList(raw: string, separator: string): string[] {
  return raw
    .split(separator)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** `value` quoted for a POSIX shell only when it needs it. */
function shellQuote(value: string): string {
  return /^[\w./:@=,+-]+$/.test(value) ? value : `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

/** The `emet init` command that gives `answers` again with no prompts. */
export function equivalentCommand(
  answers: InitAnswers,
  extraFlags: readonly string[] = [],
): string {
  const parts = ["emet", "init", "--tracker", answers.tracker];
  if (answers.linearTeam !== null) parts.push("--linear-team", shellQuote(answers.linearTeam));
  if (answers.linearProject !== null) {
    parts.push("--linear-project", shellQuote(answers.linearProject));
  }
  parts.push("--trunk", shellQuote(answers.trunk));
  for (const command of answers.checkCommands) parts.push("--check-cmd", shellQuote(command));
  parts.push("--after-spec", answers.afterSpec);
  if (answers.schemaPaths.length > 0) {
    parts.push("--schema-paths", shellQuote(answers.schemaPaths.join(",")));
  }
  parts.push(...extraFlags, "--yes");
  return parts.join(" ");
}

/** The summary shown before anything is written, one line per answer. */
export function summarizeAnswers(answers: InitAnswers): string {
  const lines = [`Tracker: ${answers.tracker}`];
  if (answers.linearTeam !== null) lines.push(`Linear team: ${answers.linearTeam}`);
  if (answers.linearProject !== null) lines.push(`Linear project: ${answers.linearProject}`);
  lines.push(
    `Trunk: ${answers.trunk}`,
    `Check commands: ${answers.checkCommands.length === 0 ? "none" : answers.checkCommands.join("; ")}`,
    `After the last wave: ${answers.afterSpec}`,
    `Shared schema paths: ${answers.schemaPaths.length === 0 ? "none" : answers.schemaPaths.join(", ")}`,
  );
  return lines.join("\n");
}

/** Asks for the Linear team key and project, each unless a flag already answered it. */
async function askLinear(
  detected: InitAnswers,
  preset: Partial<InitAnswers>,
  adapter: PromptAdapter,
): Promise<{ team: string | null; project: string | null } | Cancelled> {
  const team =
    preset.linearTeam ??
    (await adapter.text({
      message: "Linear team key",
      flag: "--linear-team",
      explanation:
        "The key of your Linear team, such as ENG. It prefixes every ticket id and branch name.",
      defaultValue: detected.linearTeam ?? "",
      validate: (value) => (value.trim() === "" ? "Enter a team key." : undefined),
    }));
  if (isCancelled(team)) return CANCELLED;
  const project =
    preset.linearProject ??
    (await adapter.text({
      message: "Linear project",
      flag: "--linear-project",
      explanation:
        "The Linear project every Spec issue is created in, so it is not auto-closed while its tickets are worked.",
      defaultValue: detected.linearProject ?? "",
      validate: (value) => (value.trim() === "" ? "Enter a project name." : undefined),
    }));
  if (isCancelled(project)) return CANCELLED;
  return { team: team.trim(), project: project.trim() };
}

/** Asks whether the repo has shared schema files and, when it does, their paths. */
async function askSchemaPaths(
  detected: InitAnswers,
  adapter: PromptAdapter,
): Promise<string[] | Cancelled> {
  const hasShared = await adapter.confirm({
    message: "Does this repo have shared schema or migration files?",
    flag: "--schema-paths",
    explanation: explanationOf("schema.ownedPaths"),
    initialValue: detected.schemaPaths.length > 0,
  });
  if (isCancelled(hasShared)) return CANCELLED;
  if (!hasShared) return [];
  const raw = await adapter.text({
    message: "Shared schema paths, comma separated",
    flag: "--schema-paths",
    defaultValue: detected.schemaPaths.join(","),
    placeholder: findKey("schema.ownedPaths")?.example ?? "",
    validate: (value) =>
      splitList(value, ",").length === 0 ? "Enter at least one path." : undefined,
  });
  return isCancelled(raw) ? CANCELLED : splitList(raw, ",");
}

/**
 * Asks the `emet init` questions with `detected` as the defaults. A field in
 * `preset` was answered by a flag and is not asked. Resolves to
 * {@link CANCELLED} at the first cancel.
 */
export async function askInitQuestions(
  detected: InitAnswers,
  adapter: PromptAdapter,
  preset: Partial<InitAnswers> = {},
): Promise<InitAnswers | Cancelled> {
  const tracker =
    preset.tracker ??
    (await adapter.select<TrackerKind>({
      message: "Issue tracker",
      flag: "--tracker",
      explanation: explanationOf("tracker.kind"),
      options: TRACKER_CHOICES.map((value) => ({ value })),
      initialValue: detected.tracker,
    }));
  if (isCancelled(tracker)) return CANCELLED;

  const linear = tracker === "linear" ? await askLinear(detected, preset, adapter) : null;
  if (linear !== null && isCancelled(linear)) return CANCELLED;

  const trunk =
    preset.trunk ??
    (await adapter.text({
      message: "Trunk branch",
      flag: "--trunk",
      explanation: explanationOf("repo.trunk"),
      defaultValue: detected.trunk,
      validate: (value) => (value.trim() === "" ? "Enter a branch name." : undefined),
    }));
  if (isCancelled(trunk)) return CANCELLED;

  const checkCommands =
    preset.checkCommands ??
    (await (async () => {
      const raw = await adapter.text({
        message: `Check commands, separated by "${CHECK_SEPARATOR}"`,
        flag: "--check-cmd",
        explanation: explanationOf("commands.selfCheck"),
        defaultValue: detected.checkCommands.join(`${CHECK_SEPARATOR} `),
      });
      return isCancelled(raw) ? CANCELLED : splitList(raw, CHECK_SEPARATOR);
    })());
  if (isCancelled(checkCommands)) return CANCELLED;

  const afterSpec =
    preset.afterSpec ??
    (await adapter.select<AfterSpecMode>({
      message: "After the last wave",
      flag: "--after-spec",
      explanation: explanationOf("handoff.afterSpec"),
      options: AFTER_SPEC_CHOICES.map((value) => ({ value })),
      initialValue: detected.afterSpec,
    }));
  if (isCancelled(afterSpec)) return CANCELLED;

  const schemaPaths = preset.schemaPaths ?? (await askSchemaPaths(detected, adapter));
  if (isCancelled(schemaPaths)) return CANCELLED;

  return {
    tracker,
    linearTeam: linear?.team ?? null,
    linearProject: linear?.project ?? null,
    trunk: trunk.trim(),
    checkCommands,
    afterSpec,
    schemaPaths,
  };
}
