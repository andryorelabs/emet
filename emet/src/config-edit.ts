import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

import { findKey, type ConfigKeySpec } from "./config-catalog";
import { CONFIG_FILE, resolveConfigPath } from "./names";

/** A parsed `emet.config.json`: every key the editor does not handle stays untouched. */
export type RawConfig = Readonly<Record<string, unknown>>;

/** Dotted catalog path to the raw text a person typed, as `config set` takes it. */
export type ConfigPatch = Readonly<Record<string, string>>;

/** The outcome of {@link applyPatch}: the patched config, or every reason the patch was refused. */
export type ConfigPatchResult =
  | { readonly ok: true; readonly config: RawConfig; readonly changed: readonly string[] }
  | { readonly ok: false; readonly errors: readonly string[] };

type ParsedValue =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: string };

function fail(error: string): ParsedValue {
  return { ok: false, error };
}

function parseInteger(spec: ConfigKeySpec, raw: string): ParsedValue {
  const text = raw.trim();
  if (!/^\d+$/.test(text) || Number(text) < 1) {
    return fail(`${spec.path} must be a positive whole number, got "${raw}"`);
  }
  return { ok: true, value: Number(text) };
}

function parseEnum(spec: ConfigKeySpec, raw: string): ParsedValue {
  const allowed = spec.values ?? [];
  if (allowed.includes(raw)) return { ok: true, value: raw };
  return fail(`${spec.path} must be one of: ${allowed.join(", ")}; got "${raw}"`);
}

function parseBoolean(spec: ConfigKeySpec, raw: string): ParsedValue {
  if (raw === "true") return { ok: true, value: true };
  if (raw === "false") return { ok: true, value: false };
  return fail(`${spec.path} must be one of: true, false; got "${raw}"`);
}

function parseNumberOrKeyword(spec: ConfigKeySpec, raw: string): ParsedValue {
  if (spec.values?.includes(raw) === true) return { ok: true, value: raw };
  const parsed = parseInteger(spec, raw);
  if (parsed.ok) return parsed;
  const keywords = (spec.values ?? []).join(", ");
  return fail(`${spec.path} must be one of: ${keywords} or a positive whole number; got "${raw}"`);
}

function parseString(spec: ConfigKeySpec, raw: string): ParsedValue {
  const text = raw.trim();
  return text.length === 0 ? fail(`${spec.path} must not be empty`) : { ok: true, value: text };
}

function parseStringList(raw: string): ParsedValue {
  const items = raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  return { ok: true, value: items };
}

const PARSERS: Readonly<
  Record<ConfigKeySpec["type"], (spec: ConfigKeySpec, raw: string) => ParsedValue>
> = {
  enum: parseEnum,
  boolean: parseBoolean,
  number: parseInteger,
  "number-or-keyword": parseNumberOrKeyword,
  "string-list": (_spec, raw) => parseStringList(raw),
  string: parseString,
};

/** Parses the raw text of one key into its typed value, or says why it is refused. */
function parseKeyValue(spec: ConfigKeySpec, raw: string): ParsedValue {
  return PARSERS[spec.type](spec, raw);
}

/** The error message for `raw` as a value of `spec`, or `undefined` when it is valid; a prompt validator. */
export function validateKeyValue(spec: ConfigKeySpec, raw: string): string | undefined {
  const parsed = parseKeyValue(spec, raw);
  return parsed.ok ? undefined : parsed.error;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value stored at a dotted path, or `undefined` when any segment is missing. */
export function readPath(config: RawConfig, dotted: string): unknown {
  let current: unknown = config;
  for (const segment of dotted.split(".")) {
    if (!isObject(current)) return undefined;
    current = current[segment];
  }
  return current;
}

function withPath(config: RawConfig, segments: readonly string[], value: unknown): RawConfig {
  const [head, ...rest] = segments;
  if (head === undefined) return config;
  if (rest.length === 0) return { ...config, [head]: value };
  const child = config[head];
  return { ...config, [head]: withPath(isObject(child) ? child : {}, rest, value) };
}

/**
 * Applies `patch` to `config` without mutating it. Every key must be in the
 * catalog and every value must parse for its type; all problems are reported
 * at once and nothing is applied when any exists.
 */
export function applyPatch(config: RawConfig, patch: ConfigPatch): ConfigPatchResult {
  const errors: string[] = [];
  const changed: string[] = [];
  let next = config;
  for (const [dotted, raw] of Object.entries(patch)) {
    const spec = findKey(dotted);
    if (spec === undefined) {
      errors.push(`unknown key "${dotted}"; run \`emet config explain\` to list the keys`);
      continue;
    }
    const parsed = parseKeyValue(spec, raw);
    if (!parsed.ok) {
      errors.push(parsed.error);
      continue;
    }
    if (JSON.stringify(readPath(next, dotted)) !== JSON.stringify(parsed.value)) {
      changed.push(dotted);
    }
    next = withPath(next, dotted.split("."), parsed.value);
  }
  return errors.length > 0 ? { ok: false, errors } : { ok: true, config: next, changed };
}

/** The exact text `emet.config.json` holds for `config`. */
export function serializeConfig(config: RawConfig): string {
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** Row-major table of longest-common-subsequence lengths of the suffixes of `before` and `after`. */
function lineTable(before: readonly string[], after: readonly string[]): Int32Array {
  const width = after.length + 1;
  const table = new Int32Array((before.length + 1) * width);
  for (let row = before.length - 1; row >= 0; row -= 1) {
    for (let col = after.length - 1; col >= 0; col -= 1) {
      table[row * width + col] =
        before[row] === after[col]
          ? (table[(row + 1) * width + col + 1] ?? 0) + 1
          : Math.max(table[(row + 1) * width + col] ?? 0, table[row * width + col + 1] ?? 0);
    }
  }
  return table;
}

/** Longest-common-subsequence line diff of two texts as `- ` and `+ ` lines. */
function diffLines(before: readonly string[], after: readonly string[]): string[] {
  const table = lineTable(before, after);
  const width = after.length + 1;
  const lines: string[] = [];
  let row = 0;
  let col = 0;
  while (row < before.length || col < after.length) {
    if (row < before.length && col < after.length && before[row] === after[col]) {
      row += 1;
      col += 1;
    } else if (
      col >= after.length ||
      (table[(row + 1) * width + col] ?? 0) >= (table[row * width + col + 1] ?? 0)
    ) {
      lines.push(`- ${before[row]}`);
      row += 1;
    } else {
      lines.push(`+ ${after[col]}`);
      col += 1;
    }
  }
  return lines;
}

/** The changed lines between two configs as `-`/`+` lines, or an empty string when they match. */
export function renderDiff(before: RawConfig, after: RawConfig): string {
  const toLines = (config: RawConfig): string[] => serializeConfig(config).trimEnd().split("\n");
  return diffLines(toLines(before), toLines(after)).join("\n");
}

/** Reads the repo's raw config, or `undefined` when there is no config file. */
export function readConfig(root: string): RawConfig | undefined {
  const resolved = resolveConfigPath(root);
  if (resolved === undefined) return undefined;
  const parsed: unknown = JSON.parse(readFileSync(resolved.path, "utf8"));
  if (!isObject(parsed)) throw new Error(`${resolved.path} is not a JSON object`);
  return parsed;
}

/** Writes `config` to the repo's config file through a rename, so a crash never leaves half a file. */
export function writeConfig(root: string, config: RawConfig): void {
  const target = resolveConfigPath(root)?.path ?? path.join(root, CONFIG_FILE);
  mkdirSync(path.dirname(target), { recursive: true });
  const temporary = `${target}.tmp-${process.pid}`;
  writeFileSync(temporary, serializeConfig(config));
  renameSync(temporary, target);
}
