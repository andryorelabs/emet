---
title: 初回の実行
description: emet doctor でインストールを確認し、emet を初めて実行します。
seoTitle: emet の初回実行
sourceHash: 2869e111205d6af8
---

`emet doctor` でインストールを確認し、emet を初めて実行します。先に emet をインストールしてください。[インストール](install.md)を参照してください。

## 前提条件

- emet がインストールされ、`emet` が `PATH` にあること。
- `gh` が認証済みの git リポジトリ。
- Claude Code または Codex では、`mattpocock-skills` プラグイン。

## 手順

各リポジトリで、まず `setup-matt-pocock-skills` スキルを実行します（Claude Code では `/setup-matt-pocock-skills`、Codex では `mattpocock-skills` プラグインの同じスキルを Codex の `$` 構文で実行します）。その後、任意の git リポジトリで:

```bash
emet init          # autodetects package manager, trunk branch, tracker kind
emet preflight     # confirms the repo is dispatch-ready
```

ターミナルでは、`emet init` がいくつか質問します。トラッカー、Linear のチームとプロジェクト（Linear のみ）、トランクブランチ、チェックコマンド、スペックがマージされた後の動作、そしてリポジトリに共有のスキーマやマイグレーションファイルがあるかどうかです。各質問は、それが何で何を変えるのかを説明し、デフォルトは emet が検出した値なので、Enter で受け入れられます。何かを書き込む前に、サマリーを表示して確認を求め、続けて `Run this again without prompts:` コマンドを表示します。すべての質問にフラグがあります（`--tracker`、`--linear-team`、`--linear-project`、`--trunk`、`--check-cmd`、`--after-spec`、`--schema-paths`）。`--yes` は検出された値を受け入れ、`--dry-run` はファイルと差分を表示して何も書き込まず、`--no-input` は質問する代わりに失敗します。Ctrl+C でキャンセルすると何も書き込まれません。

ターミナルがない場合、またはエージェント配下や CI では、emet は決して質問しません。フラグと検出された値を使い、`--tracker` のような必須の値が欠けていればフラグ名を示して `2` で終了します。

後で設定を変更するには、`emet config` を実行します。セクションのメニューが開き、現在の各値を 1 行の説明とともに表示し、書き込む前に `emet.config.json` の差分を表示します。`emet config explain` はすべてのキーを説明し、`emet config set <key>=<value>` はターミナルなしで 1 つを変更します。[設定リファレンス](../reference/configuration.md#エディターが扱うキー)を参照してください。

セッション内では、`/emet:init` が `emet init` と同じことを行います（Codex では `$emet:init`）。`emet init` は、自力で推測できないもの（共有テストデータベースのロックやスキーマの所有者など）について、生成した `docs/agents/*.md` ファイルに `TODO(emet):` マーカーを残します。それらを埋めてください。マーカーが残っている間、`emet preflight` はディスパッチを拒否します。

その後、Claude Code 内で emet を実行します（Codex では `/emet:run` の代わりに `$emet:run` を使います）。

```
/emet:run <describe the feature>              # interview, then wave 1; later waves via --dispatch/autoChain
/emet:run --quick <describe the feature>      # one ticket, one worker
/emet:run --direct <describe the feature>     # one ticket, no worker
/emet:run --polish                            # small adjustments one by one, approved at the close
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

ルートのフラグを指定しない場合、`/emet:run` はルート（ダイレクト、クイック、フル）を理由とともに提案し、あなたが選びます。ダイレクトとクイックは、1 つのチケットに収まる変更向けです。詳しくはこちら: [ルート](../concepts/runs-waves-specs.md#ルート).ルート提案がポリッシュランを提案することはありません。`--polish` を指定したときだけ始まります。

## 結果を確認する

ターミナルで `emet doctor .` を実行するか、Claude Code 内で `/emet:doctor`（Codex では `$emet:doctor`）を実行します。失敗が先に報告されます。`doctor` または `preflight` が問題を報告した場合は、[トラブルシューティング](../troubleshooting.md)を参照してください。ユーザーに代わって何かがインストールされたりログインされたりすることはありません。誰が何を確認するか、また `EMET_SKIP_DEPENDENCY_CHECKS` については[依存関係リファレンス](../reference/dependencies.md)を参照してください。

## 次のステップ

- [トラッカーとランディング](../how-to/configure-tracker.md): GitHub、Linear、ローカルのチケットと、spec がどのようにランディングするか。
- [Codex で emet を実行する](../how-to/use-codex.md): 単一の承認と、Codex のエージェントホストにおける制限。
- [モデルとエフォート](../how-to/choose-models.md): 各ロールが使うモデルとエフォート。
- [フリートチェック](../how-to/check-a-fleet.md): 複数のリポジトリをまとめて監査します。
- [設定リファレンス](../reference/configuration.md)と [CLI リファレンス](../reference/cli.md): すべてのキーとサブコマンド。
