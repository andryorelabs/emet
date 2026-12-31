import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { findCommand } from "./commands";
import { unknownFlags } from "./flags";
import { handoffTemplate } from "./handoff";
import { present } from "./present";
import { BROWSER_AXIS_PROMPT } from "./review-run";
import { parseTickets, validatePlan } from "./validate";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const AGENTS_DIRECTORY = join(REPO_ROOT, "agents");

/**
 * Byte ceilings, measured on trunk after wave 4 plus ~4% headroom. Raising one
 * is a reviewed decision: edit the number here, in the same PR as the growth.
 */
const BYTE_CEILINGS: Readonly<Record<string, number>> = {
  "commands/doctor.md": 570,
  "commands/init.md": 570,
  "commands/run.md": 10070,
  "commands/setup.md": 1150,
  "emet/reference/incidents.md": 12950,
  "emet/reference/phases-1-5.md": 13060,
  "emet/reference/phases-quick.md": 2100,
  "emet/reference/phases-6-7-dispatch.md": 11740,
  "emet/reference/phases-direct.md": 2750,
  "emet/reference/phases-polish.md": 3800,
  "emet/reference/phases-8-landing.md": 9350,
  "emet/reference/phases-8-spec-landing.md": 4470,
  "emet/reference/living-specs.md": 1330,
  "emet/reference/phases-8-review.md": 10980,
  "emet/reference/phases-9-handoff.md": 7370,
  "emet/reference/reviewer-prompt.md": 4920,
  "emet/reference/tracker-github.md": 3930,
  "emet/reference/tracker-linear.md": 6180,
  "emet/reference/tracker-local.md": 1870,
  "emet/reference/worker-prompt.md": 8810,
  "agents/emet-reviewer.md": 2360,
  "agents/emet-worker.md": 1360,
};

/**
 * Files a coordinator loads per mode (the largest `tracker-<kind>.md`
 * counted), so a prompt split cannot hide growth behind per-file ceilings.
 */
const MODE_FILES: Readonly<Record<string, readonly string[]>> = {
  default: [
    "commands/run.md",
    "emet/reference/phases-1-5.md",
    "emet/reference/phases-6-7-dispatch.md",
    "emet/reference/worker-prompt.md",
    "emet/reference/tracker-linear.md",
    "emet/reference/phases-8-review.md",
    "emet/reference/reviewer-prompt.md",
    "emet/reference/phases-8-landing.md",
    "emet/reference/phases-8-spec-landing.md",
    "emet/reference/phases-9-handoff.md",
    "emet/reference/living-specs.md",
  ],
  dispatch: [
    "commands/run.md",
    "emet/reference/phases-6-7-dispatch.md",
    "emet/reference/worker-prompt.md",
    "emet/reference/tracker-linear.md",
    "emet/reference/phases-8-review.md",
    "emet/reference/reviewer-prompt.md",
    "emet/reference/phases-8-landing.md",
    "emet/reference/phases-8-spec-landing.md",
    "emet/reference/phases-9-handoff.md",
    "emet/reference/living-specs.md",
  ],
  quick: [
    "commands/run.md",
    "emet/reference/phases-quick.md",
    "emet/reference/phases-6-7-dispatch.md",
    "emet/reference/worker-prompt.md",
    "emet/reference/tracker-linear.md",
    "emet/reference/phases-8-review.md",
    "emet/reference/reviewer-prompt.md",
    "emet/reference/phases-8-landing.md",
    "emet/reference/phases-9-handoff.md",
    "emet/reference/living-specs.md",
  ],
  direct: [
    "commands/run.md",
    "emet/reference/phases-direct.md",
    "emet/reference/phases-quick.md",
    "emet/reference/phases-6-7-dispatch.md",
    "emet/reference/worker-prompt.md",
    "emet/reference/tracker-linear.md",
    "emet/reference/phases-8-review.md",
    "emet/reference/reviewer-prompt.md",
    "emet/reference/phases-8-landing.md",
    "emet/reference/phases-9-handoff.md",
    "emet/reference/living-specs.md",
  ],
  polish: [
    "commands/run.md",
    "emet/reference/phases-polish.md",
    "emet/reference/phases-direct.md",
    "emet/reference/phases-quick.md",
    "emet/reference/phases-6-7-dispatch.md",
    "emet/reference/worker-prompt.md",
    "emet/reference/tracker-linear.md",
    "emet/reference/phases-8-review.md",
    "emet/reference/reviewer-prompt.md",
    "emet/reference/phases-8-landing.md",
    "emet/reference/phases-9-handoff.md",
    "emet/reference/living-specs.md",
  ],
};

const MODE_CEILINGS: Readonly<Record<string, number>> = {
  default: 88050,
  dispatch: 75050,
  quick: 72550,
  direct: 75250,
  polish: 79050,
};

/** Total ceiling for every `emet/templates/*.tpl` file together. */
const TEMPLATES_CEILING = 21000;

/**
 * Hard cap for every reference file, independent of its ceiling: a prompt over
 * this size is split, not given a bigger ceiling (compaction safety).
 */
const REFERENCE_HARD_CAP_BYTES = 20_000;

const PINNED_DIRECTORIES = ["emet/reference", "agents"] as const;

const BANNED_PHRASES: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: "inline `bun -e` snippet invoking claims/slots",
    pattern: /^\s*(?:\$\s*)?bun -e\b|\bbun -e\s+["'`]/m,
  },
  { label: "{{spec_summary_15_lines}} placeholder", pattern: /\{\{spec_summary_15_lines\}\}/ },
];

function listMarkdown(directory: string): string[] {
  return readdirSync(join(REPO_ROOT, directory))
    .filter((name) => name.endsWith(".md"))
    .map((name) => `${directory}/${name}`);
}

const PINNED_FILES = [
  ...listMarkdown("commands"),
  ...PINNED_DIRECTORIES.flatMap(listMarkdown),
].toSorted();

describe("prompt byte budget", () => {
  test("every prompt file has a pinned ceiling and every ceiling has a file", () => {
    expect(Object.keys(BYTE_CEILINGS).toSorted()).toEqual(PINNED_FILES);
  });

  for (const relativePath of PINNED_FILES) {
    test(`${relativePath} stays within its ceiling`, () => {
      const size = readFileSync(join(REPO_ROOT, relativePath)).byteLength;
      const ceiling = BYTE_CEILINGS[relativePath];
      expect(ceiling).toBeDefined();
      expect(size).toBeLessThanOrEqual(present(ceiling));
    });
  }
});

/**
 * Sums the byte sizes of repo files.
 * @param paths Repo-relative file paths.
 * @returns The total size in bytes.
 */
function totalBytes(paths: readonly string[]): number {
  return paths.reduce((sum, path) => sum + readFileSync(join(REPO_ROOT, path)).byteLength, 0);
}

describe("per-mode and template byte budgets", () => {
  for (const [mode, files] of Object.entries(MODE_FILES)) {
    test(`${mode} mode loads at most ${MODE_CEILINGS[mode]} bytes`, () => {
      expect(totalBytes(files)).toBeLessThanOrEqual(present(MODE_CEILINGS[mode]));
    });
  }

  test("emet/templates/*.tpl stay within their total ceiling", () => {
    const templates = readdirSync(join(REPO_ROOT, "emet/templates"))
      .filter((name) => name.endsWith(".tpl"))
      .map((name) => `emet/templates/${name}`);
    expect(templates.length).toBeGreaterThan(0);
    expect(totalBytes(templates)).toBeLessThanOrEqual(TEMPLATES_CEILING);
  });
});

describe("coordinator prompt rules", () => {
  test("run.md ends with FEATURE and the dispatch reference has no Phase 7", () => {
    const lines = readFileSync(join(REPO_ROOT, "commands/run.md"), "utf8").trimEnd().split("\n");
    expect(lines.at(-1)).toBe("FEATURE: $ARGUMENTS");
    expect(readReference("phases-6-7-dispatch.md")).not.toContain("## Phase 7");
  });

  test("worker static rules precede the ticket and allow backgrounded Bash", () => {
    const worker = readReference("worker-prompt.md");
    const rule = worker.indexOf("Background `Bash` (`run_in_background: true`) is allowed");
    expect(rule).toBeGreaterThan(-1);
    expect(rule).toBeLessThan(worker.indexOf("{{ticket_body}}"));
    const heading = worker.indexOf("\n## Ticket\n");
    expect(heading).toBeGreaterThan(-1);
    expect(heading).toBeLessThan(worker.indexOf("{{ticket_body}}"));
    expect(worker.slice(0, heading)).not.toMatch(/\{\{(ticket_|branch_name|handoff_path)/);
  });

  test("Phase 8 uses the full review-run call, the failure rule and the recheck model", () => {
    const review = readReference("phases-8-review.md").replaceAll("\n", " ");
    for (const required of [
      "--run <runId> --ticket <ticket> --package <file>",
      "continue with the Claude reviewer only",
      "models.reviewer.recheck",
      "`oversized`",
    ]) {
      expect(review).toContain(required);
    }
  });

  test("Phase 5 launches wave 1 and the background rules are stated", () => {
    expect(readReference("phases-1-5.md")).toContain("emet launch <spec-id> --wave 1");
    expect(readReference("phases-8-landing.md")).toContain("**background** Bash call");
    expect(readReference("phases-9-handoff.md")).toContain("**background** Bash call");
    expect(readReference("phases-6-7-dispatch.md")).toContain("`sleep`-poll");
  });

  test("the tracker templates point to tracker-<kind>.md", () => {
    for (const kind of ["github", "linear", "local"]) {
      const template = readFileSync(
        join(REPO_ROOT, `emet/templates/issue-tracker-${kind}.md.tpl`),
        "utf8",
      );
      expect(template).toContain(`reference/tracker-${kind}.md`);
    }
  });
});

describe("reference hard cap", () => {
  for (const relativePath of listMarkdown("emet/reference")) {
    test(`${relativePath} is at most ${REFERENCE_HARD_CAP_BYTES} bytes`, () => {
      const size = readFileSync(join(REPO_ROOT, relativePath)).byteLength;
      expect(size).toBeLessThanOrEqual(REFERENCE_HARD_CAP_BYTES);
    });
  }

  test("no ceiling for a reference file exceeds the hard cap", () => {
    for (const [relativePath, ceiling] of Object.entries(BYTE_CEILINGS)) {
      if (relativePath.startsWith("emet/reference/")) {
        expect(ceiling).toBeLessThanOrEqual(REFERENCE_HARD_CAP_BYTES);
      }
    }
  });
});

function readReference(name: string): string {
  return readFileSync(join(REPO_ROOT, "emet/reference", name), "utf8");
}

describe("living specs prompts", () => {
  test("living-specs.md states every delta rule and the exact commit message", () => {
    const content = readReference("living-specs.md");
    for (const required of [
      "emet spec-merge --spec <id> --deltas-dir",
      "## ADDED Requirements",
      "## MODIFIED Requirements",
      "## REMOVED Requirements",
      "### Requirement: <descriptive name>",
      "#### Scenario: <name>",
      "Source: #<spec> S<n>",
      "keeps every existing scenario name",
      "docs: 📝 update living specs for spec #<id>",
      "fix the deltas once and rerun",
    ]) {
      expect(content).toContain(required);
    }
  });

  test("phases-8-review.md sends the last wave to living-specs.md", () => {
    expect(readReference("phases-8-review.md")).toContain("living-specs.md");
  });

  for (const name of ["phases-8-landing.md", "phases-8-spec-landing.md"]) {
    test(`${name} does not run spec-merge after a merge`, () => {
      expect(readReference(name)).not.toContain("spec-merge");
    });
  }
});

describe("memory prompts", () => {
  test("phases 1, 9 and quick run the memory commands", () => {
    expect(readReference("phases-1-5.md")).toContain("emet memory search --json");
    expect(readReference("phases-9-handoff.md")).toContain("emet memory save --json");
    expect(readReference("phases-quick.md")).toContain("emet memory save --json");
  });

  test("no worker prompt mentions emet memory", () => {
    expect(readReference("worker-prompt.md")).not.toContain("emet memory");
    expect(readReference("phases-6-7-dispatch.md")).not.toContain("emet memory");
    for (const agent of readdirSync(AGENTS_DIRECTORY)) {
      expect(readFileSync(join(AGENTS_DIRECTORY, agent), "utf8")).not.toContain("emet memory");
    }
  });
});

describe("quick run prompts", () => {
  test("phases-quick.md states the quick steps", () => {
    const content = readReference("phases-quick.md");
    for (const required of [
      "emet approve --run",
      "--quick",
      "emet assess --base <trunk> --head <integration branch> --run <runId> --quick",
      "living-specs.md",
      "emet gate",
      "Never run `emet chain`",
      "`--draft` or `--dispatch`",
      "`--no-promote` is accepted",
    ]) {
      expect(content).toContain(required);
    }
  });

  test("run.md lists --quick and the fast path writes one folded ticket", () => {
    expect(readFileSync(join(REPO_ROOT, "commands/run.md"), "utf8")).toContain(
      "**`--quick <feature>`**",
    );
    expect(readReference("phases-1-5.md")).toContain("write one ticket marked `folded`");
  });
});

describe("direct route prompts", () => {
  test("phases-direct.md keeps every gate of a quick run without a worker", () => {
    const content = readReference("phases-direct.md").replaceAll(/\s+/g, " ");
    for (const required of [
      "emet approve --run",
      "--quick",
      "emet claims --reserve",
      "dispatch/<ticket>.json",
      "emet verify",
      "--run <runId> --quick",
      "fresh reviewer",
      "emet gate",
      "sizing.inlineMaxLines",
      "Never run `emet chain`",
    ]) {
      expect(content).toContain(required);
    }
  });

  test("run.md offers --direct and proposes a route", () => {
    expect(read("commands/run.md")).toContain("**`--direct <feature>`**");
    expect(read("commands/run.md")).toContain("**Route.**");
    expect(readReference("phases-1-5.md")).toContain("**Route**");
    expect(readReference("phases-quick.md")).toContain("phases-direct.md");
  });
});

describe("polish route prompts", () => {
  test("run.md offers --polish, only by its flag", () => {
    const run = read("commands/run.md").replaceAll(/\s+/g, " ");
    expect(run).toContain("**`--polish`**");
    expect(run).toContain("emet/reference/phases-polish.md");
    expect(run).toContain("rejected with `--quick`, `--direct`, `--draft` or `--dispatch`");
    expect(run).toContain("A Polish run starts only with `--polish`");
  });

  test("phases-polish.md collects requests and lands them on one approval", () => {
    const content = readReference("phases-polish.md").replaceAll(/\s+/g, " ");
    for (const required of [
      "plan mode",
      "dirty checkout",
      "rejected with `--quick`, `--direct`, `--draft` or `--dispatch`, naming both flags",
      "`--no-promote` is accepted",
      "verify.browser.startCommand",
      ".emet/runs/<runId>/polish.md",
      "new dependency",
      "`GLOSSARY.md`",
      "sizing.inlineMaxLines",
      "create no issue",
      "`tdd` skill only when behaviour changes",
      "10 requests or 500 new lines",
      "commands.selfCheck",
      "EnterPlanMode",
      "ExitPlanMode",
      "git revert",
      "`folded`",
      "commit.trailer",
      "emet approve --run spec<spec-id> --spec <file> --tickets <file> --quick",
      "steps 2, 3 and 5-9 of `phases-direct.md`",
      "High-risk Stop",
      "files in `.emet/runs/<runId>/`",
    ]) {
      expect(content).toContain(required);
    }
  });
});

describe("retired phrases", () => {
  for (const relativePath of PINNED_FILES) {
    test(`${relativePath} has no retired phrase`, () => {
      const content = readFileSync(join(REPO_ROOT, relativePath), "utf8");
      const hits = BANNED_PHRASES.filter(({ pattern }) => pattern.test(content)).map(
        ({ label }) => label,
      );
      expect(hits).toEqual([]);
    });
  }

  test("the ban patterns still catch what they target", () => {
    const [inlineSnippet, placeholder] = BANNED_PHRASES;
    expect(
      present(inlineSnippet).pattern.test("run bun -e \"import { reserve } from './claims'\""),
    ).toBe(true);
    expect(present(inlineSnippet).pattern.test("```\nbun -e console.log(1)\n```")).toBe(true);
    expect(
      present(inlineSnippet).pattern.test("never call it through an inline `bun -e` snippet"),
    ).toBe(false);
    expect(present(placeholder).pattern.test("{{spec_summary_15_lines}}")).toBe(true);
  });
});

function read(relativePath: string): string {
  return readFileSync(join(REPO_ROOT, relativePath), "utf8");
}

describe("browser verification prompts", () => {
  test("the reviewer prompt carries the Browser axis behind {{browser_verify}}", () => {
    const reviewer = read("emet/reference/reviewer-prompt.md");
    expect(reviewer).toContain("{{browser_verify}}");
    expect(reviewer).toContain("agent-browser skills get core");
    expect(reviewer).toContain("--session review-{{run_id}}");
    expect(reviewer).toContain("verification-gap");
  });

  test("the review-run constant equals the fenced Browser axis block", () => {
    const reviewer = read("emet/reference/reviewer-prompt.md");
    const fenced = /## Browser axis text[\s\S]*?```\n([\s\S]*?)\n```/.exec(reviewer);
    expect(fenced?.[1]).toBe(BROWSER_AXIS_PROMPT);
  });

  test("the closeout fills {{browser_verify}} only on browserVerify.run: true", () => {
    const closeout = read("emet/reference/phases-8-review.md");
    expect(closeout).toContain("{{browser_verify}}");
    expect(closeout).toContain("browserVerify.run: true");
  });

  test("the worker prompt has the optional browser line", () => {
    const worker = read("emet/reference/worker-prompt.md");
    expect(worker).toContain("Optional:");
    expect(worker).toContain("--session <ticket>");
  });

  test("no prompt pins an agent-browser version", () => {
    for (const path of listMarkdown("emet/reference")) {
      expect(read(path)).not.toMatch(/agent-browser@/);
    }
  });
});

describe("coverage and user option prompts", () => {
  test("the reviewer prompt asks for the Coverage verdicts file, not prose verdicts", () => {
    const reviewer = read("emet/reference/reviewer-prompt.md");
    expect(reviewer).toContain(".emet/coverage-{{run_id}}.json");
    expect(reviewer).not.toContain("S<n>: met | partial | unmet");
    expect(reviewer).toContain("userOption");
    expect(reviewer).toContain('"s"');
  });

  test("the reviewer agent names the Coverage verdicts file", () => {
    const agent = read("agents/emet-reviewer.md");
    expect(agent).toContain(".emet/coverage-<runId>.json");
    expect(agent).toContain("userOption");
  });

  test("Phase 8 records findings with --base and coverage with --expect", () => {
    const review = read("emet/reference/phases-8-review.md");
    expect(review).toContain("--findings <f> --base <trunk>");
    expect(review).toContain("--coverage <f> --expect");
    expect(review).toContain("pre-existing");
  });

  test("Phase 2 marks user option requirements", () => {
    expect(read("emet/reference/phases-1-5.md")).toContain("(user option)");
  });
});

describe("dual review dispatch", () => {
  test("phases-8-review.md runs both reviewers on dualReview.run and merges", () => {
    const review = readReference("phases-8-review.md");
    for (const required of [
      "dualReview.run: true",
      "emet review-run --run <runId>",
      "emet review --merge <claude.json> <codex.json>",
      'agreement: "single"',
      "emet review --rule",
      "Only the Claude reviewer's coverage",
    ]) {
      expect(review).toContain(required);
    }
  });
});

/**
 * Reads one frontmatter field of an agent file as a trimmed list.
 * @param agent The agent file name under `agents/`.
 * @param field The frontmatter key.
 * @returns The comma-separated values of the field.
 */
function agentToolList(agent: string, field: string): string[] {
  const text = readFileSync(join(AGENTS_DIRECTORY, agent), "utf8");
  const line = text.split("\n").find((candidate) => candidate.startsWith(`${field}:`));
  return (line ?? "")
    .slice(field.length + 1)
    .split(",")
    .map((tool) => tool.trim())
    .filter((tool) => tool !== "");
}

describe("subagent tool allowlists", () => {
  test("the worker allows only local tools and no Artifact, firecrawl or MCP tool", () => {
    const tools = agentToolList("emet-worker.md", "tools");
    expect(tools.toSorted()).toEqual(
      [
        "Bash",
        "Edit",
        "Glob",
        "Grep",
        "LSP",
        "Read",
        "SendMessage",
        "Skill",
        "ToolSearch",
        "Write",
      ].toSorted(),
    );
    expect(tools.some((tool) => /^(?:mcp__|Artifact)/.test(tool))).toBe(false);
    expect(agentToolList("emet-worker.md", "disallowedTools")).toEqual(["Agent", "mcp__engram__*"]);
  });

  test("the reviewer is read-only and cannot call Agent or engram", () => {
    expect(agentToolList("emet-reviewer.md", "tools").toSorted()).toEqual(
      ["Bash", "Glob", "Grep", "Read"].toSorted(),
    );
    const denied = agentToolList("emet-reviewer.md", "disallowedTools");
    for (const tool of ["Agent", "mcp__engram__*", "Edit", "Write", "NotebookEdit"]) {
      expect(denied).toContain(tool);
    }
  });
});

/**
 * The `emet ...` invocations a prompt names, in code spans and fenced blocks.
 * @param markdown The prompt text.
 * @returns Each invocation on one line.
 */
function namedCommands(markdown: string): string[] {
  const fence = /^[ \t]*```[^\n]*\n([\s\S]*?)^[ \t]*```/gm;
  const fenced = [...markdown.matchAll(fence)].flatMap((match) => present(match[1]).split("\n"));
  const prose = markdown.replaceAll(fence, "");
  const spans = [...prose.matchAll(/`([^`]+)`/g)].map((match) =>
    present(match[1]).replaceAll(/\s+/g, " "),
  );
  return [...fenced, ...spans]
    .map((text) => text.trim())
    .filter((text) => text.startsWith("emet "));
}

/**
 * Checks one invocation against the command registry.
 * @param invocation The command line as the prompt writes it.
 * @returns Why the CLI would reject it, or `undefined`.
 */
function rejection(invocation: string): string | undefined {
  const [, name = "", ...argv] = invocation
    .replaceAll(/<[^>]*>|"[^"]*"|\{\{[^}]*\}\}/g, "value")
    .replaceAll(/[[\]]/g, "")
    .split(/\s+/);
  const command = findCommand(name);
  if (command === undefined) return `unknown command: ${invocation}`;
  const unknown = unknownFlags(command, argv);
  if (unknown.length > 0) return `unknown ${unknown.join(", ")}: ${invocation}`;
  const isUnscoped = !argv.some((token) => ["--ticket", "--run", "--spec"].includes(token));
  if (name === "review" && argv.includes("--rulings") && isUnscoped) {
    return `rulings without a scope: ${invocation}`;
  }
  return undefined;
}

describe("prompts name only commands that work", () => {
  for (const relativePath of PINNED_FILES) {
    test(`${relativePath} names commands and flags the CLI declares`, () => {
      const problems = namedCommands(read(relativePath)).map(rejection);
      expect(problems.filter((problem) => problem !== undefined)).toEqual([]);
    });
  }

  test("the check reads wrapped spans and fences, and catches bad commands", () => {
    const markdown = "Run `emet review\n--rulings`.\n\n```\nemet nope\n```\n`emet ci --bogus <n>`";
    expect(namedCommands(markdown).map(rejection)).toEqual([
      "unknown command: emet nope",
      "rulings without a scope: emet review --rulings",
      "unknown --bogus: emet ci --bogus <n>",
    ]);
  });

  test("the worker prompt carries the literal handoff template", () => {
    const fences = read("emet/reference/worker-prompt.md").matchAll(/^ *```\n([\s\S]*?)\n *```/gm);
    const blocks = [...fences].map((match) => present(match[1]).replaceAll(/^ {2}/gm, ""));
    expect(blocks).toContain(handoffTemplate());
  });

  test("the worker checks once, never runs E2E and keeps git calls simple", () => {
    const worker = read("emet/reference/worker-prompt.md").replaceAll(/\s+/g, " ");
    expect(worker).toContain("`emet self-check`");
    expect(worker).toContain("`emet handoff --check`");
    expect(worker).toContain("one simple `git` command per Bash call");
    expect(worker).not.toContain("before each E2E run");
    expect(worker).not.toMatch(/git [^`]*(?:;|&&|\$\()[^`]*git /);
  });

  test("reviewers stop only their own processes and restore tracked files", () => {
    for (const path of ["emet/reference/reviewer-prompt.md", "agents/emet-reviewer.md"]) {
      const reviewer = read(path).replaceAll(/\s+/g, " ");
      expect(reviewer).toContain("Stop only processes you started");
      expect(reviewer).toContain("restore any tracked file");
    }
  });

  test("the dispatch phase states one baseline rule and waits for the bootstrap", () => {
    const dispatch = read("emet/reference/phases-6-7-dispatch.md").replaceAll(/\s+/g, " ");
    expect(dispatch).toContain("**Baseline rule.**");
    expect(dispatch).toContain("--post-dispatch --wait");
    expect(dispatch).toContain("emet claims --extend <ticket> --surfaces");
    expect(read("emet/reference/worker-prompt.md")).not.toContain("is your `git rev-parse HEAD`");
  });

  test("a failure is compared with trunk before a fix round", () => {
    for (const name of ["phases-8-review.md", "phases-8-spec-landing.md"]) {
      expect(readReference(name).replaceAll(/\s+/g, " ")).toMatch(
        /compare (?:it|the failure) with trunk/i,
      );
    }
  });

  test("the tickets.json example in Phase 3 passes emet validate", () => {
    const example = /```json\n([\s\S]*?)```/.exec(readReference("phases-1-5.md"));
    const tickets = parseTickets(JSON.parse(present(example?.[1])));
    const specMarkdown = "- **S1**: parses. Scenario: WHEN a THEN b.";
    expect(validatePlan({ specMarkdown, tickets }).findings).toEqual([]);
  });

  test("surfaces come from rg and Linear has a linear-gql fallback", () => {
    expect(readReference("phases-1-5.md")).toContain("Derive the globs from `rg`");
    expect(readReference("tracker-linear.md")).toContain("linear-gql '");
  });
});
