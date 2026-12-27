### Requirement: One mode resolver decides interaction

Source: #1115 S5

One `resolveMode()` decides interaction, format, color and consent from argv, env and TTY state, with the precedence `--yes`, `--no-input`, `--json`, then `CI`, then a detected agent, then a non-TTY stdin or stderr; `--yes` and `--no-input` are global flags and `setup`, `self`, `uninstall` and the update notice use it.

#### Scenario: An agent is non-interactive on a TTY

- **WHEN** `CLAUDECODE=1` is set and stdin is a TTY
- **THEN** `resolveMode()` reports non-interactive

### Requirement: A config catalog describes every editable key

Source: #1115 S6

One config catalog describes every `emet.config.json` key the editor handles (section, label, explanation, type, allowed values, default, example, docs link); the wizard, the menu, `config explain` and `config set` read it, and `docs/reference/configuration.md` is checked against it by a test.

#### Scenario: An incomplete catalog entry fails

- **WHEN** a key exists in the catalog without an explanation or example
- **THEN** the catalog test fails

### Requirement: The prompt adapter has three modes and cancels cleanly

Source: #1115 S7

A prompt adapter wraps `@clack/prompts` behind `text`, `select`, `confirm`, `note` and `group` in clack, accessible (`ACCESSIBLE=1`) and none modes; closed stdin, Ctrl+C or Escape cancels, writes nothing, restores the terminal and exits 130.

#### Scenario: Closed stdin cancels

- **WHEN** a prompt runs with stdin closed
- **THEN** it resolves as cancelled, the exit code is 130 and no file is written

### Requirement: The config editor menu shows a diff before saving

Source: #1115 S8

`emet config` on a TTY opens a section menu whose entries show the current value and an explanation, and "Review & save" prints the diff of `emet.config.json` and confirms before writing.

#### Scenario: Only the confirmed diff is written

- **WHEN** a section is edited and the user confirms
- **THEN** only `emet.config.json` changes and the diff shown equals the diff written

### Requirement: Config get, set and explain work without a TTY

Source: #1115 S9

`emet config get`, `set` and `explain` work without a TTY; `set` validates against the catalog and the config loader and supports `--dry-run` and `--json`.

#### Scenario: An invalid value is rejected

- **WHEN** `emet config set tracker.kind=nope` runs
- **THEN** it exits 2, stderr lists the allowed values and nothing is written

### Requirement: Interactive init asks with a flag for every question

Source: #1115 S10

`emet init` on an interactive TTY asks tracker, Linear team and project, trunk, check command, after-spec mode and shared schema paths with detected defaults and explanations, confirms before writing and prints the equivalent non-interactive command; every question has a flag, `--yes` accepts detected values, `--dry-run` writes nothing and `--no-input` fails on a missing required value.

#### Scenario: A missing tracker without a TTY fails

- **WHEN** `emet init` runs with no TTY, the tracker is undetected and `--tracker` is absent
- **THEN** it exits 2, stderr names `--tracker` and lists the three values and nothing is written

### Requirement: Init force keeps filled answers

Source: #1115 S11

`emet init --force` keeps answers already in `emet.config.json` and the docs and does not re-add filled TODOs; `emet preflight` points leftover TODOs to `emet config` and `emet init`, and `/emet:init` works without a TTY.

#### Scenario: Filled sections survive force

- **WHEN** a repo with a filled `emet.md` runs `emet init --force`
- **THEN** the filled sections survive

### Requirement: Help is generated from the command registry

Source: #1115 S12

Help is generated from the command registry: root help groups human commands by task and hides plumbing, each command's help describes every flag, `emet help <command>` equals `emet <command> --help`, `--help --json` returns the same data and a test fails when a command or flag lacks a description.

#### Scenario: Command help is not root help

- **WHEN** `emet help init` runs
- **THEN** it prints init's flags with descriptions and allowed values, not the root help

### Requirement: Unknown commands suggest the closest match

Source: #1115 S13

An unknown command prints one line, up to three closest commands by edit distance and `emet help`, and exits 2 without the full usage.

#### Scenario: A typo is suggested

- **WHEN** `emet doctr` runs
- **THEN** stderr contains `Did you mean` and `emet doctor` and the exit code is 2

### Requirement: Errors have one shape

Source: #1115 S14

Errors print `✗ <what failed>`, the cause and `Try:` with the command in at most eight lines, with no stack trace outside `--verbose`; every module throws `EmetError`, usage errors exit 2 and a value flag with no value is a usage error.

#### Scenario: A bad flag value is a clean usage error

- **WHEN** `emet init --tracker nope` runs
- **THEN** it exits 2, stderr names the allowed values and no line contains a stack frame

### Requirement: The JSON envelope carries a stable error

Source: #1115 S15

The `--json` envelope stays on stdout and its error carries a stable `reason`, the real message and `next[]` entries `{command, argv}`.

#### Scenario: A JSON error has a reason and next steps

- **WHEN** `emet init --tracker nope --json` runs
- **THEN** stdout is one JSON document with `error.reason` and `error.next`

### Requirement: Banner and color follow the terminal

Source: #1115 S16

The banner prints only on an interactive terminal, on stderr, never before an error and never with `--json`; color follows `NO_COLOR`, `FORCE_COLOR`, `--no-color` and each stream's TTY through one set of symbols, and `emet setup` skips installed items and ends with a summary and next command.

#### Scenario: Piped help has no banner or color

- **WHEN** `emet --help | cat` runs
- **THEN** the output has no banner and no ANSI codes

### Requirement: The docs cover the new CLI behavior

Source: #1115 S17

The CLI reference, install, first run and configuration reference explain the new behavior in English and every locale, the configuration reference is checked against the catalog, and the Glossary defines Mode, Config catalog and Prompt adapter.

#### Scenario: A missing catalog key fails the tests

- **WHEN** `docs/reference/configuration.md` lacks a catalog key
- **THEN** `bun run test` fails

### Requirement: Approve and validate reject invalid tickets

Source: #1141 S11

`emet approve` rejects a tickets file that `validate` would reject or a non-file argument; `validate` accepts a markdown spec with `--tickets` and works for Linear repos from a spec file.

#### Scenario: Approve and validate reject invalid tickets

WHEN tickets lack `covers` THEN `approve` exits non-zero and writes nothing.

### Requirement: The journal supports an audit report

Source: #1141 S18

The journal records `command.end` (command, exit code, error code, duration, run, spec) and `emet insights --audit` reports failures, unmerged promotes, manual launches and waits; gate origin is correct across worktrees.

#### Scenario: The journal supports an audit report

WHEN a command exits non-zero THEN `insights --audit` lists it.

### Requirement: Help matches command behaviour

Source: #1141 S21

Help text matches behaviour (`approve`, `validate`, `chain --wave`) and declares the new flags.

#### Scenario: Help matches command behaviour

WHEN `emet help approve` runs THEN its example uses file paths.

### Requirement: The CLI reference documents the audit fixes

Source: #1141 S23

The CLI reference and its translations document the new behaviour.

#### Scenario: The CLI reference documents the audit fixes

WHEN the docs tests run THEN reference and translations agree.

### Requirement: The docs describe the gate protections

Source: #1167 S11

Docs and translations describe S3–S6, S9 and S12; the false "doctor reports an old Codex" claims are removed.

#### Scenario: The docs describe the gate protections

- **WHEN** the docs checks run
- **THEN** they pass
