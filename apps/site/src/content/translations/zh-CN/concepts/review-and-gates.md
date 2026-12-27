---
title: 评审与关卡
description: 双重评审和关卡如何决定工作能否落地。
seoTitle: emet 中的评审与关卡
sourceHash: 12f8825c1bb79b9a
---

双重评审和关卡如何决定工作能否落地。术语遵循 [GLOSSARY.md](../../GLOSSARY.md)。

## 评审者对照规格检查波次

在一个波次的分支合并到集成分支之后，**Reviewer**（评审者）在全新的上下文中阅读结果，并对照规格进行检查。评审者是一个独立的代理，绝不是编写代码的工作者。

一个波次获得多少评审取决于它的风险。`emet assess` 以确定性的方式把 diff 分为三个层级之一：

- `passive`：仅文档的 diff。不运行评审者。
- `medium`：普通的源码变更。运行一个评审者。
- `high`：diff 触及风险较高的领域，例如身份验证、支付、CI、迁移或危险的汇点。这些波次会获得 **Dual review**（双重评审）。

修改了用来评判自身的内容的 diff 也属于 `high`：emet 配置、`.gitattributes`、宿主设置或 hook、代理规范文件、lint、类型或测试配置、`package.json` 脚本、被删除的测试、新增的 skip 或 only 标记，或删除的断言多于新增的断言。重命名测试不算删除。原因中会说明发现了什么。

## 高风险层级的双重评审

一个 `high` 波次会由两位评审者针对同一个包并行阅读：Claude 评审者和 Codex 评审者。一个模型会共享自身的盲区，因此第二次独立的阅读正是关键所在。

随后协调者合并两组发现。两位评审者都提出的问题作为一致意见保持打开。只有一位评审者提出的问题由协调者分诊，保留它，或依据记录在案的规则丢弃它。与你明确选择的需求相矛盾的问题绝不会被丢弃。

只有当层级为 `high`、宿主是 Claude Code、PATH 中有 `codex` 二进制文件且 `review.dual` 不是 `off` 时，才会运行双重评审。否则运行一个评审者。无论哪种方式，medium 和 passive 波次的成本都相同，只有在 high 波次中评审者的 token 才大约翻倍。参见 [ADR-0040](../adr/0040-dual-review-in-the-high-tier.md)。

## 问题要被检查，而不是被信任

CLI 会核实评审者所声称的内容：

- **Coverage verdicts。** 对于每条需求，评审者给出 met、partial 或 unmet。`met` 必须指明一个测试。`met` 所指的测试文件或测试名缺失，或者某条需求没有结论，就会变成一个未处理的 `verification-gap` 问题。CLI 自己不运行任何测试；由集成分支上的完整测试套件来运行。
- **既有问题。** 对于波次没有添加或修改的行上的问题，会被报告，但绝不阻塞关卡。
- **用户选项。** 你明确选择的需求会被标记为用户选项。针对它的问题在每个层级和严重程度下都会阻塞，即使在未改动的行上也是如此，并且会带来一轮修复，而不是本身就导致停止。
- **被驳回的发现。** `emet review --ticket <t> --reject <id> --why <reason>` 将一条发现标记为 `rejected`。它不再阻塞，单独计数，再次上报时仍被忽略，账本会保留原因。用户选项和 `intent_gap` 类发现不能驳回。

## 由关卡决定

各个阶段从不自行决定工作可以继续。`emet gate` 读取验证记录、未处理的问题、风险层级、CI、集成套件和预算，并输出一个决定：

- `merge` 或 `chain`：工作可以继续。
- `hold`：缺少 emet 自己能解决的东西，例如它能修复的问题或仍在运行的检查。
- `stop`：运行继续之前需要由人来裁决。
- `defer`：该工单失败次数过多；它被搁置，波次的其余部分继续。

高于 `passive` 级别时，门禁需要针对已评审提交的评审账本。级别取自 `emet assess` 写下的记录，而不是调用方；如果评审之后 `HEAD` 移动且未经复查，门禁会暂缓。

## 策略来自可信基准

`emet gate`、`assess`、`land`、`spec-branch land`、`chain` 和 `self-check` 从**可信基准**（Trusted base）读取 `emet.config.json`：即主干版本（`<remote>/<trunk>`，当 `landing.mode` 为 `merge` 时为本地主干），绝不是 spec 分支的末端。因此，一个波次无法放宽用来评判它的评审、门禁、预算、拉取请求或完整测试套件设置。

只有当可信基准中没有配置时，才使用检出目录中的配置，所以配置改动在落地到主干之后才生效。参见 [ADR-0054](../adr/0054-gate-reads-policy-from-the-trusted-base.md)。

## 修复轮

存在阻塞性问题时，关卡会保持 `hold` 并请求一个 **Fix round**（修复轮）：协调者修正未处理的问题，评审者只复查这些问题，而不是整个 diff。修复轮有自己的预算，与评审轮分开。

当某个问题表明规格本身有误、修复轮用尽而仍有问题未处理，或者集成套件在其失败的 spec 重跑之后第二次失败时，关卡会停止。因机器或提供方原因而根本没有运行的 CI 会被重试且不消耗修复次数，连续第二次出现时则作为基础设施问题报告。

各个键，参见 [`review`](../reference/configuration.md#review)、[`gate`](../reference/configuration.md#gate) 和 [`budgets`](../reference/configuration.md#budgets)。相关命令，参见 [`emet assess`、`emet review` 和 `emet gate`](../reference/cli.md#gates-and-records)。要选择评审者模型，参见[模型与推理强度](../how-to/choose-models.md)。
