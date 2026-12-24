# 0052. Cleanup stays inside its run and keeps live worktrees

Status: Accepted (2026-12-24)
Spec: #1141 (S1, S2)
Amends [0025](0025-cleanup-deletes-branches-whose-pull-request-merged.md).

## Context

[ADR-0025](0025-cleanup-deletes-branches-whose-pull-request-merged.md) runs the merged pull request sweep in every mode. Under `--run` it therefore reaches other specs' worktrees. A clean, unlocked coordinator worktree with a live session looks removable, and its ignored files, such as review ledgers and run records, are deleted with it.

## Decision

- Under `--run`, the sweep considers only the branches of that run or its spec.
- No mode removes a worktree that is the working directory of a live session.
- `.emet/` of a removed worktree is archived first.
- Every deleted branch and path is recorded in the journal.

## Consequences

Merged branches of other runs stay until a bare `emet cleanup`. An unreadable session list keeps the worktree.

## Alternatives considered

- **Keep the repo-wide sweep and only skip live sessions**: rejected because a paused session's ignored records would still be lost by an unrelated run.
