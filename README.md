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

hookは危険な操作や手順の抜けをツールの実行前後で止めます。止める対象の例は秘密情報を含むpush、レビューの記録がないpush、CodeRabbitの指摘を確認していないmerge、`--force-with-lease`のない強制pushです。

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

`suppression-gate.js`は、警告、エラー、変異を抑制するコメントやアノテーションを、コードのファイルに新しく書く操作を止めます。対象は`eslint-disable`、`Stryker disable`、`@ts-ignore`、`# noqa`などです。Edit、Write、MultiEditでは書いた後のファイルを調べます。`git commit`ではそのcommitに入る変更を調べ、`-a`や`-p`やパスの指定があれば作業ツリーの変更も読みます。止めるのはファイルごとに、どれかの種類の印の出現数が増えたときです。既にある抑制を消す、動かす、字下げを変える変更は止めません。Bashの`sed`やヒアドキュメントで書いた印は、書いた時点では止めず、commitの時点で止めます。既にある印の中身だけを広げる書き換えは、出現数が変わらないので止めません。値を取るオプションを省略形で書くと、作業ツリーまで読んで止めすぎることがあります。`git add -f .`で大きなignore済みのディレクトリを取り込むと、読む時間が延びます。gitの別名を使ったcommitは調べません。`cd`や`export GIT_DIR`で読む先を変えたcommitでも、ゲートが読むのはhookの作業ディレクトリのリポジトリです。そのため移った先の印を見逃し、元のリポジトリの印で止めることがあります。

push、commit、mergeのゲートは、コマンド文字列に含まれる語で判定します。ゲートの目的はAIが普段の操作で犯す誤りを止めることです。そのため、引用符やバックスラッシュで語を分割したり、変数に入れたりする意図的な回避までは防ぎません。

## インストール

Node.jsが必要です。[Node.jsの公式サイト](https://nodejs.org/en/download)の手順でインストールしてください。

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

### bypassモードで使う

loomは確認を省くbypassモードで使う前提です。既定のモードは`~/.claude/settings.json`で指定します。

```json
{
  "permissions": {
    "defaultMode": "bypassPermissions"
  }
}
```

bypassモードではauto modeの判定役が外れますが、hookとdenyルールは操作を止められます。そこで`bypass-guard.js`が、判定役に代わって次の操作を止めます。

- gateの記録の置き場に触れるBash、Edit、Write、NotebookEdit（置き場は`~/.claude/plugins/data/loom-*/`と`~/.claude/state/`）
- `--force`か`-f`を含むpush、`+`で始まるrefspecのpush、`--mirror`のpush（`--force-with-lease`だけなら通します）
- `git reset --hard`と`git clean -f`

置き場はパスとコマンドの文字列で判定するので、読むだけのBashでも止まります。置き場に展開されうるglob（`~/.claude/state*`など）も止めます。ほかのゲートと同じく、途中の段のglob、波括弧、引用符で名前を割る書き方のような意図的な回避までは防ぎません。読むときはRead、Grep、Globの道具を使ってください。

置き場の`review-rounds/`だけは、利用者の許可を写すときに限って書き換えを通します。レビューの上限は根本原因を書いた依頼なら2回まで自動で1つずつ上がり、依頼文に「push範囲」か「push range」と書いたpush前の必須のsecurity-reviewerなら別に3回まで上がります。その先を上げられるのは利用者が「あと2ラウンド続けてよい」のように自分で打った発言だけで、選択肢の画面の答えや入力の提案を受け入れた文は数えません。エージェントがその発言を丸ごと`grantedBy`に写す決まりです。写しが「ラウンド」か「上限」を含み、会話の記録にある利用者の発言と一致するかは、`bypass-guard.js`が確かめます。

`bypass-guard.js`が扱わない形は次のとおりです。どれも起こる見込みが低く、扱うと判定が複雑になるため、範囲から外しています。

- 判定から漏れる形 `$(...)`の中の操作、`--config-env`や`--mirror`の省略形で強制を指す形、pushでのrefの削除（`--delete`、`--prune`、`:ref`）、置き場の親ディレクトリごとの削除、1MBを超える入力、Monitorの道具で動かすコマンド
- 許可の扱い 同じ許可の使い回し、上げる上限の大きさ、JSONに`grantedBy`が2つある形
- 止めすぎる形 dry-runを含む強制の指定（`git clean -nf`）、`\uXXXX`で書いた許可、会話の記録の書き込みが遅れたときの許可

bypassモードでもdenyルールが操作を止めることは、[Claude Codeのpermission modesの公式ドキュメント](https://code.claude.com/docs/en/permission-modes)に、hookの`deny`も止めることは[hooksのガイド](https://code.claude.com/docs/en/hooks-guide)にあります。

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
- jq `thinking-ingest.sh`と`thinking-recall.sh`が、JSONの読み取りに使います。macOSでは`brew install jq`でインストールできます。詳しくは[jqの公式ダウンロードページ](https://jqlang.org/download/)を参照してください。ないとこれらのスクリプトは動きません。
- DuckDB `thinking-ingest.sh`と`thinking-recall.sh`が、思考の記録を蓄積して検索するために使います。インストール方法は[DuckDBの公式サイト](https://duckdb.org/install/)にあります。ないとこれらのスクリプトは動きません。
- cccc `cccc-gate.js`が、編集した関数の複雑度を測定します。`cargo install cccc-cli`でインストールできます。詳しくは[ccccのREADME](https://github.com/moznion/cccc#readme)を参照してください。ないときは警告を出し、確認を省いて通します。
- uv `slop-gate.js`が、`uvx`経由で`scb-check`と`lizard`を実行します。`curl -LsSf https://astral.sh/uv/install.sh | sh`でインストールできます。詳しくは[uvのREADME](https://github.com/astral-sh/uv#installation)を参照してください。ないときは警告を出し、確認を省いて通します。
- Java `loom-tlc`が、`java`でTLCを実行します。インストール方法は[Adoptiumの公式サイト](https://adoptium.net/installation/)にあります。ないと`loom-tlc`がエラーで終了して判定結果が保存されないため、`pbt-push-gate.js`と`tla-plan-gate.js`が操作を止めます。
- curl `fetch-pdf.sh`がPDFのダウンロードに使います。`loom-tlc`も`~/.cache/loom/`に`tla2tools.jar`がないときに、`tlaplus/tlaplus`のReleaseからダウンロードするために使います。ダウンロードしたファイルはloomに記載したSHA-256と一致することを確かめてから配置します。多くのOSには最初から入っています。

## loom自体の更新

loomの読み込み元のcloneは常にmainブランチを使います。更新するときは次のコマンドを実行します。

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
