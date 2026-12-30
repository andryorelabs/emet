# First run

Check the install with `emet doctor` and run emet for the first time. Install emet first; see [Install](install.md).

## Prerequisites

- emet installed, with `emet` on your `PATH`.
- A git repo with `gh` authenticated.
- On Claude Code or Codex, the `mattpocock-skills` plugin.

## Steps

In each repo, run the `setup-matt-pocock-skills` skill first (`/setup-matt-pocock-skills` on Claude Code; on Codex, the same skill from the `mattpocock-skills` plugin with Codex's `$` skill syntax). Then, in any git repo:

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

In a terminal, `emet init` asks a few questions: the tracker, the Linear team and project (Linear only), the trunk branch, the check command, what happens after a spec lands and whether the repo has shared schema or migration files. Each question explains what it is and what it changes, and the default is what emet detected, so Enter accepts it. Before writing anything it prints a summary and asks you to confirm, then prints a `Run this again without prompts:` command. Every question has a flag (`--tracker`, `--linear-team`, `--linear-project`, `--trunk`, `--check-cmd`, `--after-spec`, `--schema-paths`). `--yes` accepts the detected values, `--dry-run` shows the files and the diff and writes nothing, and `--no-input` fails instead of asking. Ctrl+C cancels and writes nothing.

Without a terminal, or under an agent or in CI, emet never asks: it uses the flags and the detected values, and exits `2` naming the flag when a required value, such as `--tracker`, is missing.

To change a setting later, run `emet config`. It opens a menu of sections, shows each current value with a one-line explanation, and prints the diff of `emet.config.json` before it writes. `emet config explain` describes every key; `emet config set <key>=<value>` changes one without a terminal. See the [configuration reference](../reference/configuration.md#keys-the-editor-handles).

Inside a session, `/emet:init` does the same as `emet init` (`$emet:init` on Codex). `emet init` leaves a `TODO(emet):` marker in the generated `docs/agents/*.md` files for anything it cannot infer on its own, such as a shared test-database lock or schema ownership; fill those in. `emet preflight` refuses to dispatch while one remains.

Then run emet inside Claude Code (on Codex, use `$emet:run` instead of `/emet:run`):

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

When you give no route flag, `/emet:run` proposes a route (direct, quick or full), says why, and you pick. Direct and quick are for a change that fits one ticket. See [Routes](../concepts/runs-waves-specs.md#routes). Route never proposes a Polish run: it starts only with `--polish`.

## Check the result

Run `emet doctor .` in a terminal, or `/emet:doctor` inside Claude Code (`$emet:doctor` on Codex). It reports failures first. If `doctor` or `preflight` reports a problem, see [troubleshooting](../troubleshooting.md). Nothing is ever installed or logged in on your behalf; the [dependencies reference](../reference/dependencies.md) says who checks what and documents `EMET_SKIP_DEPENDENCY_CHECKS`.

## Next

- [Trackers and landing](../how-to/configure-tracker.md): GitHub, Linear or local tickets, and how a spec lands.
- [Running emet on Codex](../how-to/use-codex.md): the single approval and the limits on the Codex Agent host.
- [Models and effort](../how-to/choose-models.md): which model and effort each role uses.
- [Fleet check](../how-to/check-a-fleet.md): audit several repos at once.
- [Configuration reference](../reference/configuration.md) and [CLI reference](../reference/cli.md): every key and subcommand.
