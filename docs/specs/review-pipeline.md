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
