---
title: Первый запуск
description: Проверьте установку командой emet doctor и запустите emet в первый раз.
seoTitle: Первый запуск emet
sourceHash: 2869e111205d6af8
---

Проверьте установку командой `emet doctor` и запустите emet в первый раз. Сначала установите emet; см. [Установка](install.md).

## Предварительные требования

- emet установлен, `emet` есть в `PATH`.
- Git-репозиторий и `gh` с авторизацией.
- В Claude Code или Codex: плагин `mattpocock-skills`.

## Шаги

В каждом репозитории сначала выполните навык `setup-matt-pocock-skills` (`/setup-matt-pocock-skills` в Claude Code; в Codex — тот же навык из плагина `mattpocock-skills` через синтаксис `$` Codex). Затем в любом git-репозитории:

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

В терминале `emet init` задаёт несколько вопросов: трекер, команда и проект Linear (только для Linear), trunk-ветка, команда проверки, что происходит после того, как спецификация влита, и есть ли в репозитории общие файлы схемы или миграций. Каждый вопрос объясняет, что это и что меняет, а значение по умолчанию — то, что обнаружил emet, поэтому Enter принимает его. Перед записью он выводит сводку и просит подтверждения, затем выводит команду `Run this again without prompts:`. У каждого вопроса есть флаг (`--tracker`, `--linear-team`, `--linear-project`, `--trunk`, `--check-cmd`, `--after-spec`, `--schema-paths`). `--yes` принимает обнаруженные значения, `--dry-run` показывает файлы и diff и ничего не пишет, а `--no-input` завершается ошибкой вместо вопроса. Ctrl+C отменяет и ничего не пишет.

Без терминала, под агентом или в CI emet никогда не спрашивает: он использует флаги и обнаруженные значения и завершается с кодом `2`, называя флаг, если не хватает обязательного значения, например `--tracker`.

Чтобы изменить настройку позже, выполните `emet config`. Он открывает меню разделов, показывает каждое текущее значение с однострочным пояснением и выводит diff `emet.config.json` перед записью. `emet config explain` описывает каждый ключ; `emet config set <key>=<value>` меняет один без терминала. См. [справочник по конфигурации](../reference/configuration.md#keys-the-editor-handles).

Внутри сессии `/emet:init` делает то же, что и `emet init` (`$emet:init` в Codex). `emet init` оставляет маркер `TODO(emet):` в сгенерированных файлах `docs/agents/*.md` для всего, что не может определить сам, например общая блокировка тестовой базы данных или владелец схемы; заполните их. Пока остаётся хотя бы один, `emet preflight` отказывается запускать диспетчеризацию.

Затем запустите emet внутри Claude Code (в Codex используйте `$emet:run` вместо `/emet:run`):

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

Если флаг маршрута не указан, `/emet:run` предлагает маршрут (direct, quick или full), объясняет почему, а выбираете вы. Direct и quick подходят для изменения, которое помещается в один тикет. См. [Маршруты](../concepts/runs-waves-specs.md#маршруты). Предложение маршрута никогда не включает Polish run: он начинается только с `--polish`.

## Проверьте результат

Выполните `emet doctor .` в терминале или `/emet:doctor` внутри Claude Code (`$emet:doctor` в Codex). Сначала он сообщает о сбоях. Если `doctor` или `preflight` сообщает о проблеме, см. [устранение неполадок](../troubleshooting.md). Ничего не устанавливается и не авторизуется за вас; о том, кто что проверяет, и о `EMET_SKIP_DEPENDENCY_CHECKS` см. [справочник по зависимостям](../reference/dependencies.md).

## Дальше

- [Трекеры и посадка](../how-to/configure-tracker.md): GitHub, Linear или локальные тикеты и то, как приземляется спецификация.
- [Запуск emet в Codex](../how-to/use-codex.md): единственное подтверждение и ограничения хоста агента Codex.
- [Модели и усилие](../how-to/choose-models.md): какую модель и какое усилие использует каждая роль.
- [Проверка флота](../how-to/check-a-fleet.md): проверка нескольких репозиториев сразу.
- [Справочник по конфигурации](../reference/configuration.md) и [справочник по CLI](../reference/cli.md): каждый ключ и каждая подкоманда.
