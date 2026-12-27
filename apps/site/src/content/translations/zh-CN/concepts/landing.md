---
title: 落地
description: 规格如何默认以一个拉取请求落地，以及波次何时单独落地。
seoTitle: emet 中的落地
sourceHash: ca8fc2d258ef120b
---

规格如何落地，默认是一个拉取请求。术语遵循 [GLOSSARY.md](../../GLOSSARY.md)。

这里的 **Landing**（落地）指完成的工作如何到达主干，与 Website 的首页无关。

## 每份规格一个拉取请求

默认情况下，一份规格以一个拉取请求落地。每个波次仍然有自己的评审、关卡和自检，但通过的波次并不会落地。协调者以 `--no-ff` 把它的集成分支合并到本地的 **Spec branch**（规格分支）`spec/<id>`，该波次的工单变为 **Integrated**（已集成）。下一个波次从该分支的顶端分出，因此后续波次建立在前面的波次之上，无需等待拉取请求的 CI。

最后一个波次之后，协调者通过合并（绝不变基）把主干同步到规格分支，并一次性落地：一个拉取请求，或者当落地模式为 `merge` 时一次本地合并，后者从不推送。每个波次在主干历史中仍然是单独的合并提交，因此仍可以回退某一个波次。

**Integrated** 工单对 **Frontier** 而言算作已关闭的阻塞项，但在最终落地将其关闭之前它保持打开。**Landed**（已落地）保持其朴素含义：已在主干上。

## 只有应要求，波次才单独落地

使用 `landing.unit: wave` 时，每个波次单独落地：每个波次一个拉取请求、一次 CI 等待，并且只有在该拉取请求合并之后下一个波次才会开始。这样，有三个波次的规格就要花费三个拉取请求。这是 [ADR-0037](../adr/0037-landing-per-spec.md) 之前的行为，并且仍然可用。

**Quick run** 总是按波次落地，因为它恰好只有一个波次。参见 [ADR-0039](../adr/0039-quick-mode-lands-per-wave.md)。

## 拉取请求或本地合并

与落地单位无关，`landing.mode` 决定工作如何到达主干。`pr` 会打开拉取请求，并需要 `gh`。`merge` 用 `emet land` 或 `emet spec-branch land` 在本地合并且从不推送，由仓库的自检命令代替 CI。参见 [ADR-0010](../adr/0010-local-merge-landing.md)。

## 不可逆的改动要等人处理

迁移路径或销毁数据的 SQL 无法通过回退提交来撤销，因此 `landing.holdIrreversible`（默认 `true`）会把这类落地留给人处理：

- 使用 `landing.unit: spec` 时，各波次照常集成，只有最后的落地需要等待。拉取请求保持打开并指出文件名，跳过晋升步骤。
- 使用 `landing.unit: wave` 时，门禁在该波次停止。
- 在 `merge` 模式下，除非传入 `--allow-irreversible`，否则 `emet land` 会拒绝。

合并被暂缓的拉取请求即表示批准。该键为 `false` 时，此类改动与其他改动一样落地。参见 [ADR-0055](../adr/0055-irreversible-changes-wait-for-a-person.md)。

落地命令从[可信基准](review-and-gates.md#policy-comes-from-the-trusted-base)读取该键及其他策略键。当主干中为 `pr.autoMerge: false` 时，它们不会合并。

## 预期情况

- 只有 CI 才能发现的缺陷会在最终落地时暴露，此时后续波次已经建立在它之上。
- 与主干的冲突会在同步时暴露，协调者在此停止并列出相关路径。
- 一个检出一次只绑定一份规格；并行处理第二份规格需要另一个 worktree。
- 默认情况下，每个波次集成之后都会推送 `spec/<id>`，但不会打开拉取请求，因此磁盘丢失最多损失一个波次。
- 用合并提交来合并规格的拉取请求可以保留按波次的回退。只允许 squash 合并的主干会把规格落地为一个提交，从而失去这种回退。

各个键，参见 [`landing`](../reference/configuration.md#landing)。相关命令，参见 [`emet spec-branch` 和 `emet land`](../reference/cli.md#planning-review-and-landing)。该决策，参见 [ADR-0037](../adr/0037-landing-per-spec.md)。
