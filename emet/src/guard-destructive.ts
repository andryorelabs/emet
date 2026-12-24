import { existsSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { isAgentWorktreeFor } from "./guard-codex";
import { BINARY, LEGACY_RUN_DIR, RUN_DIR } from "./names";

const RUN_DIRECTORIES: readonly string[] = [RUN_DIR, LEGACY_RUN_DIR];

export type DestructiveVerdict =
  | { readonly decision: "allow" }
  | { readonly decision: "deny"; readonly reason: string };

interface ToolHookInput {
  readonly tool_name?: string;
  readonly cwd?: string;
  readonly tool_input?: Record<string, unknown>;
  readonly paths?: readonly string[];
}

const ALLOW: DestructiveVerdict = { decision: "allow" };

const SEGMENT_SEPARATOR = /\|\||&&|[;|&\n]/;
const INERT_COMMANDS = new Set(["echo", "printf", "grep", "egrep", "fgrep", "rg", "jq", "gh"]);
const WRAPPER_COMMANDS = new Set([
  "env",
  "sudo",
  "doas",
  "timeout",
  "xargs",
  "nice",
  "nohup",
  "command",
  "exec",
  "time",
  "builtin",
  "setsid",
  "stdbuf",
  "ionice",
]);
/**
 * Commands that only read a heredoc body as data. A body is skipped only when
 * every command of the opener's pipeline is one of these (or `git commit`, or
 * a bare redirection to a file); any other opener, including a wrapper such as
 * `sudo -u bob`, `docker exec` or `ssh`, has its body scanned.
 */
const HEREDOC_DATA_COMMANDS = new Set([
  "cat",
  "tee",
  "echo",
  "printf",
  "grep",
  "egrep",
  "fgrep",
  "rg",
  "jq",
  "gh",
  "wc",
  "head",
  "tail",
  "sort",
  "uniq",
]);
const HEREDOC_OPERATOR = /<<-?\s*(["']?)[A-Za-z_][A-Za-z0-9_]*\1/g;
const FILE_REDIRECTION = /\d*(?:>>?|<)&?\s*(?:"[^"]*"|'[^']*'|[^\s|;&]+)/g;
const SQL_CLIENTS = /\b(psql|mysql|mariadb|sqlite3|sqlcmd|duckdb|clickhouse-client)\b/;

interface DestructiveRule {
  readonly label: string;
  readonly pattern: RegExp;
  /** A safe command that does the same job, appended to the deny reason. */
  readonly alternative?: string;
}

const RULES: readonly DestructiveRule[] = [
  { label: "git reset --hard", pattern: /\bgit\b[^\n]*\breset\b[^\n]*--hard\b/ },
  {
    label: "git clean -f",
    pattern: /\bgit\b[^\n]*\bclean\b[^\n]*(\s-[a-zA-Z]*f[a-zA-Z]*(?=[\s"'`)]|$)|\s--force\b)/,
  },
  {
    label: "git push --force",
    pattern:
      /\bgit\b[^\n]*\bpush\b[^\n]*(\s--force(?![-\w])|\s-[a-zA-Z]*f[a-zA-Z]*(?=[\s"'`)]|$)|\s\+\S)/,
  },
  {
    label: "git branch -D",
    pattern:
      /\bgit\b[^\n]*\bbranch\b(?:[^\n]*\s-[a-zA-Z]*D[a-zA-Z]*(?=[\s"'`)]|$)|(?=[^\n]*\s(?:-[a-zA-Z]*d[a-zA-Z]*|--delete)(?=[\s"'`)]|$))(?=[^\n]*\s(?:-[a-zA-Z]*f[a-zA-Z]*|--force)(?=[\s"'`)]|$)))/,
    alternative: `\`${BINARY} cleanup\` deletes the branches whose pull request merged`,
  },
  {
    label: "rm -r",
    pattern:
      /(?:^|[\s;&|("'`/\\])rm\s(?:[^\n]*\s)?(?:-[a-zA-Z]*[rR][a-zA-Z]*|--recursive)(?=\s|$|["'`)])/,
  },
];

const SQL_UPPERCASE =
  /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW|COLUMN)|TRUNCATE\s+(?:TABLE\s+)?[A-Za-z_"`])/;
const SQL_ANY_CASE = new RegExp(SQL_UPPERCASE.source, "i");

function leadingCommandWord(segment: string): string {
  const words = segment.trim().split(/\s+/);
  for (const word of words) {
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;
    if (word.startsWith("-")) continue;
    const base = path.basename(word.replace(/^["'(]+/, ""));
    if (WRAPPER_COMMANDS.has(base)) continue;
    if (/^\d+[smhd]?$/.test(base)) continue;
    return base;
  }
  return "";
}

function isInertSegment(segment: string): boolean {
  const trimmed = segment.trim();
  if (/^git\s+commit\b/.test(trimmed)) return true;
  return INERT_COMMANDS.has(leadingCommandWord(segment));
}

/**
 * Splits `line` at command separators that sit outside quotes, so a quoted
 * argument such as `grep "a; b" file` stays one segment. An unterminated quote
 * falls back to a plain split.
 */
function splitSegments(line: string): string[] {
  const segments: string[] = [];
  let quote: string | null = null;
  let start = 0;
  let index = 0;
  while (index < line.length) {
    const char = line.charAt(index);
    if (quote !== null) {
      if (char === "\\" && quote === '"') index++;
      else if (char === quote) quote = null;
    } else if (char === "\\") {
      index++;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (/[;|&]/.test(char)) {
      segments.push(line.slice(start, index));
      while (/[;|&]/.test(line.charAt(index + 1))) index++;
      start = index + 1;
    }
    index++;
  }
  if (quote !== null) return line.split(SEGMENT_SEPARATOR);
  segments.push(line.slice(start));
  return segments;
}

/**
 * The pipeline of `line` (its `|`-joined commands, outside quotes) that holds
 * `needle`: the commands that can read the heredoc on stdin.
 */
function pipelineHolding(line: string, needle: string): string[] {
  const statements: string[] = [];
  let quote: string | null = null;
  let start = 0;
  let index = 0;
  while (index < line.length) {
    const char = line.charAt(index);
    const next = line.charAt(index + 1);
    if (quote !== null) {
      if (char === "\\" && quote === '"') index++;
      else if (char === quote) quote = null;
    } else if (char === "\\") {
      index++;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (
      char === ";" ||
      (char === "&" && next === "&") ||
      (char === "|" && next === "|") ||
      (char === "&" && !/[<>]/.test(line.charAt(index - 1)) && next !== ">")
    ) {
      statements.push(line.slice(start, index));
      if (next === char) index++;
      start = index + 1;
    }
    index++;
  }
  statements.push(line.slice(start));
  const statement = statements.find((candidate) => candidate.includes(needle)) ?? line;
  return statement.split(/(?<!\|)\|(?!\|)/);
}

function readsHeredocAsData(command: string): boolean {
  const stripped = command
    .replaceAll(HEREDOC_OPERATOR, " ")
    .replaceAll(FILE_REDIRECTION, " ")
    .trim()
    .replace(/^[("'$]+/, "")
    .trim();
  if (stripped.length === 0) return true;
  if (/^git\s+commit\b/.test(stripped)) return true;
  const firstWord = stripped.split(/\s+/)[0] ?? "";
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(firstWord)) return false;
  return HEREDOC_DATA_COMMANDS.has(path.basename(firstWord));
}

function heredocBodyIsData(line: string, opener: string): boolean {
  return pipelineHolding(line, opener).every((command) => readsHeredocAsData(command));
}

const PIPED_TO_SHELL = /\|\s*(?:(?:sudo|env|doas)\s+)*(?:\S*\/)?(?:ba|z|da|k)?sh\b/;

function substitutionBodies(segment: string): string[] {
  const bodies: string[] = [];
  for (const match of segment.matchAll(/\$\(([^)]*)/g)) bodies.push(match[1] ?? "");
  for (const match of segment.matchAll(/`([^`]*)`/g)) bodies.push(match[1] ?? "");
  return bodies;
}

function matchRules(segment: string): string | null {
  for (const rule of RULES) {
    if (rule.pattern.test(segment)) return rule.label;
  }
  return SQL_UPPERCASE.test(segment) ? "DROP/TRUNCATE" : null;
}

/**
 * Runs `match` over every segment of `command` that can execute, skipping inert
 * commands and data heredoc bodies, and returns the first non-null result.
 */
function scanCommand(command: string, match: (segment: string) => string | null): string | null {
  const pipedToShell = PIPED_TO_SHELL.test(command);
  let heredocTerminator: string | null = null;
  let skipHeredocBody = false;
  for (const line of command.split("\n")) {
    if (heredocTerminator !== null) {
      if (line.trim() === heredocTerminator) heredocTerminator = null;
      else if (skipHeredocBody) continue;
    }
    const inBody = heredocTerminator !== null;
    for (const segment of inBody ? [line] : splitSegments(line)) {
      if (segment.trim().length === 0) continue;
      if (!inBody && isInertSegment(segment) && !pipedToShell) {
        for (const body of substitutionBodies(segment)) {
          const found = scanCommand(body, match);
          if (found) return found;
        }
        continue;
      }
      const label = match(segment);
      if (label) return label;
    }
    if (!inBody) {
      const opener = /<<-?\s*(["']?)([A-Za-z_][A-Za-z0-9_]*)\1/.exec(line);
      if (opener) {
        heredocTerminator = opener[2] ?? null;
        skipHeredocBody = !pipedToShell && heredocBodyIsData(line, opener[0]);
      }
    }
  }
  return null;
}

/** Returns the matched rule's label when `command` contains a destructive operation, even wrapped. */
export function findDestructiveOperation(command: string): string | null {
  const found = scanCommand(command, matchRules);
  if (found) return found;
  if (SQL_CLIENTS.test(command) && SQL_ANY_CASE.test(command)) return "DROP/TRUNCATE";
  return null;
}

const SHELL_WORD = /\d*[<>]+|(?:"(?:\\.|[^"\\])*"|'[^']*'|\\.|[^\s"'\\()`<>])+/g;
const REDIRECTION_OPERATOR = /^\d*[<>]+$/;
/** Literal `git commit` messages, which may span lines; substitutions are not literal. */
const COMMIT_MESSAGES =
  /(?<=(?:^|[;&|\n])[ \t]*)git\b[^\n"';|&]*?\bcommit\b(?:[^\n"';|&]*?\s(?:-[a-zA-Z]*m|--message)(?:\s+|=)?(?:"(?:\\[\s\S]|[^"\\$`])*"|'[^']*'))+/g;
const SCRIPT_RUNNERS = new Set(["bun", "npm", "pnpm", "yarn", "turbo"]);
const RUN_WORDS = new Set(["run", "run-script"]);
const OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-F",
  "-w",
  "--cwd",
  "--dir",
  "--filter",
  "--prefix",
  "--workspace",
]);
const E2E_SCRIPT = /^(?:[a-zA-Z0-9]*[:_-])*e2e(?:[:_-][\w:-]*)?$/;
/**
 * Words whose next argument is itself a command line. `echo` and `printf` only
 * reach a matcher when their output is piped to a shell.
 */
const NESTED_COMMAND_WORD = /^(?:-[a-z]*c|eval|echo|printf)$/;

function shellWords(segment: string): string[] {
  const words = segment.match(SHELL_WORD) ?? [];
  return words
    .filter(
      (word, index) =>
        !REDIRECTION_OPERATOR.test(word) && !REDIRECTION_OPERATOR.test(words[index - 1] ?? ""),
    )
    .map((word) => word.replaceAll(/["']/g, ""));
}

function positionalWords(words: readonly string[]): string[] {
  return words.filter(
    (word, index) => !word.startsWith("-") && !OPTIONS_WITH_VALUE.has(words[index - 1] ?? ""),
  );
}

/** The package scripts `runner` is asked to run by the words that follow it. */
function requestedScripts(runner: string, args: readonly string[]): string[] {
  const positionals = positionalWords(args).filter((word) => !RUN_WORDS.has(word));
  if (runner === "turbo") return positionals;
  const script = runner === "yarn" && positionals[0] === "workspace" ? 2 : 0;
  return positionals.slice(script, script + 1);
}

/** Returns what runs E2E in `segment`: `playwright test` or an `e2e` package script. */
function matchE2e(segment: string): string | null {
  const words = shellWords(segment);
  for (const [index, word] of words.entries()) {
    const base = path.basename(word).replace(/(?<=.)@.*$/, "");
    const args = words.slice(index + 1);
    if (base === "playwright" && positionalWords(args)[0] === "test") return "playwright test";
    if (SCRIPT_RUNNERS.has(base)) {
      const script = requestedScripts(base, args).find((name) => E2E_SCRIPT.test(name));
      if (script !== undefined) return script;
    }
    const nested = NESTED_COMMAND_WORD.test(word) ? args[0] : undefined;
    const found = nested === undefined ? null : scanCommand(nested, matchE2e);
    if (found) return found;
  }
  return null;
}

function isWorkerWorktree(directory: string | undefined): boolean {
  return isAgentWorktreeFor("claude", directory) || isAgentWorktreeFor("codex", directory);
}

/** Denies a command that runs E2E when `cwd` is a worker worktree. */
export function checkWorkerE2e(command: string, cwd: string | undefined): DestructiveVerdict {
  if (!isWorkerWorktree(cwd)) return ALLOW;
  const found = scanCommand(command.replaceAll(COMMIT_MESSAGES, "git commit"), matchE2e);
  if (found === null) return ALLOW;
  return {
    decision: "deny",
    reason:
      `${BINARY} guard: \`${found}\` runs E2E, which is denied inside a worker worktree. ` +
      "The coordinator runs E2E once per wave, at wave integration; report it as pending instead.",
  };
}

export function checkDestructiveCommand(input: ToolHookInput): DestructiveVerdict {
  if (input.tool_name !== "Bash") return ALLOW;
  const command = input.tool_input?.command;
  if (typeof command !== "string") return ALLOW;
  const label = findDestructiveOperation(command);
  if (label === null) return checkWorkerE2e(command, input.cwd);
  const alternative = RULES.find((rule) => rule.label === label)?.alternative;
  const advice =
    alternative === undefined
      ? "Use a non-destructive alternative, or ask the user to run it."
      : `Use a non-destructive alternative (${alternative}), or ask the user to run it.`;
  return {
    decision: "deny",
    reason:
      `${BINARY} guard: \`${label}\` is a destructive operation and is denied (also when wrapped in ` +
      `env/sudo/timeout/xargs/sh -c/heredoc). ${advice}`,
  };
}

export interface SurfaceFile {
  readonly root: string;
  readonly globs: readonly string[];
  /** Where the globs came from, relative to `root`; defaults to `.emet/surface.json`. */
  readonly source?: string;
}

function parseSurfaceGlobs(raw: unknown): string[] | null {
  const list = Array.isArray(raw)
    ? raw
    : raw && typeof raw === "object"
      ? (raw as { surfaces?: unknown }).surfaces
      : null;
  if (!Array.isArray(list)) return null;
  return list.filter((entry): entry is string => typeof entry === "string");
}

/** `<directory>/.emet/surface.json`, then the legacy `.forge/surface.json`, when either exists. */
function findSurfaceCandidate(directory: string): string | undefined {
  return RUN_DIRECTORIES.map((runDirectory) =>
    path.join(directory, runDirectory, "surface.json"),
  ).find((candidate) => existsSync(candidate));
}

/**
 * Walks up from `cwd` for `.emet/surface.json`, or the legacy
 * `.forge/surface.json`; a missing or unreadable file means no restriction.
 */
function loadSurfaceFile(cwd: string): SurfaceFile | null {
  let current = path.resolve(cwd);
  for (let hop = 0; hop < 12; hop++) {
    const candidate = findSurfaceCandidate(current);
    if (candidate) {
      try {
        const globs = parseSurfaceGlobs(JSON.parse(readFileSync(candidate, "utf8")));
        return globs ? { root: current, globs, source: path.relative(current, candidate) } : null;
      } catch {
        return null;
      }
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return null;
}

const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);

function editTargets(input: ToolHookInput): readonly string[] | null {
  if (input.tool_name === "apply_patch") return input.paths ?? null;
  if (!input.tool_name || !EDIT_TOOLS.has(input.tool_name)) return null;
  const target = input.tool_input?.file_path ?? input.tool_input?.notebook_path;
  return typeof target === "string" ? [target] : null;
}

const UNESCAPED_BRACKET = /(?<!\\)[[\]]/g;

/**
 * Whether `relative` falls inside one surface entry. A literal path matches
 * itself first, so a route segment such as `[locale]` or `(dashboard)` never
 * depends on glob parsing. The glob fallback reads unescaped `[` and `]` as
 * literal characters: surfaces name file paths, and a character class there
 * would widen `[locale]` to the sibling directories `l`, `o`, `c`, `a`, `e`.
 */
export function matchesSurface(surface: string, relative: string): boolean {
  if (surface === relative) return true;
  return new Bun.Glob(surface.replace(UNESCAPED_BRACKET, "\\$&")).match(relative);
}

function isInsideTemporaryDirectory(absolute: string): boolean {
  return [os.tmpdir(), "/tmp"].some((directory) => {
    const relative = path.relative(directory, absolute);
    return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
  });
}

export function checkEditSurface(
  input: ToolHookInput,
  loadSurface: (cwd: string) => SurfaceFile | null = loadSurfaceFile,
): DestructiveVerdict {
  const targets = editTargets(input);
  if (!targets || !input.cwd) return ALLOW;

  const surface = loadSurface(input.cwd);
  if (!surface) return ALLOW;

  const cwd = input.cwd;
  for (const target of targets) {
    const relative = path.relative(surface.root, path.resolve(cwd, target));
    const inside = !relative.startsWith("..") && !path.isAbsolute(relative);
    if (!inside && isInsideTemporaryDirectory(path.resolve(cwd, target))) continue;
    const allowed =
      inside &&
      (RUN_DIRECTORIES.some((runDirectory) => relative.startsWith(`${runDirectory}${path.sep}`)) ||
        surface.globs.some((glob) => matchesSurface(glob, relative)));
    if (!allowed) {
      return {
        decision: "deny",
        reason:
          `${BINARY} guard: ${target} is outside this ticket's allowed edit surfaces ` +
          `(${surface.globs.join(", ") || "none"}, from ${surface.source ?? `${RUN_DIR}/surface.json`}). Edit only allowed files, ` +
          "or ask the coordinator to widen the surface.",
      };
    }
  }
  return ALLOW;
}
