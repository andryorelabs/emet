---
title: Première exécution
description: Vérifiez l'installation avec emet doctor et lancez emet pour la première fois.
seoTitle: Première exécution d'emet
sourceHash: 2869e111205d6af8
---

Vérifiez l'installation avec `emet doctor` et lancez emet pour la première fois. Installez d'abord emet ; voir [Installation](install.md).

## Prérequis

- emet installé, avec `emet` dans votre `PATH`.
- Un dépôt git avec `gh` authentifié.
- Sur Claude Code ou Codex, le plugin `mattpocock-skills`.

## Étapes

Dans chaque dépôt, lancez d'abord la skill `setup-matt-pocock-skills` (`/setup-matt-pocock-skills` sur Claude Code ; sur Codex, la même skill du plugin `mattpocock-skills` avec la syntaxe `$` de Codex). Ensuite, dans n'importe quel dépôt git :

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

Dans un terminal, `emet init` pose quelques questions : le tracker, l'équipe et le projet Linear (Linear uniquement), la branche principale, la commande de vérification, ce qui se passe après l'atterrissage d'une spec et si le dépôt contient des fichiers de schéma ou de migration partagés. Chaque question explique ce qu'elle est et ce qu'elle change, et la valeur par défaut est celle qu'emet a détectée, donc Entrée l'accepte. Avant d'écrire quoi que ce soit, il imprime un résumé et demande confirmation, puis imprime une commande `Run this again without prompts:`. Chaque question a un flag (`--tracker`, `--linear-team`, `--linear-project`, `--trunk`, `--check-cmd`, `--after-spec`, `--schema-paths`). `--yes` accepte les valeurs détectées, `--dry-run` montre les fichiers et le diff sans rien écrire, et `--no-input` échoue au lieu de demander. Ctrl+C annule et n'écrit rien.

Sans terminal, sous un agent ou en CI, emet ne demande jamais : il utilise les flags et les valeurs détectées, et termine avec le code `2` en nommant le flag quand une valeur requise, comme `--tracker`, manque.

Pour changer un réglage plus tard, lancez `emet config`. Il ouvre un menu de sections, affiche chaque valeur actuelle avec une explication d'une ligne, et imprime le diff de `emet.config.json` avant d'écrire. `emet config explain` décrit chaque clé ; `emet config set <key>=<value>` en modifie une sans terminal. Voir la [référence de configuration](../reference/configuration.md#keys-the-editor-handles).

Dans une session, `/emet:init` fait la même chose que `emet init` (`$emet:init` sur Codex). `emet init` laisse un marqueur `TODO(emet):` dans les fichiers `docs/agents/*.md` générés pour tout ce qu'il ne peut pas déduire seul, comme un verrou partagé de la base de données de test ou la propriété du schéma ; complétez-les. `emet preflight` refuse de distribuer tant qu'il en reste un.

Lancez ensuite emet dans Claude Code (sur Codex, utilisez `$emet:run` au lieu de `/emet:run`) :

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

Sans drapeau de route, `/emet:run` propose une route (direct, quick ou full), dit pourquoi, et vous choisissez. Direct et quick conviennent à un changement qui tient dans un ticket. Voir [Routes](../concepts/runs-waves-specs.md#routes). La proposition de route ne suggère jamais un Polish run : il ne démarre qu'avec `--polish`.

## Vérifier le résultat

Lancez `emet doctor .` dans un terminal, ou `/emet:doctor` dans Claude Code (`$emet:doctor` sur Codex). Il signale d'abord les échecs. Si `doctor` ou `preflight` signale un problème, consultez le [dépannage](../troubleshooting.md). Rien n'est jamais installé ni connecté à votre place ; la [référence des dépendances](../reference/dependencies.md) explique qui vérifie quoi et documente `EMET_SKIP_DEPENDENCY_CHECKS`.

## Suite

- [Trackers et atterrissage](../how-to/configure-tracker.md) : tickets GitHub, Linear ou locaux, et comment une spec atterrit.
- [Exécuter emet sur Codex](../how-to/use-codex.md) : l'approbation unique et les limites sur l'Agent host Codex.
- [Modèles et effort](../how-to/choose-models.md) : quel modèle et quel effort chaque rôle utilise.
- [Vérification de flotte](../how-to/check-a-fleet.md) : auditez plusieurs dépôts à la fois.
- [Référence de configuration](../reference/configuration.md) et [référence de la CLI](../reference/cli.md) : chaque clé et chaque sous-commande.
