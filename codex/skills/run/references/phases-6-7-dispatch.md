# Phase 6 — dispatch

Loaded in every mode. Also load `worker-prompt.md` and `tracker-<kind>.md`
(`<kind>` from `emet.config.json`'s `tracker.kind`) before Phase 6
dispatches anything. The worker's own steps live in `worker-prompt.md`. Continues in `phases-8-review.md` (review and gate,
plus `reviewer-prompt.md`), `phases-8-landing.md` (landing and close-out) and `phases-9-handoff.md` (wave close and hand off).

## Phase 6 — Dispatch

In `--dispatch` mode, this phase's parent is the `<spec-id>` passed to the
command — there's no freshly created spec issue from this run's own Phase 5
to use instead (see "Modes" in the main command file). In every other mode,
it's the spec issue Phase 5 just created.

Name the run `emet<spec-id>w<wave><HHMMSS>` (e.g. `emet20w2042651`) —
`emet status --spec` reads the spec and wave back out of that shape.

Run `git fetch <remote> <trunk>` first (`repo.remote`, `repo.trunk`; skip in
merge mode), so the trunk reference reflects landed Phase 5 edits. Then run
`emet preflight --approval spec<spec-id>` — cheap local git/filesystem hygiene (this
repo's configured `preflight.requiredFiles` and `preflight.requiredCommands`,
leftover `worktree-agent-*` branches, a dirty `.emet/worktrees/` from a run
that didn't clean up after itself, any remaining `TODO(emet):` marker in
`docs/agents/`) plus a third-party dependency gate keyed off `tracker.kind`
(the mattpocock-skills plugin always, `gh` for a `github` tracker, the Linear
MCP server for a `linear` tracker), and it fails when HEAD is not
`<remote>/<trunk>` (local `<trunk>` in `landing.mode: merge`) or a descendant of
it, naming the current branch and the fix command. With `landing.unit: spec`,
once `spec/<spec-id>` exists, it also fails unless HEAD is at its tip, and prints
`git switch --detach spec/<spec-id>`. It also fails while
Phase 5's `GLOSSARY.md`/`docs/adr/` edits differ from trunk, so Phase 6
refuses to dispatch until they are landed.
Fix whatever it flags before dispatching;
don't dispatch into a dirty or half-initialized repo. A failure here means a
real, verified gap — an environment quirk it merely couldn't check (e.g. no
network to validate `gh auth`) shows as a non-blocking warning instead.
The worker-slot capacity gate is relaxed on purpose: it only hard-fails at
**zero** free slots host-wide; anywhere from 1 slot up to a full free wave
prints a warning ("only N/`waveSize` free") and still lets dispatch proceed —
`acquireSlot` is per-worker, so a partially-full pool already just drops the
tickets it can't seat from this wave rather than blocking the ones it can.

With `landing.unit: spec`, run `emet spec-branch ensure --spec <spec-id>` before
the first dispatch; its integrated tickets count as closed blockers
(`phases-8-spec-landing.md`).

**Baseline rule.** A wave has one baseline sha. With `landing.unit: spec` it is
the `tip` that `emet spec-branch status --spec <spec-id>` prints; otherwise it is
`git rev-parse <remote>/<trunk>` (local `<trunk>` when `landing.mode` is `merge`).
It is never your own `HEAD`. The same sha is the dispatch record's `baseline`,
the prompt's `{{expected_base}}` and the commit whose failing checks are the
known environmental failures.

Compute this wave's frontier against this repo's tracker
(`references/tracker-<kind>.md` for the literal calls) —
candidates are unassigned, in the tracker's "todo"
state, carrying the ready-for-dispatch triage label, under this spec, with no
open blocker. Sort by priority descending (`tracker.github.priorityLabels`,
or the tracker's native priority field), then `createdAt` ascending.

Before any claim or slot, check the wave's surfaces: write
`{"<ticket>": ["<glob>", ...]}` from each ticket's `## Allowed edit surfaces`
and run `emet surfaces --check <file | ->`. Exit 1 lists overlapping tickets;
narrow the globs or serialize one into a later wave (add a blocking edge)
before dispatching. Exit 2 is a malformed input — fix it.

Immediately before each survivor's `emet dispatch` call, reserve it with
`emet claims --reserve <ticket> --run <runId> --anchor <anchorPid> --surfaces
<glob>[,<glob>...]`, passing the ticket's `## Allowed edit surfaces` (the
real dispatch mutex — see `references/incidents.md` §INC-285;
it also denies surfaces that overlap a live or idle claim of another run; add
`--wait` to wait up to 9 minutes for that claim to be released, exit 124 if not),
then take a worker slot with `emet slots --acquire --run <runId> --anchor
<anchorPid> --ticket <ticket>` (the `concurrency.maxLiveWorkers` cap — a
single pool shared **host-wide**, by every coordinator on this machine across
every repo, not just this one; see "Concurrency"). A denied reservation, a
"no free slot", or a denial from the memory-headroom brake (distinct message —
this host is low on `MemAvailable`, not merely out of slots) all drop that
ticket from this wave; it does not get dispatched. **Never call the claims/slots mutex through an inline snippet** (`bun -e`):
only the `emet` CLI (`references/incidents.md`, INC-285). If dispatch is aborted after some slots were already acquired (e.g. a
later ticket in the same batch fails its freshness re-check), release them
with `emet slots --release --run <runId>` before ending the phase —
otherwise those slots stay occupied until the wave's own
`emet cleanup --run <runId>` at close-out.

When a worker needs a file outside its surfaces, run `emet claims --extend <ticket> --surfaces <glob>[,<glob>...] --run <runId>`:
it widens the claim, the dispatch record and the worker's `surface.json` in one
step and refuses an overlap. Then tell the worker. Never edit the three by hand.

For each ticket in the batch, get its worktree lock reason _before_ the
`emet dispatch` call with `emet lock-reason --run <runId> --ticket <ticket>` and paste
it verbatim into that worker's prompt (`worker-prompt.md` says why you never
assemble it yourself).

For each ticket, after its claim, slot and dispatch record exist, write the filled worker prompt to a file and start the worker with `emet dispatch --role worker --run <runId> --ticket <ticket> --prompt-file <file> [--model <model>] [--effort <effort>]`; start up to `concurrency.waveSize` of them in parallel, each as its own background shell command. The model is `resolveWorkerModel(config, <ticket's Model: line>)`: the ticket's `Model:` wins, else the `codex` section's worker model; pass it as `--model` (and `--effort` where the ticket sets one), otherwise `emet dispatch` resolves it itself. `emet dispatch` creates the worktree, locks it, builds the run's Codex home and starts the worker. Collect each result with `emet dispatch --wait --run <runId> --ticket <ticket> [--timeout <seconds>]`, which prints the recorded result status. `emet dispatch --wait` prints `question <ticket> <id>` instead of a result status while a live worker has an open question: read `emet inbox --run <runId>`, answer with `emet reply --run <runId> --ticket <ticket> --id <n> --body <text>`, then resume `emet dispatch --wait` for that ticket.

Just before each `emet dispatch` call, write the dispatch record
`.emet/runs/<runId>/dispatch/<ticket>.json` = `{"baseline": "<baseline sha>",
"surfaces": [<the ticket's globs>], "skills": [<names from the ticket's ## Project skills>]}`,
and mark the ticket started yourself (`onStart`, see
`references/tracker-<kind>.md`): workers never write the tracker. A worker
that exits 42 failed its branch/base check; re-dispatch from the current baseline.

**Immediately after that batch launches, run
`emet preflight --run <runId> --post-dispatch --wait`** (it polls for up to 3
minutes while workers bootstrap, so never loop it yourself) — always pass
`--run`, not the bare flag: it's how this audit attributes agent worktrees to
_this_ wave instead of a sibling coordinator's. It hard-fails on:
two worktrees claiming the same ticket, two worker branches with the same
ticket number, a worktree still unlocked 30s+ after dispatch, a worktree's
branch not matching its own lock's ticket, or fewer of this run's own
worktrees found than slots this run is holding (see `references/incidents.md`
for the real runs that exposed each of these — the last one is what closes the
gap where `emet dispatch` nests every agent worktree under
the **main checkout's** `.emet/worktrees/`, never the launching worktree's
own, when dispatched from a non-main worktree such as an Orca one). Fix
whatever it flags before waiting on the workers — don't let a bad dispatch run
unattended for a whole wave.

Keep the dispatch prompt small — **the full spec and sibling ticket bodies do
not get pasted in**. Give each worker: its own ticket body (with `Covers:`
and `## Interfaces`), the spec ID with an instruction to read only its
`## Specs` section, the spec's `## Global Constraints` verbatim, the
`emet map --for <its surface globs>` sections (`emet map --stale` exiting 1
means run `emet map --refresh` first), and the bare sibling IDs.
Once per run, run `emet self-check` with the baseline checked out (before any
worker exists) and pass each failure to every worker as a `## Known environmental failures`
section (`none` if clean), so workers neither chase nor mistake them for
their own regressions.
Build the actual prompt from `worker-prompt.md`'s template — it already
encodes what never to touch, the worktree bootstrap steps and branch/commit
convention, the handoff-note contract, and the locate-before-`Read`
discipline as a mandatory, numbered instruction (a prior wave's four workers
all fell back to `grep` + full `Read` and blew past the context-budget
targets above when this was left as a "prefer grep" aside instead of a named
command — see `references/incidents.md`).

A Codex worker has no `LSP` and searches with `rg`. A worker that needs a decision asks the coordinator with `emet ask`. Workers never dispatch agents of their own, and never background `Bash` (no completion notification reaches them); the worker prompt states both.

The coordinator spawns no agents either: it runs quick read-only lookups itself in the shell, and treats a worker whose JSONL has stopped growing as stalled (`emet usage --stalled`).

If this coordinator's own turn needs to end while background work (a worker process, a backgrounded shell task) is still in flight, resume with `emet dispatch --wait` for the same run, never by re-invoking `$emet:run` from Phase 0.

A worker never runs E2E: `emet guard` denies it inside worker worktrees. You run
it once per wave, in Phase 8, over the merged result.

After the batch is dispatched, end the turn and wait for each worker's
completion notification. Never `sleep`-poll, never read a background task's
`.output` file, and run `emet ci --wait` and `emet chain` as background Bash
calls too, waiting for their notifications.

Next: Phase 8 is in `phases-8-review.md` and `phases-8-landing.md`.
