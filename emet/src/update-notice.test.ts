import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import {
  readStagedUpdate,
  updateNotice,
  type FetchLatest,
  type SlotBlocker,
  type UpdateNoticeInput,
} from "./update-notice";

const now = new Date("2026-11-16T12:00:00.000Z");

function countingFetch(latest: string): { fetchLatest: FetchLatest; calls: () => number } {
  let count = 0;
  return {
    fetchLatest: () => {
      count += 1;
      return Promise.resolve(latest);
    },
    calls: () => count,
  };
}

const failingFetch: FetchLatest = () => Promise.reject(new Error("offline"));
const hangingFetch: FetchLatest = () => new Promise(() => undefined);

function stubFetch(response: Response): () => void {
  const spy = spyOn(globalThis, "fetch").mockResolvedValue(response);
  return () => {
    spy.mockRestore();
  };
}

async function settle(): Promise<void> {
  await Bun.sleep(30);
}

async function runWithStub(response: Response, run: () => Promise<unknown>): Promise<void> {
  const restore = stubFetch(response);
  try {
    await run();
    await settle();
  } finally {
    restore();
  }
}

describe("updateNotice", () => {
  let dir: string;
  let cacheFile: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "emet-update-"));
    cacheFile = path.join(dir, "nested", "update.json");
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  function writeCache(checkedAt: string, latest: string): void {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, JSON.stringify({ checkedAt, latest }));
  }

  function input(overrides: Partial<UpdateNoticeInput> = {}): UpdateNoticeInput {
    return {
      current: "1.0.0",
      mode: { interactive: true, format: "text" },
      now,
      cacheFile,
      ...overrides,
    };
  }

  it("is silent under --json and never fetches", async () => {
    const fetcher = countingFetch("2.0.0");
    expect(
      await updateNotice(
        input({ mode: { interactive: true, format: "json" }, fetchLatest: fetcher.fetchLatest }),
      ),
    ).toBeNull();
    expect(fetcher.calls()).toBe(0);
  });

  it("is silent without a TTY and never fetches", async () => {
    const fetcher = countingFetch("2.0.0");
    expect(
      await updateNotice(
        input({ mode: { interactive: false, format: "text" }, fetchLatest: fetcher.fetchLatest }),
      ),
    ).toBeNull();
    expect(fetcher.calls()).toBe(0);
  });

  it("is silent under EMET_NO_UPDATE_NOTIFIER=1 and on plugin installs, and never fetches", async () => {
    const fetcher = countingFetch("2.0.0");
    const disabled = input({
      env: { EMET_NO_UPDATE_NOTIFIER: "1" },
      fetchLatest: fetcher.fetchLatest,
    });
    expect(await updateNotice(disabled)).toBeNull();
    expect(
      await updateNotice(input({ plugin: true, fetchLatest: fetcher.fetchLatest })),
    ).toBeNull();
    expect(fetcher.calls()).toBe(0);
  });

  it("prints at most once a day and again after a day", async () => {
    writeCache("2026-11-16T06:00:00.000Z", "1.2.0");
    expect(await updateNotice(input())).not.toBeNull();
    expect(await updateNotice(input())).toBeNull();
    const nextDay = new Date("2026-11-17T13:00:00.000Z");
    expect(await updateNotice(input({ now: nextDay, fetchLatest: failingFetch }))).not.toBeNull();
  });

  it("keeps the noticed time when a background refresh rewrites the cache", async () => {
    writeCache("2026-11-14T06:00:00.000Z", "1.2.0");
    const fetcher = countingFetch("1.3.0");
    expect(await updateNotice(input({ fetchLatest: fetcher.fetchLatest }))).not.toBeNull();
    await settle();
    const cached: unknown = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    expect(cached).toMatchObject({ latest: "1.3.0", noticedAt: now.toISOString() });
  });

  it("announces a staged update with the call to action", async () => {
    const staged = { version: "1.1.0", blocker: null };
    expect(await updateNotice(input({ staged, fetchLatest: failingFetch }))).toBe(
      "emet 1.1.0 is staged. Run: emet self update",
    );
    expect(await updateNotice(input({ staged, fetchLatest: failingFetch }))).toBeNull();
  });

  it("names the slot that blocks a staged update", async () => {
    const blocker: SlotBlocker = { slot: 0, ticket: "YTC-124", repo: "andryore-dev" };
    const staged = { version: "1.1.0", blocker };
    expect(await updateNotice(input({ staged, fetchLatest: failingFetch }))).toBe(
      "emet 1.1.0 is staged; slot 0 is held by YTC-124 (andryore-dev). It applies at the next session start after the slot frees.",
    );
  });

  it("ignores a staged version that is not newer", async () => {
    const staged = { version: "1.0.0", blocker: null };
    expect(await updateNotice(input({ staged, fetchLatest: failingFetch }))).toBeNull();
  });

  it("returns null on a cold cache, then caches in the background", async () => {
    const fetcher = countingFetch("2.0.0");
    expect(await updateNotice(input({ fetchLatest: fetcher.fetchLatest }))).toBeNull();
    await Bun.sleep(20);
    expect(fs.readFileSync(cacheFile, "utf8")).toContain('"latest":"2.0.0"');
  });

  it("announces a newer cached version without fetching while fresh", async () => {
    writeCache("2026-11-16T06:00:00.000Z", "1.2.0");
    const fetcher = countingFetch("9.9.9");
    expect(await updateNotice(input({ fetchLatest: fetcher.fetchLatest }))).toBe(
      "emet 1.2.0 is available (you have 1.0.0). Run: emet self update",
    );
    expect(fetcher.calls()).toBe(0);
  });

  it("stays quiet when the cached version is not newer", async () => {
    writeCache("2026-11-16T06:00:00.000Z", "1.0.0");
    expect(await updateNotice(input())).toBeNull();
  });

  it("refreshes a cache older than a day", async () => {
    writeCache("2026-11-14T06:00:00.000Z", "1.0.0");
    const fetcher = countingFetch("1.5.0");
    await updateNotice(input({ fetchLatest: fetcher.fetchLatest }));
    await Bun.sleep(20);
    expect(fetcher.calls()).toBe(1);
    expect(fs.readFileSync(cacheFile, "utf8")).toContain('"latest":"1.5.0"');
  });

  it("survives a failing fetch and a corrupt cache", async () => {
    fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
    fs.writeFileSync(cacheFile, "not json");
    expect(await updateNotice(input({ fetchLatest: failingFetch }))).toBeNull();
    await Bun.sleep(20);
    expect(fs.readFileSync(cacheFile, "utf8")).toBe("not json");
  });

  it("does not wait for a slow fetch", async () => {
    const started = Date.now();
    expect(await updateNotice(input({ fetchLatest: hangingFetch }))).toBeNull();
    expect(Date.now() - started).toBeLessThan(500);
  });

  describe("default fetcher and cache faults", () => {
    it("caches the tag of the latest release without its v prefix", async () => {
      await runWithStub(Response.json({ tag_name: "v9.9.9" }), () => updateNotice(input()));
      const cached: unknown = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
      expect(cached).toMatchObject({ latest: "9.9.9" });
    });

    it("caches nothing when the release response is not ok", async () => {
      await runWithStub(new Response("nope", { status: 500 }), () => updateNotice(input()));
      expect(fs.existsSync(cacheFile)).toBe(false);
    });

    it("caches nothing when the body is null", async () => {
      await runWithStub(Response.json(null), () => updateNotice(input()));
      expect(fs.existsSync(cacheFile)).toBe(false);
    });

    it("caches nothing when the body has no tag_name", async () => {
      await runWithStub(Response.json({ other: 1 }), () => updateNotice(input()));
      expect(fs.existsSync(cacheFile)).toBe(false);
    });

    it("caches nothing when tag_name is not a string", async () => {
      await runWithStub(Response.json({ tag_name: 7 }), () => updateNotice(input()));
      expect(fs.existsSync(cacheFile)).toBe(false);
    });

    it("treats a cache file holding a non-object as cold", async () => {
      fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
      fs.writeFileSync(cacheFile, "null");
      expect(await updateNotice(input({ fetchLatest: failingFetch }))).toBeNull();
    });

    it("survives a cache path that cannot be created", async () => {
      const blocker = path.join(dir, "blocker");
      fs.writeFileSync(blocker, "x");
      const fetcher = countingFetch("2.0.0");
      const unwritable = path.join(blocker, "update.json");
      expect(
        await updateNotice(input({ cacheFile: unwritable, fetchLatest: fetcher.fetchLatest })),
      ).toBeNull();
      await settle();
      expect(fetcher.calls()).toBe(1);
      expect(fs.existsSync(unwritable)).toBe(false);
    });
  });
});

describe("readStagedUpdate", () => {
  let home: string;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), "emet-staged-"));
  });

  afterEach(() => {
    fs.rmSync(home, { recursive: true, force: true });
  });

  function stage(content: string): void {
    const dir = path.join(home, ".local", "share", "emet");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "pending-update.json"), content);
  }

  it("is null when nothing is staged", async () => {
    expect(await readStagedUpdate(home, () => Promise.resolve([]))).toBeNull();
  });

  it("is null when the staged file has no version or is not JSON", async () => {
    stage("{}");
    expect(await readStagedUpdate(home, () => Promise.resolve([]))).toBeNull();
    stage("null");
    expect(await readStagedUpdate(home, () => Promise.resolve([]))).toBeNull();
    stage("nope");
    expect(await readStagedUpdate(home, () => Promise.resolve([]))).toBeNull();
  });

  it("reports the version with no blocker when no slot is held", async () => {
    stage(JSON.stringify({ version: "0.24.0" }));
    expect(await readStagedUpdate(home, () => Promise.resolve([]))).toEqual({
      version: "0.24.0",
      blocker: null,
    });
  });

  it("reports the first blocking slot", async () => {
    stage(JSON.stringify({ version: "0.24.0" }));
    const blocker: SlotBlocker = { slot: 0, ticket: "YTC-124", repo: "repo" };
    expect(await readStagedUpdate(home, () => Promise.resolve([blocker]))).toEqual({
      version: "0.24.0",
      blocker,
    });
  });
});
