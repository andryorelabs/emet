---
title: Esecuzioni, ondate e spec
description: Come un'esecuzione, un'ondata e una spec si relazionano tra loro.
seoTitle: Esecuzioni, ondate e spec in emet
sourceHash: 7bef12a8231ddb3e
---

Come un'esecuzione, un'ondata e una spec si relazionano tra loro. I termini seguono [GLOSSARY.md](../../GLOSSARY.md).

## La spec è l'unità di lavoro

Una **Spec** è il documento dei requisiti di una funzionalità, con requisiti numerati `S1..Sn`. Viene scritta e approvata prima che esista qualsiasi ticket, e tutto ciò che segue si misura rispetto a essa: ogni ticket indica i requisiti che copre in una riga `Covers:`, e ogni requisito richiede almeno un ticket e uno scenario di accettazione. `emet validate` verifica entrambe le cose prima dell'unica approvazione. Vedi [`emet validate`](../reference/cli.md#gates-and-records).

Quando una spec atterra, aggiorna le [spec vive](living-specs.md) che descrivono il comportamento attuale.

## Ticket e ondate

Un **Ticket** è un'unità di lavoro derivata dalla spec, con interfacce, superfici di modifica consentite e un budget di contesto. I ticket dipendono l'uno dall'altro, quindi non possono partire tutti insieme.

Un'**Ondata** (Wave) è uno strato di dipendenze: i ticket i cui blocchi sono tutti completati, inviati insieme. L'insieme dei ticket pronti per il dispatch in un dato momento è la **Frontier**. All'interno di un'ondata le superfici di modifica sono disgiunte, quindi i worker non toccano mai lo stesso file, e ogni worker ha il proprio worktree e il proprio branch locale.

Un'ondata è anche l'unità di review: ogni ondata ha la propria review e il proprio gate, qualunque sia l'[unità di landing](landing.md).

## Un'esecuzione è una singola esecuzione

Una **Run** (esecuzione) è una singola esecuzione di `/emet:run` per una spec. Il suo id lega insieme i claim, gli slot dei worker, i lock e i risultati che l'esecuzione crea, e i suoi record si trovano in `.emet/runs/<run-id>/` nel checkout principale.

All'interno di un'esecuzione, una sessione, il **Coordinatore**, esegue le fasi, invia i worker, unisce i loro branch ed è l'unico a scrivere sul tracker. I worker riferiscono tramite una nota di handoff e un file di risultato locale, mai al tracker. Vedi [ADR-0005](../adr/0005-coordinator-is-the-single-tracker-writer.md).

## Percorsi

Un **Percorso** (Route) è la strada che un'esecuzione prende per una richiesta. `/emet:run` ne propone uno e spiega perché, e scegli tu.

- **Direct**: il coordinatore implementa da sé l'unico ticket, e non viene inviato alcun worker.
- **Quick**: un worker implementa l'unico ticket.
- **Full**: la spec viene divisa in tanti ticket e ondate quanti ne servono.
- **Polish**: il coordinatore implementa piccoli aggiustamenti uno alla volta, e tu li approvi alla chiusura. Parte solo con `--polish` e non viene mai proposto.

Una **Quick run** è il caso piccolo: una spec con esattamente un ticket, un round di intervista e un'ondata che atterra da sola, qualunque sia l'unità di landing del repository. Vedi [ADR-0039](../adr/0039-quick-mode-lands-per-wave.md).

Una **Direct run** è una quick run il cui unico ticket è implementato dal coordinatore stesso. Passa per la stessa approvazione, verify, assess, review, gate e landing di una quick run, e la review è fatta da un reviewer nuovo. Ammette al massimo `sizing.inlineMaxLines` righe di nuova superficie, e un livello assess `high` è uno **Stop**: niente viene unito automaticamente e decide una persona. Vedi [ADR-0056](../adr/0056-direct-runs-and-the-proposed-route.md).

Una **Polish run** serve per i piccoli aggiustamenti che arrivano uno alla volta mentre provi un'applicazione. `/emet:run --polish` la avvia senza intervista: il coordinatore implementa ogni richiesta in un commit a sé e chiede l'unica approvazione quando chiudi il lotto. Puoi rifiutare qualsiasi modifica, e il suo commit viene annullato. La spec e il suo unico ticket sono creati dopo quell'approvazione. Verify, assess, la review di un reviewer nuovo, il gate e il landing sono quelli di una Direct run, e un livello assess `high` è uno **Stop**. Vedi [ADR-0057](../adr/0057-polish-runs-approve-at-the-close.md).

## Come si incastrano

1. L'esecuzione ti intervista e scrive la spec, poi ricava i ticket e li raggruppa in ondate.
2. Approvi una sola volta. L'approvazione registra gli hash della spec e dell'elenco dei ticket, e il dispatch rifiuta di procedere se uno dei due cambia in seguito. Una Polish run chiede questa approvazione alla chiusura, quando le modifiche esistono già.
3. Per ogni ondata, i worker implementano i loro ticket in worktree paralleli. Il coordinatore unisce i loro branch in un branch di integrazione, e l'ondata passa per [review e gate](review-and-gates.md).
4. Un'ondata che supera i controlli viene [fatta atterrare](landing.md), da sola o insieme al resto della sua spec.
5. Alla fine dell'esecuzione il coordinatore salva ciò che ha imparato come [lezioni](memory.md).

Per i comandi dietro ogni passaggio, vedi il [riferimento della CLI](../reference/cli.md#runs-workers-and-slots) e i [gate e record](../reference/cli.md#gates-and-records) che elenca.
