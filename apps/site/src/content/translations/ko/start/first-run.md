---
title: 첫 실행
description: emet doctor로 설치를 확인하고 emet을 처음으로 실행합니다.
seoTitle: emet 첫 실행
sourceHash: 2869e111205d6af8
---

`emet doctor`로 설치를 확인하고 emet을 처음으로 실행합니다. 먼저 emet을 설치하세요. [설치](install.md)를 참고하세요.

## 사전 준비

- emet이 설치되어 있고 `emet`이 `PATH`에 있어야 합니다.
- `gh`가 인증된 git 리포지토리.
- Claude Code 또는 Codex에서는 `mattpocock-skills` 플러그인.

## 단계

각 리포지토리에서 먼저 `setup-matt-pocock-skills` 스킬을 실행하세요(Claude Code에서는 `/setup-matt-pocock-skills`, Codex에서는 `mattpocock-skills` 플러그인의 같은 스킬을 Codex의 `$` 스킬 구문으로 실행). 그런 다음 아무 git 리포지토리에서나:

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

터미널에서는 `emet init`이 몇 가지를 묻습니다. 트래커, Linear 팀과 프로젝트(Linear만), 트렁크 브랜치, 체크 명령, 스펙이 랜딩된 뒤의 동작, 그리고 리포지토리에 공유 스키마나 마이그레이션 파일이 있는지입니다. 각 질문은 그것이 무엇이고 무엇을 바꾸는지 설명하며, 기본값은 emet이 감지한 값이므로 Enter로 수락할 수 있습니다. 무엇이든 쓰기 전에 요약을 출력하고 확인을 요청한 다음, `Run this again without prompts:` 명령을 출력합니다. 모든 질문에는 플래그가 있습니다(`--tracker`, `--linear-team`, `--linear-project`, `--trunk`, `--check-cmd`, `--after-spec`, `--schema-paths`). `--yes`는 감지된 값을 수락하고, `--dry-run`은 파일과 diff를 보여 주되 아무것도 쓰지 않으며, `--no-input`은 묻는 대신 실패합니다. Ctrl+C로 취소하면 아무것도 쓰이지 않습니다.

터미널이 없거나 에이전트 아래 또는 CI에서는 emet이 절대 묻지 않습니다. 플래그와 감지된 값을 사용하며, `--tracker` 같은 필수 값이 빠져 있으면 플래그 이름을 밝히고 `2`로 종료합니다.

나중에 설정을 바꾸려면 `emet config`를 실행하세요. 섹션 메뉴가 열리고, 현재 값마다 한 줄 설명을 보여 주며, 쓰기 전에 `emet.config.json`의 diff를 출력합니다. `emet config explain`은 모든 키를 설명하고, `emet config set <key>=<value>`는 터미널 없이 하나를 변경합니다. [설정 레퍼런스](../reference/configuration.md#편집기가-다루는-키)를 참고하세요.

세션 안에서는 `/emet:init`이 `emet init`과 같은 일을 합니다(Codex에서는 `$emet:init`). `emet init`은 스스로 추론할 수 없는 항목(공유 테스트 데이터베이스 락, 스키마 소유권 등)에 대해 생성된 `docs/agents/*.md` 파일에 `TODO(emet):` 마커를 남깁니다. 이 부분을 채워 주세요. 마커가 하나라도 남아 있으면 `emet preflight`는 디스패치를 거부합니다.

그런 다음 Claude Code 안에서 emet을 실행합니다(Codex에서는 `/emet:run` 대신 `$emet:run`을 사용합니다).

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

경로 플래그를 주지 않으면 `/emet:run`이 경로(direct, quick, full)를 이유와 함께 제안하고, 사용자가 선택합니다. direct와 quick은 티켓 하나에 들어가는 변경을 위한 것입니다. 참고: [경로](../concepts/runs-waves-specs.md#경로). 경로 제안은 Polish run을 제안하지 않습니다. `--polish`를 줄 때만 시작합니다.

## 결과 확인

터미널에서 `emet doctor .`를 실행하거나 Claude Code 안에서 `/emet:doctor`(Codex에서는 `$emet:doctor`)를 실행하세요. 실패가 먼저 보고됩니다. `doctor` 또는 `preflight`가 문제를 보고하면 [문제 해결](../troubleshooting.md)을 참고하세요. 사용자를 대신해 무엇이 설치되거나 로그인되는 일은 없습니다. 누가 무엇을 확인하는지와 `EMET_SKIP_DEPENDENCY_CHECKS`에 대해서는 [의존성 레퍼런스](../reference/dependencies.md)를 참고하세요.

## 다음 단계

- [트래커와 랜딩](../how-to/configure-tracker.md): GitHub, Linear 또는 로컬 티켓, 그리고 spec이 랜딩하는 방식.
- [Codex에서 emet 실행하기](../how-to/use-codex.md): 단일 승인과 Codex 에이전트 호스트의 한계.
- [모델과 추론 강도](../how-to/choose-models.md): 각 역할이 사용하는 모델과 추론 강도.
- [플릿 점검](../how-to/check-a-fleet.md): 여러 리포지토리를 한 번에 감사합니다.
- [설정 레퍼런스](../reference/configuration.md)와 [CLI 레퍼런스](../reference/cli.md): 모든 키와 하위 명령.
