# 0054. The gate reads policy from the trusted base

Status: Accepted (2026-12-27)
Spec: #1167 (S3, S4, S12)

## Context

A **Wave** is judged by `emet gate`, `emet assess` and the landing commands, which read `emet.config.json` from the checkout. A wave can therefore loosen the budgets, review settings or full-suite command that judge it.

## Decision

Policy is read from the **Trusted base**: the trunk revision, never the spec branch tip. The checkout's config is used only when the trusted base has none. A change to the files that decide what passes (emet config, hooks, lint and test settings, removed or skipped tests) raises the risk tier to `high`. Above the `passive` tier the gate needs a review ledger for the reviewed commit.

## Consequences

A config change takes effect only after it has landed on trunk. A missing or stale review record holds the wave instead of merging it.

## Alternatives considered

- **Read the checkout and warn**: rejected because a warning does not stop an unattended merge.
- **Signed review receipts**: rejected as far more machinery than recording the reviewed commit.
