# 0056. Direct runs and the proposed route

Status: Accepted (2026-12-27)
Spec: #1167 (S16)
Amended by [0057](0057-polish-runs-approve-at-the-close.md): a fourth route, started only by its flag, asks for the approval at the close.

## Context

Every change pays for a spec, a worker and, in a full run, waves. For a small change the **Coordinator** can implement it at lower cost, and choosing `--quick` is left to the person.

## Decision

`/emet:run` proposes a **Route** (direct, quick or full) and the person picks. A **Direct run** is a quick run whose one ticket the coordinator implements itself; approval, verify, assess, review by a fresh reviewer, gate and landing are unchanged, and a `high` tier is a **Stop**.

## Consequences

Small changes cost one agent less. The saving is not yet measured; `emet metrics` is used to compare routes.

## Alternatives considered

- **Choose the route automatically**: rejected until runs show the proposal is reliable.
- **No reviewer on direct runs**: rejected because the author would judge their own work.
