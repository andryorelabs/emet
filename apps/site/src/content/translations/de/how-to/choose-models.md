---
title: Modelle und Aufwand
description: Wie emet für jede Rolle ein Modell und einen Denkaufwand wählt und welche Konfigurationsschlüssel sie ändern.
seoTitle: Modelle und Aufwand in emet
sourceHash: 9f3c52c50923fc8e
---

`/emet` wählt für jede Rolle automatisch ein Modell und einen Denkaufwand; mitten im Lauf muss nichts von Hand umgestellt werden. Die ersten Abschnitte beschreiben den Claude-Code-Host; der [Codex-Host](#codex-host) hat eigene Standardwerte. Jeder Claude-Code-Schlüssel steht in der [Konfigurationsreferenz](../reference/configuration.md#models).

## Voraussetzungen

- emet ist installiert; siehe [Installation](../start/install.md).
- Ein Repository mit `emet.config.json` (führe `emet init` aus, wenn sie fehlt).

## Claude-Code-Host

| Rolle                                              | Modell                  | Aufwand                | Festgelegt durch                             |
| -------------------------------------------------- | ----------------------- | ---------------------- | -------------------------------------------- |
| Planung (Phasen 1–4)                               | Opus, über `opusplan`   | der deiner Sitzung     | einmalig durch dich                          |
| Koordinator, ab Phase 5                            | Sonnet, über `opusplan` | der deiner Sitzung     | einmalig durch dich                          |
| Worker (Phase 7)                                   | Sonnet                  | `medium`               | `agents/emet-worker.md` oder `models.worker` |
| Review, Stufe `passive` (Diff nur mit Doku)        | keines                  | —                      | `emet assess`                                |
| Review, Stufe `medium` (gewöhnliche Quelländerung) | Opus                    | `medium`               | `models.reviewer.medium`                     |
| Review, Stufe `high` (riskante Pfade oder Senken)  | Opus                    | standardmäßig `medium` | `models.reviewer.high`                       |
| CI-Log-Triage (Phase 8)                            | Haiku                   | —                      | `models.triage`                              |

Unter Claude Code legen die beiden Agent-Definitionen (von `emet self install` nach `~/.claude/agents/` installiert) `model`/`effort` selbst im Frontmatter fest, sodass die Modell- und Aufwandswahl des Koordinators nie in einen Worker oder den Reviewer durchsickert. `emet doctor` meldet (blockiert aber nie), wenn eine der beiden Dateien fehlt. `emet preflight` blockiert den Dispatch, wenn `emet-worker` oder `emet-reviewer` fehlt, weil Phase 6 und Phase 8 über `subagent_type` dispatchen.

## Routing nach Risikostufe

Phase 8 führt `emet assess --base <trunk> --head <integration branch>` aus, das den Diff deterministisch klassifiziert und JSON mit der Stufe, den Gründen und dem empfohlenen Reviewer-Modell samt Aufwand ausgibt:

- `passive`: Diff nur mit Doku; es wird kein Reviewer dispatcht.
- `medium`: Der Reviewer läuft mit `models.reviewer.medium`.
- `high`: Der Diff berührt Authentifizierung, Sicherheit, Zahlungen, Webhooks, CI, den Installer, Lockfiles, Migrationen, eine gefährliche Senke (rohes SQL, Pipe-to-Shell und Ähnliches) oder einen Pfad, der zu `review.highRiskPaths` passt. Der Reviewer läuft mit `models.reviewer.high`, und Auto-Merge landet den PR nur bei grünen Prüfungen und ohne offenen Review-Befund.

Ein Ticket, das riskante Pfade berührt, kann eine `Model:`-Zeile tragen (zum Beispiel `Model: opus` oder `Model: opus/high`), die `models.worker` nur für diesen Worker überschreibt.

## Haiku-Triage

Unter Claude Code liest der Koordinator nie ein vollständiges CI-Log. Eine fehlgeschlagene Prüfung geht an einen Agent mit `models.triage` (Standard `haiku`), der höchstens etwa 2k Tokens mit `file:line`-Verweisen für die Korrektur zurückgibt.

## Konfiguration

Das sind die `models`-Schlüssel von Claude Code. Jeder Schlüssel ist optional, und die Standardwerte entsprechen der Claude-Code-Tabelle oben:

```json
{
  "models": {
    "worker": { "model": "sonnet", "effort": "medium" },
    "reviewer": {
      "medium": { "model": "opus", "effort": "medium" },
      "high": { "model": "opus", "effort": "medium" }
    },
    "triage": "haiku"
  },
  "review": { "highRiskPaths": [] }
}
```

`review.highRiskPaths` ist eine Liste zusätzlicher, nicht zwischen Groß- und Kleinschreibung unterscheidender Pfad-Teilstrings, die die Stufe `high` erzwingen. Für mehr Sorgfalt bei riskanten Wellen erhöhe `models.reviewer.high.effort` (zum Beispiel auf `high`).

## Codex-Host

Mit `agentHost` auf `"codex"` ist jeder Worker und Reviewer ein eigener `codex exec`-Prozess, bei dem `-m` und `model_reasoning_effort` je Rolle gesetzt werden. Die Standardwerte des Abschnitts [`codex`](../reference/configuration.md) sind:

| Rolle                           | Modell          | Aufwand                               | Ausweichmodelle              |
| ------------------------------- | --------------- | ------------------------------------- | ---------------------------- |
| Sitzung (`$emet:run`)           | `gpt-5.6-terra` | `medium` (`high` während der Planung) | `gpt-5.6-luna`, `gpt-6-luna` |
| Worker                          | `gpt-5.6-terra` | `medium`                              | `gpt-5.6-luna`, `gpt-6-luna` |
| Worker mit einer `Model:`-Zeile | `gpt-5.6-terra` | `xhigh`                               | `gpt-5.6-luna`, `gpt-6-luna` |
| Reviewer, Stufe `medium`        | `gpt-5.6-terra` | `high`                                | `gpt-5.6-luna`, `gpt-6-luna` |
| Reviewer, Stufe `high`          | `gpt-5.6-terra` | `high`                                | `gpt-5.6-luna`, `gpt-6-luna` |
| Triage                          | `gpt-6-luna`    | `medium`                              | `gpt-5.6-luna`               |

`emet dispatch` und `emet review-run` lösen jeden Slug gegen `models_cache.json` auf, gelesen aus dem Overlay-Home des Laufs und sonst aus deinem echten Codex-Home (nur lesend). Sie behalten einen Slug, der dort gelistet ist und den Aufwand unterstützt, folgen sonst dem Upgrade des Modells, dann den Ausweichmodellen, lassen dann `-m` weg und protokollieren jede Ersetzung; löst sich nichts auf, schlägt `emet review-run` vor dem Modellaufruf fehl und nennt die Rolle und die gelisteten Slugs. Die `config.toml` des Overlays, die der Lauf erzeugt, trägt außerdem das aufgelöste `model` und `model_reasoning_effort`. Der Aufwand `ultra` wird nie gesendet. Die Stufe `passive` startet keinen Reviewer.

Stelle nach einigen echten Wellen neu ein, wenn:

- Worker wiederholt Korrekturrunden brauchen: erhöhe `codex.models.worker.effort` oder setze eine `Model:`-Zeile auf das riskante Ticket;
- Reviews von Wellen der Stufe `high` Befunde übersehen: erhöhe `codex.models.reviewer.high.effort`;
- das Protokoll eine Ersetzung zeigt: Codex hat einen Slug umbenannt oder abgeschafft, also aktualisiere den Slug.

Der echte Codex-Lauf im [Probe-Bericht](../research/codex-probe-report.md) nutzte den Aufwand `low` und das günstigste aufgelöste Modell (`gpt-6-luna`), und das Reviewer-Modell wurde über den Cache aufgelöst.

## Warum zwei Reviewer in der Stufe high

Eine Welle der Stufe `high` erhält auf dem Claude-Code-Host das Dual review, wenn `codex` im PATH ist: Der Claude-Reviewer und ein Codex-Reviewer lesen dasselbe Paket parallel, und der Koordinator führt ihre Befunde zusammen. Ein einzelnes Modell teilt seine eigenen blinden Flecken, weshalb die zweite Lesung von einem anderen Modell kommt. Wellen der Stufe `medium` behalten einen Reviewer, sodass sich ihre Kosten nicht ändern, und `review.dual: off` führt immer nur einen aus. Siehe [Review und Gates](../concepts/review-and-gates.md) und [ADR-0040](../adr/0040-dual-review-in-the-high-tier.md). Für eine Welle mit noch höherem Einsatz unter Claude Code kannst du danach zusätzlich `/code-review ultra` von Hand ausführen; `/emet` dispatcht das nie von sich aus. `/code-review ultra` ist ein Claude-Code-Befehl; diese Seite dokumentiert kein Codex-Pendant.

## Was du einmalig selbst festlegst (Claude Code)

Auf dem Claude-Code-Host kann `/emet` diese Einstellungen nicht mitten im Lauf umstellen. Sie liegen in der `~/.claude/settings.json` von Claude Code; der Codex-Host liest diese Datei nicht, und seine Modelle stammen aus dem Abschnitt `codex` oben.

- `model: "opusplan"` in `~/.claude/settings.json`: Damit laufen die Phasen 1–4 auf Opus und ab Phase 5 auf Sonnet, ohne dass `/model` nötig wäre. `emet doctor` warnt (und ändert nie deine Einstellungen), wenn es nicht gesetzt ist.
- Ein Sitzungsaufwand von `medium` oder `high` statt `xhigh`: Die Worker und der Reviewer tragen ihren eigenen Aufwand unabhängig von deinem, und ein hoher globaler Standard verursacht vor allem Kosten bei den eigenen Zügen des Koordinators (Dispatch-Buchhaltung, Merges, Berichte), die ihn nicht brauchen.
- Ein `permissions.defaultMode`, der unbeaufsichtigt laufen kann (`auto`, `acceptEdits` oder `bypassPermissions`), plus `permissions.deny`-Regeln, die `git push * main|master` und `git push --force *` blockieren. `emet doctor` warnt bei beiden, denn eine Welle, die an einer Berechtigungsabfrage hängt oder sich am Trunk-Branch vorbeizwingen kann, verfehlt den Sinn des unbeaufsichtigten Laufs.

Das sind Ausgangspunkte, keine endgültigen Zahlen. Opus 5.5 erschien am 2026-09-22, und die Wahl von Aufwand und Modell für Coding-Agents ist weiterhin ein aktives Feld; stelle nach einigen echten Wellen neu ein, statt diese Tabelle als endgültig zu behandeln.

## Prüfen

Führe `emet doctor` aus. Es warnt, wenn `model: "opusplan"`, der Sitzungsaufwand oder `permissions.defaultMode` in `~/.claude/settings.json` von den obigen Ausgangspunkten abweichen.
