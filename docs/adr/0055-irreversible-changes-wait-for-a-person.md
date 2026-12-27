# 0055. Irreversible changes wait for a person

Status: Accepted (2026-12-27)
Spec: #1167 (S5)
Amends [0029](0029-gate-fixes-findings-and-continues.md).

## Context

[ADR-0029](0029-gate-fixes-findings-and-continues.md) keeps a run going unattended. A migration or a data-destroying statement cannot be undone by reverting the commit that carried it.

## Decision

A landing that carries an **Irreversible change** is left for a person to merge. `landing.holdIrreversible` (default `true`) turns this off per repository. With `landing.unit: spec` the waves still integrate and only the final landing waits; in merge mode `emet land` needs `--allow-irreversible`.

## Consequences

Runs that add migrations no longer merge unattended. Detection is by path and statement, so it can hold a harmless additive migration.

## Alternatives considered

- **Auto-merge when green**: rejected because checks do not show that lost data can be recovered.
- **Stop every wave**: rejected because integration into the spec branch is reversible.
