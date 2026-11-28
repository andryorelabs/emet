# Models and effort

`/emet` picks a model and a reasoning effort per role automatically; there is nothing to switch by hand mid-run. The first sections describe the Claude Code host; the [Codex host](#codex-host) has its own defaults. Every Claude Code key is in the [configuration reference](../reference/configuration.md#models).

## Prerequisites

- emet installed; see [Install](../start/install.md).
- A repository with `emet.config.json` (run `emet init` if it is missing).

## Claude Code host

| Role                                           | Model                  | Effort              | Set by                                      |
| ---------------------------------------------- | ---------------------- | ------------------- | ------------------------------------------- |
| Planning (Phases 1–4)                          | Opus, via `opusplan`   | your session's      | you, once                                   |
| Coordinator, Phase 5 on                        | Sonnet, via `opusplan` | your session's      | you, once                                   |
| Workers (Phase 7)                              | Sonnet                 | `medium`            | `agents/emet-worker.md`, or `models.worker` |
| Review, `passive` tier (docs-only diff)        | none                   | —                   | `emet assess`                               |
| Review, `medium` tier (ordinary source change) | Opus                   | `medium`            | `models.reviewer.medium`                    |
| Review, `high` tier (risky paths or sinks)     | Opus                   | `medium` by default | `models.reviewer.high`                      |
| CI-log triage (Phase 8)                        | Haiku                  | —                   | `models.triage`                             |

On Claude Code, the two agent definitions (installed by `emet self install` to `~/.claude/agents/`) pin their own `model`/`effort` in frontmatter, so the coordinator's own model/effort choice never leaks into a worker or the reviewer. `emet doctor` reports (never blocks on) either file going missing. `emet preflight` does block dispatch when `emet-worker` or `emet-reviewer` is missing, because Phase 6 and Phase 8 dispatch by `subagent_type`.

## Risk-tier routing

Phase 8 runs `emet assess --base <trunk> --head <integration branch>`, which classifies the diff deterministically and prints JSON with the tier, the reasons and the recommended reviewer model/effort:

- `passive`: docs-only diff; no reviewer is dispatched.
- `medium`: the reviewer runs on `models.reviewer.medium`.
- `high`: the diff touches auth, security, payments, webhooks, CI, the installer, lockfiles, migrations, a dangerous sink (raw SQL, pipe-to-shell and the like) or a path matching `review.highRiskPaths`. The reviewer runs on `models.reviewer.high`, and auto-merge lands the PR only with green checks and no open review finding.

A ticket that touches high-risk paths can carry a `Model:` line (for example `Model: opus` or `Model: opus/high`), which overrides `models.worker` for that worker only.

## Haiku triage

On Claude Code, the coordinator never reads a CI log whole. A failing check is handed to an agent on `models.triage` (default `haiku`), which returns at most about 2k tokens with `file:line` pointers for the fix.

## Config

These are the Claude Code `models` keys. Every key is optional, and the defaults reproduce the Claude Code table above:

```json
{
  "models": {
    "worker": { "model": "sonnet", "effort": "medium" },
    "reviewer": {
      "medium": { "model": "opus", "effort": "medium" },
      "high": { "model": "opus", "effort": "medium" }
    },
    "triage": "haiku"
  },
  "review": { "highRiskPaths": [] }
}
```

`review.highRiskPaths` is a list of extra case-insensitive path substrings that force the `high` tier. To get more scrutiny on risky waves, raise `models.reviewer.high.effort` (for example to `high`).

## Codex host

With `agentHost` set to `"codex"`, each worker and reviewer is its own `codex exec` process with `-m` and `model_reasoning_effort` set per role. The defaults of the [`codex`](../reference/configuration.md) section are:

| Role                        | Model           | Effort                           | Fallbacks                    |
| --------------------------- | --------------- | -------------------------------- | ---------------------------- |
| Session (`$emet:run`)       | `gpt-5.6-terra` | `medium` (`high` while planning) | `gpt-5.6-luna`, `gpt-6-luna` |
| Worker                      | `gpt-5.6-terra` | `medium`                         | `gpt-5.6-luna`, `gpt-6-luna` |
| Worker with a `Model:` line | `gpt-5.6-terra` | `xhigh`                          | `gpt-5.6-luna`, `gpt-6-luna` |
| Reviewer, `medium` tier     | `gpt-5.6-terra` | `high`                           | `gpt-5.6-luna`, `gpt-6-luna` |
| Reviewer, `high` tier       | `gpt-5.6-terra` | `high`                           | `gpt-5.6-luna`, `gpt-6-luna` |
| Triage                      | `gpt-6-luna`    | `medium`                         | `gpt-5.6-luna`               |

`emet dispatch` and `emet review-run` resolve each slug against `models_cache.json`, read from the run's overlay home and else from your real Codex home (read only). They keep a slug that is listed there and supports the effort, else follow the model's upgrade, then the fallbacks, then omit `-m`, and log every substitution; when nothing resolves, `emet review-run` fails before the model call and names the role and the listed slugs. The overlay `config.toml` the run generates also carries the resolved `model` and `model_reasoning_effort`. Effort `ultra` is never sent. The `passive` tier starts no reviewer.

Re-tune after a few real waves when:

- workers need repeated fix rounds: raise `codex.models.worker.effort`, or put a `Model:` line on the risky ticket;
- reviews of `high`-tier waves miss findings: raise `codex.models.reviewer.high.effort`;
- the log shows a substitution: Codex renamed or retired a slug, so update the slug.

The real-Codex run in the [probe report](../research/codex-probe-report.md) used effort `low` and the cheapest resolved model (`gpt-6-luna`), and the reviewer model resolved through the cache.

## Why two reviewers in the high tier

A `high` wave on the Claude Code host gets the Dual review when `codex` is on PATH: the Claude reviewer and a Codex reviewer read the same package in parallel, and the coordinator merges their findings. One model shares its own blind spots, which is why the second read comes from another model. Medium waves keep one reviewer, so their cost does not change, and `review.dual: off` always runs one. See [Review and gates](../concepts/review-and-gates.md) and [ADR-0040](../adr/0040-dual-review-in-the-high-tier.md). For an even higher-stakes wave on Claude Code, you can also run `/code-review ultra` by hand afterward; `/emet` never dispatches that on its own. `/code-review ultra` is a Claude Code command; this page documents no Codex equivalent.

## What you set once, yourself (Claude Code)

On the Claude Code host, `/emet` can't switch these mid-run. They live in Claude Code's `~/.claude/settings.json`; the Codex host does not read that file, and its models come from the `codex` section above.

- `model: "opusplan"` in `~/.claude/settings.json`: this is what makes Phases 1–4 run on Opus and Phase 5 onward run on Sonnet, with no `/model` needed. `emet doctor` warns (never edits your settings) if it's unset.
- A session effort of `medium` or `high` rather than `xhigh`: the workers and reviewer already carry their own effort regardless of yours, and a high global default mostly adds cost to the coordinator's own turns (dispatch bookkeeping, merges, reports) that don't need it.
- `permissions.defaultMode` able to run unattended (`auto`, `acceptEdits`, or `bypassPermissions`), plus `permissions.deny` rules blocking `git push * main|master` and `git push --force *`. `emet doctor` warns on both, since a wave that stalls on a permission prompt or that can force its way past the trunk branch defeats the point of running unattended.

These are starting points, not settled numbers. Opus 5.5 launched 2026-09-22, and effort/model choice for coding agents is still an active area; re-tune after a few real waves rather than treating this table as final.

## Check

Run `emet doctor`. It warns when `model: "opusplan"`, the session effort or `permissions.defaultMode` in `~/.claude/settings.json` differ from the starting points above.
