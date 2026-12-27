---
title: Fehlerbehebung
description: Fehler von emet doctor und emet preflight, nach dem Sichtbaren gruppiert, jeweils mit Ursache und Lösung.
seoTitle: Fehlerbehebung für emet doctor und preflight
sourceHash: f611bb8480daa780
---

Die Fehler von `emet doctor` und `emet preflight` beheben, nach dem Sichtbaren gruppiert, jeweils mit Ursache und Lösungsschritten. Die Begriffe folgen [GLOSSARY.md](../GLOSSARY.md). Wie die Prüfungen zusammenspielen, steht in der [Architektur](concepts/architecture.md).

<img src="brand/mascot/mascot-error.svg" alt="" width="96">

Ein Repo, das noch nur `forge.config.json`, `.forge/` oder `FORGE_*`-Variablen hat, funktioniert weiter: `emet` liest die Legacy-Namen, gibt eine stderr-Zeile aus, die jede Legacy-Datei nennt, und `emet migrate` benennt sie um.

- [Voraussetzungen](#voraussetzungen)
- [no emet.config.json](#no-emetconfigjson)
- [emet.config.json is malformed](#emetconfigjson-is-malformed)
- [docs/agents still has TODO(emet) markers](#docsagents-still-has-todoemet-markers)
- [Eine Abhängigkeitsprüfung schlägt fehl](#eine-abhängigkeitsprüfung-schlägt-fehl)
- [no longer documents a flag in --help](#no-longer-documents-a-flag-in---help)
- [Eine installierte Datei fehlt oder wurde seit der Installation bearbeitet](#eine-installierte-datei-fehlt-oder-wurde-seit-der-installation-bearbeitet)
- [Stop hook error: forge: No such file or directory](#stop-hook-error-forge-no-such-file-or-directory)
- [Keine freien Worker-Slots](#keine-freien-worker-slots)
- [Gesperrte Worktrees erwartet, weniger gefunden](#gesperrte-worktrees-erwartet-weniger-gefunden)
- [Ein Ticket wird von mehreren Worktrees oder Branches beansprucht](#ein-ticket-wird-von-mehreren-worktrees-oder-branches-beansprucht)
- [requiredCommands not on PATH](#requiredcommands-not-on-path)
- [Ein E2E-Befehl wird in einem Worker-Worktree verweigert](#ein-e2e-befehl-wird-in-einem-worker-worktree-verweigert)
- [Ein DONE-Ergebnis wird abgelehnt](#ein-done-ergebnis-wird-abgelehnt)
- [Cleanup behält einen gemergten Worktree](#cleanup-behält-einen-gemergten-worktree)
- [Das Pushen des Spec-Branches ist fehlgeschlagen](#das-pushen-des-spec-branches-ist-fehlgeschlagen)
- [Die Promotion ließ ihren Pull Request offen](#die-promotion-ließ-ihren-pull-request-offen)
- [Doctor warnt vor dem Host](#doctor-warnt-vor-dem-host)
- [Codex-Host](#codex-host)
- [Prüfen](#prüfen)
- [Siehe auch](#siehe-auch)

## Voraussetzungen

- `emet` liegt im `PATH`; siehe [Installation](start/install.md).
- Eine Shell im Repo-Stamm mit dem Problem.
- Die genaue Meldung von `emet doctor .` oder `emet preflight`: in der Liste oben suchen.

## no emet.config.json

**Symptom:** `emet doctor` gibt `no emet.config.json — run "emet init" here` aus.

**Ursache:** Das Repo hat noch keine `/emet`-Konfiguration.

**Lösung:**

1. `emet init` im Repo-Stamm ausführen.
2. Die erzeugte Konfiguration prüfen und die Dateien in `docs/agents/` ausfüllen.

## emet.config.json is malformed

**Symptom:** `emet.config.json is malformed: <reason>`; `emet preflight` endet mit Exit-Code 2.

**Ursache:** Die Konfiguration ist striktes JSON und wird gegen `emet/schema/emet.config.schema.json` validiert. Kommentare und abschließende Kommas werden abgelehnt.

**Lösung:**

1. Das in der Begründung genannte Feld korrigieren.
2. Oder die Konfiguration mit `emet init --force` neu erzeugen.

## docs/agents still has TODO(emet) markers

**Symptom:** `docs/agents/ still has N TODO(emet): marker(s)`; `emet doctor` meldet außerdem eine fehlende `docs/agents/<file>`.

**Ursache:** `emet init` hinterlässt überall dort eine Markierung, wo es keinen Wert erkennen kann.

**Lösung:**

1. Jede markierte Zeile ausfüllen oder auflösen und `emet init --force` ausführen.
2. `emet preflight` ausführen; es verweigert den Dispatch, solange eine Markierung übrig ist.

## Eine Abhängigkeitsprüfung schlägt fehl

**Symptom:** Zeilen `dependency: ...` in `emet doctor` oder ein blockierender Abhängigkeitsfehler in `emet preflight` (zum Beispiel fehlendes oder nicht angemeldetes `gh` oder das Plugin mattpocock-skills fehlt oder hat eine ungetestete Version).

**Ursache:** `/emet` braucht `git`, `gh` und das Plugin mattpocock-skills; siehe `emet/src/dependencies.ts` und `emet/src/skills.ts`.

**Lösung:**

1. Das Tool installieren oder anmelden oder den Skill `setup-matt-pocock-skills` ausführen (`/setup-matt-pocock-skills` unter Claude Code, derselbe Skill mit der `$`-Syntax von Codex unter Codex).
2. Ist eine Prüfung für die eigene Umgebung falsch, `EMET_SKIP_DEPENDENCY_CHECKS=1 emet preflight` ausführen, um sie zu einer Warnung herabzustufen.

## no longer documents a flag in --help

**Symptom:** `<tool> no longer documents <flags> in --help — emet relies on it` oder `could not be run — cannot verify <flags>`.

**Ursache:** `emet doctor` prüft die Flags, von denen `emet` abhängt, nicht nur, ob die Binärdatei existiert. Die installierte Version hat eines entfernt oder umbenannt.

**Lösung:** Eine Version des Tools installieren, die das Flag noch dokumentiert.

## Eine installierte Datei fehlt oder wurde seit der Installation bearbeitet

**Symptom:** `~/<path> is missing — re-run emet self install` oder `~/<path> was edited since install`.

**Ursache:** Die installierte Kopie stimmt nicht mehr mit dem Installationsmanifest überein.

**Lösung:**

1. `emet self install` erneut ausführen (aus einem Quellcode-Checkout `emet self install --from .`).
2. Liegt neben einer bearbeiteten Datei eine ausstehende `.new`-Datei, diese zusammenführen oder löschen.

## Stop hook error: forge: No such file or directory

**Symptom:** Claude Code gibt am Ende jedes Zuges `Stop hook error: … forge: No such file or directory` aus (oder dasselbe für `emet`).

**Ursache:** `~/.claude/settings.json` enthält noch einen Hook `forge guard` oder `emet guard`, dessen Binärdatei verschoben oder entfernt wurde.

**Lösung:**

1. `emet doctor .` ausführen. Es listet jeden toten Guard-Hook mit seinem Ereignis auf.
2. Den einen `cp … && jq …`-Befehl ausführen, den es ausgibt; er sichert `settings.json` und entfernt nur diese Hooks. Doctor ändert die Datei nie selbst.

## Keine freien Worker-Slots

**Symptom:** `No free worker slots at all: 0 free out of N` oder `only K/N worker slot(s) free`.

**Ursache:** Jeder Slot in `~/.local/state/emet/slots` wird von einem aktiven oder untätigen Lauf gehalten, sodass die Welle nicht vollständig dispatcht werden kann.

**Lösung:**

1. `emet status` ausführen, um zu sehen, wer jeden Slot hält.
2. Warten, bis ein Lauf einen Slot freigibt, oder `emet cleanup --run <runId>` für einen Lauf ausführen, von dem bekannt ist, dass er beendet ist.

## Gesperrte Worktrees erwartet, weniger gefunden

<img src="brand/mascot/mascot-sleep.svg" alt="" width="64">

**Symptom:** `Expected N locked worktree(s) for run <id>, found M`.

**Ursache:** Worker haben ihren Worktree nicht mit dem Sperrgrund beansprucht, oder `isolation: "worktree"` hat sie anderswo platziert. Siehe [`incidents.md`](../emet/reference/incidents.md).

**Lösung:**

1. `git worktree list --porcelain` ausführen und die gesperrten Einträge ansehen.
2. `emet lock-reason` für das erwartete Format des Grundes ausführen und den Worktree eines Workers damit neu sperren.
3. Wenn die Worker noch im Bootstrap sind, führe `emet preflight --run <id> --post-dispatch --wait` aus.

## Ein Ticket wird von mehreren Worktrees oder Branches beansprucht

**Symptom:** `<ticket> is claimed by N worktrees`, `has N branches` oder `is checked out on branch ..., but its own lock names ticket ...`.

**Ursache:** Ein Wiederholungsversuch oder eine fehlgeleitete Shell hat ein Duplikat hinterlassen.

**Lösung:**

1. Den kanonischen Worktree oder Branch behalten.
2. Den Rest löschen oder neu sperren.
3. `emet preflight` erneut ausführen.

## requiredCommands not on PATH

**Symptom:** `preflight.requiredCommands not on PATH: <names>`.

**Ursache:** `preflight.requiredCommands` in `emet.config.json` listet Binärdateien auf, die das Repo braucht.

**Lösung:**

1. Die genannten Binärdateien installieren.
2. Oder sie aus `preflight.requiredCommands` entfernen, wenn sie nicht mehr gebraucht werden.

## Ein E2E-Befehl wird in einem Worker-Worktree verweigert

**Symptom:** `emet guard: … runs E2E, which is denied inside a worker worktree`.

**Ursache:** Der Guard verweigert `playwright test` und `e2e`-Paketskripte in Worker-Worktrees. E2E läuft einmal pro Welle, bei deren Integration.

**Lösung:**

1. Melde den E2E-Lauf im Worker als ausstehend.
2. Lass den Koordinator ihn bei der Integration der Welle ausführen.

## Ein DONE-Ergebnis wird abgelehnt

**Symptom:** `emet results: DONE refused, fix the handoff note first`.

**Ursache:** Die Übergabenotiz des Worktrees besteht `handoff --check` nicht.

**Lösung:**

1. Führe `emet handoff --check` aus; es listet die Probleme und gibt die auszufüllende Vorlage aus.
2. Korrigiere die Notiz und führe `emet results --write` erneut aus.

## Cleanup behält einen gemergten Worktree

**Symptom:** `Kept N worktree(s) a session may be working in` mit `working directory of a live session` oder `live sessions could not be read`.

**Ursache:** `emet cleanup` entfernt nie einen Worktree, in dem eine aktive Sitzung arbeitet, und unter Claude Code gar keinen Worktree, wenn die Sitzungsliste nicht gelesen werden kann.

**Lösung:**

1. Beende die Sitzung oder verschiebe sie aus dem Worktree.
2. Wenn die Liste nicht gelesen werden kann, prüfe, ob `claude agents --json` funktioniert.
3. Führe `emet cleanup` erneut aus.

## Das Pushen des Spec-Branches ist fehlgeschlagen

**Symptom:** `pushing spec/<id> failed: …`, gefolgt von `the merge is local in spec/<id>`.

**Ursache:** Der Merge in den Spec-Branch war erfolgreich, nur der Push schlug fehl.

**Lösung:**

1. Behebe, was der Push meldet.
2. Führe den Befehl aus, den die Meldung nennt.

## Die Promotion ließ ihren Pull Request offen

**Symptom:** `emet promote` endet mit 1, oder `emet insights --audit` führt eine nicht gemergte Promotion auf.

**Ursache:** Ein Check ist fehlgeschlagen oder abgelaufen, oder ein `gh`-Aufruf hat einen Fehler geworfen.

**Lösung:**

1. Lies `failedChecks` und `error` in der Ausgabe von `emet promote`.
2. Behebe die Ursache und führe `emet promote --spec <id>` erneut aus; der offene Pull Request wird wiederverwendet.

## Doctor warnt vor dem Host

**Symptom:** Ein Block `Host (warning only)` in `emet doctor`: `no swap`, `tmpfs <mount> can grow to …` oder `the kernel OOM killer has killed …`.

**Ursache:** Jede dieser Bedingungen führt dazu, dass Worker wegen Speichermangels beendet werden.

**Lösung:**

1. Füge Swap hinzu oder verkleinere das genannte tmpfs; beides erfordert Root.
2. Senke nach OOM-Kills [`concurrency.maxLiveWorkers`](reference/configuration.md#concurrency).

## Codex-Host

Diese Hinweise gelten, wenn `agentHost` `"codex"` ist. Siehe [emet mit Codex ausführen](how-to/use-codex.md).

**Ein `codex`, das älter als `codex.minVersion` ist.** `emet doctor` vergleicht keine Versionen. Führe `codex --version` aus und installiere eine neuere `codex`-CLI, wenn sie älter als `codex.minVersion` (Standard `0.167.0`) ist.

**Ein fehlendes Flag `--json` oder `--output-schema`.** `emet doctor .` meldet ein `codex exec`, das eines der beiden Flags nicht dokumentiert; emet braucht beide, um Worker und Reviewer zu starten. Eine `codex`-Version installieren, die sie weiterhin dokumentiert.

**Ein konfiguriertes Modell ist nicht aufgeführt.** emet löst Modelle gegen `models_cache.json` im Run-Home auf, sonst im echten Codex-Home (nur lesend). Ein nicht aufgeführter Slug wird ersetzt, und die Ersetzung wird protokolliert. Wenn nichts aufgelöst wird, warnt `emet review-run`, nennt die Rolle sowie die aufgeführten Slugs und lässt Codex sein Standardmodell wählen. Einen aufgeführten Slug in `codex.models` setzen; siehe die [Konfigurationsreferenz](reference/configuration.md#codex).

## Prüfen

1. `emet doctor .` ausführen und bestätigen, dass es für das behobene Problem keinen Fehler mehr meldet.
2. `emet preflight` ausführen und bestätigen, dass es mit 0 endet.

## Siehe auch

- [Dokumentationsindex](README.md)
- [README](../README.md)
- [Erste Schritte](start/install.md)
- [Konfigurationsreferenz](reference/configuration.md)
- [Referenz der Abhängigkeiten](reference/dependencies.md)
