# 0053. The gate chains a spec wave whose integration is deferred

Status: Accepted (2026-12-24)
Spec: #1141 (S7)
Amends [0037](0037-landing-per-spec.md).

## Context

[ADR-0037](0037-landing-per-spec.md) leaves `emet gate` unchanged, so only `--integration pass` answers `chain`. Repositories that run the integration suite once, at the final landing, pass `none` and must launch every later wave by hand.

## Decision

With `landing.unit: spec`, a clean non-final wave with `--integration none` answers `chain`. `fail` and `pending` still block, and the final landing still requires the integration result.

## Consequences

Waves chain unattended. An integration failure can surface only at the final landing.

## Alternatives considered

- **Require a passing suite on every wave**: rejected because the suite is slow and a host-wide singleton.
