import { describe, expect, test } from "bun:test";

import {
  askInitQuestions,
  equivalentCommand,
  splitList,
  summarizeAnswers,
  type InitAnswers,
} from "./init-wizard";
import { CANCELLED, type PromptAdapter } from "./prompt";

const DETECTED: InitAnswers = {
  tracker: "github",
  linearTeam: "ENG",
  linearProject: "repo",
  trunk: "main",
  checkCommands: ["bun run check"],
  afterSpec: "none",
  schemaPaths: [],
};

interface Scripted {
  readonly adapter: PromptAdapter;
  readonly asked: string[];
}

function scripted(answers: Readonly<Record<string, unknown>>, cancelAt?: string): Scripted {
  const asked: string[] = [];
  const answer = (key: string, fallback: unknown): unknown => {
    asked.push(key);
    if (key === cancelAt) return CANCELLED;
    return key in answers ? answers[key] : fallback;
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a scripted stand-in for the adapter
  const adapter = {
    mode: "clack",
    text: (options: { flag: string; defaultValue?: string }) =>
      Promise.resolve(answer(options.flag, options.defaultValue ?? "")),
    select: (options: { flag: string; initialValue?: string }) =>
      Promise.resolve(answer(options.flag, options.initialValue)),
    confirm: (options: { flag: string; initialValue?: boolean }) =>
      Promise.resolve(answer(`confirm:${options.flag}`, options.initialValue)),
    note: () => Promise.resolve(),
    group: () => Promise.resolve(CANCELLED),
    close: () => undefined,
  } as unknown as PromptAdapter;
  return { adapter, asked };
}

describe("askInitQuestions", () => {
  test("accepting every default returns the detected values", async () => {
    const { adapter, asked } = scripted({});
    expect(await askInitQuestions(DETECTED, adapter)).toEqual({
      ...DETECTED,
      linearTeam: null,
      linearProject: null,
    });
    expect(asked).toEqual([
      "--tracker",
      "--trunk",
      "--check-cmd",
      "--after-spec",
      "confirm:--schema-paths",
    ]);
  });

  test("a Linear tracker asks the team and project", async () => {
    const { adapter, asked } = scripted({ "--tracker": "linear", "--linear-team": " OPS " });
    const result = await askInitQuestions(DETECTED, adapter);
    expect(result).toMatchObject({ tracker: "linear", linearTeam: "OPS", linearProject: "repo" });
    expect(asked).toContain("--linear-project");
  });

  test("a flag answer is not asked", async () => {
    const { adapter, asked } = scripted({});
    const result = await askInitQuestions(DETECTED, adapter, {
      tracker: "local",
      trunk: "develop",
      checkCommands: [],
      afterSpec: "release",
      schemaPaths: ["db/"],
    });
    expect(result).toMatchObject({ tracker: "local", trunk: "develop", schemaPaths: ["db/"] });
    expect(asked).toEqual([]);
  });

  test("shared schema files ask for their paths", async () => {
    const { adapter } = scripted({
      "confirm:--schema-paths": true,
      "--schema-paths": "a.sql, b/",
      "--check-cmd": "x; y",
    });
    const result = await askInitQuestions(DETECTED, adapter);
    expect(result).toMatchObject({ schemaPaths: ["a.sql", "b/"], checkCommands: ["x", "y"] });
  });

  test("a cancel at any question cancels everything", async () => {
    const keys = [
      "--tracker",
      "--linear-team",
      "--linear-project",
      "--trunk",
      "--check-cmd",
      "--after-spec",
      "confirm:--schema-paths",
      "--schema-paths",
    ];
    const results = await Promise.all(
      keys.map((key) => {
        const { adapter } = scripted(
          { "--tracker": "linear", "confirm:--schema-paths": true },
          key,
        );
        return askInitQuestions(DETECTED, adapter);
      }),
    );
    expect(results.every((result) => result === CANCELLED)).toBe(true);
  });
});

describe("summary and equivalent command", () => {
  const answers: InitAnswers = {
    tracker: "linear",
    linearTeam: "ENG",
    linearProject: "My App",
    trunk: "develop",
    checkCommands: ["bun run check", "bun test"],
    afterSpec: "promote",
    schemaPaths: ["a.sql", "b/"],
  };

  test("the equivalent command repeats every answer and quotes what needs it", () => {
    expect(equivalentCommand(answers)).toBe(
      "emet init --tracker linear --linear-team ENG --linear-project 'My App' --trunk develop --check-cmd 'bun run check' --check-cmd 'bun test' --after-spec promote --schema-paths a.sql,b/ --yes",
    );
    const bare = { ...answers, linearTeam: null, linearProject: null };
    expect(equivalentCommand({ ...bare, schemaPaths: [], checkCommands: [] })).toBe(
      "emet init --tracker linear --trunk develop --after-spec promote --yes",
    );
  });

  test("the summary lists one line per answer", () => {
    expect(summarizeAnswers(answers)).toContain("Linear project: My App");
    const bare = summarizeAnswers({
      ...answers,
      tracker: "local",
      linearTeam: null,
      linearProject: null,
      checkCommands: [],
      schemaPaths: [],
    });
    expect(bare).toContain("Check commands: none");
    expect(bare).toContain("Shared schema paths: none");
  });

  test("shell quoting escapes a single quote", () => {
    expect(equivalentCommand(answers, ["--force", "--dry-run"])).toMatch(
      / --force --dry-run --yes$/,
    );
    expect(equivalentCommand({ ...answers, trunk: "it's" })).toContain(String.raw`'it'\''s'`);
  });

  test("splitList trims and drops empties", () => {
    expect(splitList(" a, ,b ", ",")).toEqual(["a", "b"]);
  });
});
