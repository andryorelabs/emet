import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { CONFIG_CATALOG, findKey } from "./config-catalog";
import {
  applyPatch,
  readConfig,
  readPath,
  renderDiff,
  validateKeyValue,
  writeConfig,
  type RawConfig,
} from "./config-edit";

const BASE: RawConfig = {
  version: 1,
  repo: { trunk: "main", remote: "origin" },
  landing: { mode: "pr", extra: 1 },
  tracker: { kind: "github", transitions: { onStart: "worker" } },
  custom: { keep: true },
};

describe("applyPatch", () => {
  test("sets every catalog type and keeps unknown keys", () => {
    const result = applyPatch(BASE, {
      "repo.trunk": "develop",
      "landing.mode": "merge",
      "landing.pushSpecBranch": "false",
      "concurrency.waveSize": "3",
      "concurrency.maxLiveWorkers": "auto",
      "commands.selfCheck": "bun run check, bun run test",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(readPath(result.config, "repo.trunk")).toBe("develop");
    expect(readPath(result.config, "landing.extra")).toBe(1);
    expect(readPath(result.config, "landing.pushSpecBranch")).toBe(false);
    expect(readPath(result.config, "concurrency.waveSize")).toBe(3);
    expect(readPath(result.config, "concurrency.maxLiveWorkers")).toBe("auto");
    expect(readPath(result.config, "commands.selfCheck")).toEqual([
      "bun run check",
      "bun run test",
    ]);
    expect(readPath(result.config, "custom.keep")).toBe(true);
    expect(result.changed).toContain("repo.trunk");
    expect(readPath(BASE, "repo.trunk")).toBe("main");
  });

  test("reports no change for an identical value", () => {
    const result = applyPatch(BASE, { "repo.trunk": "main" });
    expect(result.ok && result.changed).toEqual([]);
  });

  test("lists every problem and applies nothing", () => {
    const result = applyPatch(BASE, {
      "tracker.kind": "nope",
      "nope.key": "x",
      "concurrency.waveSize": "0",
      "landing.pushSpecBranch": "maybe",
      "concurrency.maxLiveWorkers": "many",
      "repo.trunk": "  ",
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.errors).toHaveLength(6);
    expect(result.errors[0]).toContain("linear, github, local");
  });

  test("an empty list clears a string-list key", () => {
    const result = applyPatch(BASE, { "schema.ownedPaths": "" });
    expect(result.ok && readPath(result.config, "schema.ownedPaths")).toEqual([]);
  });
});

describe("validateKeyValue", () => {
  test("returns undefined for a valid value and a message otherwise", () => {
    const spec = findKey("landing.mode");
    expect(spec).toBeDefined();
    if (spec === undefined) return;
    expect(validateKeyValue(spec, "pr")).toBeUndefined();
    expect(validateKeyValue(spec, "x")).toContain("pr, merge");
  });

  test("every catalog example is valid", () => {
    for (const spec of CONFIG_CATALOG) expect(validateKeyValue(spec, spec.example)).toBeUndefined();
  });
});

describe("renderDiff", () => {
  test("shows only changed lines and is empty for equal configs", () => {
    const after = applyPatch(BASE, { "repo.trunk": "develop" });
    expect(after.ok).toBe(true);
    if (!after.ok) return;
    expect(renderDiff(BASE, after.config)).toBe(
      '-     "trunk": "main",\n+     "trunk": "develop",',
    );
    expect(renderDiff(BASE, BASE)).toBe("");
  });

  test("shows additions and removals of list items", () => {
    const after = applyPatch(BASE, { "schema.ownedPaths": "a,b" });
    expect(after.ok && renderDiff(BASE, after.config)).toContain('+       "a",');
    const removed = { ...BASE, landing: undefined };
    expect(renderDiff(BASE, removed)).toContain("- ");
  });
});

describe("readConfig and writeConfig", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "emet-config-edit-"));
  });
  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  test("readConfig is undefined without a file and rejects a non-object", () => {
    expect(readConfig(root)).toBeUndefined();
    writeFileSync(path.join(root, "emet.config.json"), "[]");
    expect(() => readConfig(root)).toThrow("not a JSON object");
  });

  test("writeConfig round-trips with a trailing newline", () => {
    writeConfig(root, BASE);
    const text = readFileSync(path.join(root, "emet.config.json"), "utf8");
    expect(text.endsWith("}\n")).toBe(true);
    expect(readConfig(root)).toEqual(BASE as Record<string, unknown>);
  });

  test("readPath returns undefined through a non-object", () => {
    expect(readPath(BASE, "repo.trunk.deeper")).toBeUndefined();
  });
});
