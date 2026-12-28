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
leftover `worktree-agent-*` branches, a dirty `.claude/worktrees/` from a run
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
(`${CLAUDE_PLUGIN_ROOT}/emet/reference/tracker-<kind>.md` for the literal calls) —
candidates are unassigned, in the tracker's "todo"
state, carrying the ready-for-dispatch triage label, under this spec, with no
open blocker. Sort by priority descending (`tracker.github.priorityLabels`,
or the tracker's native priority field), then `createdAt` ascending.

Before any claim or slot, check the wave's surfaces: write
`{"<ticket>": ["<glob>", ...]}` from each ticket's `## Allowed edit surfaces`
and run `emet surfaces --check <file | ->`. Exit 1 lists overlapping tickets;
narrow the globs or serialize one into a later wave (add a blocking edge)
before dispatching. Exit 2 is a malformed input — fix it.

Immediately before each survivor's `Agent` call, reserve it with
`emet claims --reserve <ticket> --run <runId> --anchor <anchorPid> --surfaces
<glob>[,<glob>...]`, passing the ticket's `## Allowed edit surfaces` (the
real dispatch mutex — see `${CLAUDE_PLUGIN_ROOT}/emet/reference/incidents.md` §INC-285;
it also denies surfaces that overlap a live or idle claim of another run; add
`--wait` to wait up to 9 minutes for that claim to be released, exit 124 if not),
then take a worker slot with `emet slots --acquire --run <runId> --anchor
<anchorPid> --ticket <ticket>` (the `concurrency.maxLiveWorkers` cap — a
single pool shared **host-wide**, by every coordinator on this machine across
every repo, not just this one; see "Concurrency"). A denied reservation, a
"no free slot", or a denial from the memory-headroom brake (distinct message —
this host is low on `MemAvailable`, not merely out of slots) all drop that
ticket from this wave; it does not get dispatched. **Never call the claims/slots mutex through an inline snippet** (`bun -e`):
only the `emet` CLI (`${CLAUDE_PLUGIN_ROOT}/emet/reference/incidents.md`, INC-285). If dispatch is aborted after some slots were already acquired (e.g. a
later ticket in the same batch fails its freshness re-check), release them
with `emet slots --release --run <runId>` before ending the phase —
otherwise those slots stay occupied until the wave's own
`emet cleanup --run <runId>` at close-out.

When a worker needs a file outside its surfaces, run `emet claims --extend <ticket> --surfaces <glob>[,<glob>...] --run <runId>`:
it widens the claim, the dispatch record and the worker's `surface.json` in one
step and refuses an overlap. Then tell the worker. Never edit the three by hand.

For each ticket in the batch, get its worktree lock reason _before_ the
`Agent` call with `emet lock-reason --run <runId> --ticket <ticket>` and paste
it verbatim into that worker's prompt (`worker-prompt.md` says why you never
assemble it yourself).

Launch up to `concurrency.waveSize` `Agent` calls in parallel (single
message, multiple tool uses), each with `isolation: "worktree"` **and
`subagent_type: "emet:emet-worker"`**. The model is `resolveWorkerModel(config,
<ticket's Model: line>)`: the ticket's `Model:` (`opus` or `opus/high`) wins,
else `models.worker`. Pass its model as the `Agent` `model` parameter for every
worker (effort too where dispatch supports it); the agent file's frontmatter
is only the fallback. If `emet doctor` flags `emet-agents` as missing, run
`emet self install` first — a missing agent definition makes the call fail.

Just before each `Agent` call, write the dispatch record
`.emet/runs/<runId>/dispatch/<ticket>.json` = `{"baseline": "<baseline sha>",
"surfaces": [<the ticket's globs>], "skills": [<names from the ticket's ## Project skills>]}`,
and mark the ticket started yourself (`onStart`, see
`${CLAUDE_PLUGIN_ROOT}/emet/reference/tracker-<kind>.md`): workers never write the tracker. A worker
that exits 42 failed its branch/base check; re-dispatch from the current baseline.

**Immediately after that batch launches, run
`emet preflight --run <runId> --post-dispatch --wait`** (it polls for up to 3
minutes while workers bootstrap, so never loop it yourself) — always pass
`--run`, not the bare flag: it's how this audit attributes agent worktrees to
_this_ wave instead of a sibling coordinator's. It hard-fails on:
two worktrees claiming the same ticket, two worker branches with the same
ticket number, a worktree still unlocked 30s+ after dispatch, a worktree's
branch not matching its own lock's ticket, or fewer of this run's own
worktrees found than slots this run is holding (see `${CLAUDE_PLUGIN_ROOT}/emet/reference/incidents.md`
for the real runs that exposed each of these — the last one is what closes the
gap where `Agent({isolation: "worktree"})` nests every agent worktree under
the **main checkout's** `.claude/worktrees/`, never the launching worktree's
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
command — see `${CLAUDE_PLUGIN_ROOT}/emet/reference/incidents.md`).

Workers use `LSP` when it loads, else `rg`
(`${CLAUDE_PLUGIN_ROOT}/emet/reference/incidents.md`). A worker that needs a decision
can `SendMessage` the coordinator (you). Workers also never dispatch agents of their own.
They may background `Bash`, since Claude Code notifies them when it finishes;
the worker prompt states both.

The coordinator's own forks (a quick read-only lookup, a parallel scoped
question) need the same discipline the coordinator already applies to
workers: give a fork an explicit, narrow scope in its prompt, and never let
it `SendMessage` a worker directly — a fork left free to improvise has
already acted as an uninstructed second coordinator and sent a worker
contradictory directives mid-wave. Treat a fork that runs past ~2 minutes on
what should be a fast, read-only task as hung, not merely slow — `TaskStop`
it rather than waiting it out. Don't block on `ListAgents` to check on a
fork's status, either: it has disappeared mid-session before ("No such tool
available") while `TaskStop`/`SendMessage` kept working. The fallback is
`TaskStop`'s own error text, which lists the background agents it knows
about — not a retry loop on `ListAgents`.

If this coordinator's own turn needs to end while background work (a
worker, a fork, a backgrounded `Bash` task) is still in flight, never give
`ScheduleWakeup`'s `prompt` a slash command — `/emet:run --dispatch <spec-id>`
resumed this way arrives as a fresh `<command-message>` turn, indistinguishable
from a human re-typing it, which risks restarting the whole run from Phase 0
instead of resuming the in-progress wave (a real run measured exactly this).
Use a short resume note instead (e.g. "resume wave close-out for run
`<runId>`") — one that tells the next turn what state it's picking back up,
not one that re-invokes the command that started it.

A worker never runs E2E: `emet guard` denies it inside worker worktrees. You run
it once per wave, in Phase 8, over the merged result.

After the batch is dispatched, end the turn and wait for each worker's
completion notification. Never `sleep`-poll, never read a background task's
`.output` file, and run `emet ci --wait` and `emet chain` as background Bash
calls too, waiting for their notifications.

Next: Phase 8 is in `phases-8-review.md` and `phases-8-landing.md`.
