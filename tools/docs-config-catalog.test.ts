import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { CONFIG_CATALOG } from "../emet/src/config-catalog";

const DOCS_FILE = join(import.meta.dir, "..", "docs", "reference", "configuration.md");
const SECTION_PATTERN = /^## (.+)$/gm;

/** The text of each `## ` section of the page, keyed by its heading. */
function sectionsByHeading(text: string): Map<string, string> {
  const headings = [...text.matchAll(SECTION_PATTERN)];
  return new Map(
    headings.flatMap((match, index) => {
      const heading = match[1];
      if (heading === undefined) return [];
      const start = match.index + match[0].length;
      const end = headings[index + 1]?.index ?? text.length;
      return [[heading, text.slice(start, end)] as const];
    }),
  );
}

describe("configuration reference against the config catalog", () => {
  const text = readFileSync(DOCS_FILE, "utf8");
  const sections = sectionsByHeading(text);

  test.each(CONFIG_CATALOG.map((spec) => spec.path))("documents %s", (path) => {
    const [sectionName = "", ...rest] = path.split(".");
    const section = sections.get(sectionName);
    expect(section, `docs section "## ${sectionName}" is missing`).toBeDefined();
    const leaf = rest.join(".");
    const documented = [leaf, path].some((name) => section?.includes(`\`${name}\``) === true);
    expect(documented, `"${path}" is not documented under "## ${sectionName}"`).toBe(true);
  });

  test.each(CONFIG_CATALOG.map((spec) => [spec.path, spec.docs] as const))(
    "%s links to an existing section",
    (_path, docs) => {
      const anchor = docs.split("#")[1] ?? "";
      expect(sections.has(anchor), `no "## ${anchor}" section for ${docs}`).toBe(true);
    },
  );

  test("describes the config editor commands", () => {
    for (const phrase of ["emet config explain", "emet config set", "emet config get"]) {
      expect(text).toContain(phrase);
    }
  });
});
