---
title: Устранение неполадок
description: Сбои emet doctor и emet preflight, сгруппированные по тому, что вы видите, каждый с причиной и шагами исправления.
seoTitle: Устранение неполадок emet doctor и preflight
sourceHash: f611bb8480daa780
---

Исправьте сбои `emet doctor` и `emet preflight`, сгруппированные по тому, что вы видите, каждый с причиной и шагами исправления. Термины соответствуют [GLOSSARY.md](../GLOSSARY.md). О том, как проверки связаны между собой, см. [архитектуру](concepts/architecture.md).

<img src="brand/mascot/mascot-error.svg" alt="" width="96">

Репозиторий, в котором по-прежнему есть только `forge.config.json`, `.forge/` или переменные `FORGE_*`, продолжает работать: `emet` читает устаревшие имена, выводит в stderr по одной строке с названием каждого устаревшего файла, а `emet migrate` переименовывает их.

- [Предварительные требования](#предварительные-требования)
- [no emet.config.json](#no-emetconfigjson)
- [emet.config.json is malformed](#emetconfigjson-is-malformed)
- [docs/agents still has TODO(emet) markers](#docsagents-still-has-todoemet-markers)
- [Проверка зависимостей не проходит](#проверка-зависимостей-не-проходит)
- [no longer documents a flag in --help](#no-longer-documents-a-flag-in---help)
- [Установленный файл отсутствует или был изменён после установки](#установленный-файл-отсутствует-или-был-изменён-после-установки)
- [Stop hook error: forge: No such file or directory](#stop-hook-error-forge-no-such-file-or-directory)
- [Нет свободных слотов воркеров](#нет-свободных-слотов-воркеров)
- [Ожидались заблокированные worktree, найдено меньше](#ожидались-заблокированные-worktree-найдено-меньше)
- [Тикет захвачен несколькими worktree или ветками](#тикет-захвачен-несколькими-worktree-или-ветками)
- [requiredCommands not on PATH](#requiredcommands-not-on-path)
- [Команда E2E запрещена в worktree воркера](#команда-e2e-запрещена-в-worktree-воркера)
- [Результат DONE отклонён](#результат-done-отклонён)
- [Cleanup сохраняет уже слитый worktree](#cleanup-сохраняет-уже-слитый-worktree)
- [Не удалось отправить ветку spec](#не-удалось-отправить-ветку-spec)
- [Продвижение оставило pull request открытым](#продвижение-оставило-pull-request-открытым)
- [Doctor предупреждает о хосте](#doctor-предупреждает-о-хосте)
- [Хост Codex](#хост-codex)
- [Проверка](#проверка)
- [См. также](#см-также)

## Предварительные требования

- `emet` в `PATH`; см. [Установка](start/install.md).
- Оболочка в корне репозитория, где возникла проблема.
- Точное сообщение из `emet doctor .` или `emet preflight`: найдите его в списке выше.

## no emet.config.json

**Симптом:** `emet doctor` выводит `no emet.config.json — run "emet init" here`.

**Причина:** В репозитории ещё нет конфигурации `/emet`.

**Исправление:**

1. Выполните `emet init` в корне репозитория.
2. Проверьте сгенерированную конфигурацию и заполните файлы в `docs/agents/`.

## emet.config.json is malformed

**Симптом:** `emet.config.json is malformed: <reason>`; `emet preflight` завершается кодом 2.

**Причина:** Конфигурация — строгий JSON и проверяется по `emet/schema/emet.config.schema.json`. Комментарии и завершающие запятые отклоняются.

**Исправление:**

1. Исправьте поле, названное в причине.
2. Или сгенерируйте конфигурацию заново командой `emet init --force`.

## docs/agents still has TODO(emet) markers

**Симптом:** `docs/agents/ still has N TODO(emet): marker(s)`; `emet doctor` также сообщает об отсутствующем `docs/agents/<file>`.

**Причина:** `emet init` оставляет маркер везде, где не может определить значение.

**Исправление:**

1. Заполните каждую помеченную строку или устраните их и выполните `emet init --force`.
2. Выполните `emet preflight`; пока остаётся хотя бы один маркер, он отказывается запускать диспетчеризацию.

## Проверка зависимостей не проходит

**Симптом:** строки `dependency: ...` в `emet doctor` или блокирующий сбой зависимости в `emet preflight` (например, `gh` отсутствует или нет авторизации, либо плагин mattpocock-skills отсутствует или имеет непроверенную версию).

**Причина:** `/emet` нужны `git`, `gh` и плагин mattpocock-skills; см. `emet/src/dependencies.ts` и `emet/src/skills.ts`.

**Исправление:**

1. Установите инструмент или выполните авторизацию, либо запустите навык `setup-matt-pocock-skills` (`/setup-matt-pocock-skills` в Claude Code, тот же навык через синтаксис `$` в Codex).
2. Если проверка неверна для вашего окружения, выполните `EMET_SKIP_DEPENDENCY_CHECKS=1 emet preflight`, чтобы понизить её до предупреждения.

## no longer documents a flag in --help

**Симптом:** `<tool> no longer documents <flags> in --help — emet relies on it` или `could not be run — cannot verify <flags>`.

**Причина:** `emet doctor` проверяет флаги, от которых зависит `emet`, а не только наличие бинарного файла. Установленная версия убрала или переименовала один из них.

**Исправление:** Установите версию инструмента, которая по-прежнему документирует этот флаг.

## Установленный файл отсутствует или был изменён после установки

**Симптом:** `~/<path> is missing — re-run emet self install` или `~/<path> was edited since install`.

**Причина:** Установленная копия больше не совпадает с манифестом установки.

**Исправление:**

1. Снова выполните `emet self install` (из клона исходников — `emet self install --from .`).
2. Если рядом с изменённым файлом лежит ожидающий файл `.new`, объедините его или удалите.

## Stop hook error: forge: No such file or directory

**Симптом:** Claude Code в конце каждого хода выводит `Stop hook error: … forge: No such file or directory` (или то же для `emet`).

**Причина:** В `~/.claude/settings.json` всё ещё есть хук `forge guard` или `emet guard`, бинарный файл которого был перемещён или удалён.

**Исправление:**

1. Выполните `emet doctor .`. Он перечисляет каждый мёртвый хук guard с его событием.
2. Выполните единственную команду `cp … && jq …`, которую он выводит; она делает резервную копию `settings.json` и удаляет только эти хуки. Сам doctor файл никогда не правит.

## Нет свободных слотов воркеров

**Симптом:** `No free worker slots at all: 0 free out of N` или `only K/N worker slot(s) free`.

**Причина:** Каждый слот в `~/.local/state/emet/slots` занят активным или простаивающим запуском, поэтому волну нельзя диспетчеризовать полностью.

**Исправление:**

1. Выполните `emet status`, чтобы увидеть, кто занимает каждый слот.
2. Дождитесь, пока запуск освободит слот, или выполните `emet cleanup --run <runId>` для запуска, который, как вы знаете, завершён.

## Ожидались заблокированные worktree, найдено меньше

<img src="brand/mascot/mascot-sleep.svg" alt="" width="64">

**Симптом:** `Expected N locked worktree(s) for run <id>, found M`.

**Причина:** Воркеры не закрепили свой worktree причиной блокировки, либо `isolation: "worktree"` разместил их в другом месте. См. [`incidents.md`](../emet/reference/incidents.md).

**Исправление:**

1. Выполните `git worktree list --porcelain` и посмотрите на заблокированные записи.
2. Выполните `emet lock-reason`, чтобы узнать ожидаемый формат причины, и заблокируйте worktree воркера заново с этой причиной.
3. Пока воркеры ещё выполняют bootstrap, запустите `emet preflight --run <id> --post-dispatch --wait`.

## Тикет захвачен несколькими worktree или ветками

**Симптом:** `<ticket> is claimed by N worktrees`, `has N branches` или `is checked out on branch ..., but its own lock names ticket ...`.

**Причина:** Повторная попытка или неверно направленная оболочка оставили дубликат.

**Исправление:**

1. Оставьте канонический worktree или ветку.
2. Остальные удалите или заблокируйте заново.
3. Снова выполните `emet preflight`.

## requiredCommands not on PATH

**Симптом:** `preflight.requiredCommands not on PATH: <names>`.

**Причина:** `preflight.requiredCommands` в `emet.config.json` перечисляет бинарные файлы, нужные репозиторию.

**Исправление:**

1. Установите названные бинарные файлы.
2. Или удалите их из `preflight.requiredCommands`, если они больше не нужны.

## Команда E2E запрещена в worktree воркера

**Симптом:** `emet guard: … runs E2E, which is denied inside a worker worktree`.

**Причина:** Guard запрещает `playwright test` и скрипты пакета `e2e` в worktree воркеров. E2E запускается один раз на волну при её интеграции.

**Исправление:**

1. В воркере отметьте запуск E2E как отложенный.
2. Пусть координатор выполнит его при интеграции волны.

## Результат DONE отклонён

**Симптом:** `emet results: DONE refused, fix the handoff note first`.

**Причина:** Заметка передачи worktree не проходит `handoff --check`.

**Исправление:**

1. Выполните `emet handoff --check`; команда перечислит проблемы и выведет шаблон для заполнения.
2. Исправьте заметку и снова выполните `emet results --write`.

## Cleanup сохраняет уже слитый worktree

**Симптом:** `Kept N worktree(s) a session may be working in` с `working directory of a live session` или `live sessions could not be read`.

**Причина:** `emet cleanup` никогда не удаляет worktree, в котором работает активная сессия, а в Claude Code — ни один worktree, если не может прочитать список сессий.

**Исправление:**

1. Завершите сессию или выведите её из worktree.
2. Если список не читается, проверьте, что `claude agents --json` работает.
3. Снова выполните `emet cleanup`.

## Не удалось отправить ветку spec

**Симптом:** `pushing spec/<id> failed: …`, затем `the merge is local in spec/<id>`.

**Причина:** Merge в ветку spec прошёл, не удался только push.

**Исправление:**

1. Исправьте то, о чём сообщает push.
2. Выполните команду, названную в сообщении.

## Продвижение оставило pull request открытым

**Симптом:** `emet promote` завершается с 1, или `emet insights --audit` показывает неслитое продвижение.

**Причина:** Проверка упала или истекло время, либо вызов `gh` выбросил ошибку.

**Исправление:**

1. Прочитайте `failedChecks` и `error` в выводе `emet promote`.
2. Устраните причину и снова выполните `emet promote --spec <id>`; открытый pull request будет использован повторно.

## Doctor предупреждает о хосте

**Симптом:** Блок `Host (warning only)` в `emet doctor`: `no swap`, `tmpfs <mount> can grow to …` или `the kernel OOM killer has killed …`.

**Причина:** Каждое из этих условий приводит к тому, что воркеров убивают из-за нехватки памяти.

**Исправление:**

1. Добавьте swap или уменьшите названный tmpfs; для обоих действий нужен root.
2. После убийств по OOM уменьшите [`concurrency.maxLiveWorkers`](reference/configuration.md#concurrency).

## Хост Codex

Это относится к случаю, когда `agentHost` равен `"codex"`. См. [Запуск emet в Codex](how-to/use-codex.md).

**`codex` старее, чем `codex.minVersion`.** `emet doctor` не сравнивает версии. Выполните `codex --version` и, если версия старее `codex.minVersion` (по умолчанию `0.167.0`), установите более новый CLI `codex`.

**Отсутствует флаг `--json` или `--output-schema`.** `emet doctor .` сообщает о `codex exec`, который не документирует один из этих флагов; emet полагается на оба при запуске воркеров и ревьюеров. Установите версию `codex`, которая их по-прежнему документирует.

**Настроенной модели нет в списке.** emet выбирает модели по `models_cache.json` в домашнем каталоге прогона, а если его там нет, то в вашем настоящем домашнем каталоге Codex (только чтение). Настроенный слаг, которого нет в списке, заменяется, и замена записывается в журнал. Если ничего выбрать не удалось, `emet review-run` выводит предупреждение с ролью и перечисленными слагами и позволяет Codex выбрать модель по умолчанию. Задайте в `codex.models` слаг из списка; см. [справочник по конфигурации](reference/configuration.md#codex).

## Проверка

1. Выполните `emet doctor .` и убедитесь, что он не сообщает о сбое для исправленной проблемы.
2. Выполните `emet preflight` и убедитесь, что он завершается с кодом 0.

## См. также

- [Указатель документации](README.md)
- [README](../README.md)
- [Начало работы](start/install.md)
- [Справочник по конфигурации](reference/configuration.md)
- [Справочник по зависимостям](reference/dependencies.md)
