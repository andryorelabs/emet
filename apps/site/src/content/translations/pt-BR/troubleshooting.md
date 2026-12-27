---
title: Solução de problemas
description: Falhas do emet doctor e do emet preflight, agrupadas pelo que você vê, cada uma com a causa e os passos para corrigi-la.
seoTitle: Solução de problemas do emet doctor e preflight
sourceHash: f611bb8480daa780
---

Corrija as falhas do `emet doctor` e do `emet preflight`, agrupadas pelo que você vê, cada uma com a causa e os passos para corrigi-la. Os termos seguem o [GLOSSARY.md](../GLOSSARY.md). Para saber como as verificações se encaixam, veja a [arquitetura](concepts/architecture.md).

<img src="brand/mascot/mascot-error.svg" alt="" width="96">

Um repositório que ainda tem apenas `forge.config.json`, `.forge/` ou variáveis `FORGE_*` continua funcionando: o `emet` lê os nomes legados, imprime uma linha no stderr nomeando cada arquivo legado, e o `emet migrate` os renomeia.

- [Pré-requisitos](#pré-requisitos)
- [Sem emet.config.json](#sem-emetconfigjson)
- [emet.config.json está malformado](#emetconfigjson-está-malformado)
- [docs/agents ainda tem marcadores TODO(emet)](#docsagents-ainda-tem-marcadores-todoemet)
- [Uma verificação de dependência falha](#uma-verificação-de-dependência-falha)
- [não documenta mais uma flag em --help](#não-documenta-mais-uma-flag-em---help)
- [Um arquivo instalado está ausente ou foi editado desde a instalação](#um-arquivo-instalado-está-ausente-ou-foi-editado-desde-a-instalação)
- [Stop hook error: forge: No such file or directory](#stop-hook-error-forge-no-such-file-or-directory)
- [Sem slots de worker livres](#sem-slots-de-worker-livres)
- [Worktrees bloqueados esperados, encontrados menos](#worktrees-bloqueados-esperados-encontrados-menos)
- [Um ticket é reivindicado por vários worktrees ou branches](#um-ticket-é-reivindicado-por-vários-worktrees-ou-branches)
- [requiredCommands fora do PATH](#requiredcommands-fora-do-path)
- [Um comando E2E é negado em um worktree de worker](#um-comando-e2e-é-negado-em-um-worktree-de-worker)
- [Um resultado DONE é recusado](#um-resultado-done-é-recusado)
- [O cleanup mantém um worktree mesclado](#o-cleanup-mantém-um-worktree-mesclado)
- [O push da branch de spec falhou](#o-push-da-branch-de-spec-falhou)
- [A promoção deixou o pull request aberto](#a-promoção-deixou-o-pull-request-aberto)
- [O doctor avisa sobre o host](#o-doctor-avisa-sobre-o-host)
- [Host Codex](#host-codex)
- [Verificar](#verificar)
- [Veja também](#veja-também)

## Pré-requisitos

- `emet` no `PATH`; veja [Instalar](start/install.md).
- Um shell na raiz do repositório com o problema.
- A mensagem exata de `emet doctor .` ou `emet preflight`: encontre-a na lista acima.

## Sem emet.config.json

**Sintoma:** o `emet doctor` imprime `no emet.config.json — run "emet init" here`.

**Causa:** O repositório ainda não tem configuração do `/emet`.

**Correção:**

1. Execute `emet init` na raiz do repositório.
2. Revise a configuração gerada e preencha os arquivos de `docs/agents/`.

## emet.config.json está malformado

**Sintoma:** `emet.config.json is malformed: <reason>`; o `emet preflight` termina com código 2.

**Causa:** A configuração é JSON estrito e é validada contra `emet/schema/emet.config.schema.json`. Comentários e vírgulas finais são rejeitados.

**Correção:**

1. Corrija o campo nomeado no motivo.
2. Ou regenere a configuração com `emet init --force`.

## docs/agents ainda tem marcadores TODO(emet)

**Sintoma:** `docs/agents/ still has N TODO(emet): marker(s)`; o `emet doctor` também informa um `docs/agents/<file>` ausente.

**Causa:** O `emet init` deixa um marcador onde quer que não consiga detectar um valor.

**Correção:**

1. Preencha cada linha marcada, ou resolva-as e execute `emet init --force`.
2. Execute `emet preflight`; ele se recusa a despachar enquanto restar um marcador.

## Uma verificação de dependência falha

**Sintoma:** linhas `dependency: ...` no `emet doctor`, ou uma falha de dependência bloqueante no `emet preflight` (por exemplo `gh` ausente ou não autenticado, ou o plugin mattpocock-skills ausente ou em uma versão não testada).

**Causa:** O `/emet` precisa de `git`, `gh` e do plugin mattpocock-skills; veja `emet/src/dependencies.ts` e `emet/src/skills.ts`.

**Correção:**

1. Instale ou autentique a ferramenta, ou execute a skill `setup-matt-pocock-skills` (`/setup-matt-pocock-skills` no Claude Code, a mesma skill pela sintaxe `$` do Codex no Codex).
2. Se uma verificação estiver errada para o seu ambiente, execute `EMET_SKIP_DEPENDENCY_CHECKS=1 emet preflight` para rebaixá-la a um aviso.

## não documenta mais uma flag em --help

**Sintoma:** `<tool> no longer documents <flags> in --help — emet relies on it`, ou `could not be run — cannot verify <flags>`.

**Causa:** O `emet doctor` verifica as flags das quais o `emet` depende, não apenas se o binário existe. A versão instalada removeu ou renomeou uma delas.

**Correção:** Instale uma versão da ferramenta que ainda documente a flag.

## Um arquivo instalado está ausente ou foi editado desde a instalação

**Sintoma:** `~/<path> is missing — re-run emet self install` ou `~/<path> was edited since install`.

**Causa:** A cópia instalada não corresponde mais ao manifesto de instalação.

**Correção:**

1. Execute `emet self install` de novo (a partir de um checkout do código-fonte, `emet self install --from .`).
2. Se houver um arquivo `.new` pendente ao lado de um arquivo editado, mescle-o ou apague-o.

## Stop hook error: forge: No such file or directory

**Sintoma:** o Claude Code imprime `Stop hook error: … forge: No such file or directory` (ou o mesmo para `emet`) ao final de cada turno.

**Causa:** O `~/.claude/settings.json` ainda tem um hook `forge guard` ou `emet guard` cujo binário foi movido ou removido.

**Correção:**

1. Execute `emet doctor .`. Ele lista cada hook guard morto com seu evento.
2. Execute o único comando `cp … && jq …` que ele imprime; ele faz backup do `settings.json` e remove somente esses hooks. O doctor nunca edita o arquivo por conta própria.

## Sem slots de worker livres

**Sintoma:** `No free worker slots at all: 0 free out of N`, ou `only K/N worker slot(s) free`.

**Causa:** Cada slot em `~/.local/state/emet/slots` está nas mãos de uma execução viva ou ociosa, então a onda não consegue ser despachada por completo.

**Correção:**

1. Execute `emet status` para ver quem tem cada slot.
2. Espere uma execução liberar um slot, ou execute `emet cleanup --run <runId>` para uma execução que você sabe que terminou.

## Worktrees bloqueados esperados, encontrados menos

<img src="brand/mascot/mascot-sleep.svg" alt="" width="64">

**Sintoma:** `Expected N locked worktree(s) for run <id>, found M`.

**Causa:** Os workers não reivindicaram seu worktree com o motivo de bloqueio, ou `isolation: "worktree"` os colocou em outro lugar. Veja [`incidents.md`](../emet/reference/incidents.md).

**Correção:**

1. Execute `git worktree list --porcelain` e veja as entradas bloqueadas.
2. Execute `emet lock-reason` para obter o formato de motivo esperado e bloqueie de novo o worktree de um worker com ele.
3. Quando os workers ainda estão no bootstrap, execute `emet preflight --run <id> --post-dispatch --wait`.

## Um ticket é reivindicado por vários worktrees ou branches

**Sintoma:** `<ticket> is claimed by N worktrees`, `has N branches`, ou `is checked out on branch ..., but its own lock names ticket ...`.

**Causa:** Uma nova tentativa ou um shell roteado incorretamente deixou um duplicado.

**Correção:**

1. Mantenha o worktree ou a branch canônicos.
2. Apague ou bloqueie de novo o restante.
3. Execute `emet preflight` novamente.

## requiredCommands fora do PATH

**Sintoma:** `preflight.requiredCommands not on PATH: <names>`.

**Causa:** `preflight.requiredCommands` no `emet.config.json` lista binários de que o repositório precisa.

**Correção:**

1. Instale os binários nomeados.
2. Ou remova-os de `preflight.requiredCommands` se não forem mais necessários.

## Um comando E2E é negado em um worktree de worker

**Sintoma:** `emet guard: … runs E2E, which is denied inside a worker worktree`.

**Causa:** O guard nega `playwright test` e scripts `e2e` do pacote em worktrees de worker. O E2E roda uma vez por onda, na integração dela.

**Correção:**

1. No worker, informe a execução de E2E como pendente.
2. Deixe o coordenador executá-la ao integrar a onda.

## Um resultado DONE é recusado

**Sintoma:** `emet results: DONE refused, fix the handoff note first`.

**Causa:** A nota de passagem do worktree não passa em `handoff --check`.

**Correção:**

1. Execute `emet handoff --check`; ele lista os problemas e imprime o modelo a preencher.
2. Corrija a nota e execute `emet results --write` de novo.

## O cleanup mantém um worktree mesclado

**Sintoma:** `Kept N worktree(s) a session may be working in`, com `working directory of a live session` ou `live sessions could not be read`.

**Causa:** O `emet cleanup` nunca remove um worktree em que uma sessão ativa trabalha, nem worktree algum quando não consegue ler a lista de sessões no Claude Code.

**Correção:**

1. Encerre a sessão ou mova-a para fora do worktree.
2. Quando a lista não pode ser lida, confirme que `claude agents --json` funciona.
3. Execute `emet cleanup` de novo.

## O push da branch de spec falhou

**Sintoma:** `pushing spec/<id> failed: …`, seguido de `the merge is local in spec/<id>`.

**Causa:** O merge na branch de spec funcionou e apenas o push falhou.

**Correção:**

1. Corrija o que o push informar.
2. Execute o comando que a mensagem indica.

## A promoção deixou o pull request aberto

**Sintoma:** `emet promote` sai com 1, ou `emet insights --audit` lista uma promoção não mesclada.

**Causa:** Uma verificação falhou ou expirou, ou uma chamada `gh` lançou um erro.

**Correção:**

1. Leia `failedChecks` e `error` na saída de `emet promote`.
2. Corrija a causa e execute `emet promote --spec <id>` de novo; ele reutiliza o pull request aberto.

## O doctor avisa sobre o host

**Sintoma:** Um bloco `Host (warning only)` no `emet doctor`: `no swap`, `tmpfs <mount> can grow to …` ou `the kernel OOM killer has killed …`.

**Causa:** Cada uma dessas condições faz os workers serem mortos por falta de memória.

**Correção:**

1. Adicione swap ou reduza o tmpfs indicado; as duas coisas exigem root.
2. Depois de mortes por OOM, reduza [`concurrency.maxLiveWorkers`](reference/configuration.md#concurrency).

## Host Codex

Isto vale quando `agentHost` é `"codex"`. Veja [Executando o emet no Codex](how-to/use-codex.md).

**Um `codex` mais antigo que `codex.minVersion`.** O `emet doctor` não compara versões. Execute `codex --version` e, se for mais antigo que `codex.minVersion` (padrão `0.167.0`), instale uma CLI `codex` mais nova.

**Uma flag `--json` ou `--output-schema` ausente.** O `emet doctor .` informa um `codex exec` que não documenta uma das duas flags, e o emet depende de ambas para iniciar workers e reviewers. Instale uma versão do `codex` que ainda as documente.

**Um modelo configurado não está na lista.** O emet resolve os modelos em `models_cache.json` no home da execução, ou, se não houver, no seu home real do Codex (somente leitura). Um slug que não está na lista é substituído e a substituição é registrada. Se nada for resolvido, `emet review-run` avisa, informando o papel e os slugs listados, e deixa o Codex escolher o modelo padrão. Defina um slug da lista em `codex.models`; veja a [referência de configuração](reference/configuration.md#codex).

## Verificar

1. Execute `emet doctor .` e confirme que ele não informa nenhuma falha para o problema que você corrigiu.
2. Execute `emet preflight` e confirme que ele termina com código 0.

## Veja também

- [Índice da documentação](README.md)
- [README](../README.md)
- [Primeiros passos](start/install.md)
- [Referência de configuração](reference/configuration.md)
- [Referência de dependências](reference/dependencies.md)
