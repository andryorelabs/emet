### Requirement: Review packages exclude generated files

Source: #1055 S1

The review package lists generated files (`linguist-generated`) only in a numstat section and uses `review.contextLines` (default 3) as diff context.

#### Scenario: A range changes the lockfile and the embedded tree

- **WHEN** a range changes `bun.lock` and the embedded tree
- **THEN** the package shows them only as numstat lines and the diff section holds none of their content

### Requirement: Oversized review packages are split per ticket

Source: #1055 S2

`emet review-package` fails with `oversized` above `review.maxPackageBytes` (default 204800) after exclusions, and the Coordinator then builds one package per ticket commit range.

#### Scenario: A package is 250 KB after exclusions

- **WHEN** a package is 250 KB after exclusions
- **THEN** the command exits non-zero with `oversized` and the size, and a per-ticket package under the cap succeeds

### Requirement: Assess calibrates tiers for generated and lock files

Source: #1055 S3

`emet assess` classifies generated-only diffs as `passive`, keeps lockfile changes `high` with numstat-only reviewer input, keeps `install` paths `high`, and groups reasons by label with a count and three sample paths.

#### Scenario: A wave changes only generated files

- **WHEN** a wave changes only `codex/**` and the embedded tree
- **THEN** `assess` prints tier `passive`

### Requirement: Findings and review output are size-capped

Source: #1055 S5

A finding's `claim` is capped at 1 KB and a findings file at 8 KB, the Codex output schema carries `maxLength`, and `review` prints one line per finding and counts for coverage.

#### Scenario: A reviewer writes a 5 KB claim

- **WHEN** a reviewer writes a 5 KB claim
- **THEN** `review` rejects or truncates it to 1 KB and `--findings` prints one line per finding

### Requirement: Dual review is off by default

Source: #1055 S7

`review.dual` defaults to `off`; `auto` runs only on a `claude` host with `codex` on PATH, `~/.codex/auth.json` present and `reviewerHigh` resolving, and prints the reason otherwise.

#### Scenario: A repo has no `review.dual` setting and codex is installed

- **WHEN** a repo has no `review.dual` setting and `codex` is installed
- **THEN** `assess` prints `dualReview.run: false` with reason "review.dual is off"

### Requirement: Codex roles resolve against the models cache

Source: #1055 S8

Default Codex model ids and fallbacks resolve against the models cache, `review-run` warns and omits `-m` when nothing resolves, `buildRunHome` runs after the model lookup, `emet doctor` checks every role and the overlay sets `[agents] max_threads` and `max_depth`.

#### Scenario: The cache lists only one model

- **WHEN** the cache lists only `gpt-6-luna`
- **THEN** every Codex role resolves to it, `review-run` starts Codex and no empty `codex-home` is left behind on failure

### Requirement: CLI envelopes and metrics report real causes

Source: #1055 S12

`emet spec-merge` with no deltas exits 0, the `intervention` metric counts only `stop` outcomes, `--json` error envelopes use per-command codes and `review-run --json` failures carry the real cause.

#### Scenario: A spec has no deltas

- **WHEN** a spec has no deltas
- **THEN** `spec-merge` exits 0 with "nothing to merge"

### Requirement: Rulings and coverage accept real evidence

Source: #1141 S14

`review --rulings` aggregates by `--run`/`--spec`; coverage accepts leaf test titles, `--head <ref>` and non-test evidence; empty test fields count as absent; rechecking a closed finding is a no-op; the ledger lives under the git common dir.

#### Scenario: Rulings and coverage accept real evidence

WHEN coverage names a leaf title inside `describe` THEN no VG finding opens.

### Requirement: Map and review package skip noise

Source: #1141 S16

`emet map --refresh` does not rewrite when only the stamp changes, unless the map is stale; `review-package` omits deleted file bodies and can split per ticket.

#### Scenario: Map and review package skip noise

WHEN nothing but the stamp differs and the map is not stale THEN the codebase map is untouched.

### Requirement: Metrics report wall time by cause

Source: #1141 S24

`emet metrics --run <id>` and `--spec <id>` report wall time per worker, wave and spec, split by cause: implementing, review, fix rounds, CI and E2E wait, waiting on claims or slots, waiting on a person, idle. It resolves real run ids and never prints zeros for missing data.

#### Scenario: Metrics report wall time by cause

WHEN a wave waited 40 minutes for CI THEN the report attributes those minutes to CI.

### Requirement: Token usage counts each API message once

Source: #1167 S1

`emet metrics` and `emet usage` count each API message once; tool blocks on repeated lines are still scanned.

#### Scenario: Token usage counts each API message once

- **WHEN** three lines repeat one message id
- **THEN** its tokens and cost count once

### Requirement: Metrics cover every role

Source: #1167 S2

`emet metrics` shows coordinator and reviewer tokens and cost, clipped to the run window, with an Opus 5.6 rate.

#### Scenario: Metrics cover every role

- **WHEN** a run has all three roles
- **THEN** each appears with its cost

### Requirement: Landing policy comes from the Trusted base

Source: #1167 S3

`gate`, `assess`, `land`, `spec-branch land`, `chain` and `selfcheck` read policy from the Trusted base (trunk, never the spec tip); absent there, the checkout's is used.

#### Scenario: Landing policy comes from the Trusted base

- **WHEN** a wave loosens review, gate, budgets, PR or full-suite config
- **THEN** base values decide it; WHEN base says `pr.autoMerge: false` THEN the landing code does not merge

### Requirement: Weakened checks raise the assess tier

Source: #1167 S4

`assess` answers `high` for diffs touching emet config, `.gitattributes`, host settings or hooks, agent standards files, lint/type/test config or package scripts, deleting a test, adding a skip/only marker, or removing more assertions than added.

#### Scenario: Weakened checks raise the assess tier

- **WHEN** a diff adds `test.skip(`
- **THEN** the tier is `high` and `reasons` names it

### Requirement: Irreversible changes wait for a person

Source: #1167 S5

A migration path or data-destroying SQL leaves the landing for a person (`landing.holdIrreversible`, default `true`).

#### Scenario: Irreversible changes wait for a person

- **WHEN** such a change has green CI
- **THEN** the PR stays open, names the file and skips promote; WHEN the key is `false` THEN it merges as today

### Requirement: Findings can be rejected

Source: #1167 S6

`emet review --reject <id> --why` marks a finding `rejected`, non-blocking and counted apart; user options and `intent_gap` cannot be rejected.

#### Scenario: Findings can be rejected

- **WHEN** F-002 is rejected
- **THEN** the gate ignores it, even if re-reported, and the ledger keeps the reason

### Requirement: The gate requires review evidence

Source: #1167 S12

Above `passive`, the gate needs a review ledger for the reviewed HEAD, takes the tier from the `assess` record, and holds if HEAD moved without a recheck.

#### Scenario: The gate requires review evidence

- **WHEN** no ledger exists for a medium ticket
- **THEN** the gate holds instead of merging

### Requirement: Review packages refuse conflict markers

Source: #1167 S15

`emet review-package` refuses a range whose added lines contain merge conflict markers, naming file and line.

#### Scenario: Review packages refuse conflict markers

- **WHEN** an added line starts with a conflict marker
- **THEN** it exits non-zero with `file:line`
