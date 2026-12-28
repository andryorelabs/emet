import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  didReserveTicket,
  listReservations,
  parseSurfacesFlag,
  pruneDeadReservations,
  releaseTicket,
  type Reservation,
  shouldWriteReservation,
} from "./claims";
import { expectRejection } from "./expect-rejection";
import { present } from "./present";
import { resolveSessionSlug } from "./runs";

/**
 * A pid outside the kernel's pid range (`pid_max` is 4194304 even on a
 * 64-bit system with the largest legal setting) can never belong to a real
 * process, real or reused — the cheapest reliable stand-in for "this run's
 * anchor is definitely dead" without mocking `/proc`.
 */
const IMPOSSIBLE_PID = 999_999_999;

/**
 * A pid standing in for a "live" anchor — paired with an injected
 * `isAnchorAliveFn` rather than a real `/proc`-backed `claude` ancestor,
 * which doesn't exist on a plain CI runner.
 */
const LIVE_MARKER_PID = 424_242;

describe("didReserveTicket / listReservations / releaseTicket", () => {
  let forgeDirectory: string;

  beforeEach(() => {
    forgeDirectory = mkdtempSync(path.join(os.tmpdir(), "emet-claims-test-"));
  });

  afterEach(() => {
    rmSync(forgeDirectory, { recursive: true, force: true });
  });

  test("round-trips a reservation", async () => {
    const isAcquired = await didReserveTicket("run-a", process.pid, "AO-999", forgeDirectory);
    expect(isAcquired).toBe(true);

    const reservations = await listReservations(forgeDirectory);
    expect(reservations).toMatchObject([{ runId: "run-a", ticket: "AO-999" }]);

    const result = await releaseTicket("AO-999", "run-a", { forgeDirectory });
    expect(result).toEqual({ outcome: "released", previousOwnerRunId: "run-a" });
    expect(await listReservations(forgeDirectory)).toEqual([]);
  });

  test("writes the reservation tmp+rename: complete JSON, no temp files left", async () => {
    await didReserveTicket("run-a", process.pid, "AO-997", forgeDirectory);
    const ticketsDirectory = path.join(forgeDirectory, "tickets");
    expect(existsSync(ticketsDirectory)).toBe(true);
    const names = readdirSync(ticketsDirectory);
    expect(names.some((name) => name.endsWith(".tmp"))).toBe(false);
    const file = present(names.find((name) => name.endsWith(".json")));
    const parsed: unknown = JSON.parse(readFileSync(path.join(ticketsDirectory, file), "utf8"));
    expect(parsed).toMatchObject({ runId: "run-a" });
  });

  test.skipIf(!existsSync("/proc/self/stat"))(
    "records the anchor start token and treats a reused pid with a different token as dead",
    async () => {
      await didReserveTicket("run-a", process.pid, "AO-995", forgeDirectory);
      const [stored] = await listReservations(forgeDirectory);
      expect(stored?.anchorStartToken).toMatch(/^\d+$/);

      const isReclaimed = await didReserveTicket("run-b", process.pid, "AO-995", forgeDirectory, {
        isAnchorAliveFn: (_pid, token) => token === undefined,
        transcriptMtimeFn: () => null,
      });
      expect(isReclaimed).toBe(true);
    },
  );

  test("releasing a ticket no one holds is a no-op, not an error", async () => {
    const result = await releaseTicket("AO-995", "run-a", { forgeDirectory });
    expect(result).toEqual({ outcome: "not-reserved" });
  });

  test("releasing on behalf of the wrong run is refused, reservation survives", async () => {
    await didReserveTicket("run-a", process.pid, "AO-994", forgeDirectory);

    const result = await releaseTicket("AO-994", "run-b", { forgeDirectory });
    expect(result).toEqual({ outcome: "owned-by-another", ownerRunId: "run-a" });

    const reservations = await listReservations(forgeDirectory);
    expect(reservations).toMatchObject([{ runId: "run-a", ticket: "AO-994" }]);
  });

  test("force releases another run's reservation anyway", async () => {
    await didReserveTicket("run-a", process.pid, "AO-993", forgeDirectory);

    const result = await releaseTicket("AO-993", "run-b", {
      forgeDirectory,
      force: true,
    });
    expect(result).toEqual({ outcome: "released", previousOwnerRunId: "run-a" });
    expect(await listReservations(forgeDirectory)).toEqual([]);
  });

  test("racing: only the first of two calls for the same ticket wins while the owner is live", async () => {
    const isFirst = await didReserveTicket("run-a", LIVE_MARKER_PID, "AO-998", forgeDirectory);
    expect(isFirst).toBe(true);

    const isSecond = await didReserveTicket("run-b", process.pid, "AO-998", forgeDirectory, {
      isAnchorAliveFn: (pid) => pid === LIVE_MARKER_PID,
    });
    expect(isSecond).toBe(false);

    const reservations = await listReservations(forgeDirectory);
    expect(reservations).toMatchObject([{ runId: "run-a", ticket: "AO-998" }]);
  });

  test("the same run re-reserving its own ticket is idempotent", async () => {
    await didReserveTicket("run-a", process.pid, "AO-996", forgeDirectory);
    const isAgain = await didReserveTicket("run-a", process.pid, "AO-996", forgeDirectory);
    expect(isAgain).toBe(true);
  });

  test("reclaims a reservation whose owning run has no live anchor", async () => {
    const isFirst = await didReserveTicket("run-dead", IMPOSSIBLE_PID, "AO-997", forgeDirectory);
    expect(isFirst).toBe(true);

    const isReclaimed = await didReserveTicket("run-c", process.pid, "AO-997", forgeDirectory);
    expect(isReclaimed).toBe(true);

    const reservations = await listReservations(forgeDirectory);
    expect(reservations).toMatchObject([{ runId: "run-c", ticket: "AO-997" }]);
  });

  /**
  Regression test for the AO-285 incident (see claims.ts's file-level
  doc comment): a coordinator called this function with its positional
  arguments in the wrong order — `(ticket, runId, anchorPid)` instead of
  `(runId, anchorPid, ticket)` — and the malformed reservation was written to
  disk with no error, leaving that ticket permanently unreserved.
  */
  describe("argument validation (AO-285 regression)", () => {
    test("rejects the exact AO-285 swapped call shape (ticket, runId, anchorPid)", async () => {
      await expectRejection(
        didReserveTicket(
          "AO-285",
          // @ts-expect-error deliberately mistyped argument
          "session_014iteBD9ym4zLFz5NSPVhPu",
          1_090_684,
          forgeDirectory,
        ),
        /anchorPid must be a positive integer/,
      );
    });

    test("rejects a numeric ticket", async () => {
      await expectRejection(
        didReserveTicket(
          "run-a",
          process.pid,
          // @ts-expect-error deliberately mistyped argument
          1_090_684,
          forgeDirectory,
        ),
        /ticket must match/,
      );
    });

    test("rejects a non-integer anchorPid", async () => {
      await expectRejection(
        didReserveTicket(
          "run-a",
          // @ts-expect-error deliberately mistyped argument
          "session_abc123",
          "AO-1",
          forgeDirectory,
        ),
        /anchorPid must be a positive integer/,
      );
    });

    test("rejects an empty runId", async () => {
      await expectRejection(
        didReserveTicket("", process.pid, "AO-1", forgeDirectory),
        /runId must be a non-empty string/,
      );
    });

    test("rejects a ticket that does not match AO-<digits>", async () => {
      await expectRejection(
        didReserveTicket("run-a", process.pid, "not-a-ticket", forgeDirectory),
        /ticket must match/,
      );
    });

    test("a rejected call never writes a reservation file", async () => {
      await expectRejection(didReserveTicket("", process.pid, "AO-1", forgeDirectory));
      expect(await listReservations(forgeDirectory)).toEqual([]);
    });

    test("releaseTicket also rejects a malformed ticket", async () => {
      await expectRejection(
        releaseTicket("1090684", "run-a", { forgeDirectory }),
        /ticket must match/,
      );
    });
  });
});

describe("pruneDeadReservations", () => {
  let forgeDirectory: string;
  let ticketsDirectory: string;

  beforeEach(() => {
    forgeDirectory = mkdtempSync(path.join(os.tmpdir(), "emet-claims-test-"));
    ticketsDirectory = path.join(forgeDirectory, "tickets");
    mkdirSync(ticketsDirectory, { recursive: true });
  });

  afterEach(() => {
    rmSync(forgeDirectory, { recursive: true, force: true });
  });

  test("releases a dead reservation and leaves a live one untouched", async () => {
    await didReserveTicket("run-dead", IMPOSSIBLE_PID, "AO-1", forgeDirectory);
    await didReserveTicket("run-live", LIVE_MARKER_PID, "AO-2", forgeDirectory, {
      isAnchorAliveFn: (pid) => pid === LIVE_MARKER_PID,
    });

    const result = await pruneDeadReservations(forgeDirectory, {
      isAnchorAliveFn: (pid) => pid === LIVE_MARKER_PID,
    });

    expect(result.releasedTickets).toEqual(["AO-1"]);
    expect(result.malformedFiles).toEqual([]);
    const remaining = await listReservations(forgeDirectory);
    expect(remaining).toMatchObject([{ runId: "run-live", ticket: "AO-2" }]);
  });

  test("dry-run reports what would be released without deleting anything", async () => {
    await didReserveTicket("run-dead", IMPOSSIBLE_PID, "AO-3", forgeDirectory);

    const result = await pruneDeadReservations(forgeDirectory, undefined, true);

    expect(result.releasedTickets).toEqual(["AO-3"]);
    expect(await listReservations(forgeDirectory)).toHaveLength(1);
  });

  /**
  Reproduces the exact AO-285 on-disk shape found in this repo's own
  `.git/forge/tickets/` — `runId`/`anchorPid`/`ticket` written in the wrong
  order, so `anchorPid` holds a session-id string and `ticket` holds a bare
  number. Must be reported, never crash the sweep, and never be silently
  deleted (a sweep that can't classify a record's owner must never guess at
  whether it's safe to remove).
  */
  test("a malformed reservation file is reported, not classified or deleted", async () => {
    writeFileSync(
      path.join(ticketsDirectory, "1090684.json"),
      JSON.stringify({
        runId: "AO-285",
        anchorPid: "session_014iteBD9ym4zLFz5NSPVhPu",
        ticket: 1_090_684,
        reservedAt: 1_788_972_769_764,
        sessionSlug: "-home-andryore-orca-workspaces-andryore-dev-perch",
      }),
    );
    await didReserveTicket("run-dead", IMPOSSIBLE_PID, "AO-4", forgeDirectory);

    const result = await pruneDeadReservations(forgeDirectory);

    expect(result.releasedTickets).toEqual(["AO-4"]);
    expect(result.malformedFiles).toEqual(["1090684.json"]);
    expect(Bun.file(path.join(ticketsDirectory, "1090684.json")).size).toBeGreaterThan(0);
  });

  test("an empty or missing tickets directory prunes cleanly", async () => {
    rmSync(ticketsDirectory, { recursive: true, force: true });
    const result = await pruneDeadReservations(forgeDirectory);
    expect(result).toEqual({ releasedTickets: [], malformedFiles: [] });
  });
});

describe("shouldWriteReservation", () => {
  const existing: Reservation = {
    runId: "run-a",
    anchorPid: 1234,
    ticket: "AO-1",
    reservedAt: 0,
    sessionSlug: "-home-andryore-code-andryore-dev",
  };

  test("no existing reservation: any run may write it", () => {
    expect(shouldWriteReservation("run-b", undefined, "dead")).toBe(true);
  });

  test("the same run may always re-write its own reservation", () => {
    expect(shouldWriteReservation("run-a", existing, "live")).toBe(true);
  });

  test("a different run cannot take a live reservation", () => {
    expect(shouldWriteReservation("run-b", existing, "live")).toBe(false);
  });

  test("a different run cannot take an idle (ambiguous) reservation", () => {
    expect(shouldWriteReservation("run-b", existing, "idle")).toBe(false);
  });

  test("a different run can reclaim a dead reservation", () => {
    expect(shouldWriteReservation("run-b", existing, "dead")).toBe(true);
  });
});

describe("legacy claims directory fallback", () => {
  let repositoryRoot: string;
  let originalDirectory: string;

  const legacyReservation = {
    runId: "run-legacy",
    anchorPid: process.pid,
    ticket: "AO-777",
    reservedAt: Date.now(),
    sessionSlug: "slug",
  };

  beforeEach(async () => {
    originalDirectory = process.cwd();
    repositoryRoot = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-claims-legacy-")));
    await Bun.$`git init -q ${repositoryRoot}`.quiet();
    const legacyTickets = path.join(repositoryRoot, ".git", "forge", "tickets");
    mkdirSync(legacyTickets, { recursive: true });
    writeFileSync(path.join(legacyTickets, "AO-777.json"), JSON.stringify(legacyReservation));
    process.chdir(repositoryRoot);
  });

  afterEach(() => {
    process.chdir(originalDirectory);
    rmSync(repositoryRoot, { recursive: true, force: true });
  });

  test("reads a reservation held under the legacy directory when only it exists", async () => {
    expect(await listReservations()).toMatchObject([{ runId: "run-legacy", ticket: "AO-777" }]);
  });

  test("an empty emet directory appearing next to it does not hide the legacy reservation", async () => {
    mkdirSync(path.join(repositoryRoot, ".git", "emet"));
    expect(await listReservations()).toMatchObject([{ runId: "run-legacy", ticket: "AO-777" }]);
  });
});

describe("cross-run surface overlap on reserve", () => {
  let forgeDirectory: string;
  const LIVE = {
    isAnchorAliveFn: (pid: number) => pid === LIVE_MARKER_PID,
    transcriptMtimeFn: () => null,
  };
  const IDLE = { isAnchorAliveFn: () => false, transcriptMtimeFn: () => Date.now() };

  beforeEach(() => {
    forgeDirectory = mkdtempSync(path.join(os.tmpdir(), "emet-claims-surfaces-"));
  });

  afterEach(() => {
    rmSync(forgeDirectory, { recursive: true, force: true });
  });

  function reserve(
    runId: string,
    anchorPid: number,
    ticket: string,
    surfaces?: readonly string[],
    options: Parameters<typeof didReserveTicket>[4] = LIVE,
  ): ReturnType<typeof didReserveTicket> {
    return didReserveTicket(runId, anchorPid, ticket, forgeDirectory, options, surfaces);
  }

  test("stores the surfaces on the claim", async () => {
    expect(await reserve("run-a", LIVE_MARKER_PID, "AO-1", ["emet/src/a.ts"])).toBe(true);
    expect(await listReservations(forgeDirectory)).toMatchObject([
      { runId: "run-a", ticket: "AO-1", surfaces: ["emet/src/a.ts"] },
    ]);
  });

  test("denies a reserve whose surfaces overlap a live claim of another run", async () => {
    await reserve("run-a", LIVE_MARKER_PID, "AO-1", ["emet/src/a.ts"]);
    expect(await reserve("run-b", LIVE_MARKER_PID, "AO-9", ["emet/src/**"])).toEqual({
      otherRun: "run-a",
      otherTicket: "AO-1",
      globA: "emet/src/**",
      globB: "emet/src/a.ts",
    });
    expect((await listReservations(forgeDirectory)).map((entry) => entry.ticket)).toEqual(["AO-1"]);
  });

  test("an idle claim of another run blocks too", async () => {
    await reserve("run-a", IMPOSSIBLE_PID, "AO-1", ["docs/**"]);
    expect(await reserve("run-b", process.pid, "AO-9", ["docs/x.md"], IDLE)).toMatchObject({
      otherRun: "run-a",
      otherTicket: "AO-1",
    });
  });

  test("ignores a dead claim of another run", async () => {
    await reserve("run-a", IMPOSSIBLE_PID, "AO-1", ["emet/src/a.ts"]);
    expect(await reserve("run-b", LIVE_MARKER_PID, "AO-9", ["emet/src/**"])).toBe(true);
  });

  test("ignores claims of the same run", async () => {
    await reserve("run-a", LIVE_MARKER_PID, "AO-1", ["emet/src/a.ts"]);
    expect(await reserve("run-a", LIVE_MARKER_PID, "AO-2", ["emet/src/**"])).toBe(true);
  });

  test("disjoint surfaces of another live run do not block", async () => {
    await reserve("run-a", LIVE_MARKER_PID, "AO-1", ["docs/**"]);
    expect(await reserve("run-b", LIVE_MARKER_PID, "AO-9", ["emet/src/**"])).toBe(true);
  });

  test("a reserve without surfaces behaves as before and stores none", async () => {
    await reserve("run-a", LIVE_MARKER_PID, "AO-1", ["emet/**"]);
    expect(await reserve("run-b", LIVE_MARKER_PID, "AO-9")).toBe(true);
    const stored = (await listReservations(forgeDirectory)).find(
      (entry) => entry.ticket === "AO-9",
    );
    expect(stored?.surfaces).toBeUndefined();
  });

  test("a stored claim without surfaces never blocks a later reserve with surfaces", async () => {
    await reserve("run-a", LIVE_MARKER_PID, "AO-1");
    expect(await reserve("run-b", LIVE_MARKER_PID, "AO-9", ["**"])).toBe(true);
  });

  test("rejects an empty surface list before writing anything", async () => {
    await expectRejection(reserve("run-a", LIVE_MARKER_PID, "AO-1", []), /surfaces/);
    expect(await listReservations(forgeDirectory)).toEqual([]);
  });
});

describe("parseSurfacesFlag", () => {
  test("splits on commas outside braces", () => {
    expect(parseSurfacesFlag("emet/src/{a,b}.ts,docs/**")).toEqual([
      "emet/src/{a,b}.ts",
      "docs/**",
    ]);
  });

  test("trims entries and rejects an empty list", () => {
    expect(parseSurfacesFlag(" a.ts , b/** ")).toEqual(["a.ts", "b/**"]);
    expect(() => parseSurfacesFlag(" , ")).toThrow(/--surfaces/);
  });
});

describe("claims --reserve --surfaces CLI", () => {
  let repo: string;
  let home: string;

  /** Touching r1's transcript under the fake `HOME` makes its claim idle. */
  function transcriptOf(runId: string): string {
    return path.join(home, ".claude", "projects", resolveSessionSlug(repo), `${runId}.jsonl`);
  }

  beforeEach(() => {
    repo = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-claims-cli-")));
    home = realpathSync(mkdtempSync(path.join(os.tmpdir(), "emet-claims-home-")));
    Bun.spawnSync(["git", "-C", repo, "init", "-q"]);
    copyFileSync(
      path.join(import.meta.dir, "..", "..", "emet.config.json"),
      path.join(repo, "emet.config.json"),
    );
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  function reserveCli(
    runId: string,
    ticket: string,
    surfaces: string,
  ): { exitCode: number | null; stderr: string } {
    const result = Bun.spawnSync(
      [
        "bun",
        path.join(import.meta.dir, "claims.ts"),
        "--reserve",
        ticket,
        "--run",
        runId,
        "--anchor",
        String(IMPOSSIBLE_PID),
        "--surfaces",
        surfaces,
      ],
      { cwd: repo, stdout: "pipe", stderr: "pipe", env: { ...process.env, HOME: home } },
    );
    return { exitCode: result.exitCode, stderr: result.stderr.toString() };
  }

  test("exits 1 naming the other run, ticket and both globs; succeeds once it is dead", () => {
    expect(reserveCli("r1", "CLA-1", "emet/src/a.ts").exitCode).toBe(0);
    mkdirSync(path.dirname(transcriptOf("r1")), { recursive: true });
    writeFileSync(transcriptOf("r1"), "{}\n");

    const denied = reserveCli("r2", "CLA-9", "emet/src/**");
    expect(denied.exitCode).toBe(1);
    expect(denied.stderr).toContain("run r1");
    expect(denied.stderr).toContain("CLA-1");
    expect(denied.stderr).toContain("emet/src/**");
    expect(denied.stderr).toContain("emet/src/a.ts");

    rmSync(transcriptOf("r1"));
    expect(reserveCli("r2", "CLA-9", "emet/src/**").exitCode).toBe(0);
  });
});
