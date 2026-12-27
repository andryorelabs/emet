---
title: Risoluzione dei problemi
description: Errori di emet doctor ed emet preflight, raggruppati per ciò che si vede, ciascuno con causa e soluzione.
seoTitle: Risoluzione dei problemi di emet doctor e preflight
sourceHash: f611bb8480daa780
---

Risolvi gli errori di `emet doctor` ed `emet preflight`, raggruppati per ciò che si vede, ciascuno con causa e passaggi di soluzione. I termini seguono [GLOSSARY.md](../GLOSSARY.md). Per come i controlli si combinano, vedi l'[architettura](concepts/architecture.md).

<img src="brand/mascot/mascot-error.svg" alt="" width="96">

Un repo che ha ancora solo `forge.config.json`, `.forge/` o variabili `FORGE_*` continua a funzionare: `emet` legge i nomi legacy, stampa una riga su stderr che nomina ogni file legacy, e `emet migrate` li rinomina.

- [Prerequisiti](#prerequisiti)
- [no emet.config.json](#no-emetconfigjson)
- [emet.config.json is malformed](#emetconfigjson-is-malformed)
- [docs/agents still has TODO(emet) markers](#docsagents-still-has-todoemet-markers)
- [Un controllo delle dipendenze fallisce](#un-controllo-delle-dipendenze-fallisce)
- [no longer documents a flag in --help](#no-longer-documents-a-flag-in---help)
- [Un file installato manca o è stato modificato dopo l'installazione](#un-file-installato-manca-o-è-stato-modificato-dopo-linstallazione)
- [Stop hook error: forge: No such file or directory](#stop-hook-error-forge-no-such-file-or-directory)
- [Nessuno slot worker libero](#nessuno-slot-worker-libero)
- [Worktree bloccati attesi, ne sono stati trovati meno](#worktree-bloccati-attesi-ne-sono-stati-trovati-meno)
- [Un ticket è rivendicato da più worktree o branch](#un-ticket-è-rivendicato-da-più-worktree-o-branch)
- [requiredCommands not on PATH](#requiredcommands-not-on-path)
- [Un comando E2E viene negato in un worktree di worker](#un-comando-e2e-viene-negato-in-un-worktree-di-worker)
- [Un risultato DONE viene rifiutato](#un-risultato-done-viene-rifiutato)
- [Cleanup conserva un worktree già unito](#cleanup-conserva-un-worktree-già-unito)
- [Il push del branch di spec è fallito](#il-push-del-branch-di-spec-è-fallito)
- [La promozione ha lasciato aperta la pull request](#la-promozione-ha-lasciato-aperta-la-pull-request)
- [Doctor avvisa sull'host](#doctor-avvisa-sullhost)
- [Host Codex](#host-codex)
- [Verifica](#verifica)
- [Vedi anche](#vedi-anche)

## Prerequisiti

- `emet` nel `PATH`; vedi [Installazione](start/install.md).
- Una shell nella radice del repo che ha il problema.
- Il messaggio esatto di `emet doctor .` o `emet preflight`: trovalo nell'elenco qui sopra.

## no emet.config.json

**Sintomo:** `emet doctor` stampa `no emet.config.json — run "emet init" here`.

**Causa:** Il repo non ha ancora una configurazione `/emet`.

**Soluzione:**

1. Esegui `emet init` nella radice del repo.
2. Controlla la configurazione generata e compila i file in `docs/agents/`.

## emet.config.json is malformed

**Sintomo:** `emet.config.json is malformed: <reason>`; `emet preflight` esce con 2.

**Causa:** La configurazione è JSON rigoroso e viene validata rispetto a `emet/schema/emet.config.schema.json`. Commenti e virgole finali vengono respinti.

**Soluzione:**

1. Correggi il campo indicato nel motivo.
2. Oppure rigenera la configurazione con `emet init --force`.

## docs/agents still has TODO(emet) markers

**Sintomo:** `docs/agents/ still has N TODO(emet): marker(s)`; `emet doctor` segnala anche un `docs/agents/<file>` mancante.

**Causa:** `emet init` lascia un marcatore ovunque non riesca a rilevare un valore.

**Soluzione:**

1. Compila ogni riga marcata, oppure risolvile ed esegui `emet init --force`.
2. Esegui `emet preflight`; rifiuta il dispatch finché resta un marcatore.

## Un controllo delle dipendenze fallisce

**Sintomo:** righe `dependency: ...` in `emet doctor`, oppure un errore bloccante sulle dipendenze in `emet preflight` (per esempio `gh` mancante o non autenticato, o il plugin mattpocock-skills assente o in una versione non testata).

**Causa:** `/emet` richiede `git`, `gh` e il plugin mattpocock-skills; vedi `emet/src/dependencies.ts` e `emet/src/skills.ts`.

**Soluzione:**

1. Installa o autentica lo strumento, oppure esegui la skill `setup-matt-pocock-skills` (`/setup-matt-pocock-skills` su Claude Code, la stessa skill con la sintassi `$` di Codex su Codex).
2. Se un controllo è sbagliato per il tuo ambiente, esegui `EMET_SKIP_DEPENDENCY_CHECKS=1 emet preflight` per declassarlo a un avviso.

## no longer documents a flag in --help

**Sintomo:** `<tool> no longer documents <flags> in --help — emet relies on it`, oppure `could not be run — cannot verify <flags>`.

**Causa:** `emet doctor` verifica i flag da cui `emet` dipende, non solo che il binario esista. La versione installata ne ha eliminato o rinominato uno.

**Soluzione:** Installa una versione dello strumento che documenta ancora il flag.

## Un file installato manca o è stato modificato dopo l'installazione

**Sintomo:** `~/<path> is missing — re-run emet self install` oppure `~/<path> was edited since install`.

**Causa:** La copia installata non corrisponde più al manifesto di installazione.

**Soluzione:**

1. Riesegui `emet self install` (da un checkout dei sorgenti, `emet self install --from .`).
2. Se accanto a un file modificato esiste un file `.new` in sospeso, uniscilo o eliminalo.

## Stop hook error: forge: No such file or directory

**Sintomo:** Claude Code stampa `Stop hook error: … forge: No such file or directory` (o lo stesso per `emet`) alla fine di ogni turno.

**Causa:** `~/.claude/settings.json` contiene ancora un hook `forge guard` o `emet guard` il cui binario è stato spostato o rimosso.

**Soluzione:**

1. Esegui `emet doctor .`. Elenca ogni hook guard morto con il suo evento.
2. Esegui l'unico comando `cp … && jq …` che stampa; fa il backup di `settings.json` e rimuove solo quegli hook. Doctor non modifica mai il file da solo.

## Nessuno slot worker libero

**Sintomo:** `No free worker slots at all: 0 free out of N`, oppure `only K/N worker slot(s) free`.

**Causa:** Ogni slot in `~/.local/state/emet/slots` è occupato da un'esecuzione attiva o inattiva, quindi l'ondata non può essere inviata per intero.

**Soluzione:**

1. Esegui `emet status` per vedere chi occupa ogni slot.
2. Attendi che un'esecuzione liberi uno slot, oppure esegui `emet cleanup --run <runId>` per un'esecuzione che sai essere terminata.

## Worktree bloccati attesi, ne sono stati trovati meno

<img src="brand/mascot/mascot-sleep.svg" alt="" width="64">

**Sintomo:** `Expected N locked worktree(s) for run <id>, found M`.

**Causa:** I worker non hanno rivendicato il proprio worktree con il motivo del lock, oppure `isolation: "worktree"` li ha collocati altrove. Vedi [`incidents.md`](../emet/reference/incidents.md).

**Soluzione:**

1. Esegui `git worktree list --porcelain` e guarda le voci bloccate.
2. Esegui `emet lock-reason` per il formato atteso del motivo e blocca di nuovo con esso il worktree di un worker.
3. Quando i worker sono ancora in bootstrap, esegui `emet preflight --run <id> --post-dispatch --wait`.

## Un ticket è rivendicato da più worktree o branch

**Sintomo:** `<ticket> is claimed by N worktrees`, `has N branches`, oppure `is checked out on branch ..., but its own lock names ticket ...`.

**Causa:** Un nuovo tentativo o una shell instradata male ha lasciato un duplicato.

**Soluzione:**

1. Mantieni il worktree o il branch canonico.
2. Elimina o blocca di nuovo gli altri.
3. Riesegui `emet preflight`.

## requiredCommands not on PATH

**Sintomo:** `preflight.requiredCommands not on PATH: <names>`.

**Causa:** `preflight.requiredCommands` in `emet.config.json` elenca i binari di cui il repo ha bisogno.

**Soluzione:**

1. Installa i binari indicati.
2. Oppure rimuovili da `preflight.requiredCommands` se non servono più.

## Un comando E2E viene negato in un worktree di worker

**Sintomo:** `emet guard: … runs E2E, which is denied inside a worker worktree`.

**Causa:** Il guard nega `playwright test` e gli script `e2e` del pacchetto nei worktree di worker. L'E2E viene eseguito una volta per ondata, alla sua integrazione.

**Soluzione:**

1. Nel worker, segnala l'esecuzione E2E come in sospeso.
2. Lascia che il coordinatore la esegua quando integra l'ondata.

## Un risultato DONE viene rifiutato

**Sintomo:** `emet results: DONE refused, fix the handoff note first`.

**Causa:** La nota di passaggio del worktree non supera `handoff --check`.

**Soluzione:**

1. Esegui `emet handoff --check`; elenca i problemi e stampa il modello da compilare.
2. Correggi la nota, poi esegui di nuovo `emet results --write`.

## Cleanup conserva un worktree già unito

**Sintomo:** `Kept N worktree(s) a session may be working in`, con `working directory of a live session` o `live sessions could not be read`.

**Causa:** `emet cleanup` non rimuove mai un worktree in cui lavora una sessione attiva, né alcun worktree quando non può leggere l'elenco delle sessioni su Claude Code.

**Soluzione:**

1. Termina la sessione o spostala fuori dal worktree.
2. Quando l'elenco non è leggibile, verifica che `claude agents --json` funzioni.
3. Esegui di nuovo `emet cleanup`.

## Il push del branch di spec è fallito

**Sintomo:** `pushing spec/<id> failed: …`, seguito da `the merge is local in spec/<id>`.

**Causa:** Il merge nel branch di spec è riuscito ed è fallito solo il push.

**Soluzione:**

1. Risolvi ciò che il push segnala.
2. Esegui il comando indicato dal messaggio.

## La promozione ha lasciato aperta la pull request

**Sintomo:** `emet promote` esce con 1, oppure `emet insights --audit` elenca una promozione non unita.

**Causa:** Un check è fallito o scaduto, oppure una chiamata a `gh` ha sollevato un errore.

**Soluzione:**

1. Leggi `failedChecks` e `error` nell'output di `emet promote`.
2. Risolvi la causa ed esegui di nuovo `emet promote --spec <id>`; riusa la pull request aperta.

## Doctor avvisa sull'host

**Sintomo:** Un blocco `Host (warning only)` in `emet doctor`: `no swap`, `tmpfs <mount> can grow to …` o `the kernel OOM killer has killed …`.

**Causa:** Ognuna di queste condizioni fa uccidere i worker per mancanza di memoria.

**Soluzione:**

1. Aggiungi swap o riduci il tmpfs indicato; entrambe richiedono root.
2. Dopo kill per OOM, riduci [`concurrency.maxLiveWorkers`](reference/configuration.md#concurrency).

## Host Codex

Questi casi valgono quando `agentHost` è `"codex"`. Vedi [Eseguire emet su Codex](how-to/use-codex.md).

**Un `codex` più vecchio di `codex.minVersion`.** `emet doctor` non confronta le versioni. Esegui `codex --version` e, se è più vecchio di `codex.minVersion` (predefinita `0.167.0`), installa una CLI `codex` più recente.

**Un flag `--json` o `--output-schema` mancante.** `emet doctor .` segnala un `codex exec` che non documenta uno dei due flag; emet si affida a entrambi per avviare worker e revisori. Installa una versione di `codex` che li documenti ancora.

**Un modello configurato non è elencato.** emet risolve i modelli rispetto a `models_cache.json` nella home dell'esecuzione, altrimenti nella tua vera home di Codex (sola lettura). Uno slug non elencato viene sostituito e la sostituzione viene registrata. Se non si risolve nulla, `emet review-run` avvisa, indicando il ruolo e gli slug elencati, e lascia che Codex scelga il suo modello predefinito. Imposta uno slug elencato in `codex.models`; vedi il [riferimento della configurazione](reference/configuration.md#codex).

## Verifica

1. Esegui `emet doctor .` e conferma che non segnali più errori per il problema che hai risolto.
2. Esegui `emet preflight` e conferma che esca con 0.

## Vedi anche

- [Indice della documentazione](README.md)
- [README](../README.md)
- [Per iniziare](start/install.md)
- [Riferimento della configurazione](reference/configuration.md)
- [Riferimento delle dipendenze](reference/dependencies.md)
