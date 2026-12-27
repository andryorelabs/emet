import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";

import { DEFAULT_FORGE_CONFIG } from "./config";
import { CONFIG_CATALOG, SECTIONS, findKey, sectionOf, type ConfigKeySpec } from "./config-catalog";

const DOCS_FILE = path.join(import.meta.dir, "..", "..", "docs", "reference", "configuration.md");
const DOCS_TEXT = readFileSync(DOCS_FILE, "utf8");

function readDefault(spec: ConfigKeySpec): unknown {
  let node: unknown = DEFAULT_FORGE_CONFIG;
  for (const segment of spec.path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = Reflect.get(node, segment);
  }
  return node;
}

describe("CONFIG_CATALOG", () => {
  test("every key has an explanation, an effect, a label, an example and a docs link", () => {
    for (const spec of CONFIG_CATALOG) {
      expect(spec.label.trim(), spec.path).not.toBe("");
      expect(spec.explanation.trim(), spec.path).not.toBe("");
      expect(spec.effect.trim(), spec.path).not.toBe("");
      expect(spec.example.trim(), spec.path).not.toBe("");
      expect(spec.docs.trim(), spec.path).not.toBe("");
    }
  });

  test("paths are unique and every section has a key", () => {
    const paths = CONFIG_CATALOG.map((spec) => spec.path);
    expect(new Set(paths).size).toBe(paths.length);
    for (const section of SECTIONS) {
      expect(
        CONFIG_CATALOG.some((spec) => spec.section === section),
        section,
      ).toBe(true);
    }
  });

  test("enum keys list their allowed values, and default and example are among them", () => {
    for (const spec of CONFIG_CATALOG.filter((entry) => entry.type === "enum")) {
      expect(spec.values?.length ?? 0, spec.path).toBeGreaterThan(0);
      expect(spec.values, spec.path).toContain(spec.example);
      if (typeof spec.default === "string") expect(spec.values, spec.path).toContain(spec.default);
    }
  });

  test("defaults match DEFAULT_FORGE_CONFIG where the config declares one", () => {
    for (const spec of CONFIG_CATALOG) {
      const declared = readDefault(spec);
      if (declared !== undefined) expect(spec.default, spec.path).toEqual(declared);
    }
  });

  test("the default type matches the declared type", () => {
    for (const spec of CONFIG_CATALOG) {
      if (spec.default === null) continue;
      if (spec.type === "string-list") expect(Array.isArray(spec.default), spec.path).toBe(true);
      else if (spec.type === "boolean") expect(typeof spec.default, spec.path).toBe("boolean");
      else if (spec.type === "number") expect(typeof spec.default, spec.path).toBe("number");
      else if (spec.type === "number-or-keyword") {
        expect(spec.default, spec.path).toBe("auto");
        expect(spec.values, spec.path).toContain("auto");
        expect(Number.isInteger(Number(spec.example)), spec.path).toBe(true);
      } else expect(typeof spec.default, spec.path).toBe("string");
    }
  });

  test("docs links point at an existing heading of configuration.md", () => {
    for (const spec of CONFIG_CATALOG) {
      const [page, anchor] = spec.docs.split("#");
      expect(page, spec.path).toBe("docs/reference/configuration.md");
      expect(DOCS_TEXT, spec.path).toContain(`\n## ${anchor}\n`);
    }
  });

  test("docs/reference/configuration.md documents every catalog key", () => {
    for (const spec of CONFIG_CATALOG) {
      const [anchor = "", ...rest] = spec.path.split(".");
      const heading = DOCS_TEXT.indexOf(`\n## ${anchor}\n`);
      expect(heading, `${spec.path} heading`).toBeGreaterThanOrEqual(0);
      const next = DOCS_TEXT.indexOf("\n## ", heading + 1);
      const body = DOCS_TEXT.slice(heading, next === -1 ? undefined : next);
      expect(body, spec.path).toContain(`\`${rest.join(".")}\``);
    }
  });
});

describe("findKey and sectionOf", () => {
  test("offer the irreversible-change hold as a landing boolean that is on by default", () => {
    expect(findKey("landing.holdIrreversible")).toMatchObject({
      section: "landing",
      type: "boolean",
      default: true,
    });
  });

  test("find a catalog key and its section", () => {
    expect(findKey("tracker.kind")?.type).toBe("enum");
    expect(sectionOf("landing.unit")).toBe("landing");
    expect(sectionOf("commands.selfCheck")).toBe("selfCheck");
  });

  test("return undefined for a path outside the catalog", () => {
    expect(findKey("tracker.nope")).toBeUndefined();
    expect(sectionOf("tracker")).toBeUndefined();
  });
});
