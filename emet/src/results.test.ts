import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { COMMANDS } from "./commands";
import { readContinuationCount, readResult, recordContinuation, run, writeResult } from "./results";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(path.join(os.tmpdir(), "forge-results-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("worker results", () => {
  test("round-trips a result", () => {
    writeResult(directory, "CLA-1", {
      status: "DONE",
      reportPath: ".forge/report-CLA-1.md",
      risk: "Risk: none",
    });
    expect(readResult(directory, "CLA-1")).toEqual({
      status: "DONE",
      reportPath: ".forge/report-CLA-1.md",
      risk: "Risk: none",
    });
  });

  test("rejects an unknown status", () => {
    expect(() => {
      writeResult(directory, "CLA-1", {
        // @ts-expect-error deliberately invalid status
        status: "FINE",
        reportPath: "r.md",
        risk: "Risk: none",
      });
    }).toThrow(/status/);
  });

  test("rejects a risk line that does not start with Risk:", () => {
    expect(() => {
      writeResult(directory, "CLA-1", { status: "DONE", reportPath: "r.md", risk: "none" });
    }).toThrow(/risk/i);
  });

  test("grants exactly one continuation per ticket", () => {
    expect(readContinuationCount(directory, "CLA-1")).toBe(0);
    expect(recordContinuation(directory, "CLA-1")).toEqual({ granted: true, count: 1 });
    expect(recordContinuation(directory, "CLA-1")).toEqual({ granted: false, count: 1 });
    expect(recordContinuation(directory, "CLA-2")).toEqual({ granted: true, count: 1 });
  });

  test("a continuation record never shadows the ticket result", () => {
    recordContinuation(directory, "CLA-1");
    expect(readResult(directory, "CLA-1")).toBeNull();
  });

  test("a continuation record is never a *.json file in the results directory", () => {
    recordContinuation(directory, "CLA-1");
    expect(readdirSync(directory).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  test("the results command declares --continue", () => {
    const spec = COMMANDS.find((command) => command.name === "results");
    expect(spec?.flags.map((flag) => flag.name)).toContain("--continue");
  });

  test("rejects a malformed continuation record", () => {
    writeFileSync(path.join(directory, "CLA-1.continuation"), '{"count":"two"}');
    expect(() => readContinuationCount(directory, "CLA-1")).toThrow(/malformed/);
  });

  test("results --continue grants once then exits 1", async () => {
    const logSpy = spyOn(console, "log").mockImplementation(() => undefined);
    const previousExitCode = process.exitCode;
    try {
      await run(["--run", "run-1", "--continue", "CLA-1", "--root", directory]);
      expect(logSpy).toHaveBeenLastCalledWith('{"granted":true,"count":1}');
      expect(process.exitCode).toBe(previousExitCode);
      await run(["--run", "run-1", "--continue", "CLA-1", "--root", directory]);
      expect(logSpy).toHaveBeenLastCalledWith('{"granted":false,"count":1}');
      expect(process.exitCode).toBe(1);
    } finally {
      process.exitCode = previousExitCode;
      logSpy.mockRestore();
    }
  });

  test("reading a missing result returns null", () => {
    expect(readResult(directory, "CLA-9")).toBeNull();
  });

  test("rejects a stored file that is not a JSON object", () => {
    writeFileSync(path.join(directory, "CLA-2.json"), "5");
    expect(() => readResult(directory, "CLA-2")).toThrow(/not a JSON object/);
  });

  test("rejects a stored file with an unknown status", () => {
    writeFileSync(
      path.join(directory, "CLA-3.json"),
      JSON.stringify({ status: "FINE", reportPath: "r.md", risk: "Risk: none" }),
    );
    expect(() => readResult(directory, "CLA-3")).toThrow(/invalid status "FINE"/);
  });

  test("rejects a stored file whose report path or risk is not a string", () => {
    writeFileSync(
      path.join(directory, "CLA-4.json"),
      JSON.stringify({ status: "DONE", reportPath: 1, risk: "Risk: none" }),
    );
    expect(() => readResult(directory, "CLA-4")).toThrow(/must be strings/);
  });

  test("rejects an empty report path", () => {
    expect(() => {
      writeResult(directory, "CLA-5", { status: "DONE", reportPath: "  ", risk: "Risk: none" });
    }).toThrow(/report path is empty/);
  });

  test("rejects ticket ids that escape the directory", () => {
    expect(() => readResult(directory, "../x")).toThrow(/ticket/);
  });
});
