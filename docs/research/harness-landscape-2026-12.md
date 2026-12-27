# Harness landscape, December 2026

What changed around emet in agent harnesses, models and practice, and what it means for emet. Sources were read on 2026-12-27 by parallel research agents; figures from preprints and vendors are not independently verified.

## Confirmed by several sources

- Architecture matches guidance: fresh reviewer, per-wave review, capped rounds, deterministic gate,
  worktrees, ~4 workers, explicit interfaces.
- Missing: an eval for reviewer/prompt changes; protection of the checks that judge a wave; sandboxing.

## Claude Code / Codex

- LSP reaches background subagents since 2.1.280; subagents are notified of their background Bash;
  `Agent` takes `effort`; `claude agents --json` has `state`/`waitingFor`; 2.1.354 fixes worktree
  bugs. Codex 0.180 adds `exec --effort`, `plugin list --json`. No native feature replaces emet's core.
  <https://github.com/anthropics/claude-code/blob/main/CHANGELOG.md> <https://code.claude.com/docs/en/sub-agents>
- Not adopted: workflows or agent teams as dispatcher, `/ship` `/steward` for landing, Codex `--worktree`.

## Anthropic

- Cap review rounds, flag the class of bug, build evals from incidents
  <https://claude.dev/blog/solving-code-review-at-anthropic/> <https://claude.dev/blog/our-prs-doubled-every-45-days/>
- A change must not modify the check that judges it <https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/>
- Agents weaken assertions in large migrations <https://www.anthropic.com/research/migrating-api-to-rust>
- Effort and model selection <https://claude.dev/blog/which-claude-model-should-you-build-with/>
- Evals <https://www.anthropic.com/research/demystifying-evals-for-ai-agents>

## Matt Pocock and practitioners

- Skills 1.3.2 released, 1.4.0 pending, all 13 contracted skills exist; no mandatory change.
  <https://github.com/mattpocock/skills>
- Human review for one-way doors <https://www.aihero.dev/watch-me-ship-a-21-000-line-feature-with-mattpocock-skills~ez95n>
  <https://www.thoughtworks.com/en-us/radar/techniques/risk-tiered-human-oversight>
- Sandboxes <https://simonwillison.net/2026/Nov/17/external-sandboxes-for-coding-agents/>
- TDD dissent <https://martinfowler.com/articles/exploring-gen-ai/tdd-in-the-agent-loop.html>

## gentle-ai and ecosystem

- v4.0.0 retired SDD/OpenSpec for inline-first ODD. Worth taking: gate bound to the reviewed commit,
  reviewer-run probes, class-wide fix rounds, loop detector, conflict-marker guard, smaller loaded
  prompts. Not: its review transaction machinery, uncapped fix rounds, skill registry.
  <https://github.com/Gentleman-Programming/gentle-ai>
- Engram 3.9.0: search with 2-3 keywords in the language of the memories.

## Other tools (little new)

- Gate policy from a trusted base (agentrail, Factory, andon); red-at-baseline (gsd-core PR 6006);
  re-cut conflicted work (bmad-loop). Stalled or pivoted: ccpm, Taskmaster, Claude Squad, Vibe
  Kanban, Gas Town.

## Measured evidence (mostly preprints)

- LLM code review finds about 1/3 of known defects <https://arxiv.org/abs/2611.02566>
- Worktrees beat a shared workspace, best at 4 agents <https://arxiv.org/abs/2603.21489>
- LLM-written context files add cost without gain <https://arxiv.org/abs/2602.11988>
- Deny-lists help but network isolation cuts attacks far more <https://arxiv.org/abs/2610.07639>
- Vulnerabilities split across tickets pass review <https://arxiv.org/abs/2605.03952>
- Harness evals need hundreds of tasks to detect small effects <https://arxiv.org/abs/2610.04433>

## emet's own history (aggregate)

- Most holds are procedural; coordinator ~38% and workers ~47% of cost; 44% of sampled workers pass
  160K; `emet metrics` roughly doubles totals; recurring lessons: stale fork base, incomplete edit
  surfaces, handoff format.
