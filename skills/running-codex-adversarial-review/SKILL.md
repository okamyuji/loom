---
name: running-codex-adversarial-review
description: Use when sending code, a design document, or a Zenn article to Codex for adversarial or mutual review — codexに敵対的レビュー, レビューさせて, codex exec review — or when a Codex review came back bloated with nitpicks or duplicates.
---

# Running a Codex Adversarial Review

## Overview

Codex reviews go noisy when the request has no output contract. The noise is not
Codex being pedantic — it is Codex filling an unspecified output shape.

Measured on one fixture (Zenn article + its Go implementation), 3 reps per arm:

| Prompt | 指摘総数 | blocking率 | 書式のばらつき | 捏造章 |
|---|---|---|---|---|
| その場で書いた敵対的プロンプト | 6 | 100% | — | あり |
| 下のレシピ（初版） | 4 / 6 / 5 | 60% | 2書式に割れる | なし |
| 下のレシピ（現行） | 5 / 5 / 5 | **47%** | 統一 | なし |

The fix is a contract, not a ban list. State the shape the output must have.

## Route first

| Target | Route |
|---|---|
| Git diff (working tree or branch) | `/codex:adversarial-review` — already contracted, use as-is |
| Single file outside a diff (article, design doc) | `codex exec` with the prompt recipe below |
| Anything else | `/codex:adversarial-review` |

Never hand-write a prompt for a case the slash command already covers.

## Prompt recipe for `codex exec`

The prompt has six parts, in this order. Every part is required. Paste the
Japanese lines verbatim — each one was changed in response to a measured failure.

1. **対象と背景** — the file, what it is, who reads it, what stage it is at.

1.5. **範囲の固定（必須）** — レビュアは放っておくと「あるべき姿」を語り、対象が引き受けて
   いない責務まで指摘する。それを直そうとして部品を足すと、足した部品が次ラウンドの指摘に
   なり、際限なく膨らむ。対象自身が宣言している範囲を、プロンプトに書き写して固定する。

```
この対象が引き受けている範囲は次のとおり。
対象内: <対象が主張していること>
対象外: <対象が明示的に「扱わない」と書いていること>

指摘は対象内に限る。対象外の領域について「無い」ことを指摘しないこと。
新しい構成要素（サービス、リソース、コンポーネント）の追加を提案しないこと。
ただし、対象内の主張が現状の構成では技術的に成立しない場合は、その主張が成立しない事実を
指摘してよい。その場合も、追加すべき構成要素ではなく、成立しない理由を書くこと。
```

記事や設計書に「扱わないこと」の節があるなら、そこを丸ごと貼る。無いなら自分で書き出す。
実測（2026-07-26）: この節が無いレビューで、記事が対象外と明記していた運用監視の指摘を受け、
SNS・イベント購読・アラーム・通知を実装に足した。以後3ラウンドの blocking はすべて、その
追加分の欠陥だった。撤去したら指摘も消えた。**規模の膨張そのものが非収束の原因**。

2. **判定の2段** — `note` を作らない。3段にすると最下段が捨て場になり総件数が増える。

```
判定は次の2段のいずれかを付ける。
- blocking … 読者が記事どおりに実装すると実行時に実害が出る、または本文の中心的な主張が実装と反する
- should-fix … 誤解を招くが、実行時の実害には至らない
コード例のビルドが通らない、記述が不正確、証拠が不足している、は should-fix とする。
```

最終行がないと「未使用変数でコンパイルできない」が blocking に居座る。実測で確認済み。

3. **件数上限と指摘の粒度**

```
指摘は個別箇所ではなく誤りの類型として述べること。
同じ類型が当てはまる箇所が他にもある場合、該当箇所の行にすべて列挙する。
1類型は1件として数える。
blocking は最大3件、全体で最大5件。超える場合は影響の大きい順に切り捨てる。
```

7件にすると上限として機能しない（実測: 平均5.0件で頭打ちにならず）。

粒度を「1箇所」から「1類型 + 該当箇所の全列挙」に変える行がラウンド数を減らす。件数上限は
同じでも1件あたりの網羅範囲が広がるため。実測（2026-07-26、CDC/Outbox記事）では、ラウンド2
の4件中2件がラウンド1の修正が生んだ誤り、ラウンド3の1件は「ラウンド1で直した論点が後半の章に
未反映」だった。新規指摘の約半分は前ラウンドの修正が出所で、そこは類型化と横展開で潰せる。

4. **1件あたりの固定スロット** — スラッシュ区切りで列挙しない。Codex がそれを
   行フォーマットとして模倣し、rep ごとに書式が割れる。ラベルを確定文字列で渡す。

```
1件を次の6行で書く。各行は3文以内。行頭のラベルはこの文字列をそのまま使う。
重大度:
該当箇所:
何が壊れるか:
再現または反証の条件:
具体的な直し方:
前提:
不変条件に書かれていない前提（受け付ける入力の範囲、接続や環境の設定、呼び出し側の使い方）に依存する指摘は、前提: の行にその前提を1文で書く。前提に依存しない指摘では 前提: なし と書く。
```

前提の行は依頼文に欄として置く。`~/.codex/AGENTS.md` に同じ規則を書いただけでは、Codex は前提依存の指摘をそのままコード修正に回した（実測 2026-10-12、変更前2回・変更後2回とも）。欄を置くと2回とも前提を書いた。

5. **出口**

```
blocking と should-fix が0件なら「実質的指摘なし」とだけ返す。
依頼した見出し以外の章は作らない。
```

最終行がないと、依頼していない「パネル内の対立と裁定」のような章を作る。

## Invocation

```bash
codex exec --sandbox read-only -C <repo> \
  --add-dir <実装リポジトリ> \
  -o <出力先.md> "<prompt>" < /dev/null
```

Use `-o` for the final message. Capturing with `2>&1` instead mixes the streamed
copy with the final one, and every finding appears twice.

### 実行時間の壁（実測 2026-07-26）

記事1本 + 実装リポジトリの規模で1本あたり数分〜10分かかる。Bashツールの上限は10分なので、
1本ずつフォアグラウンドで走らせるのが唯一確実な形。実測（2026-07-26）で分かった失敗の形:

| 起動の形 | 結果 |
|---|---|
| `run_in_background: true` で codex を直接実行（末尾に `&` を付けない） | **これが正**。10分の壁を受けず、完了通知が来る |
| フォアグラウンド1本、timeout 600000 | 10分以内に終われば成功。超えると打ち切られる |
| 1つのシェルで `&` 2本 + `wait` | 10分で打ち切られる。先に終わった1本だけ残る |
| バックグラウンド実行の中で `nohup ... &` | exit 0 を返すが `-o` のファイルが作られない |

バックグラウンド実行は**完了通知が来るまで結果を確認しない**。途中で見に行くと出力ファイルが
まだ無く、失敗と誤認する（実測で1回誤認した）。`nohup ... &` の形は本当に失敗するが、これも
exit 0 を返すので、判定は常に `-o` のファイルの存在と行数で行う。

記事が別リポジトリの実装を正本として参照する場合、`--add-dir` でその実装を渡す。
渡さないと「記事の主張が実装と反する」を判定できず、blocking が出せない。

If the repo's `AGENTS.md` requires writing a side file (referent table), a
read-only sandbox aborts the review before any findings are produced — the run
returns an apology and zero findings. Add this line to the prompt:

```
対応表は別ファイルに保存せず、本文の冒頭に3行以内で置くこと。
```

Without the row cap the table grows longer than the findings it precedes.

## Handling the result

- Merge findings that share a `file:line` range before reading them.
- Against a previous round, present only what is new. Repeated findings are
  Codex re-deriving, not new evidence.
- Sort into 対応 / 棄却 の2値. 棄却 needs one line saying which premise is wrong.
- **範囲外は棄却する。** 「対象が引き受けていない責務を果たしていない」は、前提が誤っている
  指摘なので棄却でよい（先送りではない）。判定は1つだけ: **その構成要素が無いと、対象が
  すでに主張していることが技術的に成立しないか。** 成立するなら足さない。
  「あった方がよい」「本番なら要る」は足す理由にならない。足したものは検証されないまま
  次ラウンドの指摘になる。
- **書かれていない前提に依存する指摘は、直す前に前提を決める。** 受け付ける入力・環境・呼び出し方のうち、対象が書いていない前提の上でだけ成立する指摘がある。この場合は前提を範囲内か範囲外か決め、対象の前提節に書き足す。範囲外なら、その前提を根拠に棄却し、棄却した指摘の本文と再現条件を添えて最終報告の「範囲外にした前提」に一覧で書く（利用者が事後に覆せるように）。前提を決めずに直すと、次のラウンドで同じ前提の別の穴が本物の指摘として返ってくる。
- 指摘に応じて新しい構成要素を足すときは、足す前にそれを宣言する。1ラウンドで足す構成要素は
  多くて1つ。複数を同時に足すと、どれが次の指摘の原因か切り分けられなくなる。
- **1件を直したら、その誤りの類型で全文を横断検索してから次へ進む。** 指摘された箇所だけ直すと、
  同じ類型の別の箇所が次ラウンドで新規指摘として返ってくる（実測あり）。修正はラウンドを消費する
  ので、1ラウンドの中で類型ごと潰すのが最も安い。
- 修正した文章そのものが次ラウンドの指摘対象になる。修正後は、自分が新しく書いた文を最初に読み返す。

### 修正にもレビュアと同じ立証責任を課す

レビュアには「再現または反証の条件」を書かせているのに、自分の修正を無検証で入れると、その修正が
次ラウンドの blocking になって戻ってくる。実測（2026-07-26、CDC/Outbox）ではラウンド2の blocking
3件中2件が、ラウンド1で自分が入れた修正の欠陥だった。収束しない主因はここ。

1件ごとに次の4つを踏む。踏めないものは修正案が固まっていないということなので、入れない。

| 段 | やること |
|---|---|
| 指摘の検証 | 指摘が本当かを一次情報（コード・公式ドキュメント・実機）で確かめる。レビュアの主張を鵜呑みにしない |
| 修正案の検証 | **入れようとしている修正が正しいことも同じ一次情報で確かめる。** 記憶で書いたAPI名・権限・メトリクス名・既定値は、ほぼ必ずどこかが違う |
| 波及の確認 | その修正が前提にしている挙動が、他の箇所の記述と矛盾しないか。同じ類型を横断検索する |
| 反映後の観測 | 直した結果を観測する。設定なら実機に出た値、コードならテスト。「入れたから直った」は観測ではない |

とくに危ないのが「指摘された部品を別の部品に差し替える」修正。差し替え先の挙動を調べずに置くと、
元の指摘は消えるが新しい欠陥が入る（例: 鳴らないメトリクスでアラームを張る、権限を1つだけ付ける）。

## Round budget

Default 3 rounds, or the number the user stated. Every `codex exec` after an edit
is one round — including a re-review after fixing, a pass after removing a root
cause, and a "just confirming it converged" pass. Announcing 「ラウンドN で収束を
確認します」 is how the loop runs away: that sentence commits you to another round
before you have a budget for it.

件数が0になることは終了条件になりません。上の件数上限は上限であると同時に事実上の
下限として働き、修正した文章そのものが次の指摘対象になるため、3〜5件で漂い続けます。
実測: 「最大3回」の指示に対し 5/4/5/3/3/5/3/4/5/3/5/3/3 と13ラウンド回った (2026-07-26)。

**収束の定義は「blocking 0件」にする。** should-fix は残ってよく、残った分は報告本文に列挙する。
ユーザーが「必ず収束させろ」と言った場合、それを「指摘0件まで」と読むと上限が空文になる。
到達可能な述語に読み替えたうえで、読み替えた内容を先に宣言してから回すこと。

上限に達したら、収束していなくてもそこで止めてユーザーに報告します。報告には各ラウンド
の件数推移、未対応の指摘の本文への列挙、収束しない理由の見立てを入れ、続行の可否を問う。
`scripts/hooks/review-round-budget.js` が強制するので、ブロックされたら回避せず報告に移る。

## Common mistakes

| Mistake | What happens |
|---|---|
| 「粗探しは禁止」とだけ書く | 禁止形は交渉されて効かない。判定の2段と件数上限を出す |
| 重大度を定義せず「重大度を付けろ」 | 全件が最上位になる。実測で blocking 率100% |
| 判定を3段にする | 最下段が捨て場になり総件数が減らない |
| スロットをスラッシュ区切りで列挙 | 区切り文字を行書式と誤読し、rep ごとに書式が割れる |
| ラウンドごとに全件を読み直す | 同一指摘が毎回新規に見え、体感の件数が膨らむ |
