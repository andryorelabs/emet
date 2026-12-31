---
title: Référence de la CLI
description: Chaque sous-commande d'emet, le tableau des gates et enregistrements, les codes de sortie et les variables d'environnement.
seoTitle: Référence de la CLI d'emet
sourceHash: b1f9b4f953759774
---

Chaque sous-commande d'`emet`, les gates et enregistrements, les codes de sortie et les variables d'environnement. Les termes suivent [GLOSSARY.md](../../GLOSSARY.md). Retour au [README](../../README.md). Chaque commande affiche son usage avec `--help`.

## Sous-commandes

Trois commandes slash enveloppent la CLI dans Claude Code : `/emet:run` (le pipeline), `/emet:init` (`emet init`) et `/emet:doctor` (`emet doctor .`). Sur Codex, ce sont les skills `$emet:run`, `$emet:init` et `$emet:doctor`. Un `emet` dans un terminal ordinaire nécessite `emet self install` ; sinon, exécutez `! emet <subcommand>` dans une session.

`emet <command> [...args]`. `emet --version` affiche la version.

`emet --help` liste les commandes qu'une personne utilise, regroupées en Set up, Work et Maintain, avec quelques exemples ; les commandes de plomberie sont masquées. `emet help --all` liste toutes les commandes. `emet help <command>` équivaut à `emet <command> --help` : il décrit chaque flag, ses valeurs autorisées et ses positionnels, avec des exemples. `--help --json` renvoie les mêmes données. Une commande mal saisie imprime une ligne avec jusqu'à trois suggestions proches et termine avec le code `2` :

```text
✗ unknown command "doctr"
Try: Did you mean emet doctor? Run `emet help`.
```

Dans n'importe quel dépôt git :

```bash
emet init       # autodetects package manager, trunk branch, tracker kind
emet preflight  # confirms the repo is dispatch-ready
```

`emet init` laisse un marqueur `TODO(emet):` dans les fichiers `docs/agents/*.md` générés pour tout ce qu'il ne peut pas déduire seul (un verrou partagé de la base de données de test, la propriété du schéma, etc.). Complétez-les ; `emet preflight` refuse de distribuer tant qu'il en reste un.

Ensuite, dans Claude Code (sur Codex, utilisez `$emet:run` avec les mêmes arguments) :

```text
/emet:run <describe the feature>              # interview → wave 1; later waves via --dispatch/autoChain
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

## Configuration et audit

### `emet migrate`

Renomme un dépôt hérité vers les noms d'emet.

- `--dry-run`

### `emet init`

Détecte automatiquement le gestionnaire de paquets, la branche principale, le type de tracker et le mode after-spec (voir [`handoff.afterSpec`](configuration.md#handoff)). Il définit [`schema.ownedPaths`](configuration.md#schema) lorsqu'il trouve un schéma Prisma (`prisma/schema.prisma` ou un dossier `prisma/schema/`) ou un dossier de migrations Drizzle (`drizzle/` à côté d'un `drizzle.config.*`), puis écrit `emet.config.json` et les fichiers `docs/agents/*.md`.

Sur un terminal interactif, il demande le tracker, la clé d'équipe et le projet Linear (Linear uniquement), la branche principale, la commande de vérification, le mode after-spec et si le dépôt contient des fichiers de schéma ou de migration partagés. Chaque question indique ce qu'elle est et ce qu'elle change, et prend par défaut la valeur détectée. Avant d'écrire, il imprime un résumé et demande confirmation, puis imprime `Run this again without prompts:` avec la commande équivalente. Les sections de prose (bootstrap du worktree, ressources partagées, disposition du monorepo) restent des marqueurs `TODO(emet):` à compléter. Voir [Modes](#modes) pour savoir quand il pose des questions.

Chaque question a un flag :

- `--tracker linear|github|local` : `--tracker local` met en place le tracker local.
- `--linear-team <key>` et `--linear-project <name>` : Linear uniquement.
- `--trunk <branch>`
- `--check-cmd <command>` : la commande de vérification, stockée dans [`commands.selfCheck`](configuration.md#commands).
- `--after-spec release|promote|none`
- `--schema-paths <paths>` : séparés par des virgules ; stockés dans [`schema.ownedPaths`](configuration.md#schema).
- `--yes` : accepte les valeurs détectées.
- `--dry-run` : imprime les fichiers et le diff et n'écrit rien.
- `--no-input` : ne demande jamais ; échoue avec le code `2` quand une valeur requise manque, en nommant le flag.
- `--force` : écrase les fichiers générés mais conserve les réponses déjà présentes dans `emet.config.json` et les docs ; les TODO que vous avez déjà remplis ne sont pas rajoutés.

`emet preflight` renvoie les marqueurs `TODO(emet):` restants vers `emet config` et `emet init`.

### `emet config`

Modifie `emet.config.json` sans éditer le JSON à la main. Sur un terminal interactif, `emet config` ouvre un menu de sections : Tracker, Branches, Landing, Self-check, Schema, Concurrency, Review & save et Quit. Chaque entrée affiche sa valeur actuelle et une explication d'une ligne ; la choisir pose les questions de cette section, préremplies et chacune avec son explication. « Review & save » imprime le diff de `emet.config.json` dans un cadre et demande confirmation. Rien n'est écrit avant, et seul `emet.config.json` change.

Les sous-commandes fonctionnent sans terminal :

- `emet config get <key>` : imprime la valeur actuelle.
- `emet config set <key>=<value> ...` : valide chaque valeur avec le [catalogue de configuration](../../GLOSSARY.md) et le chargeur de configuration, puis écrit le fichier. Une mauvaise valeur, comme `tracker.kind=nope`, termine avec le code `2`, liste les valeurs autorisées sur stderr et n'écrit rien.
- `emet config explain [<key>|<section>]` : sans argument, liste chaque section avec ses clés ; avec une clé, imprime ce qu'elle est, ses valeurs autorisées, sa valeur par défaut, un exemple et ce qu'elle change.
- `--dry-run` : imprime le diff et n'écrit rien.
- `--json` : imprime une seule enveloppe sur stdout.
- `--yes`, `--no-input` : voir [Modes](#modes).

Les clés gérées par l'éditeur sont listées dans la [référence de configuration](configuration.md#keys-the-editor-handles).

### `emet doctor`

Audit en lecture seule d'autant de dépôts que vous voulez à la fois ; par défaut, le répertoire courant.

- `--all`
- `<path> ...` : les dépôts à auditer.

Pour un dépôt qui configure [`verify.browser`](configuration.md#verify), il signale aussi un constat facultatif sur `agent-browser` : un binaire absent est `indeterminate` (une ligne `optional:` avec un remède d'installation), et quand le binaire existe, un `agent-browser doctor` en échec apparaît comme un avertissement. Aucun des deux n'est jamais une erreur, et aucun ne change le code de sortie. Un dépôt sans `verify.browser` n'affiche rien.
Un bloc `Host (warning only)` avertit des conditions qui font tuer les workers : pas de swap, un tmpfs pouvant atteindre 40 % de la RAM ou plus (`/dev/shm` exclu) et des arrêts OOM du noyau depuis le démarrage. Il ne change jamais le code de sortie et reste silencieux là où `/proc` est illisible.

#### Vérification de flotte

`emet doctor` audite plusieurs dépôts à la fois, en lecture seule :

```bash
emet doctor ~/code/*
```

Il indique, pour chaque dépôt : un `emet.config.json` valide, les quatre fichiers `docs/agents/*.md` présents, aucun marqueur `TODO(emet):` restant, si les commandes de `commands.selfCheck` se résolvent réellement, et les constats de dépendances propres au tracker de ce dépôt (`gh`, Linear ; voir [dépendances](dependencies.md#qui-vérifie-quoi)).

Le plugin mattpocock-skills et les options des CLI externes sont contrôlés une seule fois pour tout le balayage, et non par dépôt. Il s'agit de `gh`, plus celles de l'Agent host : `claude --bg` et `claude agents --json` sur Claude Code, `codex exec --json` et `--output-schema` sur Codex, vérifiées via `--help`.

### `emet setup`

Propose les installations facultatives avec des invites readline.

- `--yes`
- `--with <ids>`
- `--list`
- `--json`
- `--dry-run` : combinable avec `--with`, `--yes` et `--json`. Il affiche les étapes prévues de chaque élément choisi, ou `already-present`, et ne change rien : il n'exécute aucune commande, n'écrit aucun fichier ni aucune entrée du registre, et se termine par 0.
- `--restore <id>` : annule l'un des deux éléments restaurables ; voir [Registre de setup et restauration](#registre-de-setup-et-restauration).

Sans TTY, ou avec `--yes` ou `--with`, il ne demande rien et installe exactement les éléments nommés ; sans TTY et sans `--with`, il n'installe rien et affiche le catalogue `--list`. Chaque étape indique `installed`, `already-present`, `skipped` ou `failed` ; un échec n'arrête pas les autres, et le code de sortie est 1 si l'une a échoué. `/emet:setup` est le point d'entrée du plugin et pose les mêmes choix avec `AskUserQuestion`. Chaque élément `installed` est consigné dans le registre de setup.

Les éléments :

- `mattpocock-skills` (activé par défaut), `engram`, `mascot`, `orca-pet` et `gh-auth`.
- `agent-browser` (désactivé par défaut) : exécute `bun add -g agent-browser@latest` puis `agent-browser install`, et écrit `~/.agent-browser/config.json` avec `contentBoundaries: true` et `maxOutput: 50000` uniquement si ce fichier n'existe pas. Il exécute ensuite `agent-browser doctor` et affiche un avertissement en cas d'échec. Il n'épingle jamais de version et ne passe jamais `--with-deps`, de sorte que si des bibliothèques système manquent, il affiche la commande à exécuter vous-même.
- `context7` (désactivé par défaut) : exécute `bun add -g ctx7@latest`, puis `ctx7 setup --cli --claude --yes`, et `ctx7 setup --cli --codex --yes` seulement si `codex` est dans le PATH. Il installe la CLI `ctx7` et son skill `find-docs`, pas le serveur MCP, n'épingle jamais de version et affiche la commande à exécuter à la main quand une étape `ctx7 setup` échoue. `ctx7` envoie des événements d'usage anonymes sauf si `CTX7_TELEMETRY_DISABLED=1` est défini, et un `CONTEXT7_API_KEY` présent dans l'environnement a priorité sur le compte enregistré par `ctx7 login`.
- `firecrawl-local` (désactivé par défaut) : nécessite `cargo`, et exécute `cargo install firecrawl-local` lorsque le binaire est absent. Il enregistre ensuite un serveur MCP Claude Code de portée utilisateur avec `FIRECRAWL_CLOUD=search` et `--public-only`, en remplaçant un enregistrement antérieur aux réglages différents. Scrape, crawl et map s'exécutent sur la machine, seule la recherche web va à Firecrawl Cloud, et les adresses privées sont bloquées.
  - Il passe le Chrome le plus récent téléchargé par `agent-browser` comme `FIRECRAWL_CHROME_PATH`.
  - Sous Linux, où AppArmor restreint les espaces de noms utilisateur non privilégiés, il affiche un profil AppArmor et les commandes `sudo` pour le charger, car Firecrawl Local n'exécute jamais Chrome sans son bac à sable.
  - Sans Chrome utilisable, les pages rendues avec JavaScript reviennent vides.
- `claude-settings` : les réglages recommandés de Claude Code, appliqués seulement s'ils sont choisis, après une sauvegarde horodatée de `settings.json`.

#### Registre de setup et restauration

`emet setup` consigne chaque élément qui termine `installed` dans `setup-ledger.json`, sous le répertoire d'état, sous la forme `{ id, at, undo }`. Un élément `already-present` ne consigne rien, et un second `installed` du même id garde l'état antérieur de la première entrée. Les écritures du registre sont atomiques, et un registre malformé est une erreur qui nomme son chemin, jamais lu comme vide.

Les enregistrements d'annulation contiennent ce qu'il faut pour revenir en arrière :

- `claude-settings` : le `model` précédent (ou aucun), les règles deny réellement ajoutées et le chemin de la sauvegarde.
- `firecrawl-local` : l'entrée MCP de portée utilisateur précédente (lue dans `~/.claude.json` avant `claude mcp remove`) et si emet a exécuté `cargo install`.
- Plugins : l'id du plugin.
- `orca-pet` : les fichiers écrits.
- `agent-browser` : le global bun (et le fichier de configuration quand emet l'a créé).
- `context7` : le global bun.
- `engram` : la formule brew et le plugin.

`emet setup --restore <id>` n'accepte que `claude-settings` et `firecrawl-local` ; tout autre id se termine par 2.

- `claude-settings` rétablit le `model` précédent (ou supprime la clé quand il n'y en avait pas) et retire uniquement les règles deny ajoutées par emet, après une sauvegarde horodatée. Quand le `model` actuel n'est pas celui que setup a défini, il le garde et affiche un avertissement.
- `firecrawl-local` exécute `claude mcp remove firecrawl-local -s user`, puis `claude mcp add-json firecrawl-local '<previous json>' -s user` quand une entrée avait été consignée.

Une restauration réussie supprime l'entrée du registre ; un id sans entrée affiche `nothing to restore for <id>` et se termine par 1.

`emet uninstall` annule chaque entrée du registre de la même façon : `claude-settings` et `firecrawl-local` comme avec `--restore`, les plugins avec `claude plugin uninstall <id>`, les fichiers d'`orca-pet` et une configuration agent-browser créée par emet en les supprimant. Pour les globaux brew, bun et cargo, il affiche la commande de suppression (par exemple `bun remove -g ctx7`) et ne l'exécute jamais, et il ne touche jamais à `gh auth`. Chaque entrée annulée quitte le registre, et un extra qui échoue n'arrête pas les autres.

### `emet self install`

L'installation autonome : `emet self install [latest|X.Y.Z]`.

- `--dry-run` : liste chaque écriture et n'écrit rien.
- `--force` : poursuit malgré l'installation du plugin emet ; sans lui, la commande refuse tant que le plugin est installé.
- `--from <checkout>` : reproduit une installation Bun depuis les sources. Les sources de la CLI sont copiées dans `~/.claude/emet` et `~/.local/bin/emet` devient un wrapper qui exécute `bun` dessus, de sorte que `emet selftest` fonctionne ; elle échoue sans `bun`. Les contributeurs utilisent `emet self install --from .`.

Elle place le binaire dans `~/.local/share/emet/versions/<v>/emet` avec le lien symbolique `~/.local/bin/emet`, écrit les prompts de référence et `.install-manifest.json` dans `~/.claude/emet/`, les commandes dans `~/.claude/commands/emet/` et les agents dans `~/.claude/agents/`.

Elle fusionne les hooks emet dans `~/.claude/settings.json` (avec une sauvegarde, sans toucher aux hooks étrangers) et, quand Codex est présent, écrit les skills sous `~/.agents/skills` et ajoute les hooks à `$CODEX_HOME/hooks.json` (par défaut `~/.codex` ; `config.toml` n'est jamais écrit, donc approuvez les hooks une fois avec `/hooks`).

Une deuxième exécution ne change rien ; un fichier modifié est conservé et la nouvelle version est déposée à côté sous le nom `<file>.new`. Le script d'installation en une ligne de [Installer](../start/install.md) télécharge le binaire de la release, vérifie `SHA256SUMS` et exécute cette commande.

### `emet self update`

`emet self update [latest|X.Y.Z]` télécharge la release, vérifie `SHA256SUMS` (et l'attestation quand `gh` est présent) et la prépare. Le basculement du lien symbolique et des fichiers installés n'a lieu que si aucun slot de worker n'est détenu. Quand un slot le bloque, la commande imprime `Not applied yet: slot <n> is held by <ticket> (<repo>)` et la mise à jour s'applique au prochain démarrage de session, une fois le slot libéré.

Quand une version est déjà préparée, relancer la commande l'applique sans la télécharger à nouveau, et `emet doctor` renvoie une mise à jour en attente vers cette commande. Un échec laisse la version actuelle intacte et est consigné dans le journal. La version précédente est conservée pour un retour en arrière et les plus anciennes sont élaguées. Elle ne fait rien pour les installations par plugin.

- `--auto [off|on]` : ce qu'exécute le hook `SessionStart`, comme un processus enfant détaché en arrière-plan. Il vérifie au plus une fois par jour et prépare la release, ou l'applique quand aucun slot n'est détenu. Chaque résultat est consigné dans le journal comme un événement `self.update` avec `origin: "auto"` et un résultat parmi `offline`, `failed`, `staged` ou `updated`. L'heure de vérification n'est enregistrée qu'après la fin d'une vérification, donc une vérification hors ligne ou échouée est retentée au prochain démarrage de session. `off` ou `on` l'active ou le désactive. `EMET_AUTO_UPDATE=0` le désactive aussi.

### `emet uninstall`

Supprime une installation `emet self install` et ce qu'`emet setup` a ajouté. Il construit d'abord le plan complet, puis l'exécute.

- `--dry-run` : affiche le plan et ne change rien.
- `--yes` : saute la confirmation. Avec un TTY et sans `--yes` il demande une fois, et sans TTY et sans `--yes` il affiche le plan, ne change rien et se termine par 0.
- `--purge` : supprime aussi le répertoire d'état (`EMET_STATE_DIR`, sinon `XDG_STATE_HOME/emet`) et `~/.emet` ; sans lui, les deux restent.
- `--json` : affiche le résultat en JSON.

Ce qu'il supprime :

- Chaque fichier du manifeste d'installation dont le hash correspond encore à celui enregistré, ainsi que son frère `.new` ; les fichiers modifiés restent et sont listés.
- Le shim `~/.local/bin/emet`, seulement quand c'est le wrapper de l'installation ou un lien symbolique vers `~/.claude/emet` ou `~/.local/share/emet/versions`, puis le manifeste et les répertoires devenus vides.
- Dans `~/.claude/settings.json` et dans `$CODEX_HOME/hooks.json` (par défaut `~/.codex`), toute commande de hook d'emet dans n'importe quel événement (`emet guard`, `emet setup --notice`, `emet whats-new --hook` et `emet self update --auto`). Il garde tous les autres hooks et supprime les groupes et événements devenus vides.
- Les skills Codex sous `~/.agents/skills/emet/` qui correspondent encore à cet emet (ceux qui ont été modifiés restent et sont listés), le répertoire des versions `~/.local/share/emet/versions` et l'état d'installation `~/.local/share/emet/install.json`.
- Les extras du registre de setup (voir [Registre de setup et restauration](#registre-de-setup-et-restauration)).

Quand une sauvegarde d'installation (`.pre-emet-guard-backup.`) contient exactement ce qui reste, ses octets sont restaurés ; quand il ne reste rien, le fichier est supprimé ; sinon, une sauvegarde horodatée est d'abord écrite.

Sans manifeste ni état d'installation (installation par plugin), il ignore les fichiers et affiche `claude plugin uninstall emet@emet-marketplace` ; quand `codex` est dans le PATH, il affiche aussi comment retirer le plugin Codex. Il se termine par 1 quand une étape a échoué ou qu'un fichier à lire (manifeste, settings, registre) est illisible, et nomme son chemin.

### `emet whats-new`

Affiche un avis unique après une mise à jour d'emet.

- `--hook` : la forme qu'exécute le hook `SessionStart`.

### `emet fleet`

Travaille sur les dépôts git contenant un `emet.config.json` un niveau sous `--root` (par défaut `~/code`). Voir le [guide fleet](../how-to/check-a-fleet.md).

- `emet fleet list [--root <dir>] [--json]` : liste les dépôts avec `tracker.kind`, `handoff.autoChain` et `models.worker`.
- `emet fleet set <key> <value> [--root <dir>] [--dry-run]` : modifie une clé de configuration dans chaque dépôt listé, en validant d'abord via le chargeur de configuration (une valeur invalide ne change rien et sort avec 1).
- `emet fleet launch --feature <text> [--root <dir>] [--repos <a,b>] [--dry-run]` : ouvre une session `/emet:run --draft <text>` dans chaque dépôt après les vérifications de disponibilité de `emet chain`. `--dry-run` affiche les lancements prévus sans démarrer de session.
- `emet fleet status [--json]` : lit le journal global et affiche, pour chaque dépôt, le dernier état de chaque session des dernières 24 heures (hors `ended`).

`fleet status` affiche une ligne `<repo>: <b> blocked, <w> working, <i> idle` par dépôt, les dépôts bloqués d'abord. `--json` affiche `{repos: [{repo, sessions: [{sessionId, state, blocked, since, runId}]}], blocked: <count>}`. Il se termine avec 0 aussi quand il n'y a aucune session.

### `emet preflight`

Confirme que le dépôt est prêt pour la distribution.

- `--run <id>`
- `--post-dispatch` : audite les worktrees juste après le dispatch d'une vague.
- `--wait` : avec `--post-dispatch`, interroge toutes les 3 secondes, jusqu'à 180 secondes, jusqu'à ce que les workers aient verrouillé leurs worktrees et extrait les branches de leurs tickets. Un constat qu'aucun bootstrap ne corrigerait met fin à l'attente immédiatement.

Un worktree en HEAD détaché verrouillé par une autre exécution ne fait qu'avertir. Avec `landing.unit: spec`, les enregistrements de `GLOSSARY.md` et `docs/adr/` que les vagues précédentes ont placés à la tête de `spec/<id>` sont acceptés depuis n'importe quel checkout.

### `emet skill-path`

`emet skill-path <name>` affiche le chemin absolu du `SKILL.md` d'une skill de mattpocock-skills. Se termine avec le code 1 si la skill est introuvable.

### `emet selftest`

Exécute les tests unitaires propres à la CLI. Installations depuis les sources uniquement ; un binaire compilé se termine avec le code 1 et vous demande d'exécuter `emet doctor`.

## Exécutions, workers et slots

### `emet claims`

Réserve un ticket pour une exécution : `emet claims --reserve <ticket> --run <id> --anchor <pid> [--surfaces <glob,...>]`. La réservation est refusée quand ses surfaces chevauchent le claim d'une autre exécution.

- `--extend <ticket> --surfaces <glob,...>` : ajoute les globs au claim, à l'enregistrement de dispatch et au `.emet/surface.json` du worker en une seule étape. Avec `--run <id>`, le claim doit appartenir à cette exécution, sauf avec `--force`.
- `--wait` : avec `--reserve` ou `--extend`, réessaie jusqu'à la libération du claim bloquant et se termine avec `124` après 9 minutes.
- `--release <ticket>` : libère une réservation.
- `--list` : liste les réservations.
- `--prune [--dry-run]` : élague les réservations périmées.

### `emet slots`

Prend un slot de worker dans le pool commun à l'hôte, situé dans `~/.local/state/emet/slots` : `emet slots --acquire --run <id> --anchor <pid> --ticket <ticket>`.

- `--release --run <id>` : libère les slots de l'exécution. Il refuse `--acquire`, `--release-index`, `--list`, `--force` et un `--ticket` sans valeur.
- `--release-index <index>` : libère un slot.
- `--list` : liste les slots.

### `emet cleanup`

`emet cleanup [--run <id> | --all] [--dry-run] [--force]`. Sans argument, il récupère les exécutions terminées ou mortes dont le travail a atterri. Après un merge, `emet cleanup --run <runId>` libère les branches, les réservations de tickets et les slots de workers de la vague.

- `--run <id>` : nettoie uniquement les branches et les worktrees de cette exécution et de sa spec.
- `--all` : un balayage de branches sur tout le dépôt.
- `--dry-run`
- `--force`

Dans tous les modes, il supprime aussi chaque branche locale dont la PR a été fusionnée au commit de tête de la branche, avec le worktree d'agent propre et non verrouillé qui la contient. Avec `--run`, cela ne couvre que les branches de l'exécution ou de sa spec.

Aucun mode ne supprime un worktree qui est le répertoire de travail d'une session active : il est conservé et signalé. Sur Claude Code, quand la liste des sessions est illisible, tous les worktrees sont conservés.

Avant la suppression d'un worktree, son `.emet/` est copié dans `.emet/archive/` sous le répertoire git commun, et le worktree est conservé si la copie échoue. L'événement de journal `cleanup` nomme chaque chemin et chaque branche supprimés.

### `emet lock-reason`

`emet lock-reason --run <id> --ticket <ticket> [--anchor <pid>]` affiche la raison du `git worktree lock` qu'un worker écrit au démarrage.

### `emet launch`

`emet launch <spec-id> --wave <n>` : sur Claude Code, démarre une vague comme une session `claude --bg` et ouvre son onglet Orca selon `handoff.launcher` (sur Codex, voir [Hôte Codex](#hôte-codex)). Il fait tout le lancement (vérification de session en double, `claude --bg`, onglet) et affiche `{ name, id, attach, orcaTab: { opened, reason } }`. Utilisez-le, plutôt qu'un simple `claude --bg`, chaque fois que vous voulez une vague dans une autre session à la main.

Quand Orca signale sa fenêtre de bureau comme `blocked`, il tente quand même `orca terminal create`. En cas d'échec, la session reste en arrière-plan sans message.

### `emet chain`

`emet chain --ticket <id> --spec <id> --wave <n> [gate flags]` exécute `emet gate` avec les flags de la porte qu'il reçoit et ne démarre la vague suivante que lorsque la décision est `chain`. `--wave` est le numéro de la vague à lancer, pas de celle qui s'est terminée. Comme le gate, il lit la politique dans la [base de confiance](../concepts/review-and-gates.md#policy-comes-from-the-trusted-base).

Avant le lancement, il vérifie la disponibilité (marge de mémoire de l'hôte, disque et inodes libres dans le dépôt et dans `/tmp`, la CLI `orca`) puis confirme que la session enfant est listée. Toute autre décision, un problème de disponibilité bloquant (`low-memory`, `low-disk`, `low-inodes`, `orca-unavailable`) ou une session existante pour la même spec et la même vague se termine par le code 1 avec les raisons et ne lance rien.

### `emet status`

`emet status [--spec <id>] [--brief]` affiche Working / Checking / Ready / Needs-decision par vague en JSON, plus une ligne de résumé. `emet status --help` documente le JSON.

- `--spec <id>` : avec `landing.unit: spec`, ajoute `specBranch` ; une branche de spec inexistante est signalée par `exists: false` avec le code 0.
- `--brief` : n'affiche que trois lignes au plus : l'état global, ce qui attend une personne (le cas échéant) et la prochaine action.

Une vague intégrée et atterrie est marquée `landed: true` et ne compte pas dans l'état global, même si son exécution est morte.

Le JSON inclut aussi `sessions: [{sessionId, state, blocked, since, runId}]` : le dernier état d'attention de chaque session appartenant à emet de ce dépôt dans les dernières 24 heures, sessions `ended` exclues. `blocked` vaut `true` quand `state` est `needs-decision`, et `since` est l'heure de cet état. Une seule session bloquée rend le `state` global `needs-decision`, même sans vague active ; la ligne de résumé indique combien de sessions sont bloquées et `--brief` les liste sur la ligne de ce qui attend une personne.

### `emet run`

`emet run current [--json]` affiche l'exécution active du dépôt (id d'exécution, spec, vague, phase et dernière mise à jour), lue dans `.emet/phase.json`. Sans exécution active, il affiche `no active run` et se termine avec 0.

### `emet memory`

Cherche et enregistre des leçons dans [Engram](https://github.com/Gentleman-Programming/engram).

- `emet memory search --json <query> [--limit <n>]` : cherche des leçons d'exécutions précédentes. Il cherche avec `match_mode: "any"` (`--limit` vaut 5 par défaut, maximum 20), ne garde que les notes dont la clé de sujet commence par `emet/<repo>/lessons/` et affiche `{available: true, results: [{id, topicKey, title, content}]}` avec `content` tronqué à 2000 caractères. `<repo>` est le dernier segment de `git remote get-url <repo.remote>` sans `.git`, sinon le nom de base du worktree principal.
- `emet memory save --json --key <spec-<id>|quick-<runId>> --run <runId> --outcome <landed|chained|hold|stop|blocked>` : lit sur stdin de 1 à 5 puces de leçons (lignes `- ` d'au plus 300 caractères chacune) et les ajoute sous la forme d'une section `## <runId> — <outcome> (<date>)` à la note de clé de sujet `emet/<repo>/lessons/<key>`, ou crée cette note. Une note de plus de 20000 caractères perd ses sections les plus anciennes. Il affiche `{available: true, saved: true, topicKey}`.

Un identifiant de spec peut contenir des traits d'union (`spec-AO-123`). Chaque enregistrement ouvre sa propre session Engram, il fonctionne donc avec plusieurs sessions actives dans le dépôt.

Les deux sous-commandes parlent à Engram en lançant `engram mcp --tools=agent` à la racine du dépôt ; le plugin Engram n'est pas requis. Elles ne transmettent jamais de `project` à Engram.

Codes de sortie : `2` pour un mauvais usage (aucune sous-commande, requête manquante, aucune puce, plus de 5 puces, une puce de plus de 300 caractères, un outcome inconnu, une clé invalide). Tout problème Engram (absent du PATH, handshake échoué, erreur d'outil, timeout, JSON mal formé) se termine par `0`.

- Avant un handshake réussi, la sortie est `{available: false, reason}`.
- Après, la sortie est `{available: true, results: [], reason}` pour `search` ou `{available: true, saved: false, reason}` pour `save`.
- `memory.enabled: "off"` affiche `{available: false, reason: "memory.enabled is off"}` et ne lance rien. Voir [`memory`](configuration.md#memory).

### `emet insights`

Lit le [journal d'événements](../concepts/attention-and-journal.md) et rapporte les exécutions par origine (humaine ou auto), les décisions du gate par décision et motif, les interventions humaines par exécution, les résultats de lancement et les tickets fermés. Les lignes illisibles sont ignorées et comptées. Un journal vide ou absent affiche un rapport à zéro et se termine avec 0.

- `--since <iso|7d|30d>`
- `--repo <path>`
- `--all`
- `--json`
- `--mark-baseline` : ajoute une base de référence ; les rapports suivants ne couvrent que les événements postérieurs, sauf avec `--all`.
- `--audit` : ajoute les commandes en échec, les promotions dont la pull request n'est pas encore fusionnée, les vagues lancées à la main et les attentes.

Chaque commande `emet` ajoute un événement `command.end` avec la commande, le code de sortie, le code d'erreur, la durée, l'exécution et la spec. Un appel `guard` qui se termine avec 0 n'est pas enregistré.

### `emet usage`

Indique l'usage de la session. Chaque message d'API compte une seule fois, même si la transcription le répète sur plusieurs lignes.

- `--session <id>` ou `--file <path>`
- `--stalled [--minutes N]` : liste les workers bloqués.
- `--project-dir <path>`

### `emet handoff`

`emet handoff --check [path] [--expect-skills a,b] | --render <path>` valide ou rend la note `.emet/handoff-<ticket>.md` d'un worker.

- `--check [path]` : valide la note ; sans chemin, l'unique `.emet/handoff-*.md`. Une vérification en échec affiche le modèle à remplir. Une vérification réussie affiche `missing skills: …` lorsque la liste `missing` n'est pas vide.
- `--expect-skills a,b` (check uniquement) : fait échouer la vérification pour chaque skill nommé qui ne figure ni dans la liste `loaded` ni dans la liste `missing`.
- `--render <path>` : rend la note.

Une section commence par une ligne `key:` ou un titre `## Key`, et `state` ne lit que sa première ligne.

La note peut contenir une section `skills:`, écrite `skills: none` ou `skills: loaded: a, b; missing: c`. `; missing: c` est facultatif : `skills: loaded: a, b` signifie une liste `missing` vide. Cette forme courte exige au moins un nom et ne peut pas contenir `missing:`. Les noms peuvent porter un préfixe de plugin (`mattpocock-skills:tdd`). La section n'est requise que lorsque `state` vaut `done`, et toute autre valeur fait échouer la vérification.

### `emet metrics`

`emet metrics --run <id> | --spec <id> [--json]` indique les tokens, le coût équivalent API et le temps écoulé par worker, par vague et pour toute l'exécution ou la spec, lus dans les transcriptions de session. Il compare aussi le budget de contexte estimé par ticket avec ce que chaque worker a réellement utilisé. Son résumé figure à la fin du rapport final de l'exécution. La répartition est aussi donnée par rôle (coordinator, worker, reviewer). L'usage du coordinateur et du relecteur est limité à la fenêtre du run, et chaque message d'API compte une seule fois.

- `--run <id>` : une exécution.
- `--spec <id>` : toutes les exécutions de vague d'une spec.
- `--json` : affiche `spec` (les totaux de l'exécution ou de la spec demandée), `wave`, `role`, `worker`, `missing` et `unavailable`.

Le temps écoulé est réparti par cause, `byCause` : implémentation, revue, tours de correction, attente de CI et d'E2E, attente de claims ou de slots, attente d'une personne et inactivité. La répartition nécessite des transcriptions Claude Code. Un chiffre sans données est omis, jamais affiché comme zéro.

Les tickets sans transcription sont listés dans `missing`. La commande se termine avec `1` quand il n'y a pas de `tickets.json` ou aucune transcription.

### `emet ask`

La boîte aux lettres des workers : interroge le coordinateur, ou attend la réponse.

- `--run <id>`
- `--ticket <ticket>`
- `--body <text>` : envoie la question.
- `--wait <n>` : attend la réponse.
- `--slice <seconds>`

Avec `--wait`, le code `0` est une réponse, `3` un dépassement de tranche et `4` une expiration.

### `emet inbox`

`emet inbox --run <id>` liste en JSON les questions de workers encore ouvertes.

### `emet reply`

`emet reply --run <id> --ticket <ticket> --id <n> --body <text>` répond à une question d'un worker.

## Planification, revue et atterrissage

### `emet promote`

`emet promote --spec <id> [--dry-run] [--no-promote] [--hold]` est l'étape after-spec, selon [`handoff.afterSpec`](configuration.md#handoff).

- `--dry-run` : n'ouvre aucune pull request.
- `--no-promote` : saute l'étape.
- `--hold` : écrit le marqueur `<run dir>/runs/<id>/no-promote` et affiche `{"held":true}`. Tant qu'il existe, `emet promote --spec <id>` se termine avec 0 et une note `skipped` sans ouvrir de pull request, de sorte que `--no-promote` persiste d'une session à l'autre d'une spec.

En mode `promote`, il ouvre une pull request de `develop` vers `main` intitulée `chore: 🔖 promote develop`, ou réutilise celle déjà ouverte. Il attend ses vérifications jusqu'à 120 minutes, relance une fois chaque vérification en échec, et la fusionne avec un commit de fusion uniquement quand l'état est `pass`. Ensuite, seulement si `main` contient du contenu qui manque à `develop` (la comparaison `develop...main` liste au moins un fichier modifié ; les commits de fusion seuls ne comptent pas), il ouvre une pull request de synchronisation de `main` vers `develop`, attend ses vérifications de la même manière et la fusionne avec [`pr.mergeMethod`](configuration.md#pr) uniquement quand l'état est `pass`. Quand `main` ne contient que des commits de fusion, aucune pull request de synchronisation n'est ouverte et `syncReason` en donne la raison. Une pull request de synchronisation dont l'état est `fail`, `timeout` ou `env-fault`, ou dont la fusion est rejetée, reste ouverte et ne modifie jamais le résultat de promote.

Il ajoute au journal un événement `promote` avec le numéro de la pull request, `merged`, `syncPrNumber`, `syncMerged`, `syncReason`, `rule` et `reason`. `afterSpec` peut être une liste de règles ; le mode est alors choisi d'après les chemins que la promotion de `develop` apporterait (voir [`handoff.afterSpec`](configuration.md#handoff)), et un `git fetch` ou un `git diff` en échec fait sortir la commande avec 1 avant l'ouverture de toute pull request.

Le résultat affiché contient :

- `rule` : l'indice de la règle retenue, ou `null` pour la forme chaîne ou en l'absence de correspondance.
- `reason`.
- `syncPrNumber` : `null` quand aucune pull request de synchronisation n'a été ouverte.
- `syncMerged` et `syncReason` : une phrase qui dit pourquoi une pull request de synchronisation est restée ouverte, sinon `null`.
- `deployCheck: { run, reason }` : indique si le coordinateur doit exécuter `emet deploy-check`.
- `failedChecks` : les vérifications de la pull request de promotion qui ont échoué.
- `error` : ce qui a interrompu la promotion ou la synchronisation par une erreur. Il est consigné dans l'événement de journal `promote` avec `failedChecks`.

En mode `release`, il ne fusionne rien et laisse la pull request de release à une personne. Avec `afterSpec` `none`, avec `--no-promote`, avec une spec retenue, ou quand la dernière vague de la spec a été laissée ouverte ou signalée, il sort avec 0 et une note `skipped`. Il s'exécute tout de même après une dernière vague propre afin que le résultat contienne la décision `deployCheck` (sur le trunk `main`, la vérification de déploiement s'exécute quel que soit le mode). Une CI qui n'est pas `pass` ne fusionne rien et sort avec 1.

### `emet deploy-check`

Exécute `deploy.check.command` jusqu'à ce qu'elle sorte avec 0, dans la limite de `retries` tentatives ou de `timeoutSeconds`, en attendant `intervalSeconds` entre elles, et affiche `state: ok | failed | timeout` avec `attempts`.

- `--json`

Sortie `0` ok, `1` failed, `3` timeout. Sans `deploy.check` configuré, il sort avec 0 et `skipped: "no deploy check configured"`. Le coordinateur ne l'exécute que lorsque le résultat de `emet promote` a `deployCheck.run` à true. Voir [`deploy`](configuration.md#deploy).

### `emet surfaces`

`emet surfaces --check <file.json | ->` rejette les globs de surfaces autorisées qui se chevauchent entre les tickets d'une vague.

### `emet assess`

`emet assess --base <ref> --head <ref> [--run <id>]` classe un diff comme `passive`, `medium` ou `high` et affiche du JSON avec le niveau, les raisons ainsi que le modèle et l'effort recommandés pour le relecteur. Voir [Models & effort](../../README.md#models--effort) et [`review`](configuration.md#review). Elle lit la configuration dans la base de confiance.

Un diff qui modifie la configuration d'emet, `.gitattributes`, les réglages ou hooks de l'hôte, les fichiers de normes pour agents, la configuration de lint, de types ou de tests ou les scripts de `package.json` est `high`. Il en va de même s'il supprime un test, ajoute un marqueur skip ou only, ou retire plus d'assertions qu'il n'en ajoute.

- `--run <id>` : consigne le niveau dans `.emet/runs/<run-id>/assess.json` pour le gate. L'enregistrement n'est écrit qu'avec cette option.
- `--quick` : le JSON contient aussi `"quickRejected": true|false` et la commande sort avec le code 1 quand le niveau est `high` (un **Stop** pour une **Quick run** : pas d'auto-merge, la PR reste ouverte), et avec 0 sinon. Sans `--quick`, la sortie et les codes de sortie restent inchangés.

Le JSON contient aussi deux décisions :

- `browserVerify: { run, reason }` : `run` vaut `true` uniquement lorsque le niveau a un relecteur, que [`verify.browser`](configuration.md#verify) est configuré, que le binaire `agent-browser` est dans le PATH et, si `paths` est défini, qu'un chemin modifié correspond. Sinon `reason` nomme la première condition non remplie.
- `dualReview: { run, reason }` : `run` vaut `true` seulement quand le niveau est `high`, que `agentHost` est `claude`, que [`review.dual`](configuration.md#review) n'est pas `off` et que le binaire `codex` est dans le PATH. Sinon `reason` nomme la première condition non remplie.

### `emet land`

`emet land --spec <s> --branch <integration> --tickets <id,...>` fusionne une branche d'intégration dans la branche principale locale (`landing.mode` `merge`). `commands.selfCheck` tient lieu de CI et rien n'est poussé. La politique vient du tronc local, pas du checkout.

- `--allow-irreversible` : requis pour fusionner une migration ou du SQL qui détruit des données tant que [`landing.holdIrreversible`](configuration.md#landing) vaut `true`.

### `emet spec-branch`

`emet spec-branch ensure|integrate|status|sync|land|abandon --spec <id>` gère la branche de spec `spec/<id>` de `landing.unit: spec` (voir [`landing`](configuration.md#landing)). Tous affichent du JSON.

- `ensure` : crée la branche depuis le tronc (idempotent), écrit `.emet/specs/<id>/branch.json` et refuse quand la branche d'une autre spec est extraite dans le checkout courant.
- `integrate --wave <n> --branch <integration> --tickets a,b` : fusionne la branche de la vague dans `spec/<id>` avec `--no-ff` et les trailers `Emet-Wave` et `Emet-Tickets`, enregistre la vague, ajoute `spec.integrate` et, lorsque `landing.pushSpecBranch` vaut true, pousse la branche sans ouvrir de PR.
- `status` : affiche `branch`, `tip`, les vagues et tickets intégrés et `behindTrunk`, ou `exists: false` avec le code 0 quand la branche n'existe pas. Il reconstruit `branch.json` à partir des trailers lorsqu'une vague manque.
- `sync` : fusionne la branche principale dans la branche, ne fait jamais de rebase et, en cas de conflit, abandonne, liste les chemins et sort avec un code non nul.
- `land [--partial]` : synchronise, puis en mode `pr` pousse la branche, ouvre une PR avec une ligne `Closes` par ticket, attend ses vérifications et la fusionne avec `landing.specMergeMethod` (un commit de merge par défaut, en ignorant `pr.mergeMethod`). En mode `merge`, il fusionne dans la branche principale locale avec `--no-ff` sans jamais pousser. Il ajoute `spec.land`. La politique vient du tronc : avec `pr.autoMerge: false` à cet endroit, ou avec un [changement irréversible](../concepts/landing.md#irreversible-changes-wait-for-a-person), rien n'est fusionné.
- `abandon --force` : étiquette `abandoned/spec-<id>`, supprime la branche, ajoute `spec.abandon` et remet à `ready-for-agent` les tickets intégrés d'un tracker local ; sans `--force`, il refuse.

`integrate`, `sync` et `land` fonctionnent aussi quand un autre worktree propre détient `spec/<id>` : ce worktree est avancé en fast-forward. Quand un push échoue, le message indique que le merge est local et comment relancer.

`emet tracker frontier` compte les tickets listés dans `branch.json` comme bloqueurs fermés, et `emet status` gagne `specBranch` (`branch`, `tip`, `integratedWaves`).

### `emet spec-merge`

`emet spec-merge --spec <id>` fusionne les deltas d'exigences `ADDED`/`MODIFIED`/`REMOVED` de la spec dans `docs/specs/<area>.md` (`specs.dir`).

- `--deltas-dir` : affiche le répertoire où placer les deltas.

Avec `specs.enabled` activé, le coordinateur écrit les deltas et l'exécute une fois par spec, sur la branche d'intégration de la dernière vague avant sa revue, puis valide le résultat dans un commit. Il vérifie toutes les zones avant d'écrire quoi que ce soit. Un conflit, ou une exigence qui perdrait un scénario, se termine avec le code 1 et laisse tous les fichiers intacts. Avec `specs.enabled` désactivé, il ne fusionne rien et se termine avec le code 0.

### `emet map`

`emet map [--refresh]` écrit un résumé d'une base de code existante (stack, structure, conventions, tests, points chauds) dans `docs/agents/codebase.md` (`map.path`), estampillé avec le SHA du commit dont il est issu. Le même commit produit toujours le même fichier. Quand seul le tampon changerait, le fichier n'est pas réécrit.

- `--refresh`
- `--stale` : se termine avec le code 1 une fois que HEAD a dépassé l'estampille, et `emet preflight` avertit dans ce cas.
- `--for <globs>` : n'affiche que les sections qui correspondent aux surfaces d'édition d'un ticket ; cette sortie est la seule partie de la carte qu'inclut le brief d'un worker.

### `emet guard`

Le hook `PreToolUse` de Claude Code ; lit le JSON du hook sur stdin (la forme Codex figure sous [Hôte Codex](#hôte-codex)). `emet self install` le branche dans `~/.claude/settings.json`. Il bloque une poignée de déclencheurs connus d'échecs lors d'exécutions sans surveillance (voir `emet/src/guard.ts`).

Dans un worktree de worker, il refuse aussi `playwright test` et les scripts `e2e` du paquet, comme `bun run test:e2e`. Le coordinateur exécute l'E2E une fois par vague, à son intégration.

Un worker Claude Code peut exécuter Bash en arrière-plan ; un worker Codex ne le peut pas.

## Tracker local

Avec `tracker.kind: "local"`, les specs et les tickets sont des fichiers markdown sous `.scratch/` du worktree principal (non versionnés) : `.scratch/<slug>/spec.md` et `.scratch/<slug>/issues/<NN>-<slug>.md`, chacun avec des lignes `Status:` et `Blocked by:` et des commentaires sous `## Comments`. `emet init --tracker local` met cela en place. Voir l'[ADR-0011](../adr/0011-local-tracker-scratch-convention.md).

`landing.mode` vaut `"pr"` (par défaut) ou `"merge"`, indépendamment du tracker. En mode `merge`, une vague atterrit en un seul merge local dans la branche principale avec `emet land`, `commands.selfCheck` tenant lieu de CI et sans push. Avec `landing.unit: "spec"` (par défaut), toute la spec atterrit une fois via `emet spec-branch land`. `gh` n'est requis que lorsque le tracker est `github` ou que l'atterrissage est `pr`. Voir l'[ADR-0010](../adr/0010-local-merge-landing.md) et [`landing`](configuration.md#landing).

### `emet tracker`

`emet tracker create-spec|create-ticket|read|frontier|set-state|comment|close` est le tracker local sur `.scratch/`, JSON sur stdout. Le coordinateur lit et écrit les specs et les tickets par son intermédiaire.

#### `emet tracker close`

Avec `tracker.kind: "github"`, `emet tracker close <ticket>... [--pr <n>]` ferme chaque ticket (`CLA-<n>`, `#<n>` ou un nombre seul) avec `gh issue close --reason completed`, vérifie son état et rapporte `closed` ou `already-closed`. Un identifiant qui correspond à `ticket.idPattern` est aussi accepté.

- `--pr <n>` : ajoute le commentaire « Landed in #<n> ».

Pour chaque parent distinct d'un ticket `closed` ou `already-closed`, il lit ensuite `gh issue view <spec> --json state,subIssuesSummary`. Quand la spec est ouverte et que `subIssuesSummary.completed` égale un `total` non nul, il ferme la spec avec `gh issue close --reason completed` et le commentaire « All <total> tickets landed. », puis vérifie son état.

La sortie gagne `specs`, un `{ spec, outcome, detail? }` par parent distinct avec le résultat `closed`, `open`, `already-closed` ou `failed`. Un ticket sans parent n'ajoute rien, et une lecture ou une fermeture de spec en échec ne change jamais le résultat d'un ticket. Il se termine par `1` si un ticket ou une spec a échoué, après avoir traité les autres. Les tickets Linear sont confirmés Done par le coordinateur via le MCP Linear.

## PR d'atterrissage et enchaînement des vagues

Avec `landing.unit: "wave"`, une vague est une PR ; avec `"spec"`, une PR couvre toutes les vagues intégrées. Son corps porte une ligne `Closes #N` par ticket (le mot-clé de fermeture du tracker), et le coordinateur passe les tickets en revue à l'ouverture de la PR. La PR est ensuite fusionnée selon `pr.autoMerge`, ou laissée ouverte lorsque la vague a été signalée, que `autoMerge` vaut `false` ou que les corrections de CI sont épuisées (la PR reçoit alors le label de décision humaine). Les vagues suivantes s'exécutent dans leurs propres sessions, jamais dans celle qui a exécuté la vague 1. Les sections `pr` et `handoff` contrôlent la suite ; voir [`pr`](configuration.md#pr) et [`handoff`](configuration.md#handoff).

### `emet ci`

`emet ci --pr <n> --wait [--rerun-flakes] [--timeout-minutes <m>]` interroge les checks de la PR jusqu'à leur fin ou jusqu'au délai (30 par défaut). Il affiche `state: pass | fail | env-fault | timeout`, les checks en échec et `flakeReruns`, et ne fusionne jamais.

- `--rerun-flakes` : relance une fois chaque check en échec via `gh run rerun --failed` ; un check qui passe à la relance est un Flake.
- `--timeout-minutes <m>`

Seule la dernière exécution d'une vérification compte : une exécution annulée remplacée par une réussie n'est donc pas un échec. Un `pass` est retenu jusqu'à la fin des vérifications créées pour la pull request elle-même, ou pendant 2 minutes quand aucune ne s'enregistre.

Une PR sans check est `pass` avec `noChecks: true`. Code `0` pass, `1` fail ou env-fault, `3` timeout. `env-fault` désigne des checks terminés en `STARTUP_FAILURE` ou restés trop longtemps en file : une CI qui ne s'est jamais exécutée, pas un échec du code.

## Hôte Codex

Ces commandes servent l'hôte d'agent Codex (`agentHost` `"codex"`) ; voir le [guide Codex](../how-to/use-codex.md).

### `emet dispatch`

`emet dispatch --role worker --run <id> --ticket <id> --prompt-file <file> [--model <m>] [--effort <e>] [--root <dir>]` : après avoir vérifié la réservation et le slot, crée `.emet/worktrees/agent-<ticket>`, construit une surcouche `CODEX_HOME` par run et lance le worker comme un `codex exec` détaché.

- `emet dispatch --wait --run <id> --ticket <id> [--timeout <s>]` : attend sa fin et affiche le statut de résultat enregistré.

### `emet review-run`

`emet review-run --run <id> --ticket <id> --package <file> --tier <medium|high|passive> [--browser-verify true|false]` exécute le reviewer comme un `codex exec` en lecture seule sur un paquet issu de `emet review-package` et affiche le JSON des constats pour `emet review --findings`. Le niveau `passive` ne lance aucun processus.

- `--browser-verify true|false` : vaut `false` par défaut. Avec `true`, le prompt se termine par l'axe Browser, avec `--session review-<run>` rempli à partir de `--run`, afin que le reviewer Codex vérifie l'UI comme le fait le reviewer Claude (à passer quand `emet assess` a affiché `browserVerify.run: true` ; voir [`verify`](configuration.md#verify)). Sans le flag, le prompt est inchangé, et une valeur autre que `true` ou `false` sort avec le code 2 et la ligne d'usage.
- `--coverage-out <file>` : écrit en plus les Coverage verdicts du reviewer Codex dans `<file>` sous forme de tableau JSON (stdout n'affiche toujours que les constats) ; à utiliser sur l'hôte Codex, où un seul reviewer tourne.

Les constats peuvent porter les champs optionnels `s` et `userOption`, décrits sous `emet review`.

### `emet launch` sur Codex

`emet launch <spec-id> --wave <n>` lance un `codex exec` détaché qui exécute `$emet:run --dispatch <spec>` et enregistre son id de thread. Aucun onglet Orca n'est ouvert, et `codex exec resume <id>` reprend la session.

### `emet guard` sur Codex

Avec `EMET_AGENT_HOST=codex`, `emet guard` lit l'entrée de hooks de Codex, vérifie les chemins d'`apply_patch` par rapport à `.emet/surface.json` et garde la porte d'approbation fermée jusqu'à une ligne de prompt `approve <id>`. Il refuse Bash en arrière-plan dans un worktree de worker.

## Gates et enregistrements

Les phases ne décident pas seules qu'un ticket est terminé, fusionnable ou mérite une nouvelle tentative. Elles appellent une commande de la CLI qui lit un enregistrement sur disque et affiche la décision. Les enregistrements d'exécution se trouvent sous `.emet/runs/<run-id>/` dans le checkout principal, pas dans le worktree d'un worker. Le registre de revue se trouve sous `.emet/review/` dans le répertoire git commun, tous les worktrees le partagent donc. Les commandes ci-dessous sont listées dans l'ordre du pipeline.

### `emet validate`

Avant l'approbation, `emet validate` exécute la validation du plan. Elle accepte l'une de trois entrées :

- `--file <plan.json>` : le texte de la spec et les tickets dans un seul fichier.
- `--file <spec.md> --tickets <tickets.json>` : un fichier de spec en markdown, qui convient aussi à un dépôt Linear.
- `--spec <id> --tickets <tickets.json>` : lit la spec depuis le tracker.

Elle vérifie :

- Chaque `S#` est couvert par au moins un ticket et a un scénario d'acceptation.
- Chaque ticket couvre au moins un `S#`.
- Les surfaces d'édition sont disjointes au sein d'une vague.
- Il n'y a aucun cycle de dépendances.
- Avec [`validate.coupledSurfaces`](configuration.md#validate), une erreur `coupled-surface-split` lorsqu'un ticket qui touche la `source` d'une paire est dans une vague antérieure à celle d'un ticket qui touche ses `dependents` (code de sortie 1).
- Une liste de tickets vide est une erreur `no-tickets` (code de sortie 1, "plan has no tickets; write one folded ticket"), avec ou sans éléments `S#`. Un plan avec un ticket marqué `folded: true` qui couvre tous les `S#` passe.

`emet preflight` le relance sur le plan approuvé.

### `emet approve`

Approbation : `emet approve --run <id> --spec <file> [--tickets <file>]` écrit `approval.json` avec les hachages de la spec et de la liste de tickets. Les deux sont des chemins de fichiers, et `--tickets` vaut par défaut le `tickets.json` de l'exécution. Rien n'est écrit si `emet validate` les rejetterait. Le dispatch refuse si l'un des deux a changé ensuite (`--check`).

- `--quick` : écrit aussi `"mode": "quick"`, ce qui fait de `wave` l'unité d'atterrissage de cette exécution. Sans lui, le champ est absent et les enregistrements antérieurs passent toujours `--check`.

### `emet materialize-log`

Création des tickets : `emet materialize-log --run <id> --record/--lookup` enregistre l'ID de chaque ticket créé dès qu'il existe, de sorte qu'une exécution interrompue ne crée jamais de doublons.

### `emet results`

Worker terminé : `emet results --run <id> --write/--read <ticket>`. Les workers écrivent un fichier de résultat local (`DONE`, `DONE_WITH_CONCERNS`, `BLOCKED` ou `NEEDS_CONTEXT`, plus une ligne `Risk:`). Seul le coordinateur écrit dans le tracker. Un résultat `DONE` ou `DONE_WITH_CONCERNS` est refusé tant que la note de passation du worktree ne passe pas `handoff --check`.

### `emet verify`

Après chaque worker : `emet verify <ticket> --run <id>` vérifie que des commits existent au-delà de la base de distribution, que chaque chemin modifié se trouve dans les surfaces d'édition du ticket, que la note de handoff passe `handoff --check` et que `commands.workerScopedSuite` passe. La revue et le merge refusent un ticket sans enregistrement de réussite.

### `emet self-check`

`emet self-check [--json]` exécute une fois chaque entrée de [`commands.selfCheck`](configuration.md#commands) et l'attend. Il n'affiche que les échecs, avec les dernières lignes de chacun, et le chemin du journal complet, `.emet/self-check.log`. Il se termine avec `0` quand tout passe, `1` quand quelque chose échoue et `2` quand rien n'a été exécuté.

### `emet review-package`

Entrée de la revue : `emet review-package <base> <head> --out <file>` regroupe le diff pour le reviewer, qui le reçoit sous forme de chemin de fichier. Se termine avec le code 3 si la plage est vide ou n'est pas un descendant de la base. Un fichier supprimé n'affiche que son en-tête, sans son contenu.

- `--per-ticket` : écrit un paquet par ticket nommé par une ligne `Refs:` dans les corps des commits, et un pour les commits qui n'en nomment aucun. `--out` est alors un répertoire.

### `emet review`

Revue : `emet review --ticket <t> --findings <file>` tient le registre des constats et impose l'ordre de triage (`intent_gap` → `bad_plan` → `patch` → `defer`) et le plafond de tours.

- `--base <ref>` : résout `<ref>` en un sha au premier tour et le stocke ; les tours suivants le réutilisent, et un sha différent sort avec le code 2 en nommant celui stocké. Un constat sur une ligne que le diff `<base>..HEAD` n'a ni ajoutée ni modifiée est stocké avec `preexisting: true`, et `emet gate` ne le compte pas comme bloquant.
- `--head <ref>` : lit le diff et les preuves de couverture à `<ref>` plutôt qu'à `HEAD` et dans l'arbre de travail.
- `--run <id>`, `--spec <id>` : lors de l'enregistrement, conservés avec le registre.
- `--findings <file>` : les constats acceptent les champs optionnels `s: "S<n>"` (l'exigence concernée), `userOption: "S<n>"` et `agreement: "both"` ou `"single"`. Un constat `userOption` contredit une exigence `(user option)` : il est toujours bloquant, même préexistant, et avec `gate.onHold: fix-and-continue` il donne `hold` avec `next: fix-findings`. Un `userOption` qui n'est pas une chaîne sort avec le code 2.
- `--coverage <file or -> [--expect S1,S3]` : stocke un tableau JSON de verdicts de couverture `{s, verdict, test:{file,name}}` (`verdict` : `met`, `partial`, `unmet`) comme `coverage` du registre, en remplaçant le précédent, sans consommer de tour de revue. Il ouvre un constat `VG-S<n>` (major, `patch`) pour chaque `met` sans preuve et pour chaque S# de `--expect` sans verdict.

  La preuve est un `test` dont le fichier contient `test.name`, ou une chaîne `evidence` (`path`, `path:line` ou `path:from-to`) qui existe, pour ce qu'aucun test ne peut montrer. `test.name` peut être un titre feuille ou un titre qualifié par ses titres `describe`, et un `test` avec un champ vide compte comme absent.

  Un constat `VG-` ne se ferme que lorsqu'un `--coverage` ultérieur ne le produit plus ou qu'un verdict de recheck le résout, jamais parce qu'il est absent d'un tour `--findings`. Il affiche `{coverage, open}` et se termine avec 1 tant qu'un constat est ouvert ; il n'exécute aucun test.

- `--merge <a.json> <b.json>` (sans `--ticket`) : affiche un seul tableau de constats fusionné pour `--findings -`. Deux constats forment une paire s'ils partagent `s` ou partagent `file` avec des lignes distantes d'au plus 3, et la paire garde l'`id` du premier fichier, la sévérité la plus haute et `agreement: "both"`. Un constat sans paire reçoit `agreement: "single"`, et un `id` du second fichier qui entre en collision est préfixé par `X-` ; un constat avec `userOption` n'est jamais écarté.
- `--recheck --verdicts <file>` : termine un tour de correction. Seuls les constats ouverts à son début sont évalués, un constat ne devient `resolved` que par un verdict, et le recheck compte contre `budgets.fixRounds` (code 1 nommant le plafond une fois épuisé). Les verdicts qui ne nomment que des constats fermés ne changent rien.
- `--reject <findingId> --why <reason>` : marque un constat `rejected`. Il ne bloque plus, est compté à part et est ignoré s'il est signalé à nouveau. Les options de l'utilisateur et les constats `intent_gap` ne peuvent pas être rejetés.
- `--escalate` : passe au niveau de modèle suivant.
- `--rule` et `--rulings` : enregistrent et listent les « Rulings I made » pour le rapport et le corps de la PR. `--rulings` accepte `--ticket <t>`, ou `--run <id>` ou `--spec <id>` pour agréger ceux de leurs tickets.

### `emet gate`

Merge ou enchaînement : `emet gate <ticket> --tier … --ci … --integration …` affiche `merge`, `hold`, `chain`, `stop` ou `defer` en JSON avec ses raisons. Il lit l'enregistrement verify, les constats ouverts, le niveau de risque, la CI, la suite d'intégration et les budgets. Un `hold` porte `next` : `fix-findings`, `rerun-failed-specs`, `rerun-ci` ou `report-infrastructure`. Voir [`gate`](configuration.md#gate). Sans `--run`, il prend l'exécution du ticket dispatchée le plus récemment que cleanup n'a pas fermée.

Le gate et `emet self-check` lisent la politique dans la [base de confiance](../concepts/review-and-gates.md#policy-comes-from-the-trusted-base). Au-dessus de `passive`, le gate retient sans registre de revue pour le `HEAD` relu, ou quand `HEAD` a avancé sans nouvelle vérification, et prend le niveau dans l'enregistrement d'`emet assess`.

- `--no-record` : garde la décision hors du journal.

Une fois les branches d'une vague fusionnées ensemble, `commands.fullSuite` s'exécute une fois sur la branche d'intégration. Une exécution au rouge bloque la PR et `autoChain`. Le gate reçoit le résultat sous la forme `--integration`. Pour les budgets que lit le gate, voir [`budgets`](configuration.md#budgets). Avec `landing.unit: spec`, une vague propre qui n'est pas la dernière peut donner `chain` avec `--integration none` ; `fail` et `pending` bloquent toujours. La dernière vague est retenue sans résultat quand `commands.fullSuite` est configuré.

## Codes de sortie

Les codes de sortie ont la même signification dans toutes les sous-commandes.

| Code | Signification                                                                                      |
| ---- | -------------------------------------------------------------------------------------------------- |
| `0`  | Propre.                                                                                            |
| `1`  | Constats à traiter.                                                                                |
| `2`  | Erreur de configuration ou d'usage ; l'outil ne s'est jamais exécuté. Aussi une commande inconnue. |
| `3`  | Erreur interne.                                                                                    |

Un flag inconnu termine aussi avec `2` et nomme le flag. Ctrl-C termine avec `130`.

## Flags globaux

Chaque commande les accepte ; les flags propres à chaque commande sont listés par `emet <command> --help`.

| Flag         | Effet                                                                                                                                                           |
| ------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--json`     | Imprime une seule enveloppe `{ok, data, error: {code, reason, message, fix, next}}` sur stdout, y compris pour `--help` et `--version`. Ne demande jamais rien. |
| `--yes`      | Accepte chaque valeur détectée ou par défaut sans demander. Ne demande jamais rien.                                                                             |
| `--no-input` | Ne demande jamais ; échoue avec le code `2` en nommant le flag quand une valeur requise manque. Prime sur `--yes`.                                              |
| `--no-color` | Désactive la couleur ANSI. La couleur respecte aussi `NO_COLOR`, `FORCE_COLOR`, `TERM=dumb` et le fait que chaque flux soit un TTY.                             |
| `--verbose`  | Imprime la pile d'une erreur inattendue. Sans lui, les erreurs n'ont pas de trace de pile.                                                                      |
| `--help`     | Imprime l'usage de la commande.                                                                                                                                 |

`emet --version` imprime la version ; `emet --version --json` imprime `{"ok": true, "data": {"version": ...}, "error": null}`. Sous `--json`, une commande en échec termine avec son code habituel et imprime `ok: false`. Son erreur porte un `reason` stable, le vrai `message` et `next`, une liste d'entrées `{command, argv}` indiquant quoi exécuter. Ce que la commande a imprimé sur stdout devient le `data` de l'enveloppe.

### Modes

Une seule décision, le mode, indique à chaque commande si elle peut poser des questions, quel format imprimer, s'il faut utiliser la couleur et comment traiter le consentement. Aucune commande ne vérifie le terminal elle-même. La première règle applicable l'emporte :

1. `--yes`, `--no-input` ou `--json` sur la ligne de commande : non interactif.
2. `CI` défini : non interactif.
3. Un agent détecté via `CLAUDECODE`, `CODEX_SANDBOX`, `CODEX_THREAD_ID`, `CODEX_CI` ou `AI_AGENT` : non interactif.
4. Stdin ou stderr n'est pas un TTY : non interactif.
5. Sinon : interactif.

Une question ne s'affiche jamais dans un mode non interactif, et chaque question a un flag, donc un script ou un agent peut y répondre. `ACCESSIBLE=1` remplace les questions redessinées par des questions numérotées ligne à ligne. Un stdin fermé compte comme une annulation. Ctrl+C ou Échap annule, n'écrit rien, restaure le terminal et termine avec le code `130`.

### Erreurs

Une erreur imprime au plus huit lignes et aucune trace de pile : `✗ <what failed>`, la cause, puis `Try:` avec ce qu'il faut exécuter. Une erreur d'usage termine avec le code `2`, y compris un flag à valeur donné sans valeur (`--tracker`). Passez `--verbose` pour voir la pile.

```text
✗ emet init: --tracker must be one of linear|github|local, got "nope"
Try: Run `emet init --help` for the accepted flags.
```

### Bannière, couleur et avis

Sur un terminal interactif, la bannière s'imprime sur stderr, jamais avant une erreur et jamais avec `--json`. `emet --help | cat` n'imprime ni bannière ni codes ANSI. Les lignes d'état utilisent un seul jeu de symboles : `✓ ✗ ! ↑ ◇ ◆`.

Quand une version plus récente est connue, `emet` imprime un avis d'une ligne sur stderr après la sortie de la commande elle-même. Il n'apparaît que pour une personne sur un terminal interactif, pas sous un agent, `CI` ou `--json`, au plus une fois par jour. Il indique d'exécuter `emet self update`, nomme une mise à jour préparée et le slot qui la bloque, et reste silencieux sur les installations par plugin. `EMET_NO_UPDATE_NOTIFIER=1` le désactive. La vérification met sa réponse en cache et n'attend jamais le réseau.

## Variables d'environnement

Variables destinées à l'utilisateur. Une variable, lorsqu'elle est définie, remplace la valeur de configuration correspondante.

| Variable                      | Effet                                                                                                                                                                                                                             |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMET_SKIP_DEPENDENCY_CHECKS` | `EMET_SKIP_DEPENDENCY_CHECKS=1 emet preflight` rétrograde un blocage de dépendance en avertissement pour cette seule exécution. Définissez-la dans votre propre shell, pas dans ce que le coordinateur exécute sans surveillance. |
| `EMET_MAX_LIVE_WORKERS`       | Remplace [`concurrency.maxLiveWorkers`](configuration.md#concurrency) ; accepte un entier positif ou `auto`.                                                                                                                      |
| `EMET_RUN_IDLE_THRESHOLD_MS`  | Remplace [`concurrency.runIdleThresholdMs`](configuration.md#concurrency), en millisecondes.                                                                                                                                      |
| `EMET_STATE_DIR`              | Répertoire d'état commun à l'hôte, qui contient le pool de slots de workers. Ordre de résolution : `$EMET_STATE_DIR`, puis `$XDG_STATE_HOME/emet`, puis `~/.local/state/emet`.                                                    |
| `EMET_MEM_RESERVE_GIB`        | Marge de mémoire en GiB qui doit rester libre ; une acquisition est refusée quand la mémoire disponible est en dessous. Par défaut 8. Elle alimente aussi le plafond `auto` de workers.                                           |
| `EMET_MEM_PER_WORKER_GIB`     | Mémoire en GiB supposée par worker quand `maxLiveWorkers` vaut `auto`. Par défaut 2. Augmentez-la pour une stack plus lourde par worker, comme une suite E2E pilotée par navigateur par worktree.                                 |
| `EMET_CPU_OVERSUBSCRIBE`      | Multiplicateur de CPU pour le plafond `auto` de workers. Par défaut 1.                                                                                                                                                            |
| `EMET_NO_UPDATE_NOTIFIER`     | `EMET_NO_UPDATE_NOTIFIER=1` désactive l'avis, une fois par jour, signalant qu'une version plus récente existe.                                                                                                                    |
| `ACCESSIBLE`                  | `ACCESSIBLE=1` remplace les questions interactives par des questions numérotées ligne à ligne, sans redessin.                                                                                                                     |
| `EMET_AUTO_UPDATE`            | `EMET_AUTO_UPDATE=0` désactive `emet self update --auto` : il se termine avec le code 0 sans appel réseau. Équivaut à `emet self update --auto off`.                                                                              |
| `EMET_AGENT_HOST`             | `codex` fait lire à `emet guard` l'entrée de hooks de Codex. Défini par les hooks Codex ; laissez-la non définie sur Claude Code.                                                                                                 |

Le plafond `auto` vaut `clamp(min(cpuCount × EMET_CPU_OVERSUBSCRIBE, floor((memTotal − EMET_MEM_RESERVE_GIB) / EMET_MEM_PER_WORKER_GIB)), min, max)`. Les anciens noms `FORGE_*` sont toujours lus ; `EMET_*` l'emporte quand les deux sont définis.
