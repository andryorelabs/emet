# Configuration reference

Every key in `emet.config.json`, with its default and meaning. The source of truth is [`emet/schema/emet.config.schema.json`](../../emet/schema/emet.config.schema.json). Terms follow [GLOSSARY.md](../../GLOSSARY.md). Back to the [README](../../README.md).

`emet init` writes the file with `$schema` set to the public URL `https://emet.andryore.dev/schema/emet.config.schema.json`, which the Website serves byte-identical to the source of truth, so editors get completion anywhere. `emet preflight` and `emet doctor` validate it. A key marked prose-only is read by the `/emet` prompts (the `$emet:*` skills on Codex), not by the CLI. A key marked deprecated is still accepted. The schema also allows a free-text `"//"` key for notes (never read by any tool) and `"version"`, which is always `1`.

## language

- `conversation` (default `"en"`): BCP 47 tag of the language the agent answers the user in.
- `artifacts` (default `"en"`): BCP 47 tag of the language of code, comments, commit messages, PR text, tickets and docs.

Both must be non-empty strings. A config with no `language` section loads with both set to `"en"`, and `emet init` writes both. The installed prompts read them.

## pr

How a wave's PR is merged.

```json
{ "pr": { "autoMerge": true, "mergeMethod": "squash", "maxCiFixAttempts": 2 } }
```

- `autoMerge` (default `true`): wait for the PR's checks and merge; with no checks, merge at once. A failing check is fixed and pushed, up to `maxCiFixAttempts` times, then the PR is left open for a human. A wave with anything flagged is never auto-merged.
- `mergeMethod` (default `squash`): `squash`, `merge` or `rebase`, passed to `gh pr merge`.
- `maxCiFixAttempts` (default `2`, minimum `0`): how many times the coordinator may try to fix a failing check before leaving the PR open for a human.

## handoff

What happens after a wave closes, and the size limits of a worker's handoff note. Validated by `emet preflight`.

```json
{
  "handoff": {
    "autoChain": true,
    "launcher": "auto",
    "permissionMode": "bypassPermissions"
  }
}
```

- `maxLines` (default `60`): most lines a `.emet/handoff-<ticket>.md` note may have before `emet handoff --check` fails it.
- `maxChars` (default `8000`, about 2k tokens): most characters a handoff note may have.
- `autoChain` (default `true`): after a clean, merged wave with more waves left, launch the next one instead of printing `/emet:run --dispatch <spec-id>` (`$emet:run --dispatch <spec-id>` on Codex). On Claude Code the launch is `claude --bg`; on the Codex host it is a detached `codex exec`, which needs `codex` at `codex.minVersion` or newer. The requirements below are those of Claude Code. Inspect it with `claude agents` or `claude attach emet-<spec-id>-w<n>`. Requirements:
  1. `claude` on PATH, with `--bg` support.
  2. A trusted workspace. `--bg` runs non-interactively, so the trust dialog never shows; open `claude` interactively in the repo once and accept it.
  3. The bypass warning accepted once in an interactive session (`skipDangerousModePermissionPrompt`), since the next wave runs in `handoff.permissionMode`, not in the launching session's mode.

  It launches only when the PR merged and nothing was flagged, and it skips if an `emet-<spec-id>-*` session is already live (`claude agents --json`). If the launch fails, it falls back to printing `/emet:run --dispatch <spec-id>`.

- `afterSpec` (default `"none"`, one of `release`, `promote`, `none`): what `/emet:run` does once a spec's last wave has merged clean. `promote` runs `emet promote`: a `develop` to `main` pull request merged with a merge commit once CI is `pass`, then a sync pull request back only if `main` carries content `develop` lacks, merged with [`pr.mergeMethod`](#pr). `release` opens the release pull request through the `cut-release` skill's steps and stops for a person. `none` does nothing. `emet init` detects it (`release` with a `v*` tag and a workflow file whose name contains `release`; `promote` with a `develop` branch and no such tag; otherwise `none`), and `emet init --after-spec <mode>` forces it. A config without it loads as `none`. `--no-promote`, given to `/emet:run` or `emet promote`, makes the step `none` for that run.

  `afterSpec` also accepts a non-empty ordered list of rules, `{ "paths"?: string[], "mode": "release|promote|none" }`, so one repository can release a CLI and promote a Website. The mode is chosen from the paths that promoting `develop` would carry into `main`: the first rule whose `paths` match every changed path wins; otherwise the rule without `paths` (only the last rule may omit it) applies; otherwise `none`. No changed paths also falls to that fallback rule. Globs use the edit guard's matcher, so `[locale]` and `(group)` segments are literal. The changed paths come from `git fetch origin main develop` and `git diff --name-only --no-renames -z origin/main...origin/develop`, so a rename counts its old and new path. They are read only when `afterSpec` is a rule list or `deploy.check.paths` is set, and only when `repo.trunk` is `develop`; otherwise the list is empty. A git failure makes `emet promote` exit 1 and open nothing. The string form never looks at paths.

  ```json
  {
    "handoff": {
      "afterSpec": [
        { "paths": ["apps/site/**", "docs/**"], "mode": "promote" },
        { "mode": "release" }
      ]
    }
  }
  ```

  Here a spec that only touches the Website or the docs is promoted, and any spec that touches the CLI stops at a release pull request.

- `launcher` (default `auto`, one of `auto`, `orca`, `bg`): Claude Code only; ignored on the Codex host, where `emet launch` opens no Orca tab. Also open the wave in an Orca tab running `claude attach`. `auto` asks the Orca runtime (`orca status`), so it works from `claude --bg` sessions too, which have no `TERM_PROGRAM`; `orca` always tries; `bg` never. The wave runs in the background either way, and a tab that fails to open never stops the chain. `emet launch <spec-id> --wave <n>` does the whole launch; see [`emet launch`](cli.md#runs-workers-and-slots).
- `permissionMode` (default `bypassPermissions`, one of `bypassPermissions`, `auto`, `acceptEdits`): Claude Code only; ignored on the Codex host, where the chained session uses [`codex.sandbox`](#codex). Permission mode of the chained session. It is not inherited from the launching session, because `auto` mode's classifier can deny a step such as `gh pr merge` and leave a wave half-finished. Your `permissions.deny` rules still apply, but the bypass warning must have been accepted once interactively (`skipDangerousModePermissionPrompt`).

## deploy

Optional. Absent means no deploy check.

```json
{
  "deploy": {
    "check": {
      "command": "curl -fsS https://example.com/health",
      "retries": 10,
      "intervalSeconds": 15,
      "timeoutSeconds": 300,
      "paths": ["apps/site/**"]
    }
  }
}
```

- `check.command`: shell command that exits 0 when the deploy is healthy.
- `check.retries`, `check.intervalSeconds`, `check.timeoutSeconds`: positive integers; the most attempts, the wait between them and the overall time cap. `emet deploy-check` prints `ok`, `failed` or `timeout` and exits 0, 1 or 3.
- `check.paths` (optional): a non-empty list of non-empty globs. With it, a promote that merged runs the check only when a changed path matches; without it, every merged promote runs it.

The check no longer depends on `afterSpec`. `emet promote` prints `deployCheck: { run, reason }` and the coordinator runs `emet deploy-check` only when `run` is true: never without a `deploy.check` or after a final wave that is not clean; on `repo.trunk` `main`, where every merge deploys, after a clean final wave whatever the mode (also under `--no-promote` or a held spec, and ignoring `paths`); on `develop`, only in `promote` mode after a merged promote that matches `paths`. In `release` mode the deploy waits for a person.

## verify

Optional. Absent means no browser verification and every command behaves as before.

```json
{
  "verify": {
    "browser": {
      "startCommand": "bun run dev",
      "url": "http://localhost:4321",
      "paths": ["apps/site/**"]
    }
  }
}
```

- `browser.startCommand`: non-empty shell command that starts the app's dev server. The reviewer runs it, and stops it when done.
- `browser.url`: non-empty URL the running app answers on.
- `browser.paths` (optional): a non-empty list of non-empty globs. With it, the browser check runs only when a changed path matches; without it, every reviewed diff qualifies. Globs use the same matcher as `deploy.check.paths`.
- Unknown keys under `verify` or `verify.browser` are rejected.

`emet assess` prints `browserVerify: { run, reason }`, and the coordinator fills the reviewer's Browser axis only when `run` is true: the tier has a reviewer (not `passive`), `verify.browser` is configured, the optional [`agent-browser`](cli.md#setup-and-audit) binary is on PATH, and a changed path matches `paths` when set. Otherwise `reason` names the first failed condition and the review runs as before. A docs-only diff is `passive`, so a content-only change is not browser-verified. A reviewer whose browser commands fail twice falls back to Chrome DevTools MCP or reports a `verification-gap` finding; it never blocks the wave.

## validate

Optional. Absent means no coupled-surface check and every command behaves as before.

```json
{
  "validate": {
    "coupledSurfaces": [
      {
        "source": "docs/{guide,reference,how-to}/**/*.md",
        "dependents": "apps/site/src/content/translations/**"
      }
    ]
  }
}
```

- `coupledSurfaces`: a non-empty list of pairs. Each pair has a `source` glob and a `dependents` glob, both non-empty strings; `source` accepts brace globs such as `docs/{guide,reference}/**/*.md`.
- Unknown keys under `validate` or in a pair are rejected, and a malformed entry fails loading with a message naming `validate.coupledSurfaces[<n>]`.

`emet validate` (`--file` and `--spec`) and the run gate of `emet preflight` report a `coupled-surface-split` error when a ticket whose surfaces overlap a pair's `source` is in an earlier wave than a ticket whose surfaces overlap that pair's `dependents`. Edits to a source page and the tickets that update what depends on it, such as translations, must ship in the same wave. The same wave, or no dependents ticket, passes. See [ADR-0033](../adr/0033-coupled-surfaces-ship-in-one-wave.md).

## interview

- `research` (default `true`): when `true`, Phase 1 of `/emet:run` has the agent look up the answer in the repo, docs or primary sources, and explain why it recommends an option, before asking a technical question that offers options. The user still answers. `false` turns it off.

## gate

What `emet gate` does with open blocking findings.

```json
{ "gate": { "onHold": "fix-and-continue" } }
```

- `onHold` (default `fix-and-continue`): with `fix-and-continue`, open blocking findings answer `hold` with `next: "fix-findings"` while [`budgets.fixRounds`](#budgets) has rounds left. The gate answers `stop` only when an open finding has kind `intent_gap`, the fix rounds are exhausted with findings open, or the integration suite fails a second time after its failed specs were rerun (a first failure answers `hold` with `next: "rerun-failed-specs"`). `stop` keeps the previous behavior. A CI that never ran (`--ci env-fault`) answers `hold` with `next: "rerun-ci"` without charging `pr.maxCiFixAttempts`, then `next: "report-infrastructure"` the second time in a row.

## budgets

All optional.

```json
{ "budgets": { "workerAttempts": 2, "reviewRounds": 2, "fixRounds": 2, "stallNudgeCap": 6 } }
```

- `workerAttempts` (default `2`, minimum `1`): how many times a ticket can fail `verify` before the gate answers `defer`. The ticket gets the deferred label and the rest of the wave continues. An environment fault, such as the test command exiting 126/127 or a provider outage, pauses the run without spending an attempt.
- `reviewRounds` (default `2`, minimum `1`): how many review/fix rounds a ticket gets before one escalation to the next model tier. Whatever is still open after that gets a ruling.
- `fixRounds` (default `2`): how many fix rounds a wave gets under [`gate.onHold`](#gate) `fix-and-continue`. Each ends with `emet review --recheck` and counts here, never against `reviewRounds`. With none left and a blocking finding open, the gate answers `stop`. A ledger written without it reads as `0` used.
- `stallNudgeCap` (default `6`, minimum `1`): how many times a stalled worker gets nudged. The count never resets.

## models

Model and effort per role for the Claude Code host; the Codex host reads [`codex.models`](#codex) instead. Every key is optional; omitting the section keeps worker `sonnet`/`medium` and reviewer `opus`/`medium`. Effort is one of `low`, `medium`, `high`, `xhigh`, `max`.

```json
{
  "models": {
    "worker": { "model": "sonnet", "effort": "medium" },
    "reviewer": {
      "medium": { "model": "opus", "effort": "medium" },
      "high": { "model": "opus", "effort": "medium" }
    },
    "triage": "haiku"
  }
}
```

- `worker.model` (default `sonnet`), `worker.effort` (default `medium`): the worker. A ticket's `Model:` line overrides `worker` for that worker only.
- `reviewer.medium` and `reviewer.high` (default `opus`, `medium` each): the reviewer for each risk tier returned by `emet assess`. Raise `reviewer.high.effort` (for example to `high`) for more scrutiny on risky waves.
- `reviewer.recheck` (default `sonnet`, `medium`): the model that re-checks findings after a fix round.
- `triage` (default `haiku`): the cheap model for CI-log triage and passive-tier review. A failing check is handed to an agent on this model, which returns at most about 2k tokens with `file:line` pointers.
- `escalation` (default `{ "sonnet": "opus" }`): the next model tier per model name, used when a ticket reaches its fix cap.

## agentHost

`agentHost` (default `"claude"`): the Agent host a run executes in, `"claude"` or `"codex"`. See the [Codex guide](../how-to/use-codex.md).

## codex

Read only when `agentHost` is `"codex"`. Every key is optional. Effort is one of `low`, `medium`, `high`, `xhigh`, `max`; `ultra` is never accepted.

- `models.worker`, `models.workerOverride`, `models.reviewer.medium`, `models.reviewer.high`, `models.triage`: each is `{ "model", "effort", "fallback" }`. `fallback` lists the slugs tried in order when `model` is missing from the Codex models cache. The defaults are in [Models and effort](../how-to/choose-models.md).
- `models.session`: `{ "model", "effort", "planEffort", "fallback" }` for the session that runs `$emet:run`. `planEffort` applies until the first approval.
- `effort`: when set, replaces the effort of every role.
- `minVersion` (default `0.167.0`): the oldest `codex` CLI version emet supports. `emet doctor` does not compare the installed version against it.
- `sandbox` (default `danger-full-access`): the sandbox mode passed as `-s` by `emet dispatch`, `emet review-run` and a Codex `emet launch`. `workspace-write` is also accepted but makes `.git` read-only, so workers cannot commit. Whatever the value, `emet guard` denies `git push` on Codex, and the generated overlay `config.toml` holds only the emet marketplace and plugin, trusted tables for the run's own directories, and the resolved model and effort (never your own tables). See the [Codex guide](../how-to/use-codex.md) and [ADR-0022](../adr/0022-codex-workers-run-unsandboxed-by-default.md).

## review

```json
{ "review": { "highRiskPaths": [], "dual": "off", "contextLines": 3, "maxPackageBytes": 204800 } }
```

- `highRiskPaths` (default `[]`): extra case-insensitive path substrings that force the `high` review tier in `emet assess`, on top of the built-in set (auth, security, payments, webhooks, CI, the installer, lockfiles, migrations and dangerous sinks such as raw SQL or pipe-to-shell).
- `contextLines` (default `3`): lines of diff context (`-U<n>`) in the review package.
- `maxPackageBytes` (default `204800`): the largest review package in bytes. `emet review-package` fails as `oversized` above it.
- `dual` (`"auto"` or `"off"`, default `"off"`; `emet init` does not write it): controls the Dual review. With the default `off`, a repo with no `review.dual` setting runs one reviewer and `emet assess` prints `dualReview.run: false` with the reason "review.dual is off". With `auto`, a `high` wave on the Claude Code host with the `codex` binary on PATH, `~/.codex/auth.json` present and the high reviewer model resolving runs two reviewers in parallel, the Claude reviewer and `emet review-run`, over the same package. The Coordinator merges their findings with `emet review --merge`, triages each single-reviewer finding (keep, or drop it with `emet review --rule`) and records only the Claude reviewer's Coverage verdicts. Hosts are never mixed unless you set `auto`. `emet assess` prints the decision as `dualReview: { run, reason }`.

## memory

```json
{ "memory": { "enabled": "auto" } }
```

- `enabled` (`"auto"` or `"off"`, default `"auto"`): controls [`emet memory`](cli.md#runs-workers-and-slots). With `auto`, the command uses Engram when the `engram` binary is on PATH and its handshake succeeds. `off` makes `emet memory search` and `emet memory save` print `{available: false, reason: "memory.enabled is off"}` and exit 0 without spawning `engram`. Any other value fails to load with `"memory.enabled" must be one of auto|off`.

## landing

- `mode` (default `pr`): `pr` opens a pull request (requires `gh`). `merge` merges the integration branch into local trunk with `emet land` and never pushes, with `commands.selfCheck` standing in for CI. Independent of the tracker. See [ADR-0010](../adr/0010-local-merge-landing.md).
- `unit` (default `spec`): `spec` integrates each wave into the branch `spec/<id>` with `emet spec-branch integrate` and lands the spec once with `emet spec-branch land`; `wave` lands every wave on its own, as before. Any other value fails to load with `"landing.unit" must be one of spec|wave`. `spec` needs `worktree.baseRef: "head"` in the Claude Code settings (a harness setting, not an emet key), which `emet preflight` and `emet doctor` check. See [ADR-0037](../adr/0037-landing-per-spec.md).
- `specMergeMethod` (default `merge`): how the spec PR merges: `merge`, `squash` or `rebase`. `merge` keeps one merge commit per wave, so a wave can be reverted; `squash` and `rebase` suit a trunk that allows no merge commits, at the cost of that revert. It ignores `pr.mergeMethod`. `emet doctor` warns when the repository settings or the trunk ruleset disallow the chosen method.
- `pushSpecBranch` (default `true`): push `spec/<id>` after each `emet spec-branch integrate`, without opening a PR. Set `false` to keep the branch local until the final landing.
- `holdIrreversible` (default `true`): a change with a migration path or data-destroying SQL leaves the landing for a person, even with green CI: the PR stays open, the file is named and promote is skipped. A person approves it by merging the PR. Under `unit` `spec`, waves still integrate and only the final landing waits; under `unit` `wave`, the gate stops; under `mode` `merge`, `emet land` refuses without `--allow-irreversible`. Set `false` to land such changes like any other.

## tracker

Which issue tracker `/emet` (or `$emet` on Codex) talks to. The CLI reads `kind` to decide which dependency checks apply; the rest documents the adapter the `/emet` command follows (see [`docs/agents/issue-tracker.md`](../agents/issue-tracker.md)).

- `kind` (required): `linear`, `github` or `local`. For `local`, see [Local tracker](cli.md#local-tracker) and [ADR-0011](../adr/0011-local-tracker-scratch-convention.md).
- `transitions.onStart`, `transitions.onPrOpen`, `transitions.onPrMerge`: who writes each ticket-state transition: `worker`, `coordinator` or `automatic` (the tracker integration does it, for example Linear's GitHub integration on PR open or merge). The coordinator never writes a transition marked `automatic`.
- `github.priorityLabels`: maps a priority level (`"1"` = P0 highest to `"4"` = P3) to a GitHub label name, for example `{"1":"P0","2":"P1"}`. With none declared, tickets order by `createdAt` ascending and `emet doctor` says so.
- `github.stateLabels`: maps a workflow state (`todo`, `in-progress`, `in-review`) to a GitHub label name, for example `{"todo":"status:todo"}`. `done` and `canceled` are inferred from the issue's closed state and `state_reason`.
- `linear`: Linear-specific settings (team key, workflow-state names). Read only by the model following `docs/agents/issue-tracker.md`, never by the CLI.
- `local.idPrefix` (deprecated): local ticket ids are now `<feature-slug>-<NN>`.
- `readyLabel`, `triageLabels`, `prReference` (deprecated): label and PR-reference templates, for example `Closes #{number}` (github) or `Refs: {id}` (linear).

## preflight

- `requiredFiles` (default none): files `emet preflight` requires at the repo root before a wave dispatches, each `{ "path", "why" }`; `why` shows in the failure message. Empty means the check does not run.
- `requiredCommands` (default none): binaries that must resolve on PATH before dispatch. `emet preflight` fails with exit 1 naming any that do not, and `emet doctor` reports them. This is the repo's own list, separate from the tracker-driven [dependency checks](dependencies.md#what-checks-what); `gh` already has a dedicated check, so listing it is optional. Common additions: `rg` and `sg`.

## specs

- `dir` (default `docs/specs`): repo-relative directory of living specs, written by `emet spec-merge` when `enabled` is true.
- `enabled` (default `false`): turns on living specs. On a spec's last wave the coordinator writes requirement deltas from the spec's S# items, runs `emet spec-merge` and commits `specs.dir` with that wave, so the update is reviewed and lands with it.

## map

- `path` (default `docs/agents/codebase.md`): repo-relative path of the map `emet map` generates.

## concurrency

- `waveSize` (default `4`, minimum `1`): most Agent calls dispatched together in one wave.
- `maxLiveWorkers` (default `auto`): global cap shared by every `/emet` coordinator running on this host, across every repo. The slot pool lives under `~/.local/state/emet/slots`, not in any one repo. `auto` derives the cap from the host's CPU count and RAM; a positive integer pins it. A separate memory-headroom check (`EMET_MEM_RESERVE_GIB`, default 8 GiB) denies an acquire when available memory is too low, regardless of this cap. The `EMET_MAX_LIVE_WORKERS` environment variable overrides this field and also accepts `auto`.
- `runIdleThresholdMs` (default `5400000`, 90 minutes): how long a run with no live anchor still classifies as idle rather than dead, based on transcript freshness alone. The `EMET_RUN_IDLE_THRESHOLD_MS` environment variable overrides it.

See [Environment variables](cli.md#environment-variables).

## ticket

- `idPattern`: anchored regex source a ticket id must match, for example `^PROJ-\d+$`. An invalid pattern is a hard config error.
- `branchPrefix`: lowercase prefix (`^[a-z0-9-]+$`) for a worker's local branch. Branches are `<branchPrefix>-<number>-<slug>`, and `cleanup` sweeps the glob `<branchPrefix>-*`.
- `idExample` (deprecated, prose-only): one example id matching `idPattern`.
- `branchPattern` (deprecated, prose-only): full branch-name template.

## commands

All prose-only.

- `selfCheck`: commands a worker runs before considering its change done, for example `["npm run check"]`. Under `landing.mode` `merge` it stands in for CI.
- `workerScopedSuite`: command a worker runs to test only the area it touched. `emet verify` requires it to pass.
- `fullSuite.run`: command for the repo-wide suite, run once on the integration branch after a wave's branches merge. A red run blocks the PR and `autoChain`.
- `fullSuite.singleton`: `true` if only one worktree may run the suite at a time.
- `fullSuite.runInBackground`, `fullSuite.reset` (deprecated): background flag and state-reset commands.

## worktree

- `lockReason`: template for the `git worktree lock` reason a worker writes at bootstrap, filled in by `emet lock-reason`. The default is `emet run={runId} ticket={ticket} anchor={anchorPid} slug={coordinatorSlug} at={iso}`. Override only to add fields: `emet lock-reason` refuses a template that drops the literal `emet` token, any of `run=`, `ticket=`, `anchor=`, `at=`, or `slug=`.
- `copyFromMain` (prose-only): paths copied from the trunk checkout into a fresh worktree before bootstrap, for example untracked env files.
- `bootstrap` (prose-only): shell commands run once in a fresh worktree before a worker starts, for example `["npm ci"]`. Run by `/emet` Phase 6, never by the CLI.
- `stateDir` (deprecated, prose-only): directory for run-local logs, for example `.emet`.

## usage

- `oversizedReadLines` (default `400`, minimum `1`): a Read with no offset or limit against a file over this many lines counts as oversized in `emet usage`.
- `stalledMinutes` (default `10`, minimum `1`): default `--minutes` threshold for `emet usage --stalled`.

## sizing

- `inlineMaxLines` (default `100`, minimum `1`): largest ticket body, in lines, kept inline in a worker prompt.

## attention

- `alert` (default `true`, boolean): when a session enters `needs-decision`, emet raises one alert. It marks the worktree unread in Orca when `orca status --json` reports a reachable runtime, else runs `notify-send` when it is on PATH, else does nothing. Each call has a 3 s timeout and a failure never changes a hook result. Leaving `needs-decision` does not clear the Orca unread mark. Set `false` to turn the alert off.

```json
{ "attention": { "alert": true } }
```

See [`emet fleet status`](cli.md#setup-and-audit).

## schema

Prose-only. This repo's data-schema ownership, used by the Phase 3 conflict-avoidance rule when splitting tickets. Empty or omitted skips the rule.

- `ownedPaths`: paths that define shared schema, for example `["prisma/schema.prisma"]`. At most one worker per wave may touch them.
- `sharedDatabase` (deprecated): `true` if workers share one physical database.

## commit

Prose-only.

- `trailer`: git trailer key a worker appends to commits referencing the ticket, for example `Refs`.
- `trailerPosition`: `body` or `footer`.

## repo

- `trunk`: the branch every worker's changes merge toward, and the base of every cleanup and preflight git comparison, for example `main`.
- `remote` (default `origin`): the git remote `trunk` lives on.
- `integrationBranch` (deprecated, prose-only): optional long-lived branch a wave integrates onto before trunk.
- `commitTypes` (deprecated, prose-only): allowed Conventional Commit types for worker commits.

## design

Optional, prose-only. `null` or omitted skips the design/UI-review step.

- `canvasIndex` (deprecated): path to a design canvas file workers check before UI changes.

## Keys the editor handles

`emet config` (a section menu on a terminal), `emet config get`, `emet config set` and `emet config explain` edit these keys, as do the questions of `emet init`. They all read one **Config catalog**, and a test fails when this page lacks a key the catalog has. See [`emet config`](cli.md#emet-config) and [`emet init`](cli.md#emet-init).

```bash
emet config explain                      # every section with its keys
emet config explain landing.mode         # what it is, allowed values, default, example, what it changes
emet config set landing.mode=merge       # validated against the catalog and the loader
emet config set landing.mode=merge --dry-run
```

| Menu section | Keys                                                                                                                                                                                                         |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tracker      | [`tracker.kind`](#tracker)                                                                                                                                                                                   |
| Branches     | [`repo.trunk`](#repo), [`repo.remote`](#repo), [`ticket.branchPrefix`](#ticket)                                                                                                                              |
| Landing      | [`landing.mode`](#landing), [`landing.unit`](#landing), [`landing.specMergeMethod`](#landing), [`landing.pushSpecBranch`](#landing), [`landing.holdIrreversible`](#landing), [`handoff.afterSpec`](#handoff) |
| Self-check   | [`commands.selfCheck`](#commands)                                                                                                                                                                            |
| Schema       | [`schema.ownedPaths`](#schema)                                                                                                                                                                               |
| Concurrency  | [`concurrency.waveSize`](#concurrency), [`concurrency.maxLiveWorkers`](#concurrency), [`concurrency.runIdleThresholdMs`](#concurrency)                                                                       |

List values go to `config set` comma-separated, for example `commands.selfCheck="bun run check,bun run test"`. A value the catalog or the config loader rejects exits `2`, lists the allowed values and writes nothing.

## Environment variables

The CLI reads these variables, all through `emet/src/env.ts`. A variable with a `FORGE_` spelling still works as a fallback to its `EMET_` name and prints a one-time warning. Empty values count as unset. `tools/env-docs.test.ts` keeps this table and the code in step.

| Variable                      | Legacy fallback                | Meaning                                                                                                              |
| ----------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| `EMET_MAX_LIVE_WORKERS`       | `FORGE_MAX_LIVE_WORKERS`       | Cap on concurrently live workers: a positive number or `auto`. Overrides `concurrency.maxLiveWorkers`.               |
| `EMET_STATE_DIR`              | `FORGE_STATE_DIR`              | Host-wide state directory, which holds the worker slot pool.                                                         |
| `EMET_SKIP_DEPENDENCY_CHECKS` | `FORGE_SKIP_DEPENDENCY_CHECKS` | Set to `1` to downgrade blocking dependency checks to warnings in `emet preflight`.                                  |
| `EMET_RUN_IDLE_THRESHOLD_MS`  | `FORGE_RUN_IDLE_THRESHOLD_MS`  | Milliseconds a run's transcript may stay quiet before it counts as idle. Overrides `concurrency.runIdleThresholdMs`. |
| `EMET_CPU_OVERSUBSCRIBE`      | `FORGE_CPU_OVERSUBSCRIBE`      | CPU oversubscription factor for the automatic worker cap.                                                            |
| `EMET_MEM_RESERVE_GIB`        | `FORGE_MEM_RESERVE_GIB`        | GiB of memory kept free before a worker slot is granted.                                                             |
| `EMET_MEM_PER_WORKER_GIB`     | `FORGE_MEM_PER_WORKER_GIB`     | GiB of memory assumed per worker by the automatic worker cap.                                                        |
| `EMET_AGENT_HOST`             |                                | Set to `codex` when running under the Codex Agent host; anything else means Claude.                                  |
| `EMET_NO_UPDATE_NOTIFIER`     |                                | Set to `1` to silence the once-a-day notice that a newer emet release exists.                                        |
| `EMET_AUTO_UPDATE`            |                                | Set to `0` to turn `emet self update --auto` off for a standalone install.                                           |
| `EMET_RELEASE_BASE_URL`       |                                | Download root for `emet self update`: assets are read from `<root>/vX.Y.Z` or `<root>/latest`.                       |
| `CODEX_HOME`                  |                                | The Codex home directory; defaults to `~/.codex`. Only ever read.                                                    |
| `XDG_STATE_HOME`              |                                | Base for the state directory when `EMET_STATE_DIR` is unset.                                                         |
| `NO_COLOR`                    |                                | When set, the banner is printed without color.                                                                       |
| `FORCE_COLOR`                 |                                | Any value but empty or `0` forces a colored banner, even without a TTY.                                              |
| `TERM`                        |                                | `dumb` turns the banner color off.                                                                                   |
