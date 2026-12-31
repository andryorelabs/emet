### Requirement: Toolchain pins match the pin table

Source: #1093 S2

The toolchain pin table `tools/toolchain.ts` matches every pinned tool: oxlint, oxfmt, oxlint-tsgolint, bun, node and zizmor.

#### Scenario: The pin test runs

- **WHEN** `bun run test` runs
- **THEN** `toolchain pins match tools/toolchain.ts` passes for every row

### Requirement: The zizmor action runs the pinned zizmor

Source: #1093 S3

`zizmorcore/zizmor-action` is SHA-pinned at the release that runs the zizmor version in the pin table.

#### Scenario: The workflow invariants run

- **WHEN** `tools/workflows-invariants.test.ts` runs
- **THEN** it passes

### Requirement: Major bumps are fixed in code, never by loosening config

Source: #1093 S5

Lint and type fallout from a dependency major is fixed in code, and no tsconfig or lint setting is loosened.

#### Scenario: Checks run after a major bump

- **WHEN** `bun run check` runs
- **THEN** typecheck, lint, format, knip and docs-link checks pass with no new rule-off in config

### Requirement: GitHub Actions are pinned at current releases

Source: #1188 S5

Every GitHub Action is SHA-pinned at its current release.

#### Scenario: The workflow checks run on a pull request

- **WHEN** a pull request runs
- **THEN** `actionlint + zizmor`, the label sync dry run and `tools/workflows-invariants.test.ts` pass

### Requirement: Lockfiles are bun-generated and frozen installs pass

Source: #1188 S7

`bun.lock` and `emet/bun.lock` are regenerated only by bun.

#### Scenario: A frozen install runs

- **WHEN** `bun install --frozen-lockfile` runs at the root and in `emet/`
- **THEN** both exit 0

### Requirement: Renovate decides when to rebase

Source: #1206 S2

`renovate.json5` sets `rebaseWhen` to `auto`, and `tools/renovate-config.test.ts` pins that value.

#### Scenario: The Renovate config is parsed

WHEN the config is parsed THEN `rebaseWhen` is `auto`.
