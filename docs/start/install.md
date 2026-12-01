# Install

Install emet, keep it up to date and remove it. Then [run it for the first time](first-run.md).

## Requirements

Claude Code or the Codex CLI, `git`, `gh` (authenticated) and the `mattpocock-skills` plugin, on Linux or macOS. Bun is needed only for `emet self install --from`; native Windows is unsupported (use WSL). The full list, with what checks each item, is in the [dependencies reference](../reference/dependencies.md).

## Install

Run the bootstrap script in a terminal. No Bun, no clone and no sudo are needed:

```bash
curl -fsSL https://emet.andryore.dev/install.sh | sh
```

The script refuses to run under sudo, downloads the standalone binary and `SHA256SUMS` for your platform to a temporary directory, verifies the checksum (and the attestation when `gh` is present), and only then hands off to `emet self install`. Nothing is written if a check fails. It does not edit your shell profile; if `~/.local/bin` is not on your `PATH`, add it.

`emet self install` places the binary under `~/.local/share/emet/versions/<version>/emet` and links it from `~/.local/bin/emet`. It then writes the Claude Code files: the reference prompts in `~/.claude/emet/`, the commands in `~/.claude/commands/emet/` and the agents in `~/.claude/agents/`, with the plugin placeholders rewritten to plain `~/.claude` paths. It merges the emet hooks into `~/.claude/settings.json` after a backup and leaves foreign hooks alone. When Codex is present it also writes the emet skills under `~/.agents/skills/emet/` and appends the emet hooks to `$CODEX_HOME/hooks.json` (default `~/.codex`); it never writes `config.toml`. Re-running it is safe, and a file you edited is kept with the new version written beside it as `<file>.new`.

To preview every write without making any, pass `--dry-run`. Arguments after `sh -s --` reach `emet self install`:

```bash
curl -fsSL https://emet.andryore.dev/install.sh | sh -s -- --dry-run
```

You can also pin a version, as in `sh -s -- 1.2.3`; the default is `latest`. To install from a checkout instead, run `emet self install --from <checkout>`; it needs `bun` and keeps `emet selftest` working.

### Codex

When Codex is present, `emet self install` prints a one-time step: open `/hooks` in Codex and press `t` on the events page to trust the emet hooks (or approve the "Hooks need review" prompt at startup). Until then the emet guard does not run. See [Running emet on Codex](../how-to/use-codex.md#install).

### Update

```bash
emet self update            # latest
emet self update 1.2.3      # a specific version
```

The release is downloaded, verified against `SHA256SUMS` (and the attestation when `gh` is present) and staged. The swap of the symlink and the installed files happens only when no worker slot is held. When a slot blocks it, the command prints `Not applied yet: slot <n> is held by <ticket> (<repo>)` and the update applies at the next session start after the slot frees. Running `emet self update` again applies an already staged version without downloading it again. A failure leaves the current version untouched and is recorded in the journal. The previous version is kept for rollback and older ones are pruned. `emet doctor` warns when an update is pending and points to `emet self update`.

### Auto-update

A `SessionStart` hook runs `emet self update --auto` in a detached background process, at most once a day. When a newer release exists it stages it, or applies it straight away when no worker slot is held; otherwise it stays pending until the slot frees and the next session starts. The previous version is kept for rollback.

Every outcome is written to the journal as a `self.update` event with `origin: "auto"` and an outcome of `offline`, `failed`, `staged` or `updated`. The time of the last check is saved only after a check finished, so being offline or a failed check never uses up the day: the next session start checks again.

To turn it off, set `EMET_AUTO_UPDATE=0` or run `emet self update --auto off`; `emet self update --auto on` turns it back on. Auto-update does nothing for plugin installs.

### Update notice

When a newer release is known, `emet` prints one line on stderr, after the command's own output, telling you to run `emet self update`. It says so when an update is already staged and which slot holds it back. It shows only for a person on an interactive terminal, not under an agent, in CI or with `--json`, at most once a day, and never on a plugin install. Set `EMET_NO_UPDATE_NOTIFIER=1` to turn it off.

### Uninstall

```bash
emet uninstall --dry-run     # list what would be removed
emet uninstall
```

It removes the versions directory, the `~/.local/bin/emet` symlink, the install state file, the Codex skills and every emet hook in both hook files, and it reverts the extras that `emet setup` recorded. A command file you edited and any foreign hooks are kept. See the [CLI reference](../reference/cli.md#setup-ledger-and-restore).

### Optional: plugins

Instead of the standalone install, or for the optional `emet-mascot`, you can install emet as a plugin. `emet self install` refuses while the emet plugin is installed and explains how to remove it; `--force` proceeds anyway, and `emet doctor` warns when both coexist. What a plugin ships depends on the Agent host. On Claude Code it brings `/emet:run`, the agents, the guard hooks and an `emet` shim that downloads a checksum-verified standalone binary on first use. The Codex plugin ships the `$emet:run`, `$emet:init` and `$emet:doctor` skills and a hook, but no agents and no `emet` shim.

:::install-tabs

```bash tab="Claude Code"
claude plugin marketplace add andryorelabs/emet
claude plugin install emet@emet-marketplace
```

```bash tab="Codex"
codex plugin marketplace add andryorelabs/emet
codex plugin add emet@emet-marketplace
```

:::

Every install gives you the same three entry points. On Claude Code they are the slash commands `/emet:run`, `/emet:init` and `/emet:doctor`; on Codex they are the `$emet:run`, `$emet:init` and `$emet:doctor` skills. The standalone install also puts `emet` on your `PATH`, so `emet init` and `emet doctor .` work in a plain terminal; with only a plugin, use the slash commands, or `! emet <subcommand>` inside a Claude Code or Codex session. On Claude Code the agent names differ: `emet:emet-worker` in the plugin, `emet-worker` standalone; Codex has no emet agents, because each worker is its own `codex exec` process.

To update a plugin install, see [Update emet](../how-to/update-emet.md).

## Next

[First run](first-run.md): check the install and run emet in a repo.
