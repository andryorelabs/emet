import { commandOutcomes, exitCodes } from "./exit-codes";

/** One flag a command accepts; `value` is true when the next token is its value. */
export interface FlagSpec {
  name: string;
  value: boolean;
  /** What the flag does; the drift test fails when a registered flag has none. */
  description?: string;
  /** The allowed values of a value flag, when it takes a closed set. */
  values?: readonly string[];
}

/** One positional argument a command reads. */
interface PositionalSpec {
  name: string;
  description: string;
  required: boolean;
}

/** The task group root help files a command under. */
export type CommandGroup = "setup" | "work" | "maintain";

/** One CLI command: its name, one-line summary, accepted flags and entry point. */
export interface CommandSpec {
  name: string;
  summary: string;
  flags: readonly FlagSpec[];
  /** Root help section; the drift test fails when a registered command has none. */
  group?: CommandGroup;
  /** True for plumbing that only `emet help --all` lists. */
  hidden?: boolean;
  positionals?: readonly PositionalSpec[];
  /** One to three invocations shown in the command's help. */
  examples?: readonly string[];
  // oxlint-disable-next-line typescript/no-invalid-void-type -- the ticket contract types a command as returning an exit code or nothing
  run: (argv: string[]) => Promise<number | void>;
}

const bool = (name: string, description: string): FlagSpec => ({ name, value: false, description });
const val = (name: string, description: string, values?: readonly string[]): FlagSpec =>
  values === undefined
    ? { name, value: true, description }
    : { name, value: true, description, values };

/** Commands whose module prints its own `--help`, kept so that output stays byte-identical. */
export const COMMANDS_WITH_OWN_HELP: ReadonlySet<string> = new Set([
  "launch",
  "lock-reason",
  "dispatch",
  "land",
  "map",
  "status",
]);

/** Commands that print the brand banner before running. */
export const COMMANDS_WITH_BANNER: ReadonlySet<string> = new Set(["init", "doctor"]);

async function runSelftest(): Promise<number> {
  const { isCompiledBinary } = await import("./assets");
  if (isCompiledBinary()) {
    console.error("selftest needs a source install; run emet doctor");
    return exitCodes.findings;
  }
  const cliRoot = new URL("..", import.meta.url).pathname;
  const tsconfigPath = new URL("../tsconfig.json", import.meta.url).pathname;
  const bunfigPath = new URL("../bunfig.toml", import.meta.url).pathname;
  const testRoot = new URL("../src", import.meta.url).pathname;

  /**
   * `tsc --noEmit` first: this CLI's own tsconfig sets `strict: true`, and a
   * type error no runtime test catches is what made claims.ts and slots.ts
   * require going through this dispatcher. `bunx` resolves to the
   * `typescript` devDependency `bun install` puts in this tree's node_modules.
   */
  const typecheck = Bun.spawn(["bunx", "tsc", "--noEmit", "-p", tsconfigPath], {
    cwd: cliRoot,
    stdio: ["inherit", "inherit", "inherit"],
  });
  const typecheckExitCode = await typecheck.exited;

  const test = Bun.spawn(["bun", "test", "--config", bunfigPath, testRoot], {
    stdio: ["inherit", "inherit", "inherit"],
  });
  const testExitCode = await test.exited;
  return typecheckExitCode !== 0 ? typecheckExitCode : testExitCode;
}

async function runSkillPath(argv: string[]): Promise<number> {
  const skillName = argv[0];
  if (skillName === undefined) {
    console.error("usage: emet skill-path <name>");
    return exitCodes.usage;
  }
  const { resolveSkillPath } = await import("./skills");
  const skillPath = resolveSkillPath(skillName);
  if (skillPath === null) {
    console.error(`skill not found: ${skillName}`);
    return exitCodes.findings;
  }
  console.log(skillPath);
  return exitCodes.success;
}

type ModuleName =
  | "migrate"
  | "init"
  | "doctor"
  | "preflight"
  | "claims"
  | "slots"
  | "land"
  | "specbranch"
  | "cleanup"
  | "usage"
  | "handoff"
  | "launch"
  | "lockreason"
  | "assess"
  | "status"
  | "surfaces"
  | "verify"
  | "reviewpackage"
  | "review"
  | "dispatch"
  | "review-run"
  | "approve"
  | "results"
  | "materializelog"
  | "gate"
  | "validate"
  | "specmerge"
  | "tracker"
  | "ci"
  | "chain"
  | "map"
  | "metrics"
  | "insights"
  | "runcurrent"
  | "memory"
  | "promote"
  | "deploycheck"
  | "fleet"
  | "setup"
  | "uninstall"
  | "self"
  | "whatsnew"
  | "config"
  | "selfcheck";

type ModuleRun = CommandSpec["run"];

/** Imports a command module lazily, so a command only loads the code it runs. */
async function loadRun(name: ModuleName): Promise<ModuleRun> {
  switch (name) {
    case "migrate": {
      const { run } = await import("./migrate");
      return (argv) => {
        run(argv);
        return Promise.resolve();
      };
    }
    case "init":
      return (await import("./init")).run;
    case "doctor":
      return (await import("./doctor")).run;
    case "preflight":
      return (await import("./preflight")).run;
    case "claims":
      return (await import("./claims")).run;
    case "slots":
      return (await import("./slots")).run;
    case "land":
      return (await import("./land")).run;
    case "specbranch":
      return (await import("./specbranch")).run;
    case "cleanup":
      return (await import("./cleanup")).run;
    case "usage":
      return (await import("./usage")).run;
    case "handoff":
      return (await import("./handoff")).run;
    case "launch":
      return (await import("./launch")).run;
    case "lockreason":
      return (await import("./lockreason")).run;
    case "assess":
      return (await import("./assess")).run;
    case "status":
      return (await import("./status")).run;
    case "surfaces":
      return (await import("./surfaces")).run;
    case "verify":
      return (await import("./verify")).run;
    case "reviewpackage":
      return (await import("./reviewpackage")).run;
    case "review":
      return (await import("./review")).run;
    case "dispatch":
      return (await import("./dispatch")).run;
    case "review-run":
      return (await import("./review-run")).run;
    case "approve":
      return (await import("./approve")).run;
    case "results":
      return (await import("./results")).run;
    case "materializelog":
      return (await import("./materializelog")).run;
    case "gate":
      return (await import("./gate")).run;
    case "validate":
      return (await import("./validate")).run;
    case "specmerge":
      return (await import("./specmerge")).run;
    case "tracker":
      return (await import("./tracker")).run;
    case "ci":
      return (await import("./ci")).run;
    case "chain":
      return (await import("./chain")).run;
    case "map":
      return (await import("./map")).run;
    case "metrics":
      return (await import("./metrics")).run;
    case "insights":
      return (await import("./insights")).run;
    case "runcurrent":
      return (await import("./runcurrent")).run;
    case "memory":
      return (await import("./memory")).run;
    case "promote":
      return (await import("./promote")).run;
    case "deploycheck":
      return (await import("./deploycheck")).run;
    case "fleet":
      return (await import("./fleet")).run;
    case "setup":
      return (await import("./setup")).run;
    case "uninstall":
      return (await import("./uninstall")).run;
    case "self":
      return (await import("./self")).run;
    case "config":
      return (await import("./config-cmd")).run;
    case "whatsnew":
      return (await import("./whats-new")).run;
    case "selfcheck":
      return (await import("./selfcheck")).run;
  }
  throw new Error(`unknown command module "${String(name)}"`);
}

function runModule(name: ModuleName): CommandSpec["run"] {
  return async (argv) => (await loadRun(name))(argv);
}

function runMailbox(name: "ask" | "inbox" | "reply"): CommandSpec["run"] {
  return async (argv) => {
    const { run } = await import("./mailbox");
    await run(name, argv);
  };
}

async function runGuard(): Promise<void> {
  const { run } = await import("./guard");
  await run();
}

/** Every `emet` command, with the flags its parser reads. */
export const COMMANDS: readonly CommandSpec[] = [
  {
    name: "migrate",
    summary: "rename a legacy repo to the emet names",
    group: "setup",
    hidden: false,
    flags: [bool("--dry-run", "print what would be renamed and change nothing")],
    examples: ["emet migrate --dry-run"],
    run: runModule("migrate"),
  },
  {
    name: "init",
    summary: "write emet.config.json and the docs/agents files for this repo",
    group: "setup",
    hidden: false,
    flags: [
      val("--tracker", "issue tracker the repo uses", ["linear", "github", "local"]),
      val("--linear-team", "Linear team key, for the linear tracker"),
      val("--linear-project", "Linear project name, for the linear tracker"),
      val("--trunk", "branch every wave lands on"),
      val("--check-cmd", "command that runs the repo's checks"),
      val("--after-spec", "what happens after a spec lands", ["release", "promote", "none"]),
      val("--schema-paths", "comma-separated shared schema or migration paths"),
      bool("--force", "overwrite files, keeping answers already in emet.config.json"),
      bool("--yes", "accept every detected value without asking"),
      bool("--no-input", "never ask; fail when a required value is missing"),
      bool("--dry-run", "print the files and diff and write nothing"),
    ],
    examples: [
      "emet init",
      "emet init --yes",
      "emet init --tracker github --trunk main --no-input",
    ],
    run: runModule("init"),
  },
  {
    name: "doctor",
    summary: "read-only fleet sweep, defaults to the current directory",
    group: "maintain",
    hidden: false,
    positionals: [{ name: "path", description: "repo to check, repeatable", required: false }],
    flags: [bool("--all", "check every repo in the fleet instead of the current one")],
    examples: ["emet doctor", "emet doctor --all"],
    run: runModule("doctor"),
  },
  {
    name: "preflight",
    summary: "confirm the repo is dispatch-ready",
    group: "work",
    hidden: false,
    flags: [
      val("--run", "run id to check against"),
      val("--expect", "expected value the check compares against"),
      val("--approval", "approval record to verify"),
      bool("--post-dispatch", "run the checks that only make sense after dispatch"),
      bool("--wait", "with --post-dispatch, wait for workers to bootstrap"),
    ],
    examples: ["emet preflight", "emet preflight --run <id> --post-dispatch"],
    run: runModule("preflight"),
  },
  {
    name: "skill-path",
    summary: "print the absolute SKILL.md path of a mattpocock-skills skill",
    group: "maintain",
    hidden: true,
    positionals: [{ name: "name", description: "skill name", required: true }],
    flags: [],
    examples: ["emet skill-path tdd"],
    run: runSkillPath,
  },
  {
    name: "claims",
    summary: "reserve, release, list or prune ticket claims",
    group: "work",
    hidden: true,
    flags: [
      val("--reserve", "ticket to reserve"),
      val("--release", "ticket to release"),
      val("--run", "run id that owns the claim"),
      val("--anchor", "process id that keeps the claim alive"),
      val("--extend", "ticket whose claimed surfaces to widen"),
      bool("--wait", "wait for a claim to be released"),
      val("--surfaces", "comma-separated allowed-surface globs for the claim"),
      bool("--list", "list the active claims"),
      bool("--prune", "drop claims whose run is gone"),
      bool("--dry-run", "print what would change and change nothing"),
      bool("--force", "proceed even when another run holds the claim"),
    ],
    examples: ["emet claims --list"],
    run: runModule("claims"),
  },
  {
    name: "slots",
    summary: "acquire, release or list worker slots",
    group: "work",
    hidden: true,
    flags: [
      bool("--acquire", "take a free worker slot"),
      bool("--release", "release the slots held by --run"),
      bool("--list", "list the occupied slots"),
      bool("--force", "release a slot even when its holder looks alive"),
      val("--release-index", "slot index to release"),
      val("--run", "run id that holds the slot"),
      val("--anchor", "process id that keeps the slot alive"),
      val("--ticket", "ticket the slot works on"),
    ],
    examples: ["emet slots --list"],
    run: runModule("slots"),
  },
  {
    name: "land",
    summary: "merge an integration branch into local trunk (landing.mode merge)",
    group: "work",
    hidden: true,
    flags: [
      val("--spec", "spec id the wave belongs to"),
      val("--branch", "integration branch to merge"),
      val("--tickets", "comma-separated ticket ids the wave covers"),
      val("--wave", "wave number"),
      val("--summary", "one-line summary for the merge commit"),
      val("--type", "conventional commit type for the merge commit"),
      bool("--allow-irreversible", "merge a change that is held for a person"),
    ],
    examples: ["emet land --spec 12 --branch wave-1 --tickets 13,14"],
    run: runModule("land"),
  },
  {
    name: "spec-branch",
    summary: "create, integrate waves into and inspect the spec branch (ensure|integrate|status)",
    group: "work",
    hidden: true,
    positionals: [
      {
        name: "action",
        description: "ensure, integrate, status, sync, land or abandon",
        required: true,
      },
    ],
    flags: [
      val("--spec", "spec id"),
      val("--wave", "wave number"),
      val("--branch", "integration branch to fold in"),
      val("--tickets", "comma-separated ticket ids the wave covers"),
      bool("--partial", "integrate even when some tickets did not land"),
      bool("--allow-irreversible", "merge a change that is held for a person"),
      bool("--force", "proceed past a non-fatal refusal"),
    ],
    examples: ["emet spec-branch status --spec 12"],
    run: runModule("specbranch"),
  },
  {
    name: "cleanup",
    summary: "reclaim closed or dead runs whose work landed",
    group: "maintain",
    hidden: false,
    flags: [
      val("--run", "clean up only this run"),
      bool("--all", "sweep every branch in the repo"),
      bool("--dry-run", "print what would be removed and remove nothing"),
      bool("--force", "remove even when the work has not landed"),
    ],
    examples: ["emet cleanup --dry-run", "emet cleanup --run <id>"],
    run: runModule("cleanup"),
  },
  {
    name: "usage",
    summary: "report session token usage or find stalled workers",
    group: "maintain",
    hidden: false,
    flags: [
      val("--session", "session id to report"),
      val("--file", "session transcript file to report"),
      val("--run", "run id whose workers to inspect"),
      val("--minutes", "minutes without output before a worker counts as stalled"),
      val("--tool-minutes", "minutes inside one tool call before a worker counts as stalled"),
      val("--project-dir", "project directory the sessions belong to"),
      bool("--stalled", "list stalled workers instead of token usage"),
      bool("--nudge", "message each stalled worker"),
    ],
    examples: ["emet usage --stalled --minutes 20"],
    run: runModule("usage"),
  },
  {
    name: "handoff",
    summary: "check or render a worker handoff note",
    group: "work",
    hidden: true,
    flags: [
      bool("--check", "validate a handoff note; without a path, the only .emet/handoff-*.md"),
      val("--render", "handoff note to print for the tracker"),
      val("--expect-skills", "comma-separated skills the note must report"),
    ],
    examples: ["emet handoff --check .emet/handoff-CLA-1.md"],
    run: runModule("handoff"),
  },
  {
    name: "launch",
    summary: "start a wave as a detached session and open its Orca tab",
    group: "work",
    hidden: false,
    positionals: [{ name: "spec-id", description: "spec whose wave to start", required: true }],
    flags: [val("--wave", "wave number to start")],
    examples: ["emet launch 12 --wave 1"],
    run: runModule("launch"),
  },
  {
    name: "lock-reason",
    summary: "print the git worktree lock reason a worker writes at bootstrap",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--ticket", "ticket the worker implements"),
      val("--anchor", "process id that keeps the lock alive"),
    ],
    examples: ["emet lock-reason --run <id> --ticket CLA-1"],
    run: runModule("lockreason"),
  },
  {
    name: "assess",
    summary: "classify a diff as passive, medium or high and pick the reviewer model",
    group: "work",
    hidden: true,
    flags: [
      val("--base", "base ref of the range"),
      val("--head", "head ref of the range"),
      val("--risk-line", "the worker's Risk line to weigh"),
      bool("--quick", "report quickRejected and exit 1 when the tier is high"),
      val("--run", "run id to record the tier and commits under, for the gate"),
    ],
    examples: ["emet assess --base develop --head HEAD"],
    run: runModule("assess"),
  },
  {
    name: "status",
    summary: "per-wave Working, Checking, Ready or Needs-decision as JSON plus a summary line",
    group: "work",
    hidden: false,
    flags: [
      val("--spec", "spec id to report"),
      bool("--brief", "print only the summary line"),
      bool("--compact", "print compact JSON"),
    ],
    examples: ["emet status", "emet status --spec 12 --brief"],
    run: runModule("status"),
  },
  {
    name: "surfaces",
    summary: "reject overlapping allowed-surface globs between a wave's tickets",
    group: "work",
    hidden: true,
    flags: [val("--check", "JSON file of the wave's surfaces, or - for stdin")],
    examples: ["emet surfaces --check surfaces.json"],
    run: runModule("surfaces"),
  },
  {
    name: "verify",
    summary: "post-worker enforcement check",
    group: "work",
    hidden: true,
    positionals: [{ name: "ticket", description: "ticket to verify", required: true }],
    flags: [val("--run", "run id"), val("--worktree", "worktree the worker used")],
    examples: ["emet verify CLA-1 --run <id>"],
    run: runModule("verify"),
  },
  {
    name: "review-package",
    summary: "build the review package for a commit range",
    group: "work",
    hidden: true,
    positionals: [
      { name: "base", description: "base ref of the range", required: true },
      { name: "head", description: "head ref of the range", required: true },
    ],
    flags: [
      val("--out", "directory to write the package into"),
      bool("--per-ticket", "build one package per ticket in the range"),
    ],
    examples: ["emet review-package develop HEAD"],
    run: runModule("reviewpackage"),
  },
  {
    name: "review",
    summary: "record review findings, rulings and escalations for a ticket",
    group: "work",
    hidden: true,
    flags: [
      val("--ticket", "ticket under review"),
      val("--run", "run id whose rulings to aggregate"),
      val("--spec", "spec id whose rulings to aggregate"),
      val("--head", "head ref of the reviewed range"),
      val("--round", "review round number"),
      val("--changed", "changed files the review covered"),
      val("--findings", "findings file"),
      val("--model", "reviewer model"),
      val("--rule", "rule a ruling applies"),
      val("--why", "reason for a ruling or a rejection"),
      val("--reject", "id of the finding to reject"),
      val("--cost", "token cost of the review"),
      val("--verdicts", "verdicts file"),
      val("--coverage", "coverage file"),
      val("--expect", "expected value the check compares against"),
      val("--base", "base ref of the reviewed range"),
      val("--merge", "merge base of the reviewed range"),
      bool("--rulings", "record rulings"),
      bool("--escalate", "escalate the ticket to a stronger review"),
      bool("--recheck", "recheck a previous round's findings"),
    ],
    examples: ["emet review --ticket CLA-1 --round 1"],
    run: runModule("review"),
  },
  {
    name: "dispatch",
    summary: "start a Codex worker (Codex host)",
    group: "work",
    hidden: true,
    flags: [
      val("--role", "worker role to start", ["worker"]),
      val("--run", "run id"),
      val("--ticket", "ticket the worker implements"),
      val("--prompt-file", "file holding the worker prompt"),
      val("--root", "repo root the worker runs in"),
      val("--model", "model to use instead of the configured one"),
      val("--effort", "reasoning effort to use instead of the configured one"),
      val("--timeout", "seconds before the worker is stopped"),
      bool("--wait", "wait for the worker to finish"),
    ],
    examples: ["emet dispatch --role worker --run <id> --ticket CLA-1 --prompt-file prompt.md"],
    run: runModule("dispatch"),
  },
  {
    name: "review-run",
    summary: "run a Codex review (Codex host)",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--ticket", "ticket under review"),
      val("--package", "review package to read"),
      val("--tier", "review tier", ["passive", "medium", "high"]),
      val("--coverage-out", "file to write the coverage record to"),
    ],
    examples: ["emet review-run --run <id> --ticket CLA-1 --package pkg --tier medium"],
    run: runModule("review-run"),
  },
  {
    name: "ask",
    summary: "worker mailbox: ask the coordinator, or wait for the reply",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--ticket", "ticket the worker implements"),
      val("--body", "the question to ask"),
      val("--wait", "question id to wait on"),
      val("--slice", "seconds to wait before giving up this slice"),
    ],
    examples: ['emet ask --run <id> --ticket CLA-1 --body "which file owns this?"'],
    run: runMailbox("ask"),
  },
  {
    name: "inbox",
    summary: "open worker questions as JSON",
    group: "work",
    hidden: true,
    flags: [val("--run", "run id")],
    examples: ["emet inbox --run <id>"],
    run: runMailbox("inbox"),
  },
  {
    name: "reply",
    summary: "answer a worker question",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--ticket", "ticket the question came from"),
      val("--id", "question id"),
      val("--body", "the answer"),
    ],
    examples: ['emet reply --run <id> --ticket CLA-1 --id 1 --body "use help.ts"'],
    run: runMailbox("reply"),
  },
  {
    name: "approve",
    summary: "record or check the one approval for a run",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--root", "repo root"),
      val("--spec", "spec markdown file the approval covers"),
      val("--tickets", "tickets JSON file the approval covers (default: the run's tickets.json)"),
      bool("--quick", "record a quick run, which lands per wave"),
      bool("--check", "check the approval instead of recording it"),
    ],
    examples: [
      "emet approve --run <id> --spec spec.md --tickets tickets.json",
      "emet approve --run <id> --check",
    ],
    run: runModule("approve"),
  },
  {
    name: "results",
    summary: "write or read a worker's result file",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--root", "repo root"),
      val("--write", "ticket whose result to write"),
      val("--read", "ticket whose result to read"),
      val("--continue", "ticket whose result to continue"),
      val("--status", "result status", ["DONE", "DONE_WITH_CONCERNS", "BLOCKED", "NEEDS_CONTEXT"]),
      val("--report", "report file to attach"),
      val("--risk", "the worker's Risk line"),
    ],
    examples: ["emet results --run <id> --read CLA-1"],
    run: runModule("results"),
  },
  {
    name: "materialize-log",
    summary: "record or look up the local-to-tracker ticket id map",
    group: "work",
    hidden: true,
    flags: [
      val("--run", "run id"),
      val("--root", "repo root"),
      val("--record", "local ticket id to record"),
      val("--lookup", "local ticket id to look up"),
    ],
    examples: ["emet materialize-log --run <id> --lookup local-1"],
    run: runModule("materializelog"),
  },
  {
    name: "gate",
    summary: "merge, hold, chain or stop decision as JSON",
    group: "work",
    hidden: true,
    positionals: [{ name: "ticket", description: "ticket to decide on", required: true }],
    flags: [
      val("--run", "run id"),
      val("--tier", "review tier"),
      val("--env-exit", "exit code of the environment check"),
      val("--env-output", "output of the environment check"),
      val("--attempts", "attempts used so far"),
      val("--ci", "CI result"),
      val("--integration", "integration branch"),
      val("--waves-remaining", "waves still to run"),
      bool("--no-record", "decide without writing the decision to the journal"),
    ],
    examples: ["emet gate CLA-1 --run <id>"],
    run: runModule("gate"),
  },
  {
    name: "self-check",
    summary: "run commands.selfCheck once and print only the failures",
    group: "work",
    hidden: true,
    flags: [bool("--json", "print the result as JSON")],
    examples: ["emet self-check", "emet self-check --json"],
    run: runModule("selfcheck"),
  },
  {
    name: "validate",
    summary: "validate a spec's requirements against its tickets",
    group: "work",
    hidden: true,
    flags: [
      val("--spec", "spec id to read from the tracker"),
      val("--file", "plan JSON, or a markdown spec when --tickets is given"),
      val("--tickets", "tickets JSON file to validate against the spec"),
    ],
    examples: [
      "emet validate --file spec.md --tickets tickets.json",
      "emet validate --spec 12 --tickets tickets.json",
      "emet validate --file plan.json",
    ],
    run: runModule("validate"),
  },
  {
    name: "spec-merge",
    summary: "merge a spec's requirement deltas into the living specs",
    group: "work",
    hidden: true,
    flags: [
      val("--spec", "spec id"),
      val("--root", "repo root"),
      bool("--deltas-dir", "read deltas from the deltas directory"),
    ],
    examples: ["emet spec-merge --spec 12"],
    run: runModule("specmerge"),
  },
  {
    name: "tracker",
    summary: "local tracker over .scratch/ (JSON on stdout)",
    group: "work",
    hidden: true,
    positionals: [
      {
        name: "action",
        description: "create-spec, create-ticket, read, frontier, set-state, comment or close",
        required: true,
      },
    ],
    flags: [
      val("--slug", "slug of the new spec or ticket"),
      val("--title", "title of the new spec or ticket"),
      val("--spec", "spec id"),
      val("--author", "author of a comment"),
      val("--blocked-by", "comma-separated ticket ids that block the ticket"),
      val("--body-file", "file holding the body text"),
      val("--pr", "pull request number to link"),
      val("--reason", "reason for closing"),
      bool("--canceled", "close the ticket as canceled instead of done"),
    ],
    examples: ["emet tracker frontier --spec 12"],
    run: runModule("tracker"),
  },
  {
    name: "ci",
    summary: "wait for a PR's checks and rerun flakes",
    group: "work",
    hidden: false,
    flags: [
      val("--pr", "pull request number"),
      val("--timeout-minutes", "minutes to wait before giving up"),
      val("--poll-seconds", "seconds between polls"),
      bool("--wait", "wait for the checks to finish"),
      bool("--rerun-flakes", "rerun checks that failed on a known flake"),
    ],
    examples: ["emet ci --pr 12 --wait"],
    run: runModule("ci"),
  },
  {
    name: "chain",
    summary: "gate a wave and launch the next one",
    group: "work",
    hidden: true,
    flags: [
      val("--spec", "spec id"),
      val("--wave", "number of the next wave, the one to launch"),
      val("--run", "run id"),
      val("--ticket", "ticket the wave gate reads"),
      val("--tier", "review tier"),
      val("--ci", "CI result"),
      val("--integration", "integration branch"),
      val("--env-exit", "exit code of the environment check"),
      val("--env-output", "output of the environment check"),
      val("--attempts", "attempts used so far"),
      val("--waves-remaining", "waves still to run"),
    ],
    examples: ["emet chain --spec 12 --wave 2 --ticket CLA-1"],
    run: runModule("chain"),
  },
  {
    name: "map",
    summary: "codebase map for a set of globs",
    group: "work",
    hidden: false,
    flags: [
      val("--for", "comma-separated globs to map"),
      val("--max", "maximum number of files to list"),
      bool("--refresh", "rebuild the map even when it is fresh"),
      bool("--stale", "report whether the map is stale and print nothing else"),
    ],
    examples: ["emet map", 'emet map --for "src/**/*.ts"'],
    run: runModule("map"),
  },
  {
    name: "metrics",
    summary: "token and cost metrics for a run",
    group: "work",
    hidden: false,
    flags: [
      val("--run", "run id"),
      val("--spec", "spec id whose runs to report"),
      val("--root", "repo root"),
      bool("--json", "print one envelope on stdout"),
    ],
    examples: ["emet metrics --run <id>"],
    run: runModule("metrics"),
  },
  {
    name: "insights",
    summary: "report on the journal: runs by origin, gate decisions, interventions, launches",
    group: "work",
    hidden: false,
    flags: [
      val("--since", "only count events after this time"),
      val("--repo", "only count events from this repo"),
      bool("--json", "print one envelope on stdout"),
      bool("--all", "include every repo's journal"),
      bool("--mark-baseline", "mark now as the baseline for later reports"),
      bool("--audit", "report failed commands, unmerged promotes, manual launches and waits"),
    ],
    examples: ["emet insights", "emet insights --since 7d --json"],
    run: runModule("insights"),
  },
  {
    name: "run",
    summary: "run subcommands; `current` prints the active run",
    group: "work",
    hidden: true,
    positionals: [{ name: "action", description: "current", required: true }],
    flags: [bool("--json", "print one envelope on stdout")],
    examples: ["emet run current"],
    run: runModule("runcurrent"),
  },
  {
    name: "memory",
    summary: "search and save cross-run lessons in Engram (search|save)",
    group: "maintain",
    hidden: true,
    positionals: [{ name: "action", description: "search or save", required: true }],
    flags: [
      bool("--json", "print one envelope on stdout"),
      val("--limit", "maximum number of lessons to return"),
      val("--key", "topic key of the lesson"),
      val("--run", "run id the lesson comes from"),
      val("--outcome", "how the run ended", ["landed", "chained", "hold", "stop", "blocked"]),
    ],
    examples: ["emet memory search"],
    run: runModule("memory"),
  },
  {
    name: "promote",
    summary: "promote develop to main after a spec lands",
    group: "work",
    hidden: false,
    flags: [
      val("--spec", "spec id that landed"),
      bool("--dry-run", "print what would be promoted and promote nothing"),
      bool("--no-promote", "skip promotion for this spec"),
      bool("--hold", "hold promotion for a person to decide"),
    ],
    examples: ["emet promote --spec 12 --dry-run"],
    run: runModule("promote"),
  },
  {
    name: "deploy-check",
    summary: "run the configured post-deploy check",
    group: "work",
    hidden: false,
    flags: [],
    examples: ["emet deploy-check"],
    run: runModule("deploycheck"),
  },
  {
    name: "fleet",
    summary: "list, set, launch and see blocked sessions across repos (list|set|launch|status)",
    group: "work",
    hidden: false,
    positionals: [{ name: "action", description: "list, set, launch or status", required: true }],
    flags: [
      val("--root", "directory that holds the repos"),
      val("--repos", "comma-separated repos to act on"),
      val("--feature", "feature the action applies to"),
      bool("--dry-run", "print what would change and change nothing"),
      bool("--json", "print one envelope on stdout"),
    ],
    examples: ["emet fleet list", "emet fleet status"],
    run: runModule("fleet"),
  },
  {
    name: "setup",
    summary: "install the optional extras",
    group: "setup",
    hidden: false,
    flags: [
      bool("--yes", "install the default extras without asking"),
      val("--with", "comma-separated extras to install"),
      bool("--list", "list the available extras and install nothing"),
      bool("--notice", "print the one-time setup notice"),
      val("--data-dir", "directory that holds the setup state"),
      bool("--json", "print one envelope on stdout"),
      bool("--dry-run", "print what would be installed and install nothing"),
      val("--restore", "backup to restore settings from"),
    ],
    examples: ["emet setup", "emet setup --list", "emet setup --with hooks --yes"],
    run: runModule("setup"),
  },
  {
    name: "uninstall",
    summary: "remove the install, its guard hooks and the setup extras",
    group: "maintain",
    hidden: false,
    flags: [
      bool("--dry-run", "print what would be removed and remove nothing"),
      bool("--yes", "remove without asking"),
      bool("--purge", "also remove emet's state and journal"),
      bool("--json", "print one envelope on stdout"),
    ],
    examples: ["emet uninstall --dry-run"],
    run: runModule("uninstall"),
  },
  {
    name: "self",
    summary: "install or update the standalone emet binary (install|update)",
    group: "setup",
    hidden: false,
    positionals: [
      {
        name: "action",
        description: "install [latest|X.Y.Z] or update",
        required: true,
      },
    ],
    flags: [
      bool("--dry-run", "print what would change and change nothing"),
      bool("--force", "reinstall even when the version is current"),
      val("--from", "checkout to install from instead of a release"),
      bool("--auto", "run as the background updater"),
      val("--child", "internal: process id of the updater's parent"),
    ],
    examples: ["emet self install", "emet self update"],
    run: runModule("self"),
  },
  {
    name: "config",
    summary: "view and change emet.config.json (get|set|explain, or a menu on a terminal)",
    group: "setup",
    hidden: false,
    positionals: [{ name: "action", description: "get, set or explain", required: false }],
    flags: [
      bool("--dry-run", "print the change and write nothing"),
      bool("--json", "print one envelope on stdout"),
      bool("--yes", "accept without asking"),
      bool("--no-input", "never ask; fail when a value is missing"),
    ],
    examples: ["emet config", "emet config get landing.mode", "emet config explain"],
    run: runModule("config"),
  },
  {
    name: "whats-new",
    summary: "print a one-time notice after emet updates",
    group: "maintain",
    hidden: true,
    flags: [
      bool("--hook", "run as the session-start hook"),
      val("--data-dir", "directory that holds the notice state"),
    ],
    examples: ["emet whats-new"],
    run: runModule("whatsnew"),
  },
  {
    name: "guard",
    summary: "Claude Code PreToolUse hook (reads hook JSON on stdin)",
    group: "maintain",
    hidden: true,
    flags: [
      val("--event", "hook event name"),
      val("--mark-final-report", "ticket whose final report to mark"),
    ],
    examples: ["emet guard"],
    run: runGuard,
  },
  {
    name: "selftest",
    summary: "run this CLI's own unit tests (source installs only)",
    group: "maintain",
    hidden: true,
    flags: [],
    examples: ["emet selftest"],
    run: runSelftest,
  },
];

/** The registry entry for `name`, or undefined. */
export function findCommand(name: string): CommandSpec | undefined {
  return COMMANDS.find((command) => command.name === name);
}

/** The `--json` error code of a command's exit 1, for commands where "findings" misleads. */
const FAILURE_CODES: Readonly<Record<string, string>> = {
  "review-run": "review-run-failed",
  verify: "verify-failed",
  ci: "ci-failed",
  validate: "invalid-spec",
  "spec-merge": "spec-merge-failed",
  land: "land-failed",
  gate: "gate-failed",
  doctor: "doctor-failed",
  preflight: "preflight-failed",
  dispatch: "dispatch-failed",
  tracker: "tracker-failed",
};

/** The error code a failing exit code maps to under `--json`. */
export function outcomeCode(commandName: string, exitCode: number): string {
  if (commandName === "ask" && exitCode === commandOutcomes.ask.sliceTimeout) {
    return "slice-timeout";
  }
  if (commandName === "ask" && exitCode === commandOutcomes.ask.expired) return "expired";
  if (commandName === "review-package" && exitCode === commandOutcomes["review-package"].badRange) {
    return "bad-range";
  }
  if (exitCode === exitCodes.findings) return FAILURE_CODES[commandName] ?? "findings";
  if (exitCode === exitCodes.usage) return "usage";
  if (exitCode === exitCodes.internal) return "internal";
  return `exit-${exitCode}`;
}
