### Requirement: Memory search returns recent lessons

Source: #1055 S4

`emet memory search` returns a note's header plus its most recent sections, applies the topic-key prefix before the result limit, and saves send `capture_prompt: false`.

#### Scenario: A lessons note holds 20 000 characters across 12 waves

- **WHEN** a lessons note holds 20 000 characters across 12 waves
- **THEN** the result contains the header and the last waves' lessons and none of the first waves'

### Requirement: Subagents declare tool allowlists

Source: #1055 S6

`agents/emet-worker.md` and `agents/emet-reviewer.md` declare an explicit `tools:` allowlist, the reviewer disallows `Agent` and `mcp__engram__*`, and ADR-0050 records it.

#### Scenario: A worker is dispatched

- **WHEN** a worker is dispatched
- **THEN** its tool list contains no Artifact, firecrawl or MCP tool and the reviewer cannot call `Agent`

### Requirement: Auto-chain is on by default

Source: #1055 S9

`handoff.autoChain` defaults to `true` in the config defaults, schema and docs, with a changelog note.

#### Scenario: A repo has no `handoff.autoChain` key

- **WHEN** a repo has no `handoff.autoChain` key
- **THEN** `emet gate` may answer `chain` when more tickets can run

### Requirement: Run directory resolves through one resolver

Source: #1055 S10

`verify`, `gate`, `dispatch` and `metrics` resolve the run directory from the git common dir, `gate` states whether it found zero or several runs, and `metrics --run <wave run id>` resolves to the spec run's `tickets.json`.

#### Scenario: `verify` runs in a worker worktree

- **WHEN** `verify` runs in a worker worktree
- **THEN** it reads `dispatch/<ticket>.json` written in the main checkout

### Requirement: Guards and hooks avoid false blocks

Source: #1055 S11

The Stop hook allows stopping during background tasks or after a question, the surface guard applies only inside the repo, the destructive-command guard ignores patterns inside `grep`, `rg`, `jq` and heredoc arguments, and `PermissionRequest` attention events record the tool name.

#### Scenario: A search command mentions a destructive pattern

- **WHEN** a command is `grep "git reset --hard" file`
- **THEN** it is not denied

### Requirement: Orca tabs open on a managed worktree

Source: #1055 S13

`emet launch` and `emet chain` open the Orca tab in a worktree Orca manages, retry once with `--focus` on `surface: background`, report `orcaTab` and warn when no visible tab results.

#### Scenario: A coordinator in `.claude/worktrees/x` chains a wave

- **WHEN** a coordinator in `.claude/worktrees/x` chains a wave
- **THEN** the tab is created under the main worktree and `chain` prints the tab result

### Requirement: Coordinator prompts are small and cache-friendly

Source: #1055 S14

Installed prompts are deduplicated, mode-only blocks load only in their mode, `FEATURE:` is last in `run.md`, worker static rules precede the ticket, wave 1 starts through `emet launch` under autoChain, background commands follow a no-sleep rule, and byte ceilings hold per file and per mode.

#### Scenario: A default run finishes Phase 5 with autoChain on

- **WHEN** a default run finishes Phase 5 with autoChain on
- **THEN** wave 1 is launched in a new session and `bun run test` holds the lowered byte ceilings

### Requirement: Compaction recovery prints the next step

Source: #1055 S15

`emet status --compact` prints at most 500 bytes only when a run is active and a SessionStart hook with matcher `compact` runs it.

#### Scenario: A session compacts during Phase 8

- **WHEN** a session compacts during Phase 8
- **THEN** the hook output names the phase and the reference to reload, and nothing prints when no run is active

### Requirement: Workers continue once and rechecks use a cheaper model

Source: #1055 S16

When `emet verify` fails for a reason other than the base, the same worker is continued once before a fresh retry, and rechecks run on `models.reviewer.recheck` (default sonnet/medium).

#### Scenario: Verify fails once on a worker's ticket

- **WHEN** `verify` fails once on a worker's ticket
- **THEN** the same worker gets one continuation and the recheck dispatch uses the recheck model

### Requirement: Setup and validate enforce budgets

Source: #1055 S17

`emet setup` runs `engram setup claude-code --protocol=slim`, ADR-0034 states firecrawl-local's always-loaded cost, `emet validate` warns on oversized specs, S# items and tickets, and `prompts.test.ts` ceilings the bytes loaded per mode and the `*.tpl` files.

#### Scenario: A spec has 800 words

- **WHEN** a spec has 800 words
- **THEN** `validate` prints a warning

### Requirement: Cleanup stays within its run or spec

Source: #1141 S1

`emet cleanup --run <id>` deletes only branches and worktrees of that run or its spec.

#### Scenario: Cleanup stays within its run or spec

WHEN `cleanup --run A` runs and spec B has a merged clean worktree THEN B's worktree and branch remain.

### Requirement: Cleanup protects live worktrees

Source: #1141 S2

No cleanup mode removes a worktree that is a live session's cwd; `.emet/` of a removed worktree is archived first; every deleted path and branch is journaled.

#### Scenario: Cleanup protects live worktrees

WHEN a merged clean worktree is a live session's cwd THEN it is kept and reported.

### Requirement: Landed waves count as clean

Source: #1141 S6

An integrated and landed wave counts as clean even if its run is dead.

#### Scenario: Landed waves count as clean

WHEN the anchor is dead and the wave is landed THEN `promote` sees the wave as clean.

### Requirement: A clean non-final wave chains without integration

Source: #1141 S7

With `landing.unit: spec`, a clean non-final wave with `--integration none` answers `chain`; `fail` and `pending` still block, and the final landing still requires the integration result.

#### Scenario: A clean non-final wave chains without integration

WHEN unit is spec, waves remain and integration is none THEN `gate` answers `chain`.

### Requirement: Workers get a literal handoff template

Source: #1141 S8

Workers receive a literal handoff template; `handoff --check` accepts `## Key` headings, reads one line for `state`, defaults to the only note, prints the template on failure; `results --write DONE*` refuses an invalid note.

#### Scenario: Workers get a literal handoff template

WHEN a note uses `## Done` headings and `state: done` followed by more lines THEN the check passes.

### Requirement: Memory save works with parallel sessions

Source: #1141 S9

`emet memory save` accepts `spec-AO-123` and saves with several active Engram sessions, reporting when it could not.

#### Scenario: Memory save works with parallel sessions

WHEN `--key spec-AO-123` is saved with two active sessions THEN it is saved or reports `saved:false`.

### Requirement: Escaped globs match bracket paths

Source: #1141 S10

Escaped `\[locale\]` and `\(group\)` globs match in verify, claims and validate.

#### Scenario: Escaped globs match bracket paths

WHEN surface is `a/\[locale\]/x.tsx` and that file changed THEN verify passes.

### Requirement: Preflight waits for worker bootstrap

Source: #1141 S12

`preflight --post-dispatch --wait` waits for workers to bootstrap; another run's detached worktree only warns; earlier waves' GLOSSARY/ADR records on the spec tip pass from any checkout.

#### Scenario: Preflight waits for worker bootstrap

WHEN a worker has not yet checked out its branch THEN `--wait` passes once it does.

### Requirement: The spec branch works across worktrees

Source: #1141 S13

`spec-branch integrate`, `sync` and `land` work when a clean coordinator worktree holds `spec/<id>`; `ensure` is not blocked by another spec in another worktree; a failed push says the merge is local and how to rerun.

#### Scenario: The spec branch works across worktrees

WHEN a clean coordinator worktree holds `spec/<id>` THEN `integrate` succeeds.

### Requirement: Claims can be extended and awaited

Source: #1141 S15

`emet claims --extend` widens claim, dispatch record and `surface.json` in one step; `claims --wait` waits for a release.

#### Scenario: Claims can be extended and awaited

WHEN `claims --extend T --surfaces g` runs THEN claim, record and `surface.json` all include `g`.

### Requirement: Run and ticket commands resolve their targets

Source: #1141 S17

`gate` picks the newest open run; `tracker close` accepts the configured ticket prefix; `slots --release` rejects conflicting flags; `status` on a missing spec branch exits 0 with `exists:false`.

#### Scenario: Run and ticket commands resolve their targets

WHEN `spec/<id>` does not exist THEN `status` exits 0 with `exists:false`.

### Requirement: Doctor warns about host risks

Source: #1141 S19

`emet doctor` warns about no swap, a large tmpfs and kernel OOM kills since boot.

#### Scenario: Doctor warns about host risks

WHEN the host has no swap THEN `doctor` warns.

### Requirement: Launch falls back past a blocked Orca window

Source: #1141 S20

`emet launch` tries `orca terminal create` when the desktop window is blocked, falling back silently to background.

#### Scenario: Launch falls back past a blocked Orca window

WHEN Orca reports `blocked` and terminal create fails THEN the launch still succeeds.

### Requirement: Prompts name only commands that work

Source: #1141 S22

Prompts name only commands that work: handoff template, `review --rulings` with scope, one simple git command per call, reviewers stop only their own processes and restore tracked files, baseline rule, surfaces derived from `rg`, tickets.json schema, `linear-gql` fallback, compare a failure with trunk before a fix round.

#### Scenario: Prompts name only commands that work

WHEN the worker prompt is rendered THEN it contains the handoff template and every named command parses.

### Requirement: Only the coordinator runs E2E

Source: #1141 S25

E2E runs only when a wave is being integrated, by the coordinator, once per wave; the guard denies `playwright test` and `e2e` package scripts inside worker worktrees.

#### Scenario: Only the coordinator runs E2E

WHEN a worker runs `bun run test:e2e:worker` THEN the guard denies it and names the coordinator as the one who runs it.

### Requirement: One command runs the self-check

Source: #1141 S26

One `emet self-check` command runs `commands.selfCheck` once, waits for it, and prints only the failures and the log path, so no worker polls.

#### Scenario: One command runs the self-check

WHEN a check fails THEN the command exits non-zero with the failing lines.

### Requirement: Preflight requires the spec branch tip

Source: #1167 S7

Under unit `spec`, when the spec branch exists, `preflight` fails if HEAD is not at its tip and prints a fix that works when another worktree holds the branch.

#### Scenario: Preflight requires the spec branch tip

- **WHEN** `spec/<id>` is ahead of HEAD
- **THEN** preflight exits non-zero with that fix

### Requirement: Preflight warns when background sessions cannot write

Source: #1167 S8

Probe in a throwaway repo whether `claude --bg` can write in a main checkout; warn in `preflight` only if refused.

#### Scenario: Preflight warns when background sessions cannot write

- **WHEN** refused, `autoChain` on and no `worktree.bgIsolation: "none"`
- **THEN** preflight warns

### Requirement: Claude workers may background Bash

Source: #1167 S9

Claude workers may use background Bash, Codex workers may not; a worker stopping to wait is not recorded as finished.

#### Scenario: Claude workers may background Bash

- **WHEN** a Claude worker backgrounds Bash
- **THEN** the guard allows it; WHEN Codex does THEN it is denied

### Requirement: Prompts state the current worker capabilities

Source: #1167 S10

Prompt corrections, only the paragraphs listed under T9, with byte ceilings raised and Codex output and install snapshot regenerated.

#### Scenario: Prompts state the current worker capabilities

- **WHEN** check and test run
- **THEN** they pass and no prompt says LSP never reaches a worker

### Requirement: The guard counts commits against the configured base

Source: #1167 S13

The guard counts worker commits against the configured trunk or spec tip; deferred label and hard-coded round count match the code; the dead `build-codex` rule goes.

#### Scenario: The guard counts commits against the configured base

- **WHEN** a worker has no commits on a `develop` trunk
- **THEN** the guard sees zero

### Requirement: Looping workers are reported

Source: #1167 S14

`emet usage --stalled` reports a worker that repeats one tool call and result 8 times in a row as looping; report only.

#### Scenario: Looping workers are reported

- **WHEN** a transcript repeats an identical call and result 8 times
- **THEN** the worker is listed as looping

### Requirement: The run proposes a Route

Source: #1167 S16

`/emet:run` proposes a Route and the user picks; `--direct` is a quick run the coordinator implements itself, with the same approval, verify, assess, review, gate and landing.

#### Scenario: The run proposes a Route

- **WHEN** no route flag is given
- **THEN** the plan states the proposed route and why; WHEN direct is chosen THEN no worker is dispatched and a fresh reviewer still runs

### Requirement: The Polish run starts only by its flag

Source: #1200 S1

`/emet:run --polish` starts a Polish run. It is rejected together with `--quick`, `--direct`, `--draft` or `--dispatch`, naming both flags; `--no-promote` is accepted. Route never proposes it.

#### Scenario: Flag listed and never proposed

- WHEN `commands/run.md` is read
- THEN it lists `--polish`, points to `phases-polish.md`, and the Route paragraph says polish starts only with its flag

### Requirement: The Polish run keeps risky work out of the batch

Source: #1200 S2

A Polish run accepts any small adjustment. Schema, auth, payments, a new dependency, a `GLOSSARY.md` or ADR edit, or a single request over `sizing.inlineMaxLines` stays out of the batch and is named in the final report without creating an issue.

#### Scenario: New dependency requested

- WHEN a request needs a new dependency
- THEN it is not implemented, no issue is created and the final report names it

### Requirement: The coordinator implements each polish request

Source: #1200 S3

The run has no interview and dispatches no worker. It branches from the fetched trunk in the current checkout, starts `verify.browser.startCommand` when set, and gives each request a number and its own commit.

#### Scenario: Two requests

- WHEN two requests are accepted
- THEN the branch has two commits and the list has S1 and S2, each with its commit

### Requirement: A polish batch stays local until the close

Source: #1200 S4

The numbered list, commits, branch and out-of-batch requests live in `.emet/runs/<runId>/polish.md`, updated after each request, and nothing is written to the tracker before the close.

#### Scenario: Abandoned batch

- WHEN the batch is abandoned before the close
- THEN the tracker has no spec or ticket from it and the file is enough to resume

### Requirement: The Polish run suggests closing a large batch

Source: #1200 S5

At 10 requests or 500 new lines the run suggests closing, once per threshold, and keeps accepting requests.

#### Scenario: Tenth request

- WHEN the tenth request is committed
- THEN the run suggests closing and accepts an eleventh

### Requirement: The Polish run approves once at the close

Source: #1200 S6

On "close" the run rebases on the fetched trunk, runs `commands.selfCheck` and presents the list for the single approval. A rejected request is reverted by its commit and left out of the spec. After approval the run creates the spec and one `folded` ticket and follows the Direct run through verify, assess, fresh review, gate and one landing.

#### Scenario: One rejected request

- WHEN one of three requests is rejected at the close
- THEN its commit is reverted, the spec has the other two and a fresh reviewer still runs

### Requirement: A high-risk polish batch stays open

Source: #1200 S7

When `emet assess --quick` exits 1, nothing merges, the PR stays open and the final report names the reasons.

#### Scenario: High tier

- WHEN the tier is `high`
- THEN the PR stays open and the report names the reasons

### Requirement: Handoff notes may omit the missing skills list

Source: #1206 S1

`emet handoff --check` accepts `skills: loaded: a, b` as loaded `a, b` with an empty missing list; names may carry a plugin prefix. The short form needs at least one name and rejects a value containing `missing:`.

#### Scenario: A done note lists only loaded skills

WHEN a done note says `skills: loaded: tdd, find-docs` THEN the check passes, and WHEN it says `skills: loaded: tdd, missing: x` THEN the check fails.
