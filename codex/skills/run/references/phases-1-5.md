# Phases 1–5 — interview through materialize

Loaded only in the default and `--draft` modes; `--dispatch` skips straight
to `phases-6-7-dispatch.md`.

## Phase 1 — Interview

Reach a shared understanding of the user's arguments by invoking the skill twice —
`grilling` then `domain-modeling` (terminology per `docs/agents/domain.md`); `grill-with-docs` is
user-invocable only, so call its two skills directly. Any `GLOSSARY.md`/`docs/adr/` edit `domain-modeling`
proposes is **not written yet** — note it in the plan file, apply in Phase 5.
Before the first round run `emet memory search --json "<keywords>"` with 2-3 keywords in the language of the memories; when `available` is true and results exist, write the relevant lessons under `## Prior lessons` in the plan file; when `available` is false, note it in one line and go on.

Interview in **frontier rounds**, not one question at a time. Each round asks
every currently unblocked decision together; each carries a `➡️` recommended
answer, so the user can reply "yes" to accept all. A decision answerable from
the repo or docs is not asked: look it up yourself with a read-only search. When
`interview.research` is `true` (the default), also look up the answer in the
repo, docs or primary sources before asking a technical question that offers
options, and explain why you recommend one option next to its `➡️`; the user
still answers. `interview.research: false` turns this off. Fog
answerable from primary sources is not asked either: invoke the skill with
`research`, recording findings in the plan file. Answers unblock the next round. Soft cap: after ~4 rounds, or
once only low-stakes decisions remain, wrap up — list the leftovers with their
`➡️` defaults and ask one "go with these?".

If the feature touches a screen (judge this yourself), don't publish the
design here — publishing is a write and this phase is before the approval.
Describe in the plan file one screen description per screen, plus the states
a worker would otherwise improvise badly (empty, error, loading). Confirm the
UI/non-UI classification with the user at the end of this phase. The canvas is
published in Phase 5.

If real fog remains — open questions that talking can't resolve, because they
need a prototype or a decision nobody can make from a chair — tell the user to
run the `prototype` or `wayfinder` skill (`wayfinder` is user-invocable only)
instead of faking certainty in a spec, and stop here. `wayfinder` is
HITL and never runs inside Phases 5–9. If
adopted, its map/tickets use `docs/agents/issue-tracker.md`'s "Wayfinding
operations" section; loop back to Phase 1 once its map clears.

## Phase 2 — Spec

Run `emet skill-path to-spec` and read the `SKILL.md` it prints, then follow its synthesis template,
but write the result **into the plan file**, not to the issue tracker —
`to-spec` is user-invocable only and its own publish step is a write that
can't happen before the approval. Section it as a spec block per
`docs/agents/issue-tracker.md`'s conventions, ready to be published verbatim
in Phase 5.

Put the requirements in a `## Specs` section, numbered `S1..Sn`, one per
line (`- **S1**: …`); an S# that comes from an option the user explicitly chose
in the interview is written `- **S<n>** (user option): …`. Quote the user's own strings, commands and examples
verbatim inside each one — never paraphrase them. Tickets and prompts cite
these numbers, and workers read this section directly from the tracker, so
whatever is not in `## Specs` does not reach them. Give every S# an
acceptance scenario (`Scenario: WHEN … THEN …`).

Add two more sections to the spec block. `## Global Constraints`: rules every
worker and reviewer must obey (the harness copies it into each brief).
`## Review Focus`: inputs the spec implies but nothing tests — each gets a test.

## Phase 3 — Tickets

Run `emet skill-path to-tickets` and read the `SKILL.md` it prints, then follow its tracer-bullet breakdown (with blocking edges), but write the
tickets **into the plan file** instead of publishing them — same reason as
Phase 2. Reinforce two rules on top of the skill's own breakdown:

- Every ticket declares a `Covers: S…` line right under its title, listing
  the `## Specs` numbers it implements (e.g. `Covers: S2, S3`). Every S#
  must be covered by at least one ticket; a ticket covering none is
  unjustified scope.
- Every ticket carries `## Interfaces`: `Consumes:` / `Produces:` with
  signatures, so parallel workers agree on the seams. Invoke the skill with
  `codebase-design` when writing them.
- Fast path: a unit of ≲100 changed lines (`sizing.inlineMaxLines`) that
  passes the resume-from-diff test is folded into a sibling worker's ticket
  (one worktree), never given its own. If the whole request is below that
  threshold, write one ticket marked `folded`: one worker plus review.
- Any change to a path listed in `schema.ownedPaths` (`emet.config.json`)
  goes in exactly one ticket, first in the dependency chain, blocking every
  other ticket that touches the feature — see `docs/agents/emet.md` for why
  a schema conflict can't be resolved like a text conflict. An empty
  `schema.ownedPaths` means this repo declared no such path — skip the rule.
- For every UI ticket, write the actual hand-off into the ticket body —
  measurements, states, copy, responsive behavior — from the screen
  descriptions captured in Phase 1, and name the artboard it will become
  (e.g. `Pricing.dc.html`). A UI ticket with no named artboard means that
  screen was never designed: mark it explicitly rather than let the worker
  improvise the interface.
- Optional `Model:` line (e.g. `Model: opus`, or `Model: opus/high` for model/effort),
  right under `Covers:`. Set it only when the ticket's own files match what
  `emet assess` calls high-risk (auth, security, payments, webhook, CI,
  installer, lockfiles, migrations, dangerous sinks, or a path listed in
  `review.highRiskPaths`). It overrides `models.worker` for that worker
  alone; omit it everywhere else so the default worker applies and existing
  repos behave as before. Phase 6 passes it as the `emet dispatch --model` value.
- List this repo's project skills once (`ls .claude/skills/*/SKILL.md`; read only
  each file's frontmatter — `head -n 10`, never the full body). For every
  ticket, write a mandatory `## Project skills` section listing only the
  skills relevant to _that ticket's_ own task — never the whole catalog,
  never a blanket "all UI skills" — one line per skill:
  `- <name> — <why it applies>`, or `none` if nothing matches or the repo has
  no `.claude/skills/`. Relevance is the only selection criterion; prefer a
  specific skill over a generic one, and let the `## Context budget` tripwire
  below split the ticket if the relevant set gets heavy.
- Every ticket carries a mandatory `## Allowed edit surfaces` section: the
  globs it may edit, one line, comma-separated (e.g. `src/foo.ts, tests/foo/**`); no brace
  globs (`{a,b}`) — list each path separately.
  Derive the globs from `rg`, not from memory: search every symbol, string and
  path the ticket changes, and include each file that must change with it
  (callers, tests, snapshots, generated files, docs).
  Same-wave tickets must not overlap; Phase 6 enforces it with
  `emet surfaces --check`.
- Every ticket carries a mandatory `## Context budget` section, computed
  mechanically (`wc -l`/`grep -c` against the actual files it touches, not a
  guess), so sizing is checkable before any code exists:

  ```markdown
  ## Context budget

  Touch set: N files, M lines to read
  New surface: ~X new lines
  Verification: unit + e2e estimate
  Siblings: K tickets × ~2K (comments a worker reads before starting)
  Estimated peak: ~Y K (`estimatedPeakTokens` = Y×1000). PASS if < 160K.
  ```

  Add each `## Project skills` entry's own `SKILL.md` line count into the
  touch-set estimate — it's context the worker reads too.

  Lower tripwire: a ticket with New surface <=~100 lines merges into an
  adjacent same-wave sibling (files nearby). Never split one behavior into
  separate code, test, and docs tickets.

  Split the ticket into two (same wave, parallel, no extra close-out cost) if
  any tripwire fires: estimated peak > 160K; touch set > 8 files or > 1,500
  lines; new surface > 500 lines; more than one new E2E spec in the ticket;
  or a new page object **and** a new spec in the same ticket (348K vs 129K
  for an almost-identical sibling; see `references/incidents.md`).

Before Phase 4, run `emet validate --file <spec.md> --tickets <tickets.json>`
(works for every tracker). `tickets.json` is an array of:

```json
[
  {
    "id": "T1",
    "covers": ["S1"],
    "surfaces": ["src/foo.ts", "tests/foo/**"],
    "wave": 1,
    "blockedBy": [],
    "newSurfaceLines": 200,
    "estimatedPeakTokens": 90000,
    "folded": false
  }
]
```

`id`, `covers` and `surfaces` are required; `blockedBy` holds ids from this same
file. Fix every error
(uncovered S#, ticket covering nothing, missing scenario, overlapping wave
surfaces, dependency cycle) and re-run until it exits 0; warnings, like an
unfolded small ticket, need a fold or a reason.

A ticket that edits a published English page and the tickets that translate
it go in the same wave.

## Phase 4 — The one freeze point

Write the complete plan to the plan file: the spec, every ticket with its
blockers and `## Project skills` picks, and **who's doing what** — tickets
unassigned (a worker takes them) vs assigned to a human (skipped entirely).
The whole dispatch plan is visible before anything launches.
With no route flag, the plan opens with the proposed **Route** and why (see the main command file).

Show the plan and ask the user to reply with `approve <id>` on its own line (or approve it under `/plan $emet:run`). This **is** the one OK — nothing
below this line asks another question (aside from the one design-publish
permission prompt in Phase 5, which the user is still present for).

(This phase — and every phase before it — only runs in the default mode or
`--draft`. `--dispatch <spec-id>` skips straight to Phase 6; see "Modes" in
the main command file.)

## Phase 5 — Materialize

Now that the plan is approved, in this exact order:

1. Apply the deferred `GLOSSARY.md`/`docs/adr/` edits on a feature branch; land
   it on trunk (PR, or local merge if `landing.mode` is `merge`) before Phase 6.
2. If the feature touches a screen: publish the canvas now with the `Artifact`
   tool directly — never invoke `/design` or ask the user to run it (it is
   user-invocable only; see `references/incidents.md`). A canvas is a plain
   single-page HTML you write: nav + one `<section class="artboard">` per
   screen + empty/error/loading state switch + a hand-off block per artboard.
   - **Area already has a canvas** (URL in `docs/design/README.md`):
     `Artifact action:"read"` it, Read the saved file in full, append one
     artboard (plus nav button) per new screen reusing its classes/tokens,
     mark superseded artboards with its historical note, republish with
     `url` — same URL, never a new canvas per feature; split an area only
     once two features collide over a screen.
   - **No canvas yet**: use an existing one as the template and publish a new
     one (set `icon`); if the repo has none, load the `artifact-design` skill.
   - Static mockups only. The one write needing a live permission prompt;
     update `docs/design/README.md`'s table.
3. Create the spec issue and every ticket per `docs/agents/issue-tracker.md`'s
   literal calls: each ticket's state set explicitly to the dispatch-eligible
   one (unset can default to a backlog that never reaches the frontier), the
   ready-for-dispatch label from `docs/agents/triage-labels.md`, plus
   `blockedBy` and priority; UI tickets carry the real hand-off from the
   canvas. Never label the spec issue itself. Before each create run
   `emet materialize-log --run <id> --lookup <localKey>` (exit 0 = already
   created, skip); right after, `--record <localKey> <trackerId>` — an
   interrupted run never duplicates.
4. `emet approve --run spec<spec-id> --spec <file> [--tickets <file>]` writes
   `approval.json` (spec and ticket hashes; both flags take files, not ids; write
   the Phase 3 ticket list, with tracker ids, to
   `.emet/runs/spec<spec-id>/tickets.json` first). It rejects what
   `emet validate` rejects; Phase 6 refuses to dispatch when
   `approve --check` reports a change.

**`--draft` stops here.** Print the spec issue's ID as the handle for a
later `--dispatch <spec-id>` — in this session or a fresh one — and end the
run. Don't continue into Phase 6.

The default mode hands wave 1 to a fresh session: with `handoff.autoChain` on
(the default), run `emet launch <spec-id> --wave 1` from the repo root as its
own Bash call, report its `name` and `attach`, and end this session. If it
exits non-zero, or `autoChain` is off, continue into Phase 6 here.
