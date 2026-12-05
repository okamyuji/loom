# loom

loomはClaude Codeの作業規約、hook、スクリプト、skillをひとまとめにしたプラグインです。commit、push、mergeの前に手順の抜けを確かめるゲートを備え、日本語の文体チェックとレビュー回数の管理も行います。

## 作業の流れとゲート

設計から実装までの工程はsuperpowersのskillが進めます。loomは各工程間にゲートを置き、前の工程の成果が条件を満たすまで次の工程には進ませません。利用者は設計の承認、実行方法の選択、ブランチの統合方法の選択の3か所で人間としての判断を下します。

```mermaid
flowchart TD
  req[利用者の依頼] --> bs[brainstorming<br>設計書を書く]
  bs --> ok1{利用者が設計を承認}
  ok1 --> tlc[loom-tlc<br>不変条件をTLCで検証]
  tlc --> g1[[tla-plan-gate]]
  g1 --> wp[writing-plans<br>実装計画を書く]
  wp --> ok2{利用者が実行方法を選択}
  ok2 --> sdd[subagent-driven-development<br>タスクごとにTDDで実装しレビュー]
  sdd --> g2[[commitのゲート<br>ponytail-review-gate]]
  g2 --> g3[[pushのゲート<br>security-review-gate<br>gitleaks-push-gate<br>pbt-push-gate]]
  g3 --> fin{finishing-a-development-branch<br>利用者が統合方法を選択}
  fin --> g4[[mergeのゲート<br>coderabbit-merge-gate]]
  g4 --> merged[merge]
```

設計書に不変条件の節がないときは、`tla-plan-gate`は計画の作成を止めません。各skillは依頼プロンプトに登場する言葉に応じて`rules/auto-skill-triggers.md`の表から起動するので、計画を書く段階や実装の段階から使い始めることもできます。要件定義書や基本設計書のような工程の文書は`design-document-quality-gate`のskillが扱い、上の流れとは別に起動します。

## 主な機能

hookは危険な操作や手順の抜けをツールの実行前後で止めます。止める対象の例は秘密情報を含むpush、レビューの記録がないpush、CodeRabbitの指摘を確認していないmergeです。

`ja-style/`は日本語の文章に混じるAI特有の言い回しを検出し、書き換え方を提示します。手動で実行するときのコマンドは`bin/ja-style-check`です。

設計書の品質確認、レビューの進め方、CI失敗の原因調査などは、`skills/`の各skillが受け持ちます。`agents/security-reviewer.md`はpush前のゲートが求めるセキュリティレビュー用のagentで、呼び出し名は`loom:security-reviewer`です。`rules/`には`CLAUDE.md`から読み込む規約を置いています。

## 不変条件のゲート

設計書の「不変条件」の節に、`INV-<n>`のIDを付けて条件を書きます。各条件はTLA+で仕様に書き、モデルチェッカーのTLCで検証します。テストの有無と検証結果が今のコードに対応しているかどうかは、push前の確認の対象です。

仕様ファイルは設計書と同じリポジトリの`docs/tla/`直下に置きます。`.tla`と同じ名前の`.cfg`も必要です。TLA+の識別子には`-`を使えないため、`.cfg`の`INVARIANT`または`PROPERTY`には、`INV-<n>`を`INV_<n>`という名前で書いてください。

仕様の先頭には次の注釈を書きます。パスはリポジトリのルートからの相対パスです。

```text
\* loom-design: docs/superpowers/specs/example-design.md
\* loom-inv: INV-1 INV-2
\* loom-code: src/example.js src/other.js
```

`loom-inv`と`loom-code`には、空白で区切って複数の値を1行に書けます。複数行に分けて書いてもかまいません。

あわせて、`INV-<n>`ごとに、わざと条件を破るように1か所だけ変えた仕様を用意します。置き場所は`docs/tla/<名前>_broken_<n>.tla`と、同じ名前の`.cfg`です。TLA+ではファイル名とモジュール名を一致させる必要があるため、モジュール名も`<名前>_broken_<n>`にしてください。この仕組みは何も検証していない仕様が合格になることを防ぐためのものです。

`loom-tlc <spec.tla>`を実行すると、元の仕様と壊した仕様の両方にTLCをかけます。元の仕様でTLCが違反を検出せず、壊した仕様で`INV_<n>`の違反が検出された場合にだけ、その`INV-<n>`を合格と判定します。判定結果の保存先は`~/.cache/loom/tlc/`です。仕様、`.cfg`、`loom-code`に挙げたファイルのいずれかの内容が変わると、その判定結果は無効になります。

この判定結果は次のゲートが参照します。

- `tla-plan-gate.js`は、設計書のすべての`INV-<n>`について、現在の仕様で合格した判定結果がないときに、`superpowers:writing-plans`の起動を止めます。
- `pbt-push-gate.js`は、`git push`の前に、各`INV-<n>`を名前に含むproperty-based testがあること、判定結果が現在のコードに対応していることを確認します。判定に使った仕様、テスト、`loom-code`のファイルが未コミットのときは、先にコミットするよう促してpushを止めます。対応するライブラリはGoの`pgregory.net/rapid`、TypeScriptの`fast-check`、Rustの`proptest`、Pythonの`hypothesis`です。

`loom:statechart`のskillは、`docs/tla/`の仕様を読み、利用者の操作を矢印、画面に見える状態を箱で表したMermaidの状態遷移図を応答として返します。図はファイルに保存されず、ゲートとしての役割も持ちません。

push、commit、mergeのゲートは、コマンド文字列に含まれる語で判定します。ゲートの目的はAIが普段の操作で犯す誤りを止めることです。そのため、引用符やバックスラッシュで語を分割したり、変数に入れたりする意図的な回避までは防ぎません。

## インストール

Node.jsが必要です。[Node.jsの公式サイト](https://nodejs.org/en/download)の手順でインストールしてください。なお、`bin/sbx`はmacOSの`sandbox-exec`を使うため、macOSでのみ動作します。

loomのリポジトリをcloneし、marketplaceに追加してからインストールします。

```text
git clone https://github.com/okamyuji/loom ~/devs/claude/loom
/plugin marketplace add ~/devs/claude/loom
claude plugin install loom@loom-local --scope user
```

`/plugin marketplace add`と`claude plugin install`の使い方は、[Claude Codeのプラグインに関する公式ドキュメント](https://code.claude.com/docs/en/plugins/install)に書かれています。GitHubから直接インストールする場合のコマンドは`/plugin install loom --marketplace okamyuji/loom`です。

loomは次のpluginを`dependencies`に宣言しています。loomをインストールするとClaude Codeがこれらも自動でインストールします。

- superpowers `superpowers@claude-plugins-official`
- ponytail `ponytail@ponytail`

ponytailは`claude-plugins-official`とは別のmarketplaceで配布されています。そのため、`marketplace.json`の`allowCrossMarketplaceDependenciesOn`に`claude-plugins-official`と`ponytail`を指定しています。ponytailのmarketplaceは、次のコマンドで先に追加しておいてください。

```text
/plugin marketplace add DietrichGebert/ponytail
```

依存の宣言は[plugin dependenciesの公式ドキュメント](https://code.claude.com/docs/en/plugins/dependencies)の書式に従っています。

### `CLAUDE.md`での読み込み

`~/.claude/CLAUDE.md`に、loomの規約を読み込む行を追加します。

```text
@~/devs/claude/loom/rules/CLAUDE.md
@~/devs/claude/loom/rules/auto-skill-triggers.md
@~/devs/claude/loom/rules/common/engineering.md
@~/devs/claude/loom/rules/common/japanese-prose.md
@~/devs/claude/loom/rules/common/ops.md
@~/devs/claude/loom/rules/common/review.md
@~/devs/claude/loom/rules/common/verification.md
```

`@`による読み込みの書式は[Claude Codeのメモリに関する公式ドキュメント](https://code.claude.com/docs/en/memory)で説明されています。

### `sbx`を使うための設定

`bin/sbx`は書き込み先を制限した`sandbox-exec`の中でコマンドを実行します。Claude Codeのsandbox内から呼び出すと`sandbox-exec`が入れ子になり、macOSに拒否されて失敗します。これを避けるため、`~/.claude/settings.json`の`sandbox.excludedCommands`に`sbx *`を追加し、Claude Code側のsandboxの対象から外してください。

```json
{
  "sandbox": {
    "enabled": true,
    "excludedCommands": ["sbx *"]
  }
}
```

この項目は`Bash(...)`の許可ルールと同じ書式で書きます。末尾を` *`にすると引数付きの呼び出しにも一致します。Claude Codeはコマンドの文字列で照合するため、`sbx`を絶対パスで呼び出した場合は一致しません。書式は[Claude Codeのsandboxに関する公式ドキュメント](https://code.claude.com/docs/en/sandboxing#run-commands-outside-the-sandbox-with-excludedcommands)に基づいています。

## 依存するpluginとツール

loomを動かすには次のpluginとツールが必要です。インストールと更新はそれぞれの公式ドキュメントの手順で行ってください。足りないものがあると関係するゲートやskillが動かないか、警告を出したうえで確認を省いて通します。

### plugin

pluginはどれも`claude plugin update <plugin>@<marketplace>`で更新できます。起動中のセッションに更新を反映するには、`/reload-plugins`を実行します。手順は[Keep plugins updated](https://code.claude.com/docs/en/plugins/install#keep-plugins-updated)を参照してください。

superpowers

- 必要な理由 規約とskillはbrainstorming、writing-plans、subagent-driven-development、test-driven-developmentの流れを前提にしています。
- インストール `claude plugin install superpowers@claude-plugins-official`を実行します。`dependencies`に宣言しているため、loomと一緒にインストールされます。
- 更新 `claude plugin update superpowers@claude-plugins-official`を実行します。このmarketplaceは既定で自動更新が有効です。
- ないとき `superpowers:`で始まるskillを使う手順が動きません。

ponytail

- 必要な理由 `ponytail-review-gate.js`は、commitとpushの前に`ponytail:ponytail-review`を実行するよう求めます。
- インストール `/plugin marketplace add DietrichGebert/ponytail`の後に、`/plugin install ponytail@ponytail`を実行します。手順は[ponytailのREADME](https://github.com/DietrichGebert/ponytail#readme)にあります。
- 更新 `claude plugin update ponytail@ponytail`を実行します。このmarketplaceは既定で自動更新が無効なので、手動で更新するか、marketplaceの自動更新を有効にしてください。
- ないとき commitとpushのゲートがレビューの記録を確認できず、操作を止め続けます。

codex（任意）

- 必要な理由 `running-codex-adversarial-review`のskillが、`/codex:adversarial-review`を呼び出します。
- インストール `/plugin marketplace add openai/codex-plugin-cc`の後に、`/plugin install codex@openai-codex`を実行します。Codex本体は`npm install -g @openai/codex`でインストールします。手順は[codex-plugin-ccのREADME](https://github.com/openai/codex-plugin-cc#readme)にあります。
- 更新 `claude plugin update codex@openai-codex`を実行します。
- ないとき このskillだけが動きません。

### 外部ツール

hookとスクリプトが呼び出すツールです。更新はインストールしたときと同じ方法で行います。たとえば、Homebrewでインストールした場合は`brew upgrade <ツール名>`を実行します。

- Node hookとスクリプトの実行に使います。インストール方法は[Node.jsの公式サイト](https://nodejs.org/en/download)にあります。ないとすべてのhookが動きません。
- git hookが差分と履歴を読むために使います。インストール方法は[Gitの公式サイト](https://git-scm.com/downloads)にあります。ないとcommitとpushのゲートが動きません。
- gitleaks `gitleaks-push-gate.js`が、push前に未pushのコミットに秘密情報が含まれていないかを確かめます。macOSでは`brew install gitleaks`でインストールできます。詳しくは[gitleaksのREADME](https://github.com/gitleaks/gitleaks#installing)を参照してください。ないとこのゲートがpushを止めます。
- gh `coderabbit-merge-gate.js`が、merge前にCodeRabbitの指摘の状態を取得します。macOSでは`brew install gh`でインストールできます。詳しくは[ghの公式ドキュメント](https://github.com/cli/cli/blob/trunk/docs/install_macos.md)を参照してください。ないとこのゲートがmergeを止めます。
- jq `post-compact-distill.sh`、`thinking-ingest.sh`、`thinking-recall.sh`が、JSONの読み取りに使います。macOSでは`brew install jq`でインストールできます。詳しくは[jqの公式ダウンロードページ](https://jqlang.org/download/)を参照してください。ないとこれらのスクリプトは動きません。
- DuckDB `thinking-ingest.sh`と`thinking-recall.sh`が、思考の記録を蓄積して検索するために使います。インストール方法は[DuckDBの公式サイト](https://duckdb.org/install/)にあります。ないとこれらのスクリプトは動きません。
- cccc `cccc-gate.js`が、編集した関数の複雑度を測定します。`cargo install cccc-cli`でインストールできます。詳しくは[ccccのREADME](https://github.com/moznion/cccc#readme)を参照してください。ないときは警告を出し、確認を省いて通します。
- uv `slop-gate.js`が、`uvx`経由で`scb-check`と`lizard`を実行します。`curl -LsSf https://astral.sh/uv/install.sh | sh`でインストールできます。詳しくは[uvのREADME](https://github.com/astral-sh/uv#installation)を参照してください。ないときは警告を出し、確認を省いて通します。
- Java `loom-tlc`が、`java`でTLCを実行します。インストール方法は[Adoptiumの公式サイト](https://adoptium.net/installation/)にあります。ないと`loom-tlc`がエラーで終了して判定結果が保存されないため、`pbt-push-gate.js`と`tla-plan-gate.js`が操作を止めます。
- curl `fetch-pdf.sh`がPDFのダウンロードに使います。`loom-tlc`も`~/.cache/loom/`に`tla2tools.jar`がないときに、`tlaplus/tlaplus`のReleaseからダウンロードするために使います。ダウンロードしたファイルはloomに記載したSHA-256と一致することを確かめてから配置します。多くのOSには最初から入っています。
- Python 3 `post-compact-distill.sh`が、ファイル名の接尾辞を生成するために使います。ないときは、固定の接尾辞で動作します。

## loom自体の更新

loomの読み込み元のcloneは常にmainブランチを使います。どのセッションもこのcloneの`rules/`を規約として読み、hookもこのcloneから直接動かすためです。セッションを始めるたびに、`install-main-tree-guard.js`が`scripts/git-hooks/reference-transaction`をこのcloneのhookの置き場（既定は`.git/hooks`、`core.hooksPath`があればその場所）へ複製します。このgitのhookはcloneのHEADをmainから動かす更新（checkout、switch、別のブランチへのrebase、`--orphan`、`branch -m`など）と、mainブランチの削除を止めます。書き換わりかけたファイルは止める前にmainの内容へ戻し、未コミットの変更はそのまま残す作りです。切り替えで書き換わったpathに衝突か未コミットの変更が重なった場合（`git checkout -m`など）と、`git checkout --orphan`でmainと違うpathが残った場合は、hookはファイルを戻さずに戻し方を表示します。HEADの更新がhookを通るのはgit 2.46からなので、それより古いgitでは何も置かずに知らせます。途中で止まったrebaseは`git rebase --quit`で片づけてください。置き場に別のhookがあるときと、置き場がリポジトリの外にあるときは、何も置かずに知らせます。`git -c core.hooksPath=…`のようにhookの置き場を変えて打つコマンドは、この守りを通りません。`git worktree add`で作った別の作業ツリーは対象外なので、loomを変更するときはそこで作業してください。更新するときは次のコマンドを実行します。

```text
git -C ~/devs/claude/loom pull --ff-only
```

新しいセッションを始めるか、起動中のセッションで`/reload-plugins`を実行すると、新しい版が読み込まれます。

`dependencies`に宣言したpluginには、バージョンの範囲を指定していません。そのため、各marketplaceが配布する最新版に追従します。範囲を指定したいときは、`plugin.json`の項目を`{ "name": "ponytail", "marketplace": "ponytail", "version": "~1.2.0" }`の形で書いてください。範囲はそのpluginのgitタグ（`<plugin名>--v<版>`）をもとに解決されます。詳しくは[plugin dependenciesの公式ドキュメント](https://code.claude.com/docs/en/plugins/dependencies#how-a-constraint-resolves-against-tags)を参照してください。

バージョンを指定していない依存pluginは、利用者が次にpluginを更新したときに、そのmarketplaceの最新版へ切り替わります。更新後にゲートが操作を止めるようになったら、そのpluginの変更内容を確認し、必要に応じてloomを修正してください。

## ECCとの関係

loomはECCとは独立したプラグインです。ただし、`skills/`にある技術別の参照文書の多くは、[ECC](https://github.com/affaan-m/ECC)の文書を基にしています。対象のディレクトリとECCのライセンス（MIT）は[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)に記載しています。ECCも併用する場合は、ECCの配布手順に従ってインストールしてください。

## 参考にした考え方

TLA+とproperty-based testingのゲート、および`statechart`のskillは、Lauren Tanの講演「[All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g)」と[pstack](https://github.com/cursor/plugins/tree/main/pstack)の考え方を参考にしています。文章とコードは転載していません。

## ライセンス

MIT
