# 0051. Clack prompts as the pinned runtime dependency

Status: Accepted (2026-11-30)
Spec: #1115 (S7)
Amends [0001](0001-root-dev-tooling-package-separate-from-runtime.md): `emet/package.json` gains its first runtime dependencies, the exact-pinned `@clack/prompts` and `@clack/core`.

## Context

`emet config` and `emet init` now ask questions on an interactive terminal: section menus, pre-filled text fields, choices and a confirm before writing. The only prompt in the runtime is `createPrompter` in `setup.ts`, a readline loop that answers an empty string at end of input. It cannot draw a menu, cannot tell a closed stdin from an empty answer, and leaves cancelling to the caller. [0001](0001-root-dev-tooling-package-separate-from-runtime.md) keeps `emet/` free of dependencies so the installed copy ships nothing but the CLI. A source install runs `bun install` in `~/.claude/emet`, and a compiled binary bundles whatever `emet/` imports.

## Decision

`emet/package.json` lists `@clack/prompts` and `@clack/core` under `dependencies` with exact versions and no ranges. They are the only runtime dependencies allowed, and `tools/runtime-package.test.ts` fails on any other dependency or on a range. Renovate raises them like any other pin.

Commands never import clack. They go through the Prompt adapter in `emet/src/prompt.ts`: `createPromptAdapter(mode, streams)` with `text`, `select`, `confirm`, `note` and `group`, which resolve to the answer or to `CANCELLED`. Its three modes are:

- `clack` on an interactive terminal draws `@clack/prompts`.
- `accessible` when `ACCESSIBLE=1` asks numbered line prompts through `createPrompter`, with no redraw.
- `none` makes every prompt throw a usage error (exit 2) naming the flag that answers it.

A closed stdin, Ctrl+C or Escape resolves as cancelled. The terminal is restored, the command writes nothing and exits 130.

## Consequences

- A source install downloads two small packages and their three transitive dependencies; a compiled binary bundles them.
- Swapping or dropping clack touches only `prompt.ts`, since no command imports it.
- Each prompt has to declare its flag, so a prompt without a flag equivalent cannot be written.
- Raising the pins goes through review like any other runtime change.

## Alternatives considered

- **Extend `createPrompter` by hand**: rejected because arrow-key menus, redraw and raw-mode restore are what clack already does well, and writing them ourselves is more runtime code to own than two pinned packages.
- **`inquirer` or `prompts`**: rejected for a larger dependency tree, or for no recent releases.
- **Version ranges**: rejected because a source install would resolve a different tree on each machine.
