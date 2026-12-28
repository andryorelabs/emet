---
title: 설정 레퍼런스
description: emet.config.json의 모든 키를 기본값과 의미와 함께 설명합니다.
seoTitle: emet 설정 레퍼런스
sourceHash: 453798394cbe424c
---

`emet.config.json`의 모든 키를 기본값과 의미와 함께 정리했습니다. 기준이 되는 원본은 [`emet/schema/emet.config.schema.json`](../../emet/schema/emet.config.schema.json)입니다. 용어는 [GLOSSARY.md](../../GLOSSARY.md)를 따릅니다. [README](../../README.md)로 돌아가기.

`emet init`이 이 파일을 작성하며 `$schema`를 공개 URL `https://emet.andryore.dev/schema/emet.config.schema.json`로 설정합니다. 웹사이트는 이 파일을 원본과 바이트 단위로 동일하게 제공하므로 에디터는 어디서나 자동 완성을 제공합니다. `emet preflight`와 `emet doctor`가 검증합니다. prose-only로 표시된 키는 CLI가 아니라 `/emet` 프롬프트(Codex에서는 `$emet:*` 스킬)가 읽습니다. deprecated로 표시된 키도 계속 허용됩니다. 스키마는 메모용 자유 형식 `"//"` 키(어떤 도구도 읽지 않음)와 항상 `1`인 `"version"`도 허용합니다.

## language

- `conversation` (기본값 `"en"`): 에이전트가 사용자에게 답하는 언어의 BCP 47 태그.
- `artifacts` (기본값 `"en"`): 코드, 주석, 커밋 메시지, PR 본문, 티켓, 문서의 언어의 BCP 47 태그.

둘 다 비어 있지 않은 문자열이어야 합니다. `language` 섹션이 없는 설정은 둘 다 `"en"`으로 로드되며, `emet init`은 둘 다 기록합니다. 설치된 프롬프트가 이를 읽습니다.

## pr

웨이브의 PR을 어떻게 병합할지 정합니다.

```json
{ "pr": { "autoMerge": true, "mergeMethod": "squash", "maxCiFixAttempts": 2 } }
```

- `autoMerge`(기본값 `true`): PR의 체크를 기다렸다가 병합합니다. 체크가 없으면 즉시 병합합니다. 실패한 체크는 수정해 푸시하며 최대 `maxCiFixAttempts`번 반복하고, 그래도 안 되면 사람이 처리하도록 PR을 열어 둡니다. 플래그가 지정된 항목이 있는 웨이브는 자동 병합되지 않습니다.
- `mergeMethod`(기본값 `squash`): `squash`, `merge`, `rebase` 중 하나이며 `gh pr merge`에 전달됩니다.
- `maxCiFixAttempts`(기본값 `2`, 최솟값 `0`): PR을 사람이 처리하도록 열어 두기 전에 코디네이터가 실패한 체크를 고치려고 시도할 수 있는 횟수입니다.

## handoff

웨이브가 끝난 뒤에 일어나는 일과 워커의 핸드오프 노트 크기 제한을 정합니다. `emet preflight`가 검증합니다.

```json
{
  "handoff": {
    "autoChain": true,
    "launcher": "auto",
    "permissionMode": "bypassPermissions"
  }
}
```

- `maxLines`(기본값 `60`): `.emet/handoff-<ticket>.md` 노트가 `emet handoff --check`에서 실패하기 전까지 가질 수 있는 최대 줄 수입니다.
- `maxChars`(기본값 `8000`, 약 2k 토큰): 핸드오프 노트가 가질 수 있는 최대 문자 수입니다.
- `autoChain`(기본값 `true`): 깔끔하게 병합된 웨이브 뒤에 남은 웨이브가 있으면 `/emet:run --dispatch <spec-id>`(Codex에서는 `$emet:run --dispatch <spec-id>`)를 출력하는 대신 다음 웨이브를 시작합니다. Claude Code에서는 `claude --bg`로 시작하고, Codex 호스트에서는 분리된 `codex exec`로 시작하며 이때는 `codex.minVersion` 이상의 `codex`가 필요합니다. 아래 요구 사항은 Claude Code의 것입니다. `claude agents` 또는 `claude attach emet-<spec-id>-w<n>`으로 확인할 수 있습니다. 요구 사항:
  1. `claude`가 PATH에 있고 `--bg`를 지원할 것.
  2. 신뢰할 수 있는 작업 공간일 것. `--bg`는 비대화형으로 실행되므로 신뢰 대화상자가 나타나지 않습니다. 리포지토리에서 `claude`를 대화형으로 한 번 열어 수락하세요.
  3. 대화형 세션에서 우회 경고를 한 번 수락했을 것(`skipDangerousModePermissionPrompt`). 다음 웨이브는 시작한 세션의 모드가 아니라 `handoff.permissionMode`로 실행되기 때문입니다.

  PR이 병합되었고 플래그가 지정된 항목이 없을 때만 시작하며, `emet-<spec-id>-*` 세션이 이미 실행 중이면(`claude agents --json`) 건너뜁니다. 시작에 실패하면 `/emet:run --dispatch <spec-id>`를 출력하는 방식으로 되돌아갑니다.

- `afterSpec`(기본값 `"none"`, `release`, `promote`, `none` 중 하나): 스펙의 마지막 웨이브가 문제없이 머지된 뒤 `/emet:run`이 하는 일입니다. `promote`는 `emet promote`를 실행합니다. CI가 `pass`가 되면 `develop`에서 `main`으로 가는 풀 리퀘스트를 머지 커밋으로 머지하고, `main`에 `develop`에 없는 내용이 있을 때만 되돌려 동기화하는 풀 리퀘스트를 만들고 [`pr.mergeMethod`](#pr)로 병합합니다. `release`는 `cut-release` 스킬의 단계에 따라 릴리스 풀 리퀘스트를 열고 사람이 처리하도록 멈춥니다. `none`은 아무것도 하지 않습니다. `emet init`이 값을 감지하며(`v*` 태그가 있고 이름에 `release`가 들어간 워크플로 파일이 있으면 `release`, `develop` 브랜치가 있고 그런 태그가 없으면 `promote`, 그 외에는 `none`), `emet init --after-spec <mode>`로 강제할 수 있습니다. 이 키가 없는 설정은 `none`으로 로드됩니다. `/emet:run` 또는 `emet promote`에 `--no-promote`를 주면 그 실행에서는 이 단계가 `none`이 됩니다.

  `afterSpec`은 비어 있지 않은 순서 있는 규칙 목록 `{ "paths"?: string[], "mode": "release|promote|none" }`도 받습니다. 그래서 하나의 저장소에서 CLI는 릴리스하고 웹사이트는 프로모트할 수 있습니다. 모드는 `develop`을 프로모트할 때 `main`으로 들어올 경로로 선택됩니다. 변경된 모든 경로에 `paths`가 일치하는 첫 번째 규칙이 적용되고, 없으면 `paths`가 없는 규칙(마지막 규칙만 생략할 수 있음)이 적용되며, 그것도 없으면 `none`입니다. 변경된 경로가 없을 때도 그 대체 규칙이 적용됩니다. glob은 편집 가드의 매처를 사용하므로 `[locale]`과 `(group)` 세그먼트는 문자 그대로 취급됩니다. 변경된 경로는 `git fetch origin main develop`과 `git diff --name-only --no-renames -z origin/main...origin/develop`에서 얻으므로, 이름 변경은 이전 경로와 새 경로를 모두 셉니다. 이 경로는 `afterSpec`이 규칙 목록이거나 `deploy.check.paths`가 설정된 경우에만, 그리고 `repo.trunk`가 `develop`일 때만 읽으며, 그 외에는 목록이 비어 있습니다. git이 실패하면 `emet promote`는 아무것도 열지 않고 종료 코드 1로 끝납니다. 문자열 형식은 경로를 전혀 보지 않습니다.

  ```json
  {
    "handoff": {
      "afterSpec": [
        { "paths": ["apps/site/**", "docs/**"], "mode": "promote" },
        { "mode": "release" }
      ]
    }
  }
  ```

  여기서는 웹사이트나 문서만 건드리는 스펙은 프로모트되고, CLI를 건드리는 스펙은 릴리스 풀 리퀘스트에서 멈춥니다.

- `launcher`(기본값 `auto`, `auto`, `orca`, `bg` 중 하나): Claude Code 전용이며, Codex 호스트에서는 무시되고 `emet launch`는 Orca 탭을 열지 않습니다. `claude attach`를 실행하는 Orca 탭에서도 웨이브를 엽니다. `auto`는 Orca 런타임(`orca status`)에 물어보므로 `TERM_PROGRAM`이 없는 `claude --bg` 세션에서도 동작합니다. `orca`는 항상 시도하고 `bg`는 시도하지 않습니다. 어느 쪽이든 웨이브는 백그라운드에서 실행되며, 탭을 열지 못해도 체인이 멈추지 않습니다. `emet launch <spec-id> --wave <n>`이 시작 전체를 수행합니다. [`emet launch`](cli.md#실행-워커-슬롯)를 참고하세요.
- `permissionMode`(기본값 `bypassPermissions`, `bypassPermissions`, `auto`, `acceptEdits` 중 하나): Claude Code 전용이며, Codex 호스트에서는 무시되고 이어 붙인 세션은 [`codex.sandbox`](#codex)를 사용합니다. 이어 붙인 세션의 권한 모드입니다. 시작한 세션에서 상속되지 않습니다. `auto` 모드의 분류기가 `gh pr merge` 같은 단계를 거부해 웨이브가 반쯤 끝난 상태로 남을 수 있기 때문입니다. `permissions.deny` 규칙은 계속 적용되지만, 우회 경고를 대화형으로 한 번 수락해 두어야 합니다(`skipDangerousModePermissionPrompt`).

## deploy

선택 사항입니다. 없으면 배포 확인을 하지 않습니다.

```json
{
  "deploy": {
    "check": {
      "command": "curl -fsS https://example.com/health",
      "retries": 10,
      "intervalSeconds": 15,
      "timeoutSeconds": 300,
      "paths": ["apps/site/**"]
    }
  }
}
```

- `check.command`: 배포가 정상일 때 종료 코드 0으로 끝나는 셸 명령입니다.
- `check.retries`, `check.intervalSeconds`, `check.timeoutSeconds`: 양의 정수이며, 각각 최대 시도 횟수, 시도 사이의 대기 시간, 전체 제한 시간입니다. `emet deploy-check`는 `ok`, `failed`, `timeout` 중 하나를 출력하고 종료 코드 0, 1, 3으로 끝납니다.
- `check.paths`(선택): 비어 있지 않은 glob의 비어 있지 않은 목록입니다. 지정하면 머지된 프로모트는 변경된 경로가 일치할 때만 검사를 실행하고, 지정하지 않으면 머지된 모든 프로모트가 실행합니다.

검사는 더 이상 `afterSpec`에 의존하지 않습니다. `emet promote`는 `deployCheck: { run, reason }`을 출력하고, 코디네이터는 `run`이 true일 때만 `emet deploy-check`를 실행합니다. `deploy.check`가 없거나 마지막 웨이브가 깨끗하지 않으면 실행하지 않습니다. 모든 머지가 배포되는 `repo.trunk`가 `main`이면 깨끗한 마지막 웨이브 뒤에 모드와 상관없이 실행합니다(`--no-promote`나 보류된 스펙에서도, `paths`를 무시하고 실행). `develop`이면 `promote` 모드에서 `paths`와 일치하는 머지된 프로모트 뒤에만 실행합니다. `release` 모드에서는 배포가 사람을 기다립니다.

## verify

선택 사항입니다. 없으면 브라우저 검증을 하지 않으며 모든 명령은 이전처럼 동작합니다.

```json
{
  "verify": {
    "browser": {
      "startCommand": "bun run dev",
      "url": "http://localhost:4321",
      "paths": ["apps/site/**"]
    }
  }
}
```

- `browser.startCommand`: 앱의 개발 서버를 시작하는, 비어 있지 않은 셸 명령입니다. 리뷰어가 이를 실행하고 끝나면 중지합니다.
- `browser.url`: 실행 중인 앱이 응답하는, 비어 있지 않은 URL입니다.
- `browser.paths`(선택): 비어 있지 않은 glob의 비어 있지 않은 목록입니다. 지정하면 변경된 경로가 일치할 때만 브라우저 검사를 실행하고, 지정하지 않으면 리뷰하는 모든 diff가 대상입니다. glob은 `deploy.check.paths`와 같은 매처를 씁니다.
- `verify` 또는 `verify.browser` 아래의 알 수 없는 키는 거부됩니다.

`emet assess`는 `browserVerify: { run, reason }`를 출력하며, 코디네이터는 `run`이 true일 때만 리뷰어의 Browser 축을 채웁니다. 조건은 티어에 리뷰어가 있고(`passive`가 아님), `verify.browser`가 설정되어 있고, 선택 사항인 [`agent-browser`](cli.md#setup-and-audit) 바이너리가 PATH에 있고, `paths`가 설정된 경우 변경된 경로가 일치하는 것입니다. 그렇지 않으면 `reason`이 처음으로 충족되지 않은 조건을 알려 주고 리뷰는 이전처럼 진행됩니다. 문서만 바뀐 diff는 `passive`이므로 콘텐츠만 바뀐 변경은 브라우저 검증을 하지 않습니다. 브라우저 명령이 두 번 실패한 리뷰어는 Chrome DevTools MCP로 대체하거나 `verification-gap` 항목을 보고하며, 웨이브를 막지 않습니다.

## validate

선택 사항입니다. 없으면 결합 서피스 검사를 하지 않으며 모든 명령은 이전처럼 동작합니다.

```json
{
  "validate": {
    "coupledSurfaces": [
      {
        "source": "docs/{guide,reference,how-to}/**/*.md",
        "dependents": "apps/site/src/content/translations/**"
      }
    ]
  }
}
```

- `coupledSurfaces`: 비어 있지 않은 쌍의 목록입니다. 각 쌍은 `source` glob과 `dependents` glob을 가지며, 둘 다 비어 있지 않은 문자열입니다. `source`는 `docs/{guide,reference}/**/*.md` 같은 중괄호 glob을 받습니다.
- `validate` 아래나 쌍 안의 알 수 없는 키는 거부되며, 형식이 잘못된 항목은 `validate.coupledSurfaces[<n>]`을 가리키는 메시지와 함께 로딩에 실패합니다.

`emet validate`(`--file`과 `--spec`)와 `emet preflight`의 실행 게이트는, 어떤 쌍의 `source`와 서피스가 겹치는 티켓이 그 쌍의 `dependents`와 서피스가 겹치는 티켓보다 앞선 웨이브에 있으면 `coupled-surface-split` 오류를 보고합니다. 원본 페이지 수정과, 그에 의존하는 것(예: 번역)을 갱신하는 티켓은 같은 웨이브에 출하되어야 합니다. 같은 웨이브이거나 dependents 티켓이 없으면 통과합니다. [ADR-0033](../adr/0033-coupled-surfaces-ship-in-one-wave.md)을 참고하세요.

## interview

- `research`(기본값 `true`): `true`이면 `/emet:run`의 1단계에서 에이전트가 선택지가 있는 기술 질문을 하기 전에 저장소, 문서, 1차 자료에서 답을 찾아보고 그 선택지를 권하는 이유를 설명합니다. 답하는 사람은 여전히 사용자입니다. `false`이면 끕니다.

## gate

`emet gate`가 열린 차단 지적을 어떻게 처리하는지 정합니다.

```json
{ "gate": { "onHold": "fix-and-continue" } }
```

- `onHold`(기본값 `fix-and-continue`): `fix-and-continue`에서는 [`budgets.fixRounds`](#budgets)에 라운드가 남아 있는 동안 열린 차단 지적에 `hold`와 `next: "fix-findings"`로 응답합니다. 게이트가 `stop`으로 응답하는 경우는 열린 지적의 종류가 `intent_gap`일 때, 지적이 열린 채로 수정 라운드가 소진되었을 때, 또는 실패한 스펙을 다시 실행한 뒤 통합 스위트가 두 번째로 실패할 때뿐입니다(첫 실패는 `hold`와 `next: "rerun-failed-specs"`로 응답). `stop`은 이전 동작을 유지합니다. CI가 한 번도 실행되지 않은 경우(`--ci env-fault`)에는 `pr.maxCiFixAttempts`를 차감하지 않고 `hold`와 `next: "rerun-ci"`로 응답하고, 연속 두 번째에는 `next: "report-infrastructure"`로 응답합니다.

## budgets

모두 선택 사항입니다.

```json
{ "budgets": { "workerAttempts": 2, "reviewRounds": 2, "fixRounds": 2, "stallNudgeCap": 6 } }
```

- `workerAttempts`(기본값 `2`, 최솟값 `1`): 티켓이 `verify`에 실패할 수 있는 횟수이며, 이를 넘으면 게이트가 `defer`로 답합니다. 티켓에는 보류 라벨이 붙고 웨이브의 나머지는 계속됩니다. 테스트 명령이 126/127로 종료되거나 제공자 장애가 발생하는 등의 환경 문제는 시도 횟수를 소모하지 않고 실행을 일시 중지합니다.
- `reviewRounds`(기본값 `2`, 최솟값 `1`): 티켓이 다음 모델 티어로 한 번 에스컬레이션되기 전에 받을 수 있는 리뷰/수정 라운드 수입니다. 그 뒤에도 남아 있는 항목에는 판정이 내려집니다.
- `fixRounds`(기본값 `2`): [`gate.onHold`](#gate)가 `fix-and-continue`일 때 웨이브가 받는 수정 라운드 수. 각 라운드는 `emet review --recheck`로 끝나며 여기에 포함되고 `reviewRounds`에는 포함되지 않습니다. 남은 라운드가 없고 차단 지적이 열려 있으면 게이트는 `stop`으로 응답합니다. 이 필드 없이 작성된 원장은 사용 `0`으로 읽습니다.
- `stallNudgeCap`(기본값 `6`, 최솟값 `1`): 멈춘 워커를 재촉하는 횟수입니다. 이 횟수는 초기화되지 않습니다.

## models

Claude Code 호스트의 역할별 모델과 추론 강도이며, Codex 호스트는 대신 [`codex.models`](#codex)를 읽습니다. 모든 키는 선택 사항이며, 이 섹션을 생략하면 워커는 `sonnet`/`medium`, 리뷰어는 `opus`/`medium`이 유지됩니다. 추론 강도(effort)는 `low`, `medium`, `high`, `xhigh`, `max` 중 하나입니다.

```json
{
  "models": {
    "worker": { "model": "sonnet", "effort": "medium" },
    "reviewer": {
      "medium": { "model": "opus", "effort": "medium" },
      "high": { "model": "opus", "effort": "medium" }
    },
    "triage": "haiku"
  }
}
```

- `worker.model`(기본값 `sonnet`), `worker.effort`(기본값 `medium`): 워커입니다. 티켓의 `Model:` 줄은 해당 워커에 한해 `worker`를 덮어씁니다.
- `reviewer.medium`과 `reviewer.high`(기본값은 각각 `opus`, `medium`): `emet assess`가 반환하는 위험 티어별 리뷰어입니다. 위험한 웨이브를 더 엄격하게 검토하려면 `reviewer.high.effort`를 (예를 들어 `high`로) 높이세요.
- `reviewer.recheck`(기본값 `sonnet`, `medium`): 수정 라운드 뒤에 지적 사항을 다시 확인하는 모델입니다.
- `triage`(기본값 `haiku`): CI 로그 분류와 passive 티어 리뷰에 쓰는 저렴한 모델입니다. 실패한 체크는 이 모델의 에이전트에 넘겨지며, 이 에이전트는 `file:line` 포인터와 함께 최대 약 2k 토큰을 반환합니다.
- `escalation`(기본값 `{ "sonnet": "opus" }`): 티켓이 수정 횟수 상한에 도달했을 때 쓰는, 모델 이름별 다음 모델 티어입니다.

## agentHost

`agentHost` (기본값 `"claude"`): 실행이 동작하는 에이전트 호스트입니다. `"claude"` 또는 `"codex"`. [Codex 가이드](../how-to/use-codex.md)를 참고하세요.

## codex

`agentHost`가 `"codex"`일 때만 읽습니다. 모든 키는 선택 사항입니다. 노력 수준은 `low`, `medium`, `high`, `xhigh`, `max` 중 하나이며 `ultra`는 허용되지 않습니다.

- `models.worker`, `models.workerOverride`, `models.reviewer.medium`, `models.reviewer.high`, `models.triage`: 각각 `{ "model", "effort", "fallback" }` 형태입니다. `fallback`은 `model`이 Codex 모델 캐시에 없을 때 순서대로 시도할 슬러그 목록입니다. 기본값은 [모델과 노력 수준](../how-to/choose-models.md)에 있습니다.
- `models.session`: `$emet:run`을 실행하는 세션용 `{ "model", "effort", "planEffort", "fallback" }`. `planEffort`는 첫 승인 전까지 적용됩니다.
- `effort`: 설정하면 모든 역할의 노력 수준을 대체합니다.
- `minVersion` (기본값 `0.167.0`): emet이 지원하는 가장 오래된 `codex` CLI 버전입니다. `emet doctor`는 설치된 버전을 이 값과 비교하지 않습니다.
- `sandbox` (기본값 `danger-full-access`): `emet dispatch`, `emet review-run`, Codex의 `emet launch`가 `-s`로 전달하는 샌드박스 모드입니다. `workspace-write`도 허용되지만 `.git`이 읽기 전용이 되어 워커가 커밋할 수 없습니다. 값과 상관없이 `emet guard`는 Codex에서 `git push`를 거부하며, 생성되는 오버레이 `config.toml`에는 emet 마켓플레이스와 플러그인, 그 실행 자체의 디렉터리에 대한 trusted 테이블, 확정된 모델과 추론 강도만 들어갑니다(사용자 자신의 테이블은 들어가지 않습니다). [Codex 가이드](../how-to/use-codex.md)와 [ADR-0022](../adr/0022-codex-workers-run-unsandboxed-by-default.md)를 참고하세요.

## review

```json
{ "review": { "highRiskPaths": [], "dual": "off", "contextLines": 3, "maxPackageBytes": 204800 } }
```

- `highRiskPaths`(기본값 `[]`): 내장된 집합(인증, 보안, 결제, 웹훅, CI, 설치 프로그램, 락파일, 마이그레이션, 원시 SQL이나 파이프로 셸에 전달하는 코드 같은 위험한 싱크)에 더해, `emet assess`에서 `high` 리뷰 티어를 강제하는 대소문자 구분 없는 추가 경로 부분 문자열입니다.
- `contextLines`(기본값 `3`): 리뷰 패키지의 diff 컨텍스트 줄 수(`-U<n>`)입니다.
- `maxPackageBytes`(기본값 `204800`): 리뷰 패키지의 최대 바이트 수입니다. 이를 넘으면 `emet review-package`가 `oversized`로 실패합니다.
- `dual`(`"auto"` 또는 `"off"`, 기본값 `"off"`. `emet init`은 이 값을 쓰지 않습니다): Dual review를 제어합니다. `auto`에서는 Claude Code 호스트에서 PATH에 `codex` 바이너리가 있는 `high` 웨이브가 같은 패키지에 대해 Claude 리뷰어와 `emet review-run`, 두 리뷰어를 병렬로 실행합니다. 코디네이터는 `emet review --merge`로 두 지적 사항을 병합하고, 리뷰어 한 쪽만 낸 지적 사항을 각각 분류해(유지하거나 `emet review --rule`로 버림) Claude 리뷰어의 Coverage 판정만 기록합니다. `off`는 항상 리뷰어 하나만 실행합니다. `emet assess`는 이 결정을 `dualReview: { run, reason }`으로 출력합니다. `review.dual` 설정이 없으면 리뷰어 하나만 실행하고 `emet assess`는 이유 "review.dual is off"와 함께 `dualReview.run: false`를 출력합니다. `auto`는 추가로 `~/.codex/auth.json`과 해석 가능한 `high` 리뷰어 모델이 필요하며, `auto`를 설정하지 않으면 호스트를 섞지 않습니다.

## memory

```json
{ "memory": { "enabled": "auto" } }
```

- `enabled`(`"auto"` 또는 `"off"`, 기본값 `"auto"`): [`emet memory`](cli.md#실행-워커-슬롯)를 제어합니다. `auto`에서는 `engram` 바이너리가 PATH에 있고 핸드셰이크가 성공하면 이 명령이 Engram을 사용합니다. `off`이면 `emet memory search`와 `emet memory save`는 `engram`을 실행하지 않고 `{available: false, reason: "memory.enabled is off"}`를 출력한 뒤 0으로 종료합니다. 그 외의 값은 로드 시 `"memory.enabled" must be one of auto|off`로 실패합니다.

## landing

- `mode`(기본값 `pr`): `pr`은 풀 리퀘스트를 엽니다(`gh` 필요). `merge`는 `emet land`로 통합 브랜치를 로컬 트렁크에 병합하며 푸시하지 않고, CI 대신 `commands.selfCheck`를 사용합니다. 트래커와는 독립적입니다. [ADR-0010](../adr/0010-local-merge-landing.md)을 참고하세요.
- `unit`(기본값 `spec`): `spec`은 각 웨이브를 `emet spec-branch integrate`로 브랜치 `spec/<id>`에 통합하고 `emet spec-branch land`로 스펙을 한 번만 랜딩합니다. `wave`는 기존처럼 웨이브를 하나씩 따로 랜딩합니다. 그 밖의 값은 `"landing.unit" must be one of spec|wave` 오류와 함께 로드에 실패합니다. `spec`에는 Claude Code 설정(emet 키가 아니라 하네스 설정)의 `worktree.baseRef: "head"`가 필요하며, `emet preflight`와 `emet doctor`가 이를 확인합니다. [ADR-0037](../adr/0037-landing-per-spec.md)을 참고하세요.
- `specMergeMethod`(기본값 `merge`): 스펙 PR을 병합하는 방식으로, `merge`, `squash`, `rebase` 중 하나입니다. `merge`는 웨이브마다 병합 커밋을 하나씩 남기므로 웨이브를 되돌릴 수 있습니다. `squash`와 `rebase`는 병합 커밋을 허용하지 않는 트렁크에 적합하지만, 그 되돌리기를 포기해야 합니다. `pr.mergeMethod`는 무시됩니다. 저장소 설정이나 트렁크 룰셋이 선택한 방식을 허용하지 않으면 `emet doctor`가 경고합니다.
- `pushSpecBranch`(기본값 `true`): `emet spec-branch integrate`마다 PR을 열지 않고 `spec/<id>`를 푸시합니다. 최종 랜딩까지 브랜치를 로컬에 두려면 `false`로 설정합니다.
- `holdIrreversible`(기본값 `true`): 마이그레이션 경로나 데이터를 파괴하는 SQL이 포함된 변경은 CI가 통과해도 랜딩을 사람에게 맡깁니다. PR은 열린 상태로 남고, 해당 파일이 표시되며, promote는 건너뜁니다. 사람이 PR을 병합하여 승인합니다. `unit`이 `spec`이면 웨이브는 계속 통합되고 마지막 랜딩만 대기합니다. `unit`이 `wave`이면 게이트가 멈춥니다. `mode`가 `merge`이면 `emet land`는 `--allow-irreversible` 없이는 거부합니다. `false`로 설정하면 이런 변경도 다른 변경처럼 랜딩합니다.

## tracker

`/emet`(Codex에서는 `$emet`)이 어떤 이슈 트래커와 연동할지 정합니다. CLI는 `kind`를 읽어 어떤 의존성 점검을 적용할지 결정하며, 나머지는 `/emet` 명령이 따르는 어댑터를 설명합니다([`docs/agents/issue-tracker.md`](../agents/issue-tracker.md) 참고).

- `kind`(필수): `linear`, `github`, `local` 중 하나입니다. `local`은 [로컬 트래커](cli.md#로컬-트래커)와 [ADR-0011](../adr/0011-local-tracker-scratch-convention.md)을 참고하세요.
- `transitions.onStart`, `transitions.onPrOpen`, `transitions.onPrMerge`: 각 티켓 상태 전환을 누가 기록하는지를 `worker`, `coordinator`, `automatic` 중 하나로 지정합니다. `automatic`은 트래커 연동이 처리한다는 뜻입니다(예: PR을 열거나 병합할 때의 Linear GitHub 연동). 코디네이터는 `automatic`으로 지정된 전환을 기록하지 않습니다.
- `github.priorityLabels`: 우선순위 수준(`"1"` = P0 최고에서 `"4"` = P3까지)을 GitHub 라벨 이름에 대응시킵니다. 예: `{"1":"P0","2":"P1"}`. 선언하지 않으면 티켓은 `createdAt` 오름차순으로 정렬되며 `emet doctor`가 이를 알려 줍니다.
- `github.stateLabels`: 워크플로 상태(`todo`, `in-progress`, `in-review`)를 GitHub 라벨 이름에 대응시킵니다. 예: `{"todo":"status:todo"}`. `done`과 `canceled`는 이슈의 닫힘 상태와 `state_reason`에서 추론합니다.
- `linear`: Linear 전용 설정(팀 키, 워크플로 상태 이름)입니다. `docs/agents/issue-tracker.md`를 따르는 모델만 읽으며 CLI는 읽지 않습니다.
- `local.idPrefix`(deprecated): 로컬 티켓 ID는 이제 `<feature-slug>-<NN>` 형식입니다.
- `readyLabel`, `triageLabels`, `prReference`(deprecated): 라벨과 PR 참조 템플릿입니다. 예: `Closes #{number}`(github) 또는 `Refs: {id}`(linear).

## preflight

- `requiredFiles`(기본값 없음): 웨이브를 디스패치하기 전에 `emet preflight`가 리포지토리 루트에 있어야 한다고 요구하는 파일이며, 각각 `{ "path", "why" }` 형식입니다. `why`는 실패 메시지에 표시됩니다. 비어 있으면 이 점검은 실행되지 않습니다.
- `requiredCommands`(기본값 없음): 디스패치 전에 PATH에서 해석되어야 하는 바이너리입니다. 그렇지 않은 것이 있으면 `emet preflight`는 그 이름을 밝히며 종료 코드 1로 실패하고, `emet doctor`도 이를 보고합니다. 이것은 리포지토리 자체의 목록이며 트래커에 따른 [의존성 점검](dependencies.md#무엇이-무엇을-확인하는가)과는 별개입니다. `gh`에는 이미 전용 점검이 있으므로 나열은 선택 사항입니다. 흔히 추가하는 것은 `rg`와 `sg`입니다.

## specs

- `dir`(기본값 `docs/specs`): `enabled`가 true일 때 `emet spec-merge`가 작성하는 살아 있는 스펙의, 리포지토리 기준 상대 디렉터리입니다.
- `enabled`(기본값 `false`): 살아 있는 스펙을 켭니다. 스펙의 마지막 웨이브에서 코디네이터가 스펙의 S# 항목으로 요구 사항 델타를 작성하고, `emet spec-merge`를 실행한 뒤 `specs.dir`를 그 웨이브와 함께 커밋하므로, 업데이트가 리뷰를 거쳐 웨이브와 함께 랜딩됩니다.

## map

- `path`(기본값 `docs/agents/codebase.md`): `emet map`이 생성하는 맵의 리포지토리 기준 상대 경로입니다.

## concurrency

- `waveSize`(기본값 `4`, 최솟값 `1`): 한 웨이브에서 함께 디스패치하는 Agent 호출의 최대 수입니다.
- `maxLiveWorkers`(기본값 `auto`): 이 호스트에서 실행 중인 모든 `/emet` 코디네이터가 모든 리포지토리에 걸쳐 공유하는 전역 상한입니다. 슬롯 풀은 `~/.local/state/emet/slots` 아래에 있으며 특정 리포지토리 안에 있지 않습니다. `auto`는 호스트의 CPU 수와 RAM으로 상한을 계산하고, 양의 정수는 값을 고정합니다. 이와 별개로 메모리 여유 점검(`EMET_MEM_RESERVE_GIB`, 기본값 8 GiB)이 있어, 이 상한과 관계없이 사용 가능한 메모리가 너무 적으면 슬롯 획득을 거부합니다. 환경 변수 `EMET_MAX_LIVE_WORKERS`는 이 필드를 덮어쓰며 `auto`도 받습니다.
- `runIdleThresholdMs`(기본값 `5400000`, 90분): 살아 있는 앵커가 없는 실행을 종료가 아니라 유휴로 분류하는 기간이며, 트랜스크립트의 최신성만을 기준으로 합니다. 환경 변수 `EMET_RUN_IDLE_THRESHOLD_MS`가 이를 덮어씁니다.

[환경 변수](cli.md#환경-변수)를 참고하세요.

## ticket

- `idPattern`: 티켓 ID가 일치해야 하는 앵커 정규식 소스입니다. 예: `^PROJ-\d+$`. 잘못된 패턴은 치명적인 설정 오류입니다.
- `branchPrefix`: 워커의 로컬 브랜치에 붙는 소문자 접두사(`^[a-z0-9-]+$`)입니다. 브랜치는 `<branchPrefix>-<number>-<slug>` 형식이며 `cleanup`은 글롭 `<branchPrefix>-*`를 정리합니다.
- `idExample`(deprecated, prose-only): `idPattern`에 맞는 예시 ID 하나입니다.
- `branchPattern`(deprecated, prose-only): 전체 브랜치 이름 템플릿입니다.

## commands

모두 prose-only입니다.

- `selfCheck`: 워커가 변경을 끝났다고 판단하기 전에 실행하는 명령입니다. 예: `["npm run check"]`. `landing.mode`가 `merge`이면 CI를 대신합니다.
- `workerScopedSuite`: 워커가 자신이 건드린 영역만 테스트하려고 실행하는 명령입니다. `emet verify`는 이것이 통과하기를 요구합니다.
- `fullSuite.run`: 리포지토리 전체 스위트를 실행하는 명령으로, 웨이브의 브랜치가 병합된 뒤 통합 브랜치에서 한 번 실행됩니다. 실패하면 PR과 `autoChain`이 차단됩니다.
- `fullSuite.singleton`: 한 번에 하나의 워크트리만 스위트를 실행할 수 있으면 `true`입니다.
- `fullSuite.runInBackground`, `fullSuite.reset`(deprecated): 백그라운드 실행 플래그와 상태 초기화 명령입니다.

## worktree

- `lockReason`: 워커가 부트스트랩 때 기록하는 `git worktree lock` 사유의 템플릿으로, `emet lock-reason`이 채웁니다. 기본값은 `emet run={runId} ticket={ticket} anchor={anchorPid} slug={coordinatorSlug} at={iso}`입니다. 필드를 추가할 때만 덮어쓰세요. `emet lock-reason`은 리터럴 `emet` 토큰이나 `run=`, `ticket=`, `anchor=`, `at=`, `slug=` 중 하나라도 빠진 템플릿을 거부합니다.
- `copyFromMain`(prose-only): 부트스트랩 전에 트렁크 체크아웃에서 새 워크트리로 복사하는 경로입니다. 예: 추적되지 않는 env 파일.
- `bootstrap`(prose-only): 워커가 시작하기 전에 새 워크트리에서 한 번 실행하는 셸 명령입니다. 예: `["npm ci"]`. `/emet` 6단계가 실행하며 CLI는 실행하지 않습니다.
- `stateDir`(deprecated, prose-only): 실행 로컬 로그용 디렉터리입니다. 예: `.emet`.

## usage

- `oversizedReadLines`(기본값 `400`, 최솟값 `1`): 오프셋이나 제한 없이 이 줄 수를 넘는 파일을 대상으로 한 Read는 `emet usage`에서 과대로 집계됩니다.
- `stalledMinutes`(기본값 `10`, 최솟값 `1`): `emet usage --stalled`의 기본 `--minutes` 임계값입니다.

## sizing

- `inlineMaxLines`(기본값 `100`, 최솟값 `1`): 워커 프롬프트에 인라인으로 포함하는 티켓 본문의 최대 줄 수입니다.

## attention

- `alert`(불리언, 기본값 `true`): 세션이 `needs-decision`으로 전환되면 emet이 알림을 한 번 보냅니다. `orca status --json`이 도달 가능한 런타임을 보고하면 worktree에 읽지 않음 표시를 하고, 그렇지 않으면 PATH에 있을 때 `notify-send`를 실행하며, 둘 다 아니면 아무것도 하지 않습니다. 각 호출에는 3초 타임아웃이 있고 실패해도 훅 결과는 바뀌지 않습니다. `needs-decision`에서 벗어나도 Orca의 읽지 않음 표시는 지워지지 않습니다. 알림을 끄려면 `false`로 설정합니다.

```json
{ "attention": { "alert": true } }
```

[`emet fleet status`](cli.md#setup-and-audit)를 참고하세요.

## schema

prose-only입니다. 이 리포지토리의 데이터 스키마 소유권을 나타내며, 3단계에서 티켓을 나눌 때 충돌 회피 규칙에 사용됩니다. 비어 있거나 생략하면 이 규칙을 건너뜁니다.

- `ownedPaths`: 공유 스키마를 정의하는 경로입니다. 예: `["prisma/schema.prisma"]`. 한 웨이브에서 이를 건드릴 수 있는 워커는 최대 하나입니다.
- `sharedDatabase`(deprecated): 워커들이 하나의 물리 데이터베이스를 공유하면 `true`입니다.

## commit

prose-only입니다.

- `trailer`: 티켓을 참조하는 커밋에 워커가 덧붙이는 git 트레일러 키입니다. 예: `Refs`.
- `trailerPosition`: `body` 또는 `footer`입니다.

## repo

- `trunk`: 모든 워커의 변경이 병합되는 대상 브랜치이며, 모든 정리와 preflight의 git 비교 기준이기도 합니다. 예: `main`.
- `remote`(기본값 `origin`): `trunk`가 있는 git 원격입니다.
- `integrationBranch`(deprecated, prose-only): 웨이브가 트렁크에 앞서 통합하는, 오래 유지되는 선택적 브랜치입니다.
- `commitTypes`(deprecated, prose-only): 워커 커밋에 허용되는 Conventional Commit 타입입니다.

## design

선택 사항이며 prose-only입니다. `null`이거나 생략하면 디자인/UI 리뷰 단계를 건너뜁니다.

- `canvasIndex`(deprecated): 워커가 UI 변경 전에 확인하는 디자인 캔버스 파일의 경로입니다.

## 편집기가 다루는 키

`emet config`(터미널에서는 섹션 메뉴), `emet config get`, `emet config set`, `emet config explain`은 `emet init`의 질문과 마찬가지로 이 키들을 편집합니다. 모두 하나의 **설정 카탈로그**를 읽으며, 카탈로그에 있는 키가 이 페이지에 없으면 테스트가 실패합니다. [`emet config`](cli.md#emet-config)와 [`emet init`](cli.md#emet-init)을 참고하세요.

```bash
emet config explain                      # every section with its keys
emet config explain landing.mode         # what it is, allowed values, default, example, what it changes
emet config set landing.mode=merge       # validated against the catalog and the loader
emet config set landing.mode=merge --dry-run
```

| 메뉴 섹션   | 키                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Tracker     | [`tracker.kind`](#tracker)                                                                                                                                                                                   |
| Branches    | [`repo.trunk`](#repo), [`repo.remote`](#repo), [`ticket.branchPrefix`](#ticket)                                                                                                                              |
| Landing     | [`landing.mode`](#landing), [`landing.unit`](#landing), [`landing.specMergeMethod`](#landing), [`landing.pushSpecBranch`](#landing), [`landing.holdIrreversible`](#landing), [`handoff.afterSpec`](#handoff) |
| Self-check  | [`commands.selfCheck`](#commands)                                                                                                                                                                            |
| Schema      | [`schema.ownedPaths`](#schema)                                                                                                                                                                               |
| Concurrency | [`concurrency.waveSize`](#concurrency), [`concurrency.maxLiveWorkers`](#concurrency), [`concurrency.runIdleThresholdMs`](#concurrency)                                                                       |

목록 값은 `config set`에 쉼표로 구분해 전달합니다. 예를 들어 `commands.selfCheck="bun run check,bun run test"`입니다. 카탈로그나 설정 로더가 거부한 값은 `2`로 종료하고, 허용되는 값을 나열하며, 아무것도 쓰지 않습니다.

## 환경 변수

CLI는 이 변수들을 모두 `emet/src/env.ts`를 통해 읽습니다. `FORGE_` 표기의 변수는 해당 `EMET_` 이름의 폴백으로 여전히 동작하며 경고를 한 번 출력합니다. 빈 값은 설정되지 않은 것으로 간주합니다. `tools/env-docs.test.ts`가 이 표와 코드를 일치시킵니다.

| 변수                          | 레거시 폴백                    | 의미                                                                                                                                             |
| ----------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `EMET_MAX_LIVE_WORKERS`       | `FORGE_MAX_LIVE_WORKERS`       | 동시에 살아 있는 워커 수의 상한: 양수 또는 `auto`. `concurrency.maxLiveWorkers`를 덮어씁니다.                                                    |
| `EMET_STATE_DIR`              | `FORGE_STATE_DIR`              | 호스트 전체 상태 디렉터리로, 워커 슬롯 풀을 보관합니다.                                                                                          |
| `EMET_SKIP_DEPENDENCY_CHECKS` | `FORGE_SKIP_DEPENDENCY_CHECKS` | `1`로 설정하면 `emet preflight`에서 실행을 막는 의존성 검사를 경고로 낮춥니다.                                                                   |
| `EMET_RUN_IDLE_THRESHOLD_MS`  | `FORGE_RUN_IDLE_THRESHOLD_MS`  | 실행의 트랜스크립트가 조용한 상태로 있을 수 있는 시간(밀리초)이며, 이를 넘으면 유휴로 간주합니다. `concurrency.runIdleThresholdMs`를 덮어씁니다. |
| `EMET_CPU_OVERSUBSCRIBE`      | `FORGE_CPU_OVERSUBSCRIBE`      | 자동 워커 상한에 쓰이는 CPU 오버서브스크립션 계수입니다.                                                                                         |
| `EMET_MEM_RESERVE_GIB`        | `FORGE_MEM_RESERVE_GIB`        | 워커 슬롯을 부여하기 전에 비워 두는 메모리의 GiB 수입니다.                                                                                       |
| `EMET_MEM_PER_WORKER_GIB`     | `FORGE_MEM_PER_WORKER_GIB`     | 자동 워커 상한이 워커 하나당 가정하는 메모리의 GiB 수입니다.                                                                                     |
| `EMET_AGENT_HOST`             |                                | Codex 에이전트 호스트에서 실행할 때 `codex`로 설정합니다. 그 외의 값은 Claude를 의미합니다.                                                      |
| `EMET_NO_UPDATE_NOTIFIER`     |                                | `1`로 설정하면 더 새로운 emet 릴리스가 있다는 하루 한 번의 알림을 끕니다.                                                                        |
| `EMET_AUTO_UPDATE`            |                                | 독립 실행형 설치에서 `emet self update --auto`를 끄려면 `0`으로 설정합니다.                                                                      |
| `EMET_RELEASE_BASE_URL`       |                                | `emet self update`의 다운로드 루트. 에셋은 `<root>/vX.Y.Z` 또는 `<root>/latest`에서 읽습니다.                                                    |
| `CODEX_HOME`                  |                                | Codex 홈 디렉터리이며 기본값은 `~/.codex`입니다. 읽기만 합니다.                                                                                  |
| `XDG_STATE_HOME`              |                                | `EMET_STATE_DIR`가 설정되지 않았을 때 상태 디렉터리의 기준입니다.                                                                                |
| `NO_COLOR`                    |                                | 설정하면 배너를 색 없이 출력합니다.                                                                                                              |
| `FORCE_COLOR`                 |                                | 비어 있거나 `0`이 아닌 값을 설정하면 TTY가 없어도 배너를 색상과 함께 출력합니다.                                                                 |
| `TERM`                        |                                | `dumb`이면 배너 색상이 꺼집니다.                                                                                                                 |
