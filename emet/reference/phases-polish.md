# Polish run phases

Read this when `/emet:run --polish` starts. A **Polish run** takes small requests
one after another, implemented by the coordinator, and asks for its one approval
when the batch closes. No interview, no worker. Everything not named here follows
`phases-direct.md` and the references it names.

## Stop before starting

`--polish` is rejected with `--quick`, `--direct`, `--draft` or `--dispatch`,
naming both flags. `--no-promote` is accepted. On a dirty checkout, stop before
creating the branch. When plan mode is on, ask the user to leave it, because the
rounds write.

## Open

1. `git fetch <remote> <trunk>` (in `landing.mode: merge` skip it and use the
   local trunk). Name the run `polish<HHMMSS>`.
2. `git checkout -b polish/<runId> <remote>/<trunk>` in the current checkout.
3. Create `.emet/runs/<runId>/polish.md` with the run id, branch, numbered list
   and out-of-batch requests.
4. Start `verify.browser.startCommand` in the background. When it is not set, say
   so and continue.

The text after the flag, if any, is the first request. Until the close, write
nothing to the tracker: `polish.md` and the branch are enough to resume.

## Each request

1. Scope check. Schema, auth, payments, a new dependency, a `GLOSSARY.md` or ADR
   edit, or a single request over `sizing.inlineMaxLines` of new surface stays
   out of the batch: discard its edits, note it in `polish.md` and create no
   issue.
2. Implement it yourself; use the `tdd` skill only when behaviour changes.
3. Run the tests of the touched behaviour.
4. Commit it alone, with the repo's convention, as the next requirement (S1,
   S2, ...).
5. Update `polish.md` with the requirement and its commit.
6. At 10 requests or 500 new lines, suggest closing, once per threshold, and keep
   accepting requests.

## Close

Start this when the user says "close".

1. Fetch and rebase on the trunk, resolving conflicts before the list is shown.
   The new trunk sha is the baseline. Update the commit ids in `polish.md`.
2. Run `commands.selfCheck` and fix what fails.
3. `EnterPlanMode`, present the numbered list and the out-of-batch requests as
   the plan, then `ExitPlanMode`: the single approval.
4. Undo each rejected request with `git revert` of its commit, then rerun
   `commands.selfCheck`. If none is left, create nothing in the tracker, report
   it and stop.
5. Materialize as in Phase 5 of `phases-1-5.md`: the spec, with one `S<n>` per
   accepted request, and one `folded` ticket whose surfaces are the changed paths
   and whose `Covers:` lists every S#.
6. Add the `commit.trailer` to the unpushed commits. Write the spec and tickets
   files in `.emet/runs/<runId>/`: a `spec<spec-id>` directory without its
   approval closes the Codex gate. Then `emet approve --run spec<spec-id> --spec
   <file> --tickets <file> --quick` with those paths, and copy the tickets file to
   `.emet/runs/spec<spec-id>/tickets.json`.

## Land

Follow steps 2, 3 and 5-9 of `phases-direct.md`, without creating a branch
(`polish/<runId>` is the integration branch) and without its
`sizing.inlineMaxLines` stop. Keep the run name from Open. Before step 5, write `.emet/handoff-<ticket>.md`
with the template in `worker-prompt.md`.

## Final report

Stop the server started in Open. List the landed requests, the rejected ones and the out-of-batch ones.

**High-risk Stop**, as in `phases-quick.md`: when `emet assess --quick` exits 1,
merge nothing, leave the PR open and name the reasons.
