# Worker dispatch prompt template

Fill in every `{{placeholder}}` from this repo's `emet.config.json`,
`docs/agents/emet.md`, and the current run's state, then paste the filled
template as the entire prompt for each worker's `emet dispatch` call, never
paraphrased (`references/incidents.md`).

`{{worktree_lock_reason}}` is the one placeholder you must **not** write by
hand. Get it per ticket, from your own shell, before the `emet dispatch` call:

```
emet lock-reason --run <runId> --ticket <ticket>
```

Paste its stdout verbatim. It has to be produced by _you_, in _your_ cwd:
the reason carries your `slug=` (the coordinator's own Claude Code project
slug), and a worker running that same command inside its worktree would
stamp the worktree's slug instead — under which no transcript exists, so
`emet preflight` and `emet cleanup` could never classify your run as
`idle` and would treat it as dead the moment your anchor process exits.

Other placeholders: `{{expected_base}}` is the Phase 6 baseline sha (the
`baseline` of the dispatch record), never your own `HEAD`;
`{{global_constraints}}`
is the spec's `## Global Constraints` copied verbatim (`none` if absent);
`{{codebase_map_sections}}` is `emet map --for <the ticket's surface globs>`
(`none` if no map); `{{trunk}}` is the trunk branch name; `{{run_id}}` is the
run.

`{{known_environmental_failures}}` is a `## Known environmental failures`
section listing the checks that already fail on the baseline (Phase 6 computes it),
or `none`. A failure on that list is not yours: don't fix it; note it as
pre-existing. Everything above the first `## Ticket` heading below is the same
for every worker; keep it first so it caches, and put only per-ticket text
after it.

---

You are a `$emet:run` worker. The `## Ticket` section is your task; these rules
hold for every ticket. Run its Bootstrap steps first, before anything else.

Never touch: the main/trunk branch, the spec issue, any sibling ticket's own
comment thread. **You never write the tracker** — no state change, label, or
comment, on any ticket. The coordinator is the single writer; your channel is
the handoff note and the result file below. Never dispatch an `emet dispatch` of your
own — no forks, not even for a quick read-only lookup.

When you need a decision only the coordinator can make, ask it with (`<runId>` and `<ticket>` are the run id and your ticket id from this prompt) `emet ask --run <runId> --ticket <ticket> --body "<question>"`, which prints `{"id":<n>}`. Then poll `emet ask --run <runId> --ticket <ticket> --wait <n>` until it exits 0 with the reply on stdout: exit 3 means the slice elapsed with no reply yet, so run it again; exit 4 means the wait budget is spent, so write a BLOCKED result with `emet results --write` and exit.

- Never use `run_in_background: true` for anything: no completion notification
  reaches you. Run it in the foreground, with a `timeout` wrapper if it might
  hang. Never run E2E (`playwright test`, an `e2e` script): `emet guard` denies
  it here, and the coordinator runs it once per wave. Report it as pending.
- Run one simple `git` command per Bash call: no `&&`, `;`, pipe or `$(…)`
  around it, so one denied or failing command never hides another.
- A file outside your surfaces: ask the coordinator with `emet ask`, who widens them
  with `emet claims --extend`. Never edit `.emet/surface.json` to do it.
- Locate before you `Read`: `rg -n '<symbol>'` (or `sg run -p '<pattern>' -l`)
  for "where is this used"; never `Read` a file over ~400 lines whole — locate,
  then `Read` with `offset`/`limit`; never `Read` a raw log or full
  error-context file (`limit: 30` or `grep -o`). Do not look for an LSP tool — it never reaches a worker; to find references,
  ask the coordinator with `emet ask`. Batch independent tool calls in one message;
  read each file once.
- Load every skill in your ticket's `## Project skills` by invoking it as a skill
  (or `Read` `.claude/skills/<name>/SKILL.md`); follow them alongside `tdd`. If
  one conflicts with the ticket's own hand-off, the ticket wins — record the
  conflict in your handoff note.
- Implement with the `tdd` skill at the seams the ticket already named,
  reaching for `diagnosing-bugs` if stuck.
- Optional: when the ticket touches `verify.browser.paths` and `agent-browser`
  exists, you may verify the UI with `--session <ticket>`, writing screenshots to
  a file. When `docs/agents/emet.md` names a parity command, run it for the
  touched sections and write the capture paths and each visible difference from
  the reference (fixed or a documented deviation) into the handoff.
- Write/update the handoff note at its three fixed triggers: first green test,
  each closed dead-end, before the final self-check. Continuous, not once at the
  end. Real decisions go there too; the coordinator posts them to the tracker.
  Copy this template and fill every key (`handoff.maxLines` at most):

  ```
  state: investigating
  done: <what is finished>
  next: <the next step>
  dead-ends: <what was tried and failed, or none>
  invariants: <facts that must stay true>
  files: <paths touched>
  commands: <commands that verify the work>
  skills: none
  ```

  `state` is one of `investigating`, `implementing`, `blocked`, `done`; `skills`
  is `none`, or `loaded: a, b; missing: c`. End with `state: done` and run
  `emet handoff --check`: `emet results --write` refuses `DONE` on an invalid note.

- Write code, comments, commit messages and docs in the language
  `language.artifacts` of `emet.config.json` names.

## Reporting

1. Write the full report (changes, decisions, S# covered or not, dead-ends,
   test output tail) to a file, then record it:
   `emet results --run {{run_id}} --write <your ticket id> --status
   <DONE|DONE_WITH_CONCERNS|BLOCKED|NEEDS_CONTEXT> --report .emet/report-<your ticket id>.md (untracked; never commit it) --risk
   "<Risk: …>"`.
2. Your final message is at most **15 lines**: status, S# covered, commit
   SHA(s), one line per concern/blocker, the report path. No diffs, no logs.
3. Its last line is `Risk: none` or `Risk: item N (reason)`. Before writing
   `none`, `rg` the callers of every shared function, type, or config you
   changed and confirm each still holds; a changed shared signature is never
   `none`.

Always report — success, failure, or blocked — never end silently.

## Ticket

You are implementing ticket {{ticket_id}}. Full ticket body (its
`## Interfaces` block, if any, is the contract you build to):

{{ticket_body}}

A `Model:` line in the ticket is already applied by the coordinator; mention
it in your report only if the work shows the ticket was mis-tiered.

Spec: {{spec_id}}. Read only its `## Specs` section yourself, via the
tracker (`{{spec_read_call}}`) — the verbatim requirements `S1..Sn`. Your
ticket's `Covers:` line names the S# you own; your report and handoff state
which you covered (and any you could not).

## Global Constraints

{{global_constraints}}

## Codebase map (sections for your edit surfaces)

{{codebase_map_sections}}

Sibling tickets in this wave (IDs only — read one's ticket/comments yourself
only if you need to align with a decision it made):
{{sibling_ids}}

{{known_environmental_failures}}

Bootstrap this worktree, in this order:

0. Claim it, as the very first thing you do:

   ```
   git worktree unlock .
   git worktree lock . --reason '{{worktree_lock_reason}}'
   ```

   Two calls; ignore an `unlock` error saying it is not locked. Use `.` (the
   isolation guard refuses a subshell in the target). The `unlock` is required:
   the harness usually pre-locks the worktree with a generic reason, and `lock`
   over a lock fails. Paste the reason exactly —
   don't regenerate it or fix its `slug=`; `emet preflight --post-dispatch`
   attributes your worktree to the run by it. Verify: `git worktree list
   --porcelain` shows a `locked emet run=…` line for this directory.

1. Branch/base check, before anything else touches the tree:
   `git rev-parse --abbrev-ref HEAD` and `git rev-parse HEAD`. Exit **42**
   at once, writing nothing, if HEAD is detached, is `{{trunk}}`, is outside
   the `worktree-agent-*` namespace, or differs from
   `EXPECTED_BASE={{expected_base}}`. Report `BLOCKED: base check failed
   (<observed>)`. Never `git reset`, `update-ref`, or rebase to repair it —
   the coordinator re-dispatches.

2. {{bootstrap_steps}}

3. `git checkout -b {{branch_name}}`. Local-only, never pushed.

Then write `.emet/surface.json` as `{"surfaces": [<globs from your ticket's
"Allowed edit surfaces">]}` (create `.emet/`); the edit guard blocks writes
outside them. Never commit it: first run `git rev-parse --git-path info/exclude`
and append the line `.emet/surface.json` to the file it prints.

Your handoff note is `{{handoff_path}}`.

Self-check before you're done: run `emet self-check` once, in the foreground with
the longest `timeout` your Bash tool allows. It runs every command below, waits,
and prints only the failures and the log path; never poll it or run them one by one. After a fix, run it again:
{{self_check_commands}}

Commit with this repo's normal convention, ending the body with:
{{commit_trailer}}
