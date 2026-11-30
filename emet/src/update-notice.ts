import * as fs from "node:fs";
import * as path from "node:path";

import type { Env } from "./env";
import type { Mode } from "./mode";

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
const FETCH_TIMEOUT_MS = 1500;
const LATEST_RELEASE_URL = "https://api.github.com/repos/andryorelabs/emet/releases/latest";

/** Resolves the latest released version, or null when it cannot be determined. */
export type FetchLatest = (signal: AbortSignal) => Promise<string | null>;

/** The worker slot that stops a staged update from applying. */
export interface SlotBlocker {
  slot: number;
  ticket: string;
  repo: string;
}

/** A staged update and, when one holds it back, the slot that does. */
export interface StagedUpdate {
  version: string;
  blocker: SlotBlocker | null;
}

/** Inputs of {@link updateNotice}. `fetchLatest` exists so tests avoid the network. */
export interface UpdateNoticeInput {
  current: string;
  mode: Pick<Mode, "interactive" | "format">;
  env?: Env;
  /** True on a plugin install, which never prints the notice. */
  plugin?: boolean;
  staged?: StagedUpdate | null;
  now: Date;
  cacheFile: string;
  fetchLatest?: FetchLatest;
}

interface UpdateCache {
  checkedAt: string;
  latest: string;
  noticedAt?: string;
}

const DISABLE_VARIABLE = "EMET_NO_UPDATE_NOTIFIER";
const NOTICE_ACTION = "Run: emet self update";

const defaultFetchLatest: FetchLatest = async (signal) => {
  const response = await fetch(LATEST_RELEASE_URL, {
    signal,
    headers: { accept: "application/vnd.github+json" },
  });
  if (!response.ok) return null;
  const body: unknown = await response.json();
  if (typeof body !== "object" || body === null || !("tag_name" in body)) return null;
  return typeof body.tag_name === "string" ? body.tag_name.replace(/^v/, "") : null;
};

function readCache(cacheFile: string): UpdateCache | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { checkedAt, latest, noticedAt } = parsed as Partial<UpdateCache>;
    if (typeof checkedAt !== "string" || typeof latest !== "string") return null;
    return typeof noticedAt === "string" ? { checkedAt, latest, noticedAt } : { checkedAt, latest };
  } catch {
    return null;
  }
}

function writeCache(cacheFile: string, cache: UpdateCache): void {
  try {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify(cache));
  } catch {
    return;
  }
}

function parseVersion(version: string): number[] {
  const core = version.replace(/^v/, "").split("-")[0] ?? "";
  return core.split(".").map((part) => Number.parseInt(part, 10) || 0);
}

export function isNewer(latest: string, current: string): boolean {
  const latestParts = parseVersion(latest);
  const currentParts = parseVersion(current);
  const length = Math.max(latestParts.length, currentParts.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (latestParts[index] ?? 0) - (currentParts[index] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

function isOlderThanADay(timestamp: string, now: Date): boolean {
  const parsed = Date.parse(timestamp);
  return Number.isNaN(parsed) || now.getTime() - parsed >= CHECK_INTERVAL_MS;
}

function isStale(cache: UpdateCache | null, now: Date): boolean {
  return cache === null || isOlderThanADay(cache.checkedAt, now);
}

function wasNoticedToday(cache: UpdateCache | null, now: Date): boolean {
  return cache?.noticedAt !== undefined && !isOlderThanADay(cache.noticedAt, now);
}

async function refreshCache(input: UpdateNoticeInput): Promise<void> {
  try {
    const fetchLatest = input.fetchLatest ?? defaultFetchLatest;
    const latest = await fetchLatest(AbortSignal.timeout(FETCH_TIMEOUT_MS));
    if (latest !== null) {
      const noticedAt = readCache(input.cacheFile)?.noticedAt;
      writeCache(input.cacheFile, {
        checkedAt: input.now.toISOString(),
        latest,
        ...(noticedAt === undefined ? {} : { noticedAt }),
      });
    }
  } catch {
    return;
  }
}

function stagedMessage(staged: StagedUpdate): string {
  const { version, blocker } = staged;
  if (blocker === null) return `emet ${version} is staged. ${NOTICE_ACTION}`;
  return (
    `emet ${version} is staged; slot ${blocker.slot} is held by ${blocker.ticket} (${blocker.repo}). ` +
    "It applies at the next session start after the slot frees."
  );
}

function noticeMessage(input: UpdateNoticeInput, cache: UpdateCache | null): string | null {
  if (input.staged && isNewer(input.staged.version, input.current)) {
    return stagedMessage(input.staged);
  }
  if (cache === null || !isNewer(cache.latest, input.current)) return null;
  return `emet ${cache.latest} is available (you have ${input.current}). ${NOTICE_ACTION}`;
}

/**
 * The version a staged `pending-update.json` under `home` holds, with the slot that blocks it
 * from `listBlockers`, or null when nothing is staged.
 */
export async function readStagedUpdate(
  home: string,
  listBlockers: () => Promise<readonly SlotBlocker[]>,
): Promise<StagedUpdate | null> {
  try {
    const file = path.join(home, ".local", "share", "emet", "pending-update.json");
    const parsed: unknown = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof parsed !== "object" || parsed === null || !("version" in parsed)) return null;
    if (typeof parsed.version !== "string") return null;
    const [blocker] = await listBlockers();
    return { version: parsed.version, blocker: blocker ?? null };
  } catch {
    return null;
  }
}

/**
 * A short notice when a newer release is known or staged, else null. Silent unless the mode is
 * interactive text, on plugin installs and under `EMET_NO_UPDATE_NOTIFIER=1`. Prints at most
 * once a day, checks the release host at most once a day, and never waits on the network: a
 * stale cache triggers a background refresh and the notice reflects what the cache held.
 */
export function updateNotice(input: UpdateNoticeInput): Promise<string | null> {
  const { mode, env = {}, plugin = false } = input;
  const disabled = env[DISABLE_VARIABLE] === "1";
  if (!mode.interactive || mode.format === "json" || disabled || plugin) {
    return Promise.resolve(null);
  }
  const cache = readCache(input.cacheFile);
  if (isStale(cache, input.now)) void refreshCache(input);
  const message = noticeMessage(input, cache);
  if (message === null || wasNoticedToday(cache, input.now)) return Promise.resolve(null);
  const base = cache ?? { checkedAt: "", latest: "" };
  writeCache(input.cacheFile, { ...base, noticedAt: input.now.toISOString() });
  return Promise.resolve(message);
}
