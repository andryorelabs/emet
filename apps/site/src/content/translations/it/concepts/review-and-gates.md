---
title: Review e gate
description: Come la doppia review e i gate decidono se il lavoro può atterrare.
seoTitle: Review e gate in emet
sourceHash: 12f8825c1bb79b9a
---

Come la doppia review e i gate decidono se il lavoro può atterrare. I termini seguono [GLOSSARY.md](../../GLOSSARY.md).

## Un reviewer controlla l'ondata rispetto alla spec

Dopo che i branch di un'ondata sono stati uniti nel branch di integrazione, un **Reviewer** legge il risultato in un contesto nuovo e lo verifica rispetto alla spec. Il reviewer è un agente separato, mai il worker che ha scritto il codice.

Quanta review riceve un'ondata dipende dal suo rischio. `emet assess` classifica il diff in modo deterministico in uno di tre livelli:

- `passive`: un diff solo di documentazione. Nessun reviewer viene eseguito.
- `medium`: una normale modifica ai sorgenti. Viene eseguito un reviewer.
- `high`: il diff tocca terreno rischioso come autenticazione, pagamenti, CI, migrazioni o sink pericolosi. Queste ondate ricevono la **Dual review** (doppia review).

Anche un diff che modifica ciò che lo giudica è `high`: la configurazione di emet, `.gitattributes`, le impostazioni o gli hook dell'host, i file di standard per agenti, la configurazione di lint, tipi o test, gli script di `package.json`, un test eliminato, un marcatore skip o only aggiunto, o più asserzioni rimosse che aggiunte. Un test rinominato non è un'eliminazione. Le motivazioni indicano cosa è stato trovato.

## Dual review nel livello high

Un'ondata `high` è letta da due reviewer in parallelo sullo stesso pacchetto: il reviewer Claude e un reviewer Codex. Un modello condivide i propri punti ciechi, quindi una seconda lettura indipendente è lo scopo.

Il coordinatore poi unisce i due insiemi di rilievi. Un rilievo sollevato da entrambi i reviewer resta aperto come concordato. Un rilievo sollevato da un solo reviewer viene valutato dal coordinatore, che lo mantiene o lo scarta con una regola registrata. Un rilievo che contraddice un requisito che hai scelto esplicitamente non viene mai scartato.

La Dual review viene eseguita solo quando il livello è `high`, l'host è Claude Code, il binario `codex` è nel PATH e `review.dual` non è `off`. Altrimenti viene eseguito un solo reviewer. Le ondate medium e passive costano lo stesso in entrambi i casi, e i token dei reviewer raddoppiano circa solo nelle ondate high. Vedi [ADR-0040](../adr/0040-dual-review-in-the-high-tier.md).

## I rilievi si verificano, non si danno per buoni

La CLI verifica ciò che il reviewer afferma:

- **Verdetti di copertura.** Per ogni requisito il reviewer dichiara met, partial o unmet. Un `met` deve indicare un test. Un `met` il cui file di test o nome del test manca, o un requisito senza verdetto, diventa un rilievo `verification-gap` aperto. La CLI non esegue test da sola; lo fa la suite completa sul branch di integrazione.
- **Rilievi preesistenti.** Un rilievo su una riga che l'ondata non ha aggiunto o modificato viene riportato ma non blocca mai il gate.
- **Opzioni dell'utente.** Un requisito che hai scelto esplicitamente è contrassegnato come opzione dell'utente. Un rilievo contro di esso blocca a ogni livello e gravità, anche su una riga non toccata, e comporta un round di correzione, non un arresto di per sé.
- **Rilievi respinti.** `emet review --ticket <t> --reject <id> --why <reason>` segna un rilievo come `rejected`. Non blocca più, viene contato a parte e resta ignorato se segnalato di nuovo, e il registro conserva il motivo. Le opzioni dell'utente e i rilievi `intent_gap` non possono essere respinti.

## Il gate decide

Le fasi non decidono mai da sole che il lavoro possa procedere. `emet gate` legge il record di verifica, i rilievi aperti, il livello di rischio, la CI, la suite di integrazione e i budget, e stampa una decisione:

- `merge` o `chain`: il lavoro può proseguire.
- `hold`: manca qualcosa che emet può risolvere da solo, come rilievi che può correggere o un controllo ancora in corso.
- `stop`: una persona deve pronunciarsi prima che l'esecuzione prosegua.
- `defer`: il ticket ha fallito troppi tentativi; viene messo da parte e il resto dell'ondata continua.

Sopra il livello `passive`, il gate richiede un registro di revisione per il commit revisionato. Prende il livello dal record scritto da `emet assess`, non dal chiamante, e trattiene quando `HEAD` si è spostato dopo la revisione senza una nuova verifica.

## La policy viene dalla base attendibile

`emet gate`, `assess`, `land`, `spec-branch land`, `chain` e `self-check` leggono `emet.config.json` dalla **base attendibile** (Trusted base): la revisione del trunk (`<remote>/<trunk>`, o il trunk locale quando `landing.mode` è `merge`), mai la punta del branch della spec. Un'ondata quindi non può allentare le impostazioni di revisione, gate, budget, pull request o suite completa che la giudicano.

La configurazione del checkout viene usata solo quando la base attendibile non ne ha una, perciò una modifica alla configurazione ha effetto dopo essere atterrata sul trunk. Vedi [ADR-0054](../adr/0054-gate-reads-policy-from-the-trusted-base.md).

## Round di correzione

Quando ci sono rilievi bloccanti aperti, il gate si ferma e chiede un **Fix round** (round di correzione): il coordinatore corregge i rilievi aperti e un reviewer ricontrolla solo quelli, non l'intero diff. I round di correzione hanno un proprio budget, separato da quello dei round di review.

Il gate si arresta quando un rilievo mostra che la spec stessa era sbagliata, quando i round di correzione finiscono con rilievi ancora aperti, o quando la suite di integrazione fallisce una seconda volta dopo che le sue spec fallite sono state rieseguite. Una CI che non è mai stata eseguita a causa della macchina o del provider viene ritentata senza addebitare un tentativo di correzione, e segnalata come problema di infrastruttura la seconda volta consecutiva.

Per le chiavi, vedi [`review`](../reference/configuration.md#review), [`gate`](../reference/configuration.md#gate) e [`budgets`](../reference/configuration.md#budgets). Per i comandi, vedi [`emet assess`, `emet review` e `emet gate`](../reference/cli.md#gates-and-records). Per scegliere i modelli dei reviewer, vedi [Modelli ed effort](../how-to/choose-models.md).
