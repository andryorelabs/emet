---
title: Erster Lauf
description: Die Installation mit emet doctor prüfen und emet zum ersten Mal ausführen.
seoTitle: Erster Lauf mit emet
sourceHash: 2869e111205d6af8
---

Die Installation mit `emet doctor` prüfen und emet zum ersten Mal ausführen. Zuerst emet installieren; siehe [Installation](install.md).

## Voraussetzungen

- emet ist installiert, und `emet` liegt in deinem `PATH`.
- Ein Git-Repo mit angemeldetem `gh`.
- Unter Claude Code oder Codex das Plugin `mattpocock-skills`.

## Schritte

In jedem Repo zuerst den Skill `setup-matt-pocock-skills` ausführen (`/setup-matt-pocock-skills` unter Claude Code; unter Codex derselbe Skill aus dem Plugin `mattpocock-skills` mit der `$`-Skill-Syntax von Codex). Danach, in einem beliebigen Git-Repo:

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

In einem Terminal stellt `emet init` ein paar Fragen: den Tracker, das Linear-Team und -Projekt (nur Linear), den Trunk-Branch, den Check-Befehl, was passiert, nachdem eine Spec gelandet ist, und ob das Repo gemeinsame Schema- oder Migrationsdateien hat. Jede Frage erklärt, was sie ist und was sie ändert, und die Vorgabe ist das, was emet erkannt hat, sodass Enter sie übernimmt. Bevor etwas geschrieben wird, gibt es eine Zusammenfassung aus und bittet dich um Bestätigung, dann gibt es einen Befehl `Run this again without prompts:` aus. Jede Frage hat ein Flag (`--tracker`, `--linear-team`, `--linear-project`, `--trunk`, `--check-cmd`, `--after-spec`, `--schema-paths`). `--yes` übernimmt die erkannten Werte, `--dry-run` zeigt die Dateien und den Diff und schreibt nichts, und `--no-input` schlägt fehl, statt zu fragen. Strg+C bricht ab und schreibt nichts.

Ohne Terminal, unter einem Agenten oder in CI fragt emet nie: Es verwendet die Flags und die erkannten Werte und endet mit `2` und nennt das Flag, wenn ein erforderlicher Wert, etwa `--tracker`, fehlt.

Um eine Einstellung später zu ändern, `emet config` ausführen. Es öffnet ein Menü mit Abschnitten, zeigt jeden aktuellen Wert mit einer einzeiligen Erklärung und gibt den Diff von `emet.config.json` aus, bevor es schreibt. `emet config explain` beschreibt jeden Schlüssel; `emet config set <key>=<value>` ändert einen ohne Terminal. Siehe die [Konfigurationsreferenz](../reference/configuration.md#schlüssel-die-der-editor-behandelt).

Innerhalb einer Sitzung macht `/emet:init` dasselbe wie `emet init` (`$emet:init` unter Codex). `emet init` hinterlässt in den erzeugten `docs/agents/*.md`-Dateien eine `TODO(emet):`-Markierung für alles, was es nicht selbst ableiten kann, etwa eine gemeinsame Testdatenbank-Sperre oder die Schema-Zuständigkeit; diese ausfüllen. `emet preflight` verweigert den Dispatch, solange eine übrig ist.

Dann emet in Claude Code ausführen (unter Codex `$emet:run` statt `/emet:run` verwenden):

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

Gibst du kein Routen-Flag an, schlägt `/emet:run` eine Route vor (direct, quick oder full), begründet sie, und du wählst. Direct und quick sind für eine Änderung gedacht, die in ein Ticket passt. Siehe [Routen](../concepts/runs-waves-specs.md#routen). Einen Polish-Lauf schlägt die Route nie vor: Er startet nur mit `--polish`.

## Das Ergebnis prüfen

`emet doctor .` in einem Terminal ausführen oder `/emet:doctor` in Claude Code (`$emet:doctor` unter Codex). Es meldet Fehler zuerst. Meldet `doctor` oder `preflight` ein Problem, siehe [Fehlerbehebung](../troubleshooting.md). Es wird nie etwas im Auftrag des Nutzers installiert oder angemeldet; die [Referenz der Abhängigkeiten](../reference/dependencies.md) sagt, wer was prüft, und dokumentiert `EMET_SKIP_DEPENDENCY_CHECKS`.

## Weiter

- [Tracker und Landing](../how-to/configure-tracker.md): GitHub, Linear oder lokale Tickets und wie eine Spec landet.
- [emet mit Codex ausführen](../how-to/use-codex.md): die einmalige Freigabe und die Grenzen des Agent host Codex.
- [Modelle und Aufwand](../how-to/choose-models.md): welches Modell und welchen Aufwand jede Rolle verwendet.
- [Flottenprüfung](../how-to/check-a-fleet.md): mehrere Repos gleichzeitig prüfen.
- [Konfigurationsreferenz](../reference/configuration.md) und [CLI-Referenz](../reference/cli.md): jeder Schlüssel und jeder Unterbefehl.
