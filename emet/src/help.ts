import type { CommandGroup, CommandSpec, FlagSpec } from "./commands";
import type { Mode } from "./mode";

/** The documentation site root help ends with. */
const DOCS_URL = "https://emet.andryore.dev";

const GROUP_ORDER: readonly CommandGroup[] = ["setup", "work", "maintain"];

const GROUP_TITLES: Readonly<Record<CommandGroup, string>> = {
  setup: "Set up",
  work: "Work",
  maintain: "Maintain",
};

const ROOT_EXAMPLES: readonly string[] = ["emet init", "emet doctor", "emet status"];

const MAX_SUGGESTIONS = 3;

interface GlobalFlagHelp {
  readonly name: string;
  readonly description: string;
}

const GLOBAL_FLAG_HELP: readonly GlobalFlagHelp[] = [
  { name: "--json", description: "print one envelope on stdout" },
  { name: "--no-color", description: "disable ANSI color" },
  { name: "--verbose", description: "print stacks on errors" },
  { name: "--help", description: "print this help" },
];

/** Left column text of one flag: its name and, for a value flag, its placeholder. */
function flagLabel(flag: FlagSpec): string {
  if (!flag.value) return flag.name;
  const placeholder = flag.values === undefined ? "<value>" : `<${flag.values.join("|")}>`;
  return `${flag.name} ${placeholder}`;
}

/** Lays out `rows` as two columns, indented by two spaces. */
function twoColumns(rows: readonly (readonly [string, string])[]): string[] {
  const width = Math.max(0, ...rows.map(([left]) => left.length));
  return rows.map(([left, right]) => `  ${left.padEnd(width)}  ${right}`.trimEnd());
}

function heading(title: string, mode: Mode): string {
  return mode.color ? `\u001B[1m${title}\u001B[22m` : title;
}

function commandRows(specs: readonly CommandSpec[]): string[] {
  return twoColumns(specs.map((spec) => [spec.name, spec.summary] as const));
}

/**
 * The root `emet --help` text. Human commands are grouped by task; plumbing
 * (`hidden`) is listed only when `all` is true.
 */
export function renderRootHelp(specs: readonly CommandSpec[], mode: Mode, all = false): string {
  const lines: string[] = ["usage: emet <command> [flags]", ""];
  for (const group of GROUP_ORDER) {
    const visible = specs.filter((spec) => spec.group === group && spec.hidden !== true);
    if (visible.length === 0) continue;
    lines.push(heading(GROUP_TITLES[group], mode), ...commandRows(visible), "");
  }
  if (all) {
    const plumbing = specs.filter((spec) => spec.hidden === true);
    if (plumbing.length > 0) {
      lines.push(heading("Plumbing", mode), ...commandRows(plumbing), "");
    }
  }
  lines.push(
    heading("Examples", mode),
    ...ROOT_EXAMPLES.map((example) => `  ${example}`),
    "",
    "Run `emet help <command>` for a command's flags and examples.",
  );
  if (!all) lines.push("Run `emet help --all` to list every command, including plumbing.");
  lines.push(`Docs: ${DOCS_URL}`, "");
  return lines.join("\n");
}

function usageLine(spec: CommandSpec): string {
  const positionals = (spec.positionals ?? []).map((positional) =>
    positional.required ? `<${positional.name}>` : `[<${positional.name}>]`,
  );
  const parts = ["usage: emet", spec.name, ...positionals];
  if (spec.flags.length > 0) parts.push("[flags]");
  return parts.join(" ");
}

/** The `emet <command> --help` text: usage, arguments, every flag with its values, examples. */
export function renderCommandHelp(spec: CommandSpec): string {
  const lines: string[] = [usageLine(spec), "", spec.summary, ""];
  const positionals = spec.positionals ?? [];
  if (positionals.length > 0) {
    lines.push(
      "arguments:",
      ...twoColumns(
        positionals.map(
          (positional) =>
            [
              positional.required ? `<${positional.name}>` : `[<${positional.name}>]`,
              positional.description,
            ] as const,
        ),
      ),
      "",
    );
  }
  const declared = new Set(spec.flags.map((flag) => flag.name));
  const globals = GLOBAL_FLAG_HELP.filter((flag) => !declared.has(flag.name));
  lines.push(
    "flags:",
    ...twoColumns([
      ...spec.flags.map((flag) => [flagLabel(flag), flag.description ?? ""] as const),
      ...globals.map((flag) => [flag.name, flag.description] as const),
    ]),
    "",
  );
  const examples = spec.examples ?? [];
  if (examples.length > 0) {
    lines.push("examples:", ...examples.map((example) => `  ${example}`), "");
  }
  return lines.join("\n");
}

/** The machine-readable help of one command, as `--help --json` returns it. */
export function commandHelpData(spec: CommandSpec): Record<string, unknown> {
  return {
    usage: renderCommandHelp(spec),
    name: spec.name,
    summary: spec.summary,
    group: spec.group ?? null,
    hidden: spec.hidden === true,
    positionals: spec.positionals ?? [],
    flags: spec.flags.map((flag) => ({
      name: flag.name,
      value: flag.value,
      description: flag.description ?? "",
      values: flag.values ?? null,
    })),
    examples: spec.examples ?? [],
  };
}

/** The machine-readable root help: the text plus every command's group and summary. */
export function rootHelpData(
  specs: readonly CommandSpec[],
  mode: Mode,
  all = false,
): Record<string, unknown> {
  return {
    usage: renderRootHelp(specs, mode, all),
    commands: specs
      .filter((spec) => all || spec.hidden !== true)
      .map((spec) => ({
        name: spec.name,
        summary: spec.summary,
        group: spec.group ?? null,
        hidden: spec.hidden === true,
      })),
  };
}

/** The Levenshtein edit distance between two strings. */
function editDistance(left: string, right: string): number {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let row = 1; row <= left.length; row += 1) {
    const current = [row];
    for (let column = 1; column <= right.length; column += 1) {
      const substitution =
        (previous[column - 1] ?? 0) + (left[row - 1] === right[column - 1] ? 0 : 1);
      current.push(
        Math.min((previous[column] ?? 0) + 1, (current[column - 1] ?? 0) + 1, substitution),
      );
    }
    previous = current;
  }
  return previous[right.length] ?? 0;
}

/**
 * Up to three command names closest to `input` by edit distance, nearest
 * first. A name only qualifies within a distance that scales with the input,
 * or when it starts with the input.
 */
export function suggestCommand(input: string, specs: readonly CommandSpec[]): readonly string[] {
  const limit = Math.max(2, Math.floor(input.length / 3));
  return specs
    .map((spec) => ({ name: spec.name, distance: editDistance(input, spec.name) }))
    .filter(
      (candidate) =>
        candidate.distance <= limit || (input.length > 1 && candidate.name.startsWith(input)),
    )
    .toSorted(
      (left, right) => left.distance - right.distance || left.name.localeCompare(right.name),
    )
    .slice(0, MAX_SUGGESTIONS)
    .map((candidate) => candidate.name);
}
