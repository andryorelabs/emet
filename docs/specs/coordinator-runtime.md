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
