---
title: Primo avvio
description: Verifica l'installazione con emet doctor ed esegui emet per la prima volta.
seoTitle: Primo avvio di emet
sourceHash: 2869e111205d6af8
---

Verifica l'installazione con `emet doctor` ed esegui emet per la prima volta. Installa prima emet; vedi [Installazione](install.md).

## Prerequisiti

- emet installato, con `emet` nel tuo `PATH`.
- Un repo git con `gh` autenticato.
- Su Claude Code o Codex, il plugin `mattpocock-skills`.

## Passaggi

In ogni repo, esegui prima la skill `setup-matt-pocock-skills` (`/setup-matt-pocock-skills` su Claude Code; su Codex, la stessa skill del plugin `mattpocock-skills` con la sintassi `$` di Codex). Poi, in qualsiasi repo git:

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

In un terminale, `emet init` fa alcune domande: il tracker, il team e il progetto Linear (solo Linear), il branch trunk, il comando di verifica, che cosa succede dopo l'atterraggio di una spec e se il repo ha file di schema o di migrazione condivisi. Ogni domanda spiega che cos'è e che cosa cambia, e il valore predefinito è quello che emet ha rilevato, quindi Invio lo accetta. Prima di scrivere qualsiasi cosa stampa un riepilogo e chiede conferma, poi stampa un comando `Run this again without prompts:`. Ogni domanda ha un flag (`--tracker`, `--linear-team`, `--linear-project`, `--trunk`, `--check-cmd`, `--after-spec`, `--schema-paths`). `--yes` accetta i valori rilevati, `--dry-run` mostra i file e il diff senza scrivere nulla, e `--no-input` fallisce invece di chiedere. Ctrl+C annulla e non scrive nulla.

Senza un terminale, sotto un agente o in CI, emet non chiede mai: usa i flag e i valori rilevati, ed esce con `2` nominando il flag quando manca un valore richiesto, come `--tracker`.

Per cambiare un'impostazione in seguito, esegui `emet config`. Apre un menu di sezioni, mostra ogni valore attuale con una spiegazione su una riga e stampa il diff di `emet.config.json` prima di scrivere. `emet config explain` descrive ogni chiave; `emet config set <key>=<value>` ne modifica una senza terminale. Vedi il [riferimento della configurazione](../reference/configuration.md#keys-the-editor-handles).

All'interno di una sessione, `/emet:init` fa lo stesso di `emet init` (`$emet:init` su Codex). `emet init` lascia un marcatore `TODO(emet):` nei file `docs/agents/*.md` generati per tutto ciò che non riesce a dedurre da solo, come un lock condiviso del database di test o la proprietà dello schema; compilali. `emet preflight` rifiuta il dispatch finché ne resta uno.

Poi esegui emet dentro Claude Code (su Codex usa `$emet:run` al posto di `/emet:run`):

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

Se non indichi alcun flag di percorso, `/emet:run` propone un percorso (direct, quick o full), spiega perché, e scegli tu. Direct e quick servono per una modifica che sta in un solo ticket. Vedi [Percorsi](../concepts/runs-waves-specs.md#percorsi). La proposta di percorso non suggerisce mai una Polish run: parte solo con `--polish`.

## Controlla il risultato

Esegui `emet doctor .` in un terminale, oppure `/emet:doctor` dentro Claude Code (`$emet:doctor` su Codex). Riporta prima gli errori. Se `doctor` o `preflight` segnala un problema, vedi la [risoluzione dei problemi](../troubleshooting.md). Nulla viene mai installato o autenticato al posto dell'utente; il [riferimento delle dipendenze](../reference/dependencies.md) indica chi controlla cosa e documenta `EMET_SKIP_DEPENDENCY_CHECKS`.

## Prossimi passi

- [Tracker e landing](../how-to/configure-tracker.md): ticket su GitHub, Linear o locali, e come atterra una spec.
- [Eseguire emet su Codex](../how-to/use-codex.md): l'approvazione unica e i limiti sull'Agent host Codex.
- [Modelli e impegno](../how-to/choose-models.md): quale modello e quale impegno usa ogni ruolo.
- [Controllo della flotta](../how-to/check-a-fleet.md): controlla più repo in una volta.
- [Riferimento della configurazione](../reference/configuration.md) e [riferimento della CLI](../reference/cli.md): ogni chiave e ogni sottocomando.
