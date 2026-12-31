---
title: Läufe, Wellen und Specs
description: Wie ein Lauf, eine Welle und eine Spec zusammenhängen und warum die Spec die Arbeitseinheit ist.
seoTitle: Läufe, Wellen und Specs in emet
sourceHash: 7bef12a8231ddb3e
---

Wie ein Lauf, eine Welle und eine Spec zueinander stehen. Die Begriffe folgen [GLOSSARY.md](../../GLOSSARY.md).

## Die Spec ist die Arbeitseinheit

Eine **Spec** ist das Anforderungsdokument für ein Feature, mit nummerierten Anforderungen `S1..Sn`. Sie wird geschrieben und freigegeben, bevor es ein Ticket gibt, und alles danach wird an ihr gemessen: Jedes Ticket nennt die Anforderungen, die es abdeckt, in einer Zeile `Covers:`, und jede Anforderung braucht mindestens ein Ticket und ein Abnahmeszenario. `emet validate` erzwingt beides vor der einen Freigabe. Siehe [`emet validate`](../reference/cli.md#gates-and-records).

Wenn eine Spec landet, aktualisiert sie die [lebenden Specs](living-specs.md), die das aktuelle Verhalten beschreiben.

## Tickets und Wellen

Ein **Ticket** ist eine aus der Spec abgeleitete Arbeitseinheit mit Schnittstellen, erlaubten Bearbeitungsflächen und einem Kontextbudget. Tickets hängen voneinander ab, deshalb können nicht alle gleichzeitig starten.

Eine **Welle** ist eine Abhängigkeitsebene: die Tickets, deren Blocker alle erledigt sind, gemeinsam losgeschickt. Die Menge der Tickets, die in einem Moment startbereit sind, ist die **Frontier**. Innerhalb einer Welle sind die Bearbeitungsflächen disjunkt, sodass Worker nie dieselbe Datei anfassen, und jeder Worker bekommt ein eigenes Worktree und einen eigenen lokalen Branch.

Eine Welle ist außerdem die Review-Einheit: Jede Welle bekommt ihr eigenes Review und ihr eigenes Gate, egal welche [Landing-Einheit](landing.md) gilt.

## Ein Lauf ist eine Ausführung

Ein **Lauf** ist eine Ausführung von `/emet:run` für eine Spec. Seine Lauf-ID verbindet die Claims, Worker-Slots, Sperren und Ergebnisse, die der Lauf erzeugt, und seine Aufzeichnungen liegen unter `.emet/runs/<run-id>/` im Haupt-Checkout.

Innerhalb eines Laufs führt eine Sitzung, der **Koordinator**, die Phasen aus, schickt Worker los, führt deren Branches zusammen und ist der einzige Schreiber des Trackers. Worker berichten über eine Handoff-Notiz und eine lokale Ergebnisdatei, nie an den Tracker. Siehe [ADR-0005](../adr/0005-coordinator-is-the-single-tracker-writer.md).

## Routen

Eine **Route** ist der Weg, den ein Lauf für eine Anfrage nimmt. `/emet:run` schlägt eine vor und begründet sie, und du wählst.

- **Direct**: Der Koordinator setzt das eine Ticket selbst um, und es wird kein Worker losgeschickt.
- **Quick**: Ein Worker setzt das eine Ticket um.
- **Full**: Die Spec wird in so viele Tickets und Wellen aufgeteilt, wie sie braucht.
- **Polish**: Der Koordinator setzt kleine Anpassungen nacheinander um, und du gibst sie beim Abschluss frei. Er startet nur mit `--polish` und wird nie vorgeschlagen.

Ein **Quick-Lauf** ist der kleine Fall: eine Spec mit genau einem Ticket, eine Interviewrunde und eine Welle, die für sich landet, egal welche Landing-Einheit das Repository hat. Siehe [ADR-0039](../adr/0039-quick-mode-lands-per-wave.md).

Ein **Direct-Lauf** ist ein Quick-Lauf, dessen eines Ticket der Koordinator selbst umsetzt. Er durchläuft dieselbe Freigabe, dasselbe Verify, Assess, Review, Gate und Landing wie ein Quick-Lauf, und ein frischer Reviewer führt das Review durch. Er umfasst höchstens `sizing.inlineMaxLines` Zeilen neuer Oberfläche, und eine Assess-Stufe `high` ist ein **Stop**: Nichts wird automatisch gemergt, und eine Person entscheidet. Siehe [ADR-0056](../adr/0056-direct-runs-and-the-proposed-route.md).

Ein **Polish-Lauf** ist für kleine Anpassungen gedacht, die einzeln eintreffen, während du eine App ausprobierst. `/emet:run --polish` startet ihn ohne Interview: Der Koordinator setzt jede Anfrage als eigenen Commit um und bittet um die eine Freigabe, wenn du den Stapel abschließt. Du kannst jede Änderung ablehnen, und ihr Commit wird rückgängig gemacht. Die Spec und ihr eines Ticket werden nach dieser Freigabe erstellt. Verify, Assess, das Review durch einen frischen Reviewer, Gate und Landing sind die eines Direct-Laufs, und eine Assess-Stufe `high` ist ein **Stop**. Siehe [ADR-0057](../adr/0057-polish-runs-approve-at-the-close.md).

## Wie sie zusammenspielen

1. Der Lauf interviewt dich und schreibt die Spec, leitet dann Tickets ab und gruppiert sie in Wellen.
2. Du gibst einmal frei. Die Freigabe hält Hashes der Spec und der Ticketliste fest, und der Dispatch verweigert sich, wenn sich eines davon danach ändert. Ein Polish-Lauf bittet um diese Freigabe beim Abschluss, wenn die Änderungen schon vorliegen.
3. Für jede Welle setzen Worker ihre Tickets parallel in Worktrees um. Der Koordinator führt ihre Branches in einen Integrations-Branch zusammen, und die Welle durchläuft [Review und Gates](review-and-gates.md).
4. Eine Welle, die besteht, wird [gelandet](landing.md), entweder allein oder zusammen mit dem Rest ihrer Spec.
5. Am Ende des Laufs speichert der Koordinator, was er gelernt hat, als [Lessons](memory.md).

Die Befehle hinter jedem Schritt stehen in der [CLI-Referenz](../reference/cli.md#runs-workers-and-slots) und in den dort aufgeführten [Gates und Aufzeichnungen](../reference/cli.md#gates-and-records).
