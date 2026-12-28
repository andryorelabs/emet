# Direct run phases

Read this when the route is direct (`/emet:run --direct`, or the user picks it).
A **Direct run** is a quick run that the coordinator implements itself: one
folded ticket, one approval, no worker, and the same verify, assess, review,
gate and landing. Everything not named here follows `phases-quick.md` and the
references it names.

## Stop before approval

Stop, write nothing and recommend `/emet:run --quick` or a full run when the
change touches a screen, needs more than one ticket, or adds more than
`sizing.inlineMaxLines` of new surface. Reject `--direct` with `--quick`,
`--draft` or `--dispatch`, naming both flags. `--no-promote` is accepted.

## Steps

1. Interview, spec, the one `folded` ticket and the single approval: steps 1-3
   of `phases-quick.md`, ending in `emet approve --run spec<spec-id> --spec <file>
   --tickets <file> --quick`. Never run `emet launch`; this session continues.
2. Read `phases-6-7-dispatch.md`. Name the run, then follow its fetch,
   `emet preflight --approval spec<spec-id>` and baseline rule. Claim the ticket
   with `emet claims --reserve <ticket> --run <runId> --anchor <anchorPid>
   --surfaces <glob>[,<glob>...]`. Take no worker slot.
3. Write the dispatch record `.emet/runs/<runId>/dispatch/<ticket>.json` =
   `{"baseline": "<baseline sha>", "surfaces": [...], "skills": [...]}` and mark
   the ticket started (`onStart`).
4. `git checkout -b <type>/<slug> <baseline sha>`; this is the integration
   branch. Implement the ticket yourself with the `tdd` skill, edit only its
   surfaces, and commit with the repo's convention. Write
   `.emet/handoff-<ticket>.md` with the template in `worker-prompt.md`. If the
   change outgrows `sizing.inlineMaxLines`, stop and report it.
5. `emet verify <ticket> --run <runId>`. Fix what fails and verify again.
6. When `specs.enabled`, follow `living-specs.md`. Then `emet assess --base
   <trunk> --head <integration branch> --run <runId> --quick`.
7. Unless the tier is `passive`, dispatch a fresh reviewer as
   `phases-8-review.md` says. Never review your own change. You apply the fixes
   of a fix round, and the reviewer rechecks them.
8. `emet gate <ticket> --run <runId>`, then land as `phases-8-landing.md` says:
   one PR, or one local merge when `landing.mode` is `merge`.
9. After landing, run `emet claims --release <ticket> --run <runId>`, `emet
   cleanup --run <runId>`, the after-spec step and the memory save of
   `phases-quick.md` (key `quick-<run id>`). Never run `emet chain`.

## High-risk Stop

As in `phases-quick.md`: when `emet assess --quick` exits 1, do not merge, leave
the PR open and name the reasons in the final report.
