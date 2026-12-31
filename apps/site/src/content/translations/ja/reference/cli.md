---
title: CLI リファレンス
description: すべての emet サブコマンド、ゲートと記録の表、終了コード、環境変数を説明します。
seoTitle: emet CLI リファレンス
sourceHash: b1f9b4f953759774
---

すべての `emet` サブコマンド、ゲートと記録、終了コード、環境変数です。用語は [GLOSSARY.md](../../GLOSSARY.md) に従います。[README](../../README.md) に戻る。すべてのコマンドは `--help` で使い方を表示します。

## サブコマンド

Claude Code 内では、3 つのスラッシュコマンドが CLI をラップしています。`/emet:run`（パイプライン）、`/emet:init`（`emet init`）、`/emet:doctor`（`emet doctor .`）です。Codex では、これらは `$emet:run`、`$emet:init`、`$emet:doctor` のスキルです。通常のターミナルで `emet` を使うには `emet self install` が必要です。そうでない場合は、セッション内で `! emet <subcommand>` を実行してください。

`emet <command> [...args]`。`emet --version` はバージョンを表示します。

`emet --help` は、人が使うコマンドを Set up、Work、Maintain にグループ分けして、いくつかの例とともに一覧表示します。内部用のコマンドは非表示です。`emet help --all` はすべてのコマンドを一覧表示します。`emet help <command>` は `emet <command> --help` と同じで、すべてのフラグ、許可される値、位置引数を、例とともに説明します。`--help --json` は同じデータを返します。コマンドを打ち間違えると、近い候補を最大 3 つ示す 1 行を表示し、`2` で終了します。

```text
✗ unknown command "doctr"
Try: Did you mean emet doctor? Run `emet help`.
```

任意の git リポジトリで次を実行します。

```bash
emet init       # autodetects package manager, trunk branch, tracker kind
emet preflight  # confirms the repo is dispatch-ready
```

`emet init` は、自力で推測できないもの（共有テストデータベースのロック、スキーマの所有者など）について、生成した `docs/agents/*.md` ファイルに `TODO(emet):` マーカーを残します。これらを埋めてください。マーカーが残っている間、`emet preflight` はディスパッチを拒否します。

その後、Claude Code 内で次を実行します（Codex では同じ引数で `$emet:run` を使います）。

```text
/emet:run <describe the feature>              # interview → wave 1; later waves via --dispatch/autoChain
/emet:run --draft <describe the feature>      # stop after tickets are created
/emet:run --dispatch <spec-id>                # dispatch a --draft'd spec later
```

## セットアップと監査

### `emet migrate`

旧形式のリポジトリを emet の名前に変更します。

- `--dry-run`

### `emet init`

パッケージマネージャー、トランクブランチ、トラッカーの種類、after-spec モード（[`handoff.afterSpec`](configuration.md#handoff) を参照）を自動検出します。Prisma スキーマ（`prisma/schema.prisma` または `prisma/schema/` フォルダー）や Drizzle のマイグレーションフォルダー（`drizzle.config.*` の隣にある `drizzle/`）を見つけた場合は [`schema.ownedPaths`](configuration.md#schema) を設定し、`emet.config.json` と `docs/agents/*.md` ファイルを書き出します。

対話型ターミナルでは、トラッカー、Linear のチームキーとプロジェクト（Linear のみ）、トランクブランチ、チェックコマンド、after-spec モード、そしてリポジトリに共有のスキーマやマイグレーションファイルがあるかどうかを尋ねます。各質問は、それが何で何を変えるのかを示し、デフォルトは検出された値です。書き込む前に、サマリーを表示して確認を求め、続けて同等のコマンドとともに `Run this again without prompts:` を表示します。散文のセクション（ワークツリーのブートストラップ、共有リソース、モノレポの構成）は、あなたが埋めるための `TODO(emet):` マーカーとして残ります。いつ質問するかは[モード](#モード)を参照してください。

すべての質問にフラグがあります。

- `--tracker linear|github|local`: `--tracker local` はローカルトラッカーを設定します。
- `--linear-team <key>` と `--linear-project <name>`: Linear のみ。
- `--trunk <branch>`
- `--check-cmd <command>`: セルフチェックのコマンドで、[`commands.selfCheck`](configuration.md#commands) に保存されます。
- `--after-spec release|promote|none`
- `--schema-paths <paths>`: カンマ区切り。[`schema.ownedPaths`](configuration.md#schema) に保存されます。
- `--yes`: 検出された値を受け入れます。
- `--dry-run`: ファイルと差分を表示し、何も書き込みません。
- `--no-input`: 決して質問しません。必須の値が欠けている場合は、フラグ名を示して終了コード `2` で失敗します。
- `--force`: 生成されたファイルを上書きしますが、`emet.config.json` とドキュメントにすでにある回答は保持し、すでに埋めた TODO は再び追加されません。

`emet preflight` は、残っている `TODO(emet):` マーカーについて `emet config` と `emet init` を案内します。

### `emet config`

JSON を手で編集せずに `emet.config.json` を編集します。対話型ターミナルでは、`emet config` がセクションのメニューを開きます。Tracker、Branches、Landing、Self-check、Schema、Concurrency、Review & save、Quit です。各項目は現在の値と 1 行の説明を表示し、選ぶとそのセクションの質問が、値が入力済みの状態で、それぞれの説明とともに表示されます。「Review & save」は `emet.config.json` の差分をボックスで表示し、確認を求めます。それまでは何も書き込まれず、変更されるのは `emet.config.json` だけです。

サブコマンドはターミナルなしで動作します。

- `emet config get <key>`: 現在の値を表示します。
- `emet config set <key>=<value> ...`: すべての値を[設定カタログ](../../GLOSSARY.md)と設定ローダーに照らして検証してから、ファイルを書き込みます。`tracker.kind=nope` のような不正な値は `2` で終了し、許可される値を stderr に列挙して、何も書き込みません。
- `emet config explain [<key>|<section>]`: 引数なしではすべてのセクションとそのキーを一覧表示します。キーを指定すると、そのキーが何か、許可される値、デフォルト、例、何を変えるのかを表示します。
- `--dry-run`: 差分を表示し、何も書き込みません。
- `--json`: エンベロープを標準出力に 1 つ表示します。
- `--yes`、`--no-input`: [モード](#モード)を参照してください。

エディターが扱うキーは、[設定リファレンス](configuration.md#エディターが扱うキー)に一覧があります。

### `emet doctor`

任意の数のリポジトリを一度に読み取り専用で監査します。既定はカレントディレクトリです。

- `--all`
- `<path> ...`: 監査するリポジトリ。

[`verify.browser`](configuration.md#verify) を設定しているリポジトリでは、任意の `agent-browser` に関する指摘も報告します。バイナリがない場合は `indeterminate`（インストール方法を示す `optional:` 行）になり、バイナリがあるのに `agent-browser doctor` が失敗する場合は警告として表示されます。どちらもエラーにはならず、終了コードも変わりません。`verify.browser` がないリポジトリには何も表示されません。
`Host (warning only)` ブロックは、ワーカーが強制終了される原因となる状態を警告します。スワップがない、RAM の 40% 以上まで拡大できる tmpfs がある（`/dev/shm` は除く）、起動以降にカーネルの OOM kill が発生した、の 3 つです。終了コードは変えず、`/proc` が読めない環境では何も表示しません。

#### フリートチェック

`emet doctor` は複数のリポジトリを一度に、読み取り専用で監査します。

```bash
emet doctor ~/code/*
```

リポジトリごとに次を報告します。有効な `emet.config.json`、4 つの `docs/agents/*.md` ファイルがすべて存在すること、残っている `TODO(emet):` マーカーがゼロであること、`commands.selfCheck` のコマンドが実際に解決できるか、そしてそのリポジトリのトラッカー固有の依存関係の指摘（`gh`、Linear。[依存関係](dependencies.md#何が何を確認するか)を参照）です。

mattpocock-skills プラグインと外部 CLI のフラグは、リポジトリごとではなく、スイープ全体で 1 回だけ確認されます。対象は `gh` と、エージェントホストのものです。Claude Code では `claude --bg` と `claude agents --json`、Codex では `codex exec --json` と `--output-schema` で、`--help` で確認します。

### `emet setup`

任意のインストールを readline のプロンプトで提示します。

- `--yes`
- `--with <ids>`
- `--list`
- `--json`
- `--dry-run`: `--with`、`--yes`、`--json` と組み合わせられます。選ばれた各項目の予定ステップ、または `already-present` を表示し、何も変更しません。コマンドを実行せず、ファイルも台帳エントリも書かず、終了コードは 0 です。
- `--restore <id>`: 復元できる 2 つの項目のうち 1 つを元に戻します。[セットアップ台帳と復元](#セットアップ台帳と復元)を参照してください。

TTY がない場合、または `--yes` か `--with` を指定した場合は、何も尋ねず、指定された項目だけをインストールします。TTY がなく `--with` もない場合は、何もインストールせず `--list` のカタログを表示します。各ステップは `installed`、`already-present`、`skipped`、`failed` のいずれかを報告します。1 つ失敗しても他は止まらず、失敗が 1 つでもあれば終了コードは 1 です。`/emet:setup` はプラグインの入口で、同じ選択肢を `AskUserQuestion` で尋ねます。`installed` になった項目はすべて Setup ledger（セットアップ台帳）に記録されます。

項目は次のとおりです。

- `mattpocock-skills`（既定でオン）、`engram`、`mascot`、`orca-pet`、`gh-auth`。
- `agent-browser`（既定でオフ）: `bun add -g agent-browser@latest` を実行してから `agent-browser install` を実行し、`~/.agent-browser/config.json` が存在しない場合に限り、`contentBoundaries: true` と `maxOutput: 50000` を書き込みます。その後 `agent-browser doctor` を実行し、失敗した場合は警告を表示します。バージョンを固定せず、`--with-deps` も渡さないため、システムライブラリが不足している場合は、実行すべきコマンドを表示します。
- `context7`（既定でオフ）: `bun add -g ctx7@latest` を実行し、続いて `ctx7 setup --cli --claude --yes` を、`codex` が PATH にある場合に限り `ctx7 setup --cli --codex --yes` も実行します。インストールするのは `ctx7` CLI とその `find-docs` スキルで、MCP サーバーではありません。バージョンは固定せず、`ctx7 setup` のステップが失敗した場合は、手動で実行するコマンドを表示します。`CTX7_TELEMETRY_DISABLED=1` を設定しない限り、`ctx7` は匿名の利用イベントを送信します。環境に `CONTEXT7_API_KEY` がある場合は、`ctx7 login` で保存されたアカウントより優先されます。
- `firecrawl-local`（既定でオフ）: `cargo` が必要で、バイナリがない場合は `cargo install firecrawl-local` を実行します。その後、`FIRECRAWL_CLOUD=search` と `--public-only` を付けてユーザースコープの Claude Code MCP サーバーを登録し、設定の異なる以前の登録は置き換えます。スクレイプ、クロール、マップはマシン上で実行され、Web 検索だけが Firecrawl Cloud に送られ、プライベートアドレスはブロックされます。
  - `agent-browser` がダウンロードした最新の Chrome を `FIRECRAWL_CHROME_PATH` として渡します。
  - AppArmor が特権のないユーザー名前空間を制限している Linux では、AppArmor プロファイルと、それを読み込むための `sudo` コマンドを表示します。Firecrawl Local は、サンドボックスなしで Chrome を実行することがないためです。
  - 使用可能な Chrome がない場合、JavaScript でレンダリングされるページは空で返ります。
- `claude-settings`: 推奨される Claude Code の設定です。選択した場合にのみ、`settings.json` のタイムスタンプ付きバックアップを取ったうえで適用されます。

#### セットアップ台帳と復元

`emet setup` は、`installed` で終わったすべての項目を、状態ディレクトリ内の `setup-ledger.json` に `{ id, at, undo }` として記録します。`already-present` の項目は何も記録せず、同じ id が再度 `installed` になっても、最初のエントリの変更前の状態が保持されます。台帳の書き込みはアトミックで、不正な形式の台帳は、空として読まれることなく、そのパスを示すエラーになります。

undo レコードには、元に戻すために必要なものが入っています。

- `claude-settings`: 以前の `model`（またはなし）、実際に追加した deny ルール、バックアップのパス。
- `firecrawl-local`: 以前のユーザースコープの MCP エントリ（`claude mcp remove` を実行する前に `~/.claude.json` から読み取ったもの）と、emet が `cargo install` を実行したかどうか。
- プラグイン: プラグインの id。
- `orca-pet`: 書き込まれたファイル。
- `agent-browser`: bun のグローバルパッケージ（および emet が作成した場合は設定ファイル）。
- `context7`: bun のグローバルパッケージ。
- `engram`: brew の formula とプラグイン。

`emet setup --restore <id>` が受け付けるのは `claude-settings` と `firecrawl-local` だけで、それ以外の id は終了コード 2 で終了します。

- `claude-settings` は、以前の `model` を復元し（なかった場合はキーを削除し）、emet が追加した deny ルールだけを削除します。その前にタイムスタンプ付きバックアップを取ります。現在の `model` がセットアップで設定されたものでない場合は、それを保持して警告を表示します。
- `firecrawl-local` は `claude mcp remove firecrawl-local -s user` を実行し、エントリが記録されていた場合は続けて `claude mcp add-json firecrawl-local '<previous json>' -s user` を実行します。

復元に成功すると台帳のエントリが削除されます。エントリのない id は `nothing to restore for <id>` を表示して終了コード 1 で終了します。

`emet uninstall` は、台帳のすべてのエントリを同じ方法で元に戻します。`claude-settings` と `firecrawl-local` は `--restore` と同様に、プラグインは `claude plugin uninstall <id>` で、`orca-pet` のファイルと emet が作成した agent-browser の設定は削除によって戻します。brew、bun、cargo のグローバルパッケージについては、削除コマンド（たとえば `bun remove -g ctx7`）を表示するだけで、実行はせず、`gh auth` にも触れません。元に戻したエントリは台帳から削除され、1 つの追加項目が失敗しても他は止まりません。

### `emet self install`

スタンドアロンのインストールです: `emet self install [latest|X.Y.Z]`。

- `--dry-run`: すべての書き込みを一覧表示し、何も書き込みません。
- `--force`: emet プラグインがインストールされていても続行します。指定しない場合、プラグインがインストールされている間はコマンドが拒否されます。
- `--from <checkout>`: Bun のソースインストールを再現します。CLI のソースが `~/.claude/emet` にコピーされ、`~/.local/bin/emet` はそれに対して `bun` を実行するラッパーになるため、`emet selftest` が動作します。`bun` がない場合は失敗します。コントリビューターは `emet self install --from .` を使います。

バイナリを `~/.local/share/emet/versions/<v>/emet` に配置してシンボリックリンク `~/.local/bin/emet` を張り、リファレンスプロンプトと `.install-manifest.json` を `~/.claude/emet/` に、コマンドを `~/.claude/commands/emet/` に、エージェントを `~/.claude/agents/` に書き込みます。

emet のフックを `~/.claude/settings.json` にマージします（バックアップを取り、他のフックには触れません）。Codex がある場合は、スキルを `~/.agents/skills` に書き込み、フックを `$CODEX_HOME/hooks.json`（既定は `~/.codex`）に追記します。`config.toml` は書き込まれないため、`/hooks` でフックを一度承認してください。

2 回目の実行では何も変わりません。編集されたファイルは保持され、新しいバージョンは `<file>.new` として隣に置かれます。[インストール](../start/install.md)の 1 行のインストールスクリプトは、リリースバイナリをダウンロードし、`SHA256SUMS` を検証して、このコマンドを実行します。

### `emet self update`

`emet self update [latest|X.Y.Z]` は、リリースをダウンロードし、`SHA256SUMS`（`gh` がある場合は attestation も）を検証して、ステージングします。シンボリックリンクとインストール済みファイルの入れ替えは、ワーカースロットが保持されていないときにのみ行われます。スロットが妨げている場合、コマンドは `Not applied yet: slot <n> is held by <ticket> (<repo>)` と表示し、スロットが解放された後の次のセッション開始時に更新が適用されます。

バージョンがすでにステージングされている場合、コマンドをもう一度実行すると、再ダウンロードせずにそれを適用し、`emet doctor` は保留中の更新をこのコマンドに案内します。失敗しても現在のバージョンには触れず、ジャーナルに記録されます。以前のバージョンはロールバック用に保持され、それより古いものは削除されます。プラグインでのインストールでは何もしません。

- `--auto [off|on]`: `SessionStart` フックが、切り離されたバックグラウンドの子プロセスとして実行するものです。確認は 1 日に最大 1 回で、リリースをステージングするか、スロットが保持されていなければ適用します。すべての結果は、`origin: "auto"` を持つ `self.update` イベントとしてジャーナルに記録され、結果は `offline`、`failed`、`staged`、`updated` のいずれかです。確認時刻はチェックが完了した後にのみ記録されるため、オフラインや失敗したチェックは次のセッション開始時に再試行されます。`off` または `on` で切り替えます。`EMET_AUTO_UPDATE=0` でも無効になります。

### `emet uninstall`

`emet self install` によるインストールと、`emet setup` が追加したものを削除します。最初にプラン全体を作成してから実行します。

- `--dry-run`: プランを表示し、何も変更しません。
- `--yes`: 確認を省略します。TTY があり `--yes` がない場合は一度だけ尋ね、TTY も `--yes` もない場合は、プランを表示し、何も変更せず、終了コード 0 で終了します。
- `--purge`: 状態ディレクトリ（`EMET_STATE_DIR`、なければ `XDG_STATE_HOME/emet`）と `~/.emet` も削除します。指定しない場合、どちらも残ります。
- `--json`: 結果を JSON で表示します。

削除されるもの:

- インストールマニフェスト内の、ハッシュが記録されたものと一致するすべてのファイルと、その `.new` ファイル。編集されたファイルは残り、一覧表示されます。
- シム `~/.local/bin/emet`。ただし、インストールのラッパー、または `~/.claude/emet` か `~/.local/share/emet/versions` へのシンボリックリンクである場合に限ります。続いてマニフェストと、空になったディレクトリ。
- `~/.claude/settings.json` と `$CODEX_HOME/hooks.json`（既定は `~/.codex`）から、あらゆるイベント内のすべての emet フックコマンド（`emet guard`、`emet setup --notice`、`emet whats-new --hook`、`emet self update --auto`）。他のフックはすべて保持し、空になったグループとイベントは削除します。
- `~/.agents/skills/emet/` 配下の、この emet と一致する Codex スキル（編集されたものは残り、一覧表示されます）、バージョンディレクトリ `~/.local/share/emet/versions`、インストール状態 `~/.local/share/emet/install.json`。
- Setup ledger の追加項目（[セットアップ台帳と復元](#セットアップ台帳と復元)を参照）。

インストールのバックアップ（`.pre-emet-guard-backup.`）が残っているものとまったく同じ内容を保持している場合は、そのバイト列が復元されます。何も残っていない場合はファイルが削除されます。それ以外の場合は、先にタイムスタンプ付きバックアップが書き込まれます。

マニフェストもインストール状態もない場合（プラグインでのインストール）は、ファイルの処理を省略し、`claude plugin uninstall emet@emet-marketplace` を表示します。`codex` が PATH にある場合は、Codex プラグインの削除方法も表示します。いずれかのステップが失敗した場合、または読み取る必要のあるファイル（マニフェスト、設定、台帳）が読めない場合は、そのパスを示して終了コード 1 で終了します。

### `emet whats-new`

emet の更新後に、一度だけお知らせを表示します。

- `--hook`: `SessionStart` フックが実行する形式。

### `emet fleet`

`--root`（既定は `~/code`）の 1 階層下にある、`emet.config.json` を持つ git リポジトリ全体を対象に動作します。[フリートガイド](../how-to/check-a-fleet.md)を参照してください。

- `emet fleet list [--root <dir>] [--json]`: リポジトリを `tracker.kind`、`handoff.autoChain`、`models.worker` とともに一覧表示します。
- `emet fleet set <key> <value> [--root <dir>] [--dry-run]`: 一覧にあるすべてのリポジトリで、設定キーを 1 つ変更します。最初に設定ローダーで検証します（無効な値は何も変更せず、終了コード 1 で終了します）。
- `emet fleet launch --feature <text> [--root <dir>] [--repos <a,b>] [--dry-run]`: `emet chain` の準備チェックを行ったうえで、各リポジトリで `/emet:run --draft <text>` のセッションを開きます。`--dry-run` はセッションを開始せずに、予定された起動を表示します。
- `emet fleet status [--json]`: グローバルジャーナルを読み、過去 24 時間以内の各セッションの最新の状態をリポジトリごとに表示します（`ended` は除く）。

`fleet status` は、リポジトリごとに `<repo>: <b> blocked, <w> working, <i> idle` の 1 行を、ブロックされたリポジトリを先頭にして表示します。`--json` は `{repos: [{repo, sessions: [{sessionId, state, blocked, since, runId}]}], blocked: <count>}` を表示します。セッションがない場合も終了コードは 0 です。

### `emet preflight`

リポジトリがディスパッチ可能であることを確認します。

- `--run <id>`
- `--post-dispatch`: ウェーブのディスパッチ直後にワークツリーを監査します。
- `--wait`: `--post-dispatch` と併用し、ワーカーがワークツリーをロックしてチケットのブランチをチェックアウトするまで、3 秒ごとに最大 180 秒ポーリングします。ブートストラップでは直らない指摘があれば、待機はすぐに終了します。

別の実行がロックしている detached 状態のワークツリーは警告にとどまります。`landing.unit: spec` の場合、以前のウェーブが `spec/<id>` の先端に置いた `GLOSSARY.md` と `docs/adr/` の記録は、どのチェックアウトからでも合格します。

### `emet skill-path`

`emet skill-path <name>` は、mattpocock-skills のスキルの `SKILL.md` の絶対パスを表示します。スキルが見つからない場合は終了コード 1 で終了します。

### `emet selftest`

CLI 自身のユニットテストを実行します。ソースからのインストールのみで、コンパイル済みバイナリは終了コード 1 で終了し、`emet doctor` を実行するよう案内します。

## 実行、ワーカー、スロット

### `emet claims`

実行のためにチケットを予約します: `emet claims --reserve <ticket> --run <id> --anchor <pid> [--surfaces <glob,...>]`。サーフェスが別の実行のクレームと重なる場合、予約は拒否されます。

- `--extend <ticket> --surfaces <glob,...>`: クレーム、ディスパッチ記録、ワーカーの `.emet/surface.json` に glob を 1 ステップで追加します。`--run <id>` を指定すると、`--force` がない限りクレームはその実行のものでなければなりません。
- `--wait`: `--reserve` または `--extend` と併用し、妨げているクレームが解放されるまで再試行します。9 分後に `124` で終了します。
- `--release <ticket>`: 予約を解放します。
- `--list`: 予約を一覧表示します。
- `--prune [--dry-run]`: 古い予約を削除します。

### `emet slots`

`~/.local/state/emet/slots` にあるホスト全体のプールから、ワーカースロットを取得します: `emet slots --acquire --run <id> --anchor <pid> --ticket <ticket>`。

- `--release --run <id>`: その実行のスロットを解放します。`--acquire`、`--release-index`、`--list`、`--force`、値のない `--ticket` は拒否します。
- `--release-index <index>`: スロットを 1 つ解放します。
- `--list`: スロットを一覧表示します。

### `emet cleanup`

`emet cleanup [--run <id> | --all] [--dry-run] [--force]`。引数なしの場合は、作業がランディング済みの、クローズされた、または終了した実行を回収します。マージ後に `emet cleanup --run <runId>` を実行すると、そのウェーブのブランチ、チケットの予約、ワーカースロットが解放されます。

- `--run <id>`: この実行とその spec のブランチとワークツリーだけを掃除します。
- `--all`: リポジトリ全体のブランチを一掃します。
- `--dry-run`
- `--force`

どのモードでも、PR がブランチの先端コミットでマージされたローカルブランチを、それを保持するクリーンでロックされていないエージェントのワークツリーとともに削除します。`--run` を指定した場合、対象はその実行または spec のブランチだけです。

どのモードも、稼働中のセッションの作業ディレクトリであるワークツリーは削除せず、残して報告します。Claude Code ではセッション一覧が読めない場合、すべてのワークツリーを残します。

ワークツリーを削除する前に、その `.emet/` を git 共通ディレクトリの `.emet/archive/` にコピーし、コピーに失敗した場合はワークツリーを残します。`cleanup` ジャーナルイベントには、削除したすべてのパスとブランチが記録されます。

### `emet lock-reason`

`emet lock-reason --run <id> --ticket <ticket> [--anchor <pid>]` は、ワーカーがブートストラップ時に書き込む `git worktree lock` の理由を表示します。

### `emet launch`

`emet launch <spec-id> --wave <n>`: Claude Code では、ウェーブを `claude --bg` セッションとして開始し、`handoff.launcher` に従って Orca タブを開きます（Codex については [Codex ホスト](#codex-ホスト)を参照）。起動の全体（重複セッションのチェック、`claude --bg`、タブ）を行い、`{ name, id, attach, orcaTab: { opened, reason } }` を表示します。別のセッションで手動でウェーブを起動したいときは、素の `claude --bg` ではなく、これを使ってください。

Orca がデスクトップウィンドウを `blocked` と報告した場合も、`orca terminal create` を試みます。失敗した場合は、メッセージなしでセッションがバックグラウンドに残ります。

### `emet chain`

`emet chain --ticket <id> --spec <id> --wave <n> [gate flags]` は、渡されたゲートフラグで `emet gate` を実行し、判定が `chain` の場合にのみ次のウェーブを開始します。`--wave` は終了したウェーブではなく、起動するウェーブの番号です。ゲートと同じく、ポリシーは[信頼できるベース](../concepts/review-and-gates.md#policy-comes-from-the-trusted-base)から読みます。

起動する前に、準備状況（ホストのメモリの余裕、リポジトリと `/tmp` の空きディスクと inode、`orca` CLI）を確認し、起動後は子セッションが一覧にあることを確認します。それ以外の判定、準備に関するブロッキングの問題（`low-memory`、`low-disk`、`low-inodes`、`orca-unavailable`）、または同じスペックとウェーブの既存セッションがある場合は、理由を表示して何も起動せず、終了コード 1 で終了します。

### `emet status`

`emet status [--spec <id>] [--brief]` は、ウェーブごとの Working / Checking / Ready / Needs-decision を JSON とサマリー行で表示します。`emet status --help` に JSON の説明があります。

- `--spec <id>`: `landing.unit: spec` の場合は `specBranch` を追加します。存在しない spec ブランチは `exists: false` として報告し、終了コードは 0 です。
- `--brief`: 代わりに最大 3 行を表示します。全体の状態、人を待っているもの（あれば）、次のアクションです。

統合されてランディングしたウェーブは `landed: true` となり、実行が停止していても全体の状態には含まれません。

JSON には `sessions: [{sessionId, state, blocked, since, runId}]` も含まれます。これは、このリポジトリの emet が所有する各セッションの、過去 24 時間以内の最新のアテンション状態で、`ended` のセッションは除かれます。`blocked` は `state` が `needs-decision` のとき true で、`since` はその状態になった時刻です。ブロックされたセッションが 1 つでもあれば、アクティブなウェーブがない場合でも、全体の `state` は `needs-decision` になります。サマリー行にはブロックされたセッションの数が示され、`--brief` は人を待っているものの行にそれらを一覧表示します。

### `emet run`

`emet run current [--json]` は、`.emet/phase.json` から読み取った、リポジトリのアクティブな実行（実行 id、スペック、ウェーブ、フェーズ、最終更新）を表示します。アクティブな実行がない場合は `no active run` を表示し、終了コード 0 で終了します。

### `emet memory`

[Engram](https://github.com/Gentleman-Programming/engram) でレッスンを検索し、保存します。

- `emet memory search --json <query> [--limit <n>]`: 以前の実行からのレッスンを検索します。`match_mode: "any"` で検索し（`--limit` の既定は 5、最大 20）、トピックキーが `emet/<repo>/lessons/` で始まるノートだけを残して、`{available: true, results: [{id, topicKey, title, content}]}` を表示します。`content` は 2000 文字に切り詰められます。`<repo>` は、`git remote get-url <repo.remote>` の最後のパスセグメントから `.git` を除いたもので、なければメインワークツリーのベース名です。
- `emet memory save --json --key <spec-<id>|quick-<runId>> --run <runId> --outcome <landed|chained|hold|stop|blocked>`: 標準入力から 1 〜 5 個のレッスンの箇条書き（それぞれ最大 300 文字の `- ` 行）を読み取り、トピックキー `emet/<repo>/lessons/<key>` のノートに `## <runId> — <outcome> (<date>)` セクションとして追記します。ノートがなければ新規作成します。20000 文字を超えたノートは、最も古いセクションから削除されます。`{available: true, saved: true, topicKey}` を表示します。

spec の ID にはハイフンを含められます（`spec-AO-123`）。保存のたびに専用の Engram セッションを登録するため、リポジトリで複数のセッションが稼働していても動作します。

どちらのサブコマンドも、リポジトリのルートで `engram mcp --tools=agent` を起動して Engram と通信します。Engram プラグインは不要です。Engram に `project` を渡すことはありません。

終了コード: `2` は使い方の誤りです（サブコマンドがない、クエリがない、箇条書きがない、箇条書きが 5 個を超える、300 文字を超える箇条書きがある、不明な outcome、不正なキー）。Engram に関する問題（PATH にない、ハンドシェイクの失敗、ツールエラー、タイムアウト、不正な JSON）は、すべて `0` で終了します。

- ハンドシェイクに成功する前の出力は `{available: false, reason}` です。
- 成功した後は、`search` では `{available: true, results: [], reason}`、`save` では `{available: true, saved: false, reason}` です。
- `memory.enabled: "off"` は `{available: false, reason: "memory.enabled is off"}` を表示し、何も起動しません。[`memory`](configuration.md#memory) を参照してください。

### `emet insights`

[イベントジャーナル](../concepts/attention-and-journal.md)を読み、実行を起点（人か自動か）別に、ゲートの判定を判定と理由別に、実行ごとの人間の介入、起動の結果、クローズされたチケットを報告します。読めない行はスキップされ、数えられます。ジャーナルが空、またはない場合は、ゼロのレポートを表示して終了コード 0 で終了します。

- `--since <iso|7d|30d>`
- `--repo <path>`
- `--all`
- `--json`
- `--mark-baseline`: ベースラインを追記します。`--all` を指定しない限り、以降のレポートはそれより後のイベントだけを対象にします。
- `--audit`: 失敗したコマンド、プルリクエストが未マージのプロモーション、手動で起動したウェーブ、待ち時間を追加します。

すべての `emet` コマンドは、コマンド、終了コード、エラーコード、所要時間、実行、spec を含む `command.end` イベントを追記します。終了コード 0 の `guard` 呼び出しは記録しません。

### `emet usage`

セッションの使用量を報告します。トランスクリプトが同じ API メッセージを複数行に繰り返していても、1 回だけ数えます。

- `--session <id>` または `--file <path>`
- `--stalled [--minutes N]`: 停止したワーカーを一覧表示します。
- `--project-dir <path>`

### `emet handoff`

`emet handoff --check [path] [--expect-skills a,b] | --render <path>` は、ワーカーの `.emet/handoff-<ticket>.md` ノートを検証または描画します。

- `--check [path]`: ノートを検証します。パスを省略すると唯一の `.emet/handoff-*.md` を使います。チェックに失敗すると、記入するテンプレートを表示します。チェックに通り、`missing` リストが空でない場合は `missing skills: …` を表示します。
- `--expect-skills a,b`（check のみ）: `loaded` リストにも `missing` リストにもない、指定したスキルごとにチェックを失敗させます。
- `--render <path>`: ノートを描画します。

セクションは `key:` 行または `## Key` 見出しで始まり、`state` は最初の行だけを読みます。

ノートには `skills:` セクションを含めることができ、`skills: none` または `skills: loaded: a, b; missing: c` と書きます。`; missing: c` は省略できます。`skills: loaded: a, b` は `missing` リストが空であることを意味します。この短縮形には名前が少なくとも 1 つ必要で、`missing:` を含めることはできません。名前にはプラグインの接頭辞を付けられます（`mattpocock-skills:tdd`）。このセクションが必須なのは `state` が `done` のときだけで、それ以外の値はチェックに失敗します。

### `emet metrics`

`emet metrics --run <id> | --spec <id> [--json]` は、セッションのトランスクリプトから、ワーカーごと、ウェーブごと、および実行または spec 全体のトークン、API 換算コスト、経過時間を報告します。チケットごとに見積もったコンテキスト予算と、各ワーカーが実際に使った量の比較も行います。その要約は実行の最終レポートの末尾に載ります。ロール(coordinator、worker、reviewer)ごとの内訳も出します。コーディネーターとレビュアーの使用量は実行の時間枠に切り詰められ、各 API メッセージは 1 回だけ数えます。

- `--run <id>`: 1 つの実行。
- `--spec <id>`: spec のすべてのウェーブ実行。
- `--json`: `spec`（指定した実行または spec の合計）、`wave`、`role`、`worker`、`missing`、`unavailable` を出力します。

経過時間は原因別の `byCause` に分けられます。原因は、実装、レビュー、修正ラウンド、CI と E2E の待ち、クレームやスロットの待ち、人の待ち、アイドルです。この内訳には Claude Code のトランスクリプトが必要です。データのない数値は省略し、ゼロとして表示することはありません。

トランスクリプトのないチケットは `missing` に列挙されます。`tickets.json` がない場合やトランスクリプトが 1 つもない場合、コマンドは終了コード `1` になります。

### `emet ask`

ワーカーのメールボックスです。コーディネーターに質問するか、返信を待ちます。

- `--run <id>`
- `--ticket <ticket>`
- `--body <text>`: 質問を送信します。
- `--wait <n>`: 返信を待ちます。
- `--slice <seconds>`

`--wait` の場合、終了コード `0` は返信あり、`3` はスライスのタイムアウト、`4` は期限切れです。

### `emet inbox`

`emet inbox --run <id>` は、未回答のワーカーの質問を JSON で一覧表示します。

### `emet reply`

`emet reply --run <id> --ticket <ticket> --id <n> --body <text>` は、ワーカーの質問に回答します。

## 計画、レビュー、ランディング

### `emet promote`

`emet promote --spec <id> [--dry-run] [--no-promote] [--hold]` は、[`handoff.afterSpec`](configuration.md#handoff) に従った after-spec ステップです。

- `--dry-run`: プルリクエストを開きません。
- `--no-promote`: ステップをスキップします。
- `--hold`: マーカー `<run dir>/runs/<id>/no-promote` を書き込み、`{"held":true}` を表示します。それが存在する間は、`emet promote --spec <id>` は `skipped` のメモを付けて終了コード 0 で終了し、プルリクエストを開かないため、`--no-promote` はスペックのセッションをまたいで維持されます。

`promote` モードでは、`chore: 🔖 promote develop` というタイトルの `develop` から `main` へのプルリクエストを開くか、すでに開いているものを再利用します。そのチェックを最大 120 分待ち、失敗したチェックをそれぞれ 1 回再実行し、状態が `pass` の場合にのみマージコミットでマージします。その後、`main` に `develop` にない内容がある場合に限り（`develop...main` の比較が変更ファイルを 1 つ以上挙げる場合で、マージコミットだけは数えません）、`main` から `develop` への同期プルリクエストを開き、同じ方法でチェックを待ち、状態が `pass` の場合にのみ [`pr.mergeMethod`](configuration.md#pr) でマージします。`main` にマージコミットしかない場合、同期プルリクエストは開かれず、`syncReason` がその理由を示します。状態が `fail`、`timeout`、`env-fault` の同期プルリクエスト、またはマージが拒否された同期プルリクエストは開いたままになり、promote の結果が変わることはありません。

プルリクエスト番号、`merged`、`syncPrNumber`、`syncMerged`、`syncReason`、`rule`、`reason` を含む `promote` イベントを 1 件、ジャーナルに追記します。`afterSpec` はルールのリストにできます。その場合、`develop` をプロモートしたときに含まれるパスからモードが選ばれ（[`handoff.afterSpec`](configuration.md#handoff) を参照）、`git fetch` または `git diff` が失敗すると、プルリクエストを開く前にコマンドが終了コード 1 で終了します。

表示される結果には次が含まれます。

- `rule`: 一致したルールのインデックス。文字列形式の場合や一致がない場合は `null`。
- `reason`。
- `syncPrNumber`: 同期プルリクエストが開かれなかった場合は `null`。
- `syncMerged` と `syncReason`: 同期プルリクエストが開いたままになった理由を述べる文。そうでなければ `null`。
- `deployCheck: { run, reason }`: コーディネーターが `emet deploy-check` を実行すべきかどうかを示します。
- `failedChecks`: プロモーションのプルリクエストで失敗したチェック。
- `error`: プロモーションまたは同期を例外で止めたもの。`failedChecks` とともに `promote` ジャーナルイベントに記録します。

`release` モードでは何もマージせず、リリースのプルリクエストは人に任せます。`afterSpec` が `none` の場合、`--no-promote` の場合、スペックが保留中の場合、またはスペックの最後のウェーブが開いたまま、またはフラグが立ったままの場合は、`skipped` のメモを付けて終了コード 0 で終了します。クリーンな最後のウェーブの後も実行されるため、結果には `deployCheck` の判定が含まれます（トランクが `main` の場合、デプロイチェックはモードに関係なく実行されます）。CI が `pass` でない場合は何もマージせず、終了コード 1 で終了します。

### `emet deploy-check`

`deploy.check.command` を、終了コード 0 になるまで、最大 `retries` 回または `timeoutSeconds` まで、試行の間に `intervalSeconds` 待ちながら実行し、`attempts` とともに `state: ok | failed | timeout` を表示します。

- `--json`

終了コードは `0` が ok、`1` が failed、`3` が timeout です。`deploy.check` が設定されていない場合は、`skipped: "no deploy check configured"` を付けて終了コード 0 で終了します。コーディネーターは、`emet promote` の結果で `deployCheck.run` が true の場合にのみ実行します。[`deploy`](configuration.md#deploy) を参照してください。

### `emet surfaces`

`emet surfaces --check <file.json | ->` は、ウェーブ内のチケット間で、許可されたサーフェスの glob が重複している場合に拒否します。

### `emet assess`

`emet assess --base <ref> --head <ref> [--run <id>]` は、差分を `passive`、`medium`、`high` に分類し、ティア、理由、推奨されるレビュアーのモデルとエフォートを JSON で表示します。[モデルとエフォート](../../README.md#models--effort)と [`review`](configuration.md#review) を参照してください。設定は信頼できるベースから読みます。

emet の設定、`.gitattributes`、ホストの設定やフック、エージェント向けの標準ファイル、lint・型・テストの設定、`package.json` のスクリプトを編集する diff は `high` です。テストを削除する、skip や only のマーカーを追加する、追加より多くのアサーションを削除する diff も同じです。

- `--run <id>`: 段階をゲート用に `.emet/runs/<run-id>/assess.json` へ記録します。この記録はこのフラグを指定した場合にだけ書き込まれます。
- `--quick`: JSON に `"quickRejected": true|false` も含まれ、ティアが `high` の場合はコマンドが終了コード 1（**Quick run** の **Stop**: 自動マージなし、PR は開いたまま）、それ以外は 0 で終了します。`--quick` がない場合、出力と終了コードは変わりません。

JSON には 2 つの判定も含まれます。

- `browserVerify: { run, reason }`: `run` が `true` になるのは、ティアにレビュアーがいて、[`verify.browser`](configuration.md#verify) が設定されていて、`agent-browser` バイナリが PATH 上にあり、`paths` が設定されている場合は変更パスが一致するときだけです。そうでなければ、`reason` が最初に満たされなかった条件を示します。
- `dualReview: { run, reason }`: `run` が `true` になるのは、ティアが `high` で、`agentHost` が `claude` で、[`review.dual`](configuration.md#review) が `off` でなく、`codex` バイナリが PATH 上にあるときだけです。そうでなければ、`reason` が最初に満たされなかった条件を示します。

### `emet land`

`emet land --spec <s> --branch <integration> --tickets <id,...>` は、統合ブランチをローカルのトランクにマージします（`landing.mode` が `merge`）。CI の代わりに `commands.selfCheck` が使われ、何もプッシュされません。ポリシーはチェックアウトではなくローカルの trunk から読みます。

- `--allow-irreversible`: [`landing.holdIrreversible`](configuration.md#landing) が `true` の間、マイグレーションやデータを破壊する SQL をマージするのに必要です。

### `emet spec-branch`

`emet spec-branch ensure|integrate|status|sync|land|abandon --spec <id>` は、`landing.unit: spec` のスペックブランチ `spec/<id>` を管理します（[`landing`](configuration.md#landing) を参照）。いずれも JSON を表示します。

- `ensure`: トランクからブランチを作成し（冪等）、`.emet/specs/<id>/branch.json` を書き込みます。現在のチェックアウトで別の spec のブランチがチェックアウトされている場合は拒否します。
- `integrate --wave <n> --branch <integration> --tickets a,b`: ウェーブブランチを `--no-ff` とトレーラー `Emet-Wave` および `Emet-Tickets` 付きで `spec/<id>` にマージし、ウェーブを記録し、`spec.integrate` を追記します。`landing.pushSpecBranch` が true の場合は、PR を開かずにブランチをプッシュします。
- `status`: `branch`、`tip`、統合済みのウェーブとチケット、`behindTrunk` を表示します。ブランチが存在しない場合は `exists: false` を終了コード 0 で表示します。ウェーブが欠けている場合はトレーラーから `branch.json` を再構築します。
- `sync`: トランクをブランチにマージします。リベースはせず、競合した場合は中止してパスを一覧表示し、ゼロ以外で終了します。
- `land [--partial]`: 同期したうえで、`pr` モードではブランチをプッシュし、チケットごとに `Closes` の行を付けた PR を 1 つ開き、そのチェックを待って、`landing.specMergeMethod`（既定はマージコミットで、`pr.mergeMethod` は無視されます）でマージします。`merge` モードでは、`--no-ff` でローカルのトランクにマージし、プッシュは行いません。`spec.land` を追記します。ポリシーは trunk から読みます。そこが `pr.autoMerge: false` の場合や、[取り消せない変更](../concepts/landing.md#irreversible-changes-wait-for-a-person)がある場合はマージしません。
- `abandon --force`: `abandoned/spec-<id>` にタグを付け、ブランチを削除し、`spec.abandon` を追記し、ローカルトラッカーの統合済みチケットを `ready-for-agent` に戻します。`--force` がない場合は拒否します。

`integrate`、`sync`、`land` は、別のクリーンなワークツリーが `spec/<id>` を保持していても動作し、そのワークツリーは fast-forward されます。プッシュに失敗すると、マージはローカルにあることと再実行の方法がメッセージで示されます。

`emet tracker frontier` は `branch.json` に載っているチケットをクローズ済みのブロッカーとして数え、`emet status` には `specBranch`（`branch`、`tip`、`integratedWaves`）が加わります。

### `emet spec-merge`

`emet spec-merge --spec <id>` は、スペックの `ADDED`/`MODIFIED`/`REMOVED` の要件デルタを `docs/specs/<area>.md`（`specs.dir`）にマージします。

- `--deltas-dir`: デルタを置くディレクトリを表示します。

`specs.enabled` がオンの場合、コーディネーターはデルタを書き込み、最後のウェーブの統合ブランチで、そのレビューの前にスペックごとに 1 回実行し、結果をコミットします。何かを書き込む前に、すべてのエリアをチェックします。競合がある場合、またはシナリオを失う要件がある場合は、終了コード 1 で終了し、すべてのファイルに手を付けません。`specs.enabled` がオフの場合は何もマージせず、終了コード 0 で終了します。

### `emet map`

`emet map [--refresh]` は、既存のコードベースの概要（スタック、構造、規約、テスト、ホットスポット）を `docs/agents/codebase.md`（`map.path`）に書き込み、作成元のコミット SHA を刻印します。同じコミットからは常に同じファイルが生成されます。スタンプだけが変わる場合、ファイルは書き換えません。

- `--refresh`
- `--stale`: HEAD が刻印より先に進んだ場合は終了コード 1 で終了し、その場合は `emet preflight` が警告します。
- `--for <globs>`: チケットの編集サーフェスに一致するセクションだけを表示します。その出力が、ワーカーへの指示に含まれるマップの唯一の部分です。

### `emet guard`

Claude Code の `PreToolUse` フックです。標準入力のフックの JSON を読みます（Codex 形式は [Codex ホスト](#codex-ホスト)の項を参照）。`emet self install` が `~/.claude/settings.json` に組み込みます。無人実行で失敗の引き金になることが知られているいくつかの操作をブロックします（`emet/src/guard.ts` を参照）。

ワーカーのワークツリー内では、`playwright test` と `bun run test:e2e` のような `e2e` パッケージスクリプトも拒否します。E2E はコーディネーターがウェーブ統合時にウェーブごとに 1 回実行します。

Claude Code のワーカーは Bash をバックグラウンドで実行できますが、Codex のワーカーはできません。

## ローカルトラッカー

`tracker.kind: "local"` の場合、スペックとチケットは、メインワークツリーの `.scratch/`（バージョン管理されません）配下の markdown ファイルです。`.scratch/<slug>/spec.md` と `.scratch/<slug>/issues/<NN>-<slug>.md` で、それぞれに `Status:` と `Blocked by:` の行があり、コメントは `## Comments` の下に置かれます。`emet init --tracker local` で設定します。[ADR-0011](../adr/0011-local-tracker-scratch-convention.md) を参照してください。

`landing.mode` は `"pr"`（既定）または `"merge"` で、トラッカーとは独立しています。`merge` モードでは、ウェーブは `emet land` によってトランクへのローカルマージ 1 回でランディングされ、CI の代わりに `commands.selfCheck` が使われ、プッシュは行われません。`landing.unit: "spec"`（既定）では、スペック全体が `emet spec-branch land` で 1 回でランディングされます。`gh` が必要なのは、トラッカーが `github` の場合、またはランディングが `pr` の場合だけです。[ADR-0010](../adr/0010-local-merge-landing.md) と [`landing`](configuration.md#landing) を参照してください。

### `emet tracker`

`emet tracker create-spec|create-ticket|read|frontier|set-state|comment|close` は、`.scratch/` を対象とするローカルトラッカーで、標準出力に JSON を出力します。コーディネーターはこれを通じてスペックとチケットを読み書きします。

#### `emet tracker close`

`tracker.kind: "github"` の場合、`emet tracker close <ticket>... [--pr <n>]` は、各チケット（`CLA-<n>`、`#<n>`、または数字のみ）を `gh issue close --reason completed` でクローズし、その状態を確認して、`closed` または `already-closed` を報告します。`ticket.idPattern` に一致する ID も受け付けます。

- `--pr <n>`: コメント "Landed in #<n>" を追加します。

`closed` または `already-closed` になったチケットの親ごとに、続けて `gh issue view <spec> --json state,subIssuesSummary` を読み取ります。スペックが開いていて、`subIssuesSummary.completed` がゼロでない `total` と等しい場合は、`gh issue close --reason completed` とコメント "All <total> tickets landed." でスペックをクローズし、確認します。

出力には `specs` が加わり、親ごとに `{ spec, outcome, detail? }` が 1 つ入ります。outcome は `closed`、`open`、`already-closed`、`failed` のいずれかです。親のないチケットは何も追加せず、スペックの読み取りやクローズの失敗が、チケットの結果を変えることはありません。チケットまたはスペックが 1 つでも失敗した場合は、残りを処理した後に終了コード `1` で終了します。Linear のチケットは、コーディネーターが Linear MCP を通じて Done であることを確認します。

## PR のランディングとウェーブの連鎖

`landing.unit: "wave"` では 1 ウェーブが 1 つの PR になり、`"spec"` では 1 つの PR が統合されたすべてのウェーブをカバーします。本文にはチケットごとに `Closes #N` の行が 1 つ入り（トラッカーのクローズ用キーワード）、コーディネーターは PR を開くときにチケットを in-review に移します。その後、PR は `pr.autoMerge` に従ってマージされます。ただし、ウェーブにフラグが立っている場合、`autoMerge` が `false` の場合、または CI の修正が尽きた場合は、開いたままになります（その場合、PR には人間の判断を求めるラベルが付きます）。以降のウェーブは、ウェーブ 1 を実行したセッションではなく、それぞれ独自のセッションで実行されます。次に何が起きるかは `pr` と `handoff` のセクションで制御します。[`pr`](configuration.md#pr) と [`handoff`](configuration.md#handoff) を参照してください。

### `emet ci`

`emet ci --pr <n> --wait [--rerun-flakes] [--timeout-minutes <m>]` は、PR のチェックが終了するか、タイムアウト（既定は 30）に達するまでポーリングします。`state: pass | fail | env-fault | timeout`、失敗したチェック、`flakeReruns` を表示し、マージは行いません。

- `--rerun-flakes`: 失敗した各チェックを `gh run rerun --failed` で 1 回再実行します。再実行で通ったチェックは Flake です。
- `--timeout-minutes <m>`

各チェックは最新の実行だけを数えるため、成功した実行に置き換えられたキャンセル済みの実行は失敗ではありません。`pass` は、プルリクエスト自体に作成されたチェックが終わるまで保留されます。チェックが 1 つも登録されない場合は 2 分間保留します。

チェックのない PR は `noChecks: true` の `pass` です。終了コードは `0` が pass、`1` が fail または env-fault、`3` が timeout です。`env-fault` は、`STARTUP_FAILURE` で終わった、または長時間キューに留まったチェックを意味します。コードの失敗ではなく、CI が一度も実行されなかったということです。

## Codex ホスト

これらのコマンドは、Codex のエージェントホスト（`agentHost` が `"codex"`）向けです。[Codex ガイド](../how-to/use-codex.md)を参照してください。

### `emet dispatch`

`emet dispatch --role worker --run <id> --ticket <id> --prompt-file <file> [--model <m>] [--effort <e>] [--root <dir>]`: 予約とスロットを確認したうえで、`.emet/worktrees/agent-<ticket>` を作成し、実行ごとの `CODEX_HOME` オーバーレイを構築して、ワーカーをデタッチされた `codex exec` として開始します。

- `emet dispatch --wait --run <id> --ticket <id> [--timeout <s>]`: 終了するまでブロックし、記録された結果のステータスを表示します。

### `emet review-run`

`emet review-run --run <id> --ticket <id> --package <file> --tier <medium|high|passive> [--browser-verify true|false]` は、`emet review-package` が作成したパッケージに対して、レビュアーを読み取り専用の `codex exec` として実行し、`emet review --findings` 用の指摘 JSON を表示します。`passive` ティアではプロセスを起動しません。

- `--browser-verify true|false`: 既定は `false` です。`true` の場合、プロンプトは Browser 軸で終わり、`--session review-<run>` が `--run` から埋められるため、Codex のレビュアーも Claude のレビュアーと同じように UI を検証します（`emet assess` が `browserVerify.run: true` を表示したときに渡します。[`verify`](configuration.md#verify) を参照）。このフラグがない場合、プロンプトは変わらず、`true` か `false` 以外の値は、使い方の行を表示して終了コード 2 で終了します。
- `--coverage-out <file>`: Codex のレビュアーの Coverage の判定も、JSON 配列として `<file>` に書き込みます（標準出力には引き続き指摘だけが出ます）。レビュアーが 1 つだけ動く Codex ホストで使います。

指摘には、`emet review` の項で説明する任意の `s` と `userOption` フィールドを含めることができます。

### Codex での `emet launch`

`emet launch <spec-id> --wave <n>` は、`$emet:run --dispatch <spec>` を実行する、デタッチされた `codex exec` を開始し、そのスレッド id を記録します。Orca タブは開かれず、`codex exec resume <id>` でセッションを続行できます。

### Codex での `emet guard`

`EMET_AGENT_HOST=codex` の場合、`emet guard` は Codex のフック入力を読み、`apply_patch` のパスを `.emet/surface.json` と照合し、プロンプトの行 `approve <id>` が来るまで承認ゲートを閉じたままにします。ワーカーの worktree ではバックグラウンドの Bash を拒否します。

## ゲートと記録

フェーズは、チケットが完了したか、マージできるか、再試行する価値があるかを自分では判断しません。ディスク上の記録を読んで判定を表示する CLI コマンドを呼び出します。実行の記録はワーカーのワークツリーではなく、メインのチェックアウトの `.emet/runs/<run-id>/` にあります。レビュー台帳は git 共通ディレクトリの `.emet/review/` にあるため、すべてのワークツリーで共有されます。以下のコマンドはパイプラインの順に並んでいます。

### `emet validate`

承認の前に、`emet validate` が計画の検証を行います。次の 3 つの入力のいずれかを受け付けます。

- `--file <plan.json>`: spec の本文とチケットを 1 つのファイルにまとめたもの。
- `--file <spec.md> --tickets <tickets.json>`: markdown の spec ファイル。Linear のリポジトリでも使えます。
- `--spec <id> --tickets <tickets.json>`: トラッカーから spec を読み込みます。

次の点を確認します。

- すべての `S#` が少なくとも 1 つのチケットでカバーされ、受け入れシナリオがあること。
- すべてのチケットが少なくとも 1 つの `S#` をカバーしていること。
- 編集サーフェスがウェーブ内で互いに素であること。
- 依存関係の循環がないこと。
- [`validate.coupledSurfaces`](configuration.md#validate) がある場合、ペアの `source` に触れるチケットが、その `dependents` に触れるチケットより前のウェーブにあると、`coupled-surface-split` エラー（終了コード 1）。
- 空のチケットリストは、`S#` の項目の有無にかかわらず `no-tickets` エラー（終了コード 1、"plan has no tickets; write one folded ticket"）です。すべての `S#` をカバーする、`folded: true` のチケットが 1 つのプランは通過します。

`emet preflight` は、承認済みのプランに対してこれを再度実行します。

### `emet approve`

承認: `emet approve --run <id> --spec <file> [--tickets <file>]` は、spec とチケット一覧のハッシュを含む `approval.json` を書き込みます。どちらもファイルパスで、`--tickets` の既定値は実行の `tickets.json` です。`emet validate` が拒否する内容であれば何も書き込みません。その後いずれかが変わった場合、ディスパッチは拒否します（`--check`）。

- `--quick`: `"mode": "quick"` も書き込み、その実行のランディング単位が `wave` になります。指定しない場合、このフィールドはなく、古い記録でも `--check` は通ります。

### `emet materialize-log`

チケットの作成: `emet materialize-log --run <id> --record/--lookup` は、作成された各チケットの ID を、作成された直後に保存するため、中断された実行が重複を作ることはありません。

### `emet results`

ワーカーの完了: `emet results --run <id> --write/--read <ticket>`。ワーカーはローカルの結果ファイル（`DONE`、`DONE_WITH_CONCERNS`、`BLOCKED`、`NEEDS_CONTEXT` のいずれかと、`Risk:` の行）を書きます。トラッカーに書き込むのはコーディネーターだけです。ワークツリーの引き継ぎノートが `handoff --check` に通らない間、`DONE` と `DONE_WITH_CONCERNS` の結果は拒否されます。

### `emet verify`

各ワーカーの後に: `emet verify <ticket> --run <id>` は、ディスパッチ時のベースラインより先にコミットがあること、変更されたすべてのパスがチケットの編集サーフェスの内側にあること、ハンドオフノートが `handoff --check` に通ること、`commands.workerScopedSuite` が通ることを確認します。レビューとマージは、通過の記録がないチケットを拒否します。

### `emet self-check`

`emet self-check [--json]` は、[`commands.selfCheck`](configuration.md#commands) の各項目を 1 回実行して終了を待ちます。失敗だけをそれぞれの末尾の行とともに表示し、完全なログ `.emet/self-check.log` のパスも示します。すべて成功すると `0`、失敗があると `1`、何も実行されなかった場合は `2` で終了します。

### `emet review-package`

レビューの入力: `emet review-package <base> <head> --out <file>` は、レビュアー向けに差分をまとめます。レビュアーはそれをファイルパスとして受け取ります。範囲が空、または base の子孫でない場合は、終了コード 3 で終了します。削除されたファイルは本文を含めず、ヘッダーだけを表示します。

- `--per-ticket`: コミット本文の `Refs:` 行が示すチケットごとに 1 つのパッケージを書き出し、チケットを示さないコミット用にもう 1 つ書き出します。このとき `--out` はディレクトリです。

### `emet review`

レビュー: `emet review --ticket <t> --findings <file>` は、指摘の台帳を保持し、トリアージの順序（`intent_gap` → `bad_plan` → `patch` → `defer`）とラウンドの上限を強制します。

- `--base <ref>`: 最初のラウンドで `<ref>` を sha に解決して保存します。以降のラウンドはそれを再利用し、異なる sha を渡すと、保存されているものを示して終了コード 2 で終了します。差分 `<base>..HEAD` が追加も変更もしていない行への指摘は `preexisting: true` で保存され、`emet gate` はそれをブロッキングとして数えません。
- `--head <ref>`: 差分とカバレッジの根拠を、`HEAD` と作業ツリーではなく `<ref>` から読みます。
- `--run <id>`、`--spec <id>`: 記録時に台帳とともに保存します。
- `--findings <file>`: 指摘には、任意の `s: "S<n>"`（関係する要件）、`userOption: "S<n>"`、`agreement: "both"` または `"single"` を指定できます。`userOption` の指摘は `(user option)` の要件と矛盾するもので、既存の指摘であっても常にブロッキングであり、`gate.onHold: fix-and-continue` の下では `next: fix-findings` で保留になります。文字列でない `userOption` は終了コード 2 で終了します。
- `--coverage <file or -> [--expect S1,S3]`: Coverage 判定 `{s, verdict, test:{file,name}}`（`verdict`: `met`、`partial`、`unmet`）の JSON 配列を台帳の `coverage` として保存し、以前のものを置き換えます。レビューラウンドは消費しません。根拠のない `met` ごと、および判定のない `--expect` の S# ごとに、指摘 `VG-S<n>`（major、`patch`）を開きます。

  根拠は、ファイルに `test.name` を含む `test`、または、テストでは示せないものについては実在する `evidence` 文字列（`path`、`path:line`、`path:from-to`）です。`test.name` は末端のテスト名でも、`describe` のタイトルで修飾した名前でもかまいません。空のフィールドを持つ `test` は存在しないものとみなします。

  `VG-` の指摘が閉じるのは、後の `--coverage` がそれを生成しなくなるか、recheck の判定で解決される場合だけで、`--findings` のラウンドに含まれないことで閉じることはありません。`{coverage, open}` を表示し、開いている指摘がある間は終了コード 1 になります。テストは実行しません。

- `--merge <a.json> <b.json>`（`--ticket` なし）: `--findings -` 用に、マージした指摘の配列を 1 つ表示します。2 つの指摘は、`s` を共有するか、行が最大 3 行以内の同じ `file` を共有するとペアになり、ペアは最初のファイルの `id`、より高い重大度、`agreement: "both"` を保持します。ペアにならない指摘は `agreement: "single"` になり、2 つ目のファイルの id が衝突する場合は `X-` を前置します。`userOption` の指摘が捨てられることはありません。
- `--recheck --verdicts <file>`: 修正ラウンドを終了します。開始時に開いていた指摘だけが評価され、指摘が `resolved` になるのは判定を通じてのみで、recheck は `budgets.fixRounds` に数えられます（使い切った場合は、上限を示して終了コード 1）。閉じた指摘だけを挙げる判定は、何も変更しません。
- `--reject <findingId> --why <reason>`: 指摘を `rejected` にします。以後はブロックせず、別に数えられ、再び報告されても無視されます。ユーザーオプションと `intent_gap` の指摘は却下できません。
- `--escalate`: 次のモデルティアに移ります。
- `--rule` と `--rulings`: レポートと PR 本文のための「Rulings I made」を記録し、一覧表示します。`--rulings` は `--ticket <t>`、またはチケットをまとめて集計する `--run <id>` か `--spec <id>` を受け付けます。

### `emet gate`

マージまたはチェーン: `emet gate <ticket> --tier … --ci … --integration …` は、`merge`、`hold`、`chain`、`stop`、`defer` のいずれかを、理由とともに JSON で表示します。verify の記録、未解決の指摘、リスクティア、CI、統合スイート、予算を読みます。`hold` には `next` が付きます: `fix-findings`、`rerun-failed-specs`、`rerun-ci`、`report-infrastructure` のいずれかです。[`gate`](configuration.md#gate) を参照してください。`--run` を省略すると、そのチケットのうち cleanup が閉じていない、最も新しくディスパッチされた実行を使います。

ゲートと `emet self-check` は、ポリシーを[信頼できるベース](../concepts/review-and-gates.md#policy-comes-from-the-trusted-base)から読みます。`passive` より上では、ゲートはレビュー対象の `HEAD` のレビュー台帳がない場合や、再確認なしで `HEAD` が動いた場合に保留し、段階は `emet assess` の記録から取ります。

- `--no-record`: 判定をジャーナルに残しません。

ウェーブのブランチが一緒にマージされた後、`commands.fullSuite` が統合ブランチで 1 回実行されます。赤になると、PR と `autoChain` がブロックされます。ゲートはその結果を `--integration` として受け取ります。ゲートが読む予算については、[`budgets`](configuration.md#budgets) を参照してください。`landing.unit: spec` の場合、最後でないクリーンなウェーブは `--integration none` で `chain` できます。`fail` と `pending` は引き続きブロックします。`commands.fullSuite` が設定されていると、最後のウェーブは結果がなければ保留されます。

## 終了コード

終了コードは、すべてのサブコマンドを通じて同じ意味を持ちます。

| コード | 意味                                                                                     |
| ------ | ---------------------------------------------------------------------------------------- |
| `0`    | クリーン。                                                                               |
| `1`    | 対処すべき指摘。                                                                         |
| `2`    | 設定または使い方のエラー。ツールは実際には実行されていません。不明なコマンドも含みます。 |
| `3`    | 内部エラー。                                                                             |

不明なフラグも終了コード `2` で終了し、そのフラグ名を示します。Ctrl-C は `130` で終了します。

## グローバルフラグ

すべてのコマンドがこれらを受け付けます。各コマンド固有のフラグは `emet <command> --help` で一覧できます。

| フラグ       | 効果                                                                                                                                                          |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--json`     | `{ok, data, error: {code, reason, message, fix, next}}` のエンベロープを標準出力に 1 つ表示します。`--help` と `--version` でも同様です。決して質問しません。 |
| `--yes`      | 検出された値やデフォルト値をすべて、質問せずに受け入れます。決して質問しません。                                                                              |
| `--no-input` | 決して質問しません。必須の値が欠けている場合は、フラグ名を示して終了コード `2` で失敗します。`--yes` より優先されます。                                       |
| `--no-color` | ANSI カラーを無効にします。カラーは `NO_COLOR`、`FORCE_COLOR`、`TERM=dumb`、各ストリームが TTY かどうかにも従います。                                         |
| `--verbose`  | 想定外のエラーのスタックを表示します。指定しない場合、エラーにスタックトレースはありません。                                                                  |
| `--help`     | コマンドの使い方を表示します。                                                                                                                                |

`emet --version` はバージョンを表示し、`emet --version --json` は `{"ok": true, "data": {"version": ...}, "error": null}` を表示します。`--json` の下で失敗したコマンドは、通常の終了コードで終了し、`ok: false` を表示します。そのエラーには、安定した `reason`、実際の `message`、そして実行すべきものを示す `{command, argv}` エントリのリスト `next` が含まれます。コマンドが標準出力に出したものは、エンベロープの `data` になります。

### モード

モードという 1 つの判定が、すべてのコマンドに、質問してよいか、どの形式で出力するか、カラーを使うか、同意をどう扱うかを伝えます。コマンドが自分でターミナルを調べることはありません。最初に当てはまるルールが優先されます。

1. コマンドラインの `--yes`、`--no-input`、`--json`: 非対話型。
2. `CI` が設定されている: 非対話型。
3. `CLAUDECODE`、`CODEX_SANDBOX`、`CODEX_THREAD_ID`、`CODEX_CI`、`AI_AGENT` のいずれかでエージェントが検出された: 非対話型。
4. stdin または stderr が TTY ではない: 非対話型。
5. それ以外: 対話型。

非対話型のモードではプロンプトは決して実行されず、すべての質問にフラグがあるため、スクリプトやエージェントが答えられます。`ACCESSIBLE=1` は、再描画されるプロンプトを番号付きの行プロンプトに置き換えます。stdin が閉じられている場合はキャンセルとして扱われます。Ctrl+C または Escape でキャンセルすると、何も書き込まず、ターミナルを復元して `130` で終了します。

### エラー

エラーは最大 8 行で、スタックトレースなしで表示されます。`✗ <what failed>`、原因、そして実行すべきものを示す `Try:` です。使い方のエラーは `2` で終了し、値を取るフラグに値がない場合（`--tracker`）も含みます。スタックを見るには `--verbose` を指定します。

```text
✗ emet init: --tracker must be one of linear|github|local, got "nope"
Try: Run `emet init --help` for the accepted flags.
```

### バナー、カラー、お知らせ

対話型ターミナルでは、バナーは stderr に表示され、エラーの前や `--json` の下では決して表示されません。`emet --help | cat` はバナーも ANSI コードも表示しません。ステータス行は 1 組の記号を使います。`✓ ✗ ! ↑ ◇ ◆`。

より新しいリリースが分かっている場合、`emet` はコマンド自身の出力の後に、stderr に 1 行のお知らせを表示します。表示されるのは、対話型ターミナルを使う人間に対してのみで、エージェント配下、`CI`、`--json` の場合には表示されず、1 日に最大 1 回です。`emet self update` を実行するよう促し、ステージング済みの更新とそれを止めているスロットを示し、プラグインのインストールでは表示されません。`EMET_NO_UPDATE_NOTIFIER=1` で無効になります。確認は答えをキャッシュし、ネットワークを待つことはありません。

## 環境変数

ユーザー向けの変数です。変数が設定されている場合は、対応する設定値を上書きします。

| 変数                          | 効果                                                                                                                                                                                                     |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EMET_SKIP_DEPENDENCY_CHECKS` | `EMET_SKIP_DEPENDENCY_CHECKS=1 emet preflight` は、その 1 回の実行に限って、依存関係のブロックを警告に格下げします。自分のシェルで設定し、コーディネーターが無人で実行するものには設定しないでください。 |
| `EMET_MAX_LIVE_WORKERS`       | [`concurrency.maxLiveWorkers`](configuration.md#concurrency) を上書きします。正の整数または `auto` を受け付けます。                                                                                      |
| `EMET_RUN_IDLE_THRESHOLD_MS`  | [`concurrency.runIdleThresholdMs`](configuration.md#concurrency) をミリ秒で上書きします。                                                                                                                |
| `EMET_STATE_DIR`              | ホスト全体の状態ディレクトリで、ワーカースロットのプールを保持します。解決順序は `$EMET_STATE_DIR`、次に `$XDG_STATE_HOME/emet`、次に `~/.local/state/emet` です。                                       |
| `EMET_MEM_RESERVE_GIB`        | 空けておく必要があるメモリの余裕（GiB）。利用可能なメモリがこれを下回ると、取得は拒否されます。既定は 8 です。`auto` のワーカー上限にも使われます。                                                      |
| `EMET_MEM_PER_WORKER_GIB`     | `maxLiveWorkers` が `auto` のときに、ワーカーごとに想定するメモリ（GiB）。既定は 2 です。ワークツリーごとにブラウザ駆動の E2E スイートを動かすような、重いワーカー構成では引き上げてください。           |
| `EMET_CPU_OVERSUBSCRIBE`      | `auto` のワーカー上限に使う CPU の倍率。既定は 1 です。                                                                                                                                                  |
| `EMET_NO_UPDATE_NOTIFIER`     | `EMET_NO_UPDATE_NOTIFIER=1` は、より新しいリリースがあることを知らせる 1 日 1 回のお知らせを無効にします。                                                                                               |
| `ACCESSIBLE`                  | `ACCESSIBLE=1` は、対話型のプロンプトを、再描画のない番号付きの行プロンプトに置き換えます。                                                                                                              |
| `EMET_AUTO_UPDATE`            | `EMET_AUTO_UPDATE=0` は `emet self update --auto` を無効にします。ネットワーク呼び出しなしで終了コード 0 で終了します。`emet self update --auto off` と同じです。                                        |
| `EMET_AGENT_HOST`             | `codex` にすると、`emet guard` が Codex のフック入力を読みます。Codex のフックが設定するもので、Claude Code では未設定のままにしてください。                                                             |

`auto` の上限は `clamp(min(cpuCount × EMET_CPU_OVERSUBSCRIBE, floor((memTotal − EMET_MEM_RESERVE_GIB) / EMET_MEM_PER_WORKER_GIB)), min, max)` です。従来の `FORGE_*` の名前も引き続き読み込まれ、両方が設定されている場合は `EMET_*` が優先されます。
