import { describe, expect, test } from "bun:test";

import { COMMANDS, findCommand, type CommandSpec } from "./commands";
import {
  commandHelpData,
  renderCommandHelp,
  renderRootHelp,
  rootHelpData,
  suggestCommand,
} from "./help";
import type { Mode } from "./mode";

const PLAIN: Mode = {
  interactive: false,
  format: "text",
  color: false,
  consent: "refuse",
  agent: null,
};

function required(name: string): CommandSpec {
  const spec = findCommand(name);
  if (spec === undefined) throw new Error(`${name} is not registered`);
  return spec;
}

describe("renderRootHelp", () => {
  test("groups human commands in task order and hides plumbing", () => {
    const help = renderRootHelp(COMMANDS, PLAIN);
    expect(help.indexOf("Set up")).toBeLessThan(help.indexOf("Work"));
    expect(help.indexOf("Work")).toBeLessThan(help.indexOf("Maintain"));
    expect(help).toContain("  init ");
    expect(help).not.toContain("  claims ");
    expect(help).not.toContain("Plumbing");
  });

  test("shows examples and ends with the help --all hint and the docs link", () => {
    const lines = renderRootHelp(COMMANDS, PLAIN).trimEnd().split("\n");
    expect(lines).toContain("  emet init");
    expect(lines.at(-2)).toContain("emet help --all");
    expect(lines.at(-1)).toBe("Docs: https://emet.andryore.dev");
  });

  test("--all adds the plumbing section", () => {
    const help = renderRootHelp(COMMANDS, PLAIN, true);
    expect(help).toContain("Plumbing");
    expect(help).toContain("  claims ");
    expect(help).not.toContain("Run `emet help --all`");
  });

  test("bolds headings only when color is on", () => {
    expect(renderRootHelp(COMMANDS, { ...PLAIN, color: true })).toContain(
      "\u001B[1mWork\u001B[22m",
    );
    expect(renderRootHelp(COMMANDS, PLAIN)).not.toContain("\u001B");
  });

  test("skips a group with no visible command", () => {
    const only = COMMANDS.filter((spec) => spec.group === "setup");
    expect(renderRootHelp(only, PLAIN)).not.toContain("Maintain");
  });
});

describe("renderCommandHelp", () => {
  test("describes flags, allowed values, positionals and examples", () => {
    const help = renderCommandHelp(required("init"));
    expect(help).toContain("usage: emet init [flags]");
    expect(help).toContain("--tracker <linear|github|local>");
    expect(help).toContain("--check-cmd <value>");
    expect(help).toContain("examples:");
    const launch = renderCommandHelp(required("launch"));
    expect(launch).toContain("usage: emet launch <spec-id> [flags]");
    expect(launch).toContain("arguments:");
    expect(renderCommandHelp(required("doctor"))).toContain("[<path>]");
  });

  test("lists the global flags a command does not declare itself", () => {
    const help = renderCommandHelp(required("handoff"));
    expect(help).toContain("--no-color");
    const json = renderCommandHelp(required("insights"));
    expect(json.match(/^ {2}--json/gm)).toHaveLength(1);
  });

  test("a command with no flags and no examples prints neither section header oddly", () => {
    const bare: CommandSpec = {
      name: "bare",
      summary: "a bare command",
      flags: [{ name: "--x", value: false }],
      run: () => Promise.resolve(),
    };
    const help = renderCommandHelp(bare);
    expect(help).not.toContain("examples:");
    expect(help).toContain("--x");
    expect(renderCommandHelp({ ...bare, flags: [] })).toContain("usage: emet bare\n");
  });
});

describe("help data", () => {
  test("command data carries the same text and every flag", () => {
    const spec = required("init");
    const data = commandHelpData(spec);
    expect(data.usage).toBe(renderCommandHelp(spec));
    expect(data.flags).toHaveLength(spec.flags.length);
    expect(data.name).toBe("init");
  });

  test("root data lists hidden commands only with all", () => {
    const visible = JSON.stringify(rootHelpData(COMMANDS, PLAIN).commands);
    const everything = rootHelpData(COMMANDS, PLAIN, true).commands;
    expect(visible).not.toContain('"claims"');
    expect(everything).toHaveLength(COMMANDS.length);
  });
});

describe("suggestCommand", () => {
  test("returns the closest command first", () => {
    expect(suggestCommand("doctr", COMMANDS)[0]).toBe("doctor");
    expect(suggestCommand("statsu", COMMANDS)).toContain("status");
  });

  test("returns at most three names", () => {
    expect(suggestCommand("re", COMMANDS).length).toBeLessThanOrEqual(3);
  });

  test("returns nothing for input far from every command", () => {
    expect(suggestCommand("zzzzzzzzzz", COMMANDS)).toEqual([]);
  });

  test("a prefix qualifies", () => {
    expect(suggestCommand("materialize", COMMANDS)).toContain("materialize-log");
  });
});
