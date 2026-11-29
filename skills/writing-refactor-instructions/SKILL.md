---
name: writing-refactor-instructions
description: Use when planning a refactor across a whole codebase or module set, surveying technical debt, analyzing an unfamiliar repository before changing it, or producing a handoff document (refactor-instructions.md, 引き継ぎ指示書) for a separate model. Not for a single known file, a bug fix, a diff review, or 今すぐ実装して.
when_to_use: >-
  Triggers when the refactor or analysis target is a whole project, a module set, or an unfamiliar
  repository, or when the user names a handoff artifact for Codex or Opus. Does not trigger for a
  single-file or single-function refactor with a known target, for bug fixes, for review of a diff,
  or when the user explicitly asks to implement now.
---

# Writing Refactor Instructions

## Overview

既存コードベースを証拠ベースで読み切り、実装担当モデルが単独で完遂できる `refactor-instructions.md` を作る。

**このセッションでは実装しない。** 成果物は「実装前に確認すべき質問」と「refactor-instructions.md 本文」の2つだけ。
人間がそれを保存して `/goal refactor-instructions.md に書かれたことを完遂しろ` の形で実装担当モデルに渡す。

目的は既存仕様を壊さずに負債を減らし、今後変更しやすい状態にすること。見た目を綺麗にすることではない。

## When to Use

| 発動する | 発動しない |
|---|---|
| プロジェクト全体・モジュール群のリファクタ計画 | 単一関数・単一ファイルの局所リファクタ（対象が確定済み） |
| 技術的負債の洗い出し・棚卸し | バグ修正、機能追加 |
| 未知のコードベースを触る前の解析 | 差分に対するコードレビュー |
| 他モデルへの引き継ぎ指示書の作成 | ユーザーが「今すぐ実装して」と明示した場合 |
| `refactor-instructions.md` の作成・更新 | ドキュメントだけの整備（loom:design-document-quality-gate の領域） |

判断に迷ったら「対象が1ファイルで、壊れる範囲が読み切れているか」を見る。読み切れているなら発動しない。

## Non-Negotiables（この解析セッションの規則）

1. **実装しない。** 書き込むのは `refactor-instructions.md` と質問リストだけ。既存コードは1行も変更しない。
2. **推測を根拠にしない。** すべての事実主張に `file:line` を添える。読んでいないものは「未読」と書く。
3. **「全部リファクタして」を作らない。** フェーズは小さく安全な順に並べ、各フェーズ単独で検証できる形にする。
4. **古いコード＝悪と決めつけない。** 負債の根拠を1行で書けないものは負債表に載せない。
5. **証拠なき大量削除・全面書き換えを指示書に書かない。** 削除は「不要である証拠」とセットのときだけ。
6. **判断できない仕様を勝手に決めない。** Phase 4 の条件に当たったら質問へ回す。

## Phase 1 — 証拠収集

プロジェクトフォルダを読む。**存在しなかったものも証拠として記録する**（「テストがない」は最重要の発見）。

- `AGENTS.md` / `CLAUDE.md` / `README` / プロジェクト固有の指示ファイル
- package・依存関係の設定（`package.json`, `go.mod`, `Cargo.toml`, `pyproject.toml`, `Gemfile` など）
- build / lint / test / typecheck / CI 設定（`Makefile`, `.github/workflows/`, `justfile`, npm scripts）
- `docs/` / spec / 設計メモ / ADR
- エントリーポイント（`main`, `index`, `cmd/`, `app/`, `bin/`）
- 主要モジュール
- テスト
- DB schema / migration
- 認証・課金・通知・外部API・ジョブ・キュー・ストレージ関連
- 既存スクリプト・運用手順

出力: 読んだファイル一覧と、期待したが存在しなかったもの一覧。

## Phase 2 — 理解の整理

以下8項目を、それぞれ根拠 `file:line` 付きで書く。根拠を出せない項目は「不明」と書き、Phase 4 の質問候補にする。

1. このプロジェクトは何をするものか
2. 主要なユーザー体験・ワークフロー
3. 主要なエントリーポイント
4. 主要モジュールと責務
5. データの流れ
6. 外部依存
7. 現在の検証コマンド（実際にファイルに書かれているものだけ。慣習からの推測を書かない）
8. 絶対に壊してはいけない既存挙動

## Phase 3 — 負債棚卸し

### 観点（14）

| 観点 | 探し方の手がかり |
|---|---|
| 重複 | 同一ロジックの複数実装、コピペされた定数・バリデーション |
| 死コード | 参照0のexport、到達不能分岐、使われないフラグ |
| 責務の混在 | 1関数がI/O・変換・永続化を同時に行う、UIにビジネスルール |
| 所有範囲の曖昧さ | 同じ状態を複数モジュールが書き換える |
| 過剰／不足な抽象化 | 実装1つのinterface、逆にswitchが各所に散る型分岐 |
| 依存方向の乱れ | 下位層が上位層をimport、循環import |
| 型・schema・契約の曖昧さ | `any`／`interface{}`、nullable未定義、DBとコードの型ずれ |
| テスト不足・壊れやすいテスト | 未カバーの重要経路、sleep依存、実時刻・実ネットワーク依存、外部リソースの並行起動レース（コンテナ・ポート・一時DB） |
| エラーハンドリング・ログの不統一 | 握りつぶし、ログ形式の混在、エラー型の混在 |
| 設定・環境差分の複雑さ | env分岐の散在、デフォルト値の重複定義 |
| 非同期・並行処理の危険箇所 | 共有可変状態、キャンセル未対応、競合するwrite |
| パフォーマンスリスク | N+1、無制限クエリ、ループ内I/O |
| セキュリティ境界 | 入力検証の欠落、認証・認可の判定点、秘密情報の扱い |
| 命名・配置の分かりにくさ | 実体と名前の不一致、ファイル位置と責務の不一致 |

### 各負債に書く7属性

根拠（file:line） / なぜ負債か / 影響範囲 / 変更リスク / 改善案 / 検証方法 / **実装可否**

### 実装可否の判定

`Implement now` にできるのは **次を全部満たすとき**。1つでも欠けたら `Propose only`。

- 挙動が変わらないことを既存の検証コマンドで示せる
- 公開API・DB schema・保存済みデータに触れない
- 認証・課金・通知・外部連携に触れない
- 差分が1トピックに収まり、単独でrevertできる

## Phase 4 — 質問化

以下に該当したら、指示書を確定する前に必ず「実装前に確認すべき質問」に回す。勝手に決めない。

1. 正しい仕様がコードから判断できない
2. テストと実装が矛盾している
3. 削除候補のコードが本当に不要か判断できない
4. 公開API・DB schema・保存済みデータに影響する可能性
5. 認証・課金・通知・外部連携に影響する可能性
6. 互換性を壊す可能性
7. 複数の設計案があり、プロダクト判断が必要

**コードから判断できるものは質問にしない。** 証拠を出して自分で決め、その根拠を指示書に書く。質問が0件なら「なし」と明記する。

## Phase 5 — 出力

`templates/refactor-instructions.md` を骨組みにして、11節すべてを埋める。節を減らさない。

書き終えたら、指示書を閉じる前に次の3つを機械的に確かめる。

- **件数照合**: Debt Map 直下の「Implement now N件 / Propose only M件 / 合計」が、表の行数と一致する。自分の要約でこの数を口頭で述べるときも、必ずこの行を見て言う（数え直しの暗算は誤る）。
- **再開情報**: Implementation Phases 冒頭の「完了済みフェーズ」行がある。無ければ、次のセッションは clean でない作業ツリーを見て停止するしかなくなる。
- **配置先**: 指示書の置き場が対象リポジトリの `.gitignore` に載るかを確認し、`git status` が汚れるかどうかを指示書の冒頭に1行書く。

Objective / Project Understanding / Behaviors To Preserve / Non-Negotiables / Stop And Ask Conditions /
Baseline Commands / Debt Map / Implementation Phases / Verification Requirements / Reporting Format / Out-of-scope Items

### Implementation Phases の固定順序

1. 現在状態と検証コマンドを確認する
2. 重要挙動にテスト・再現手順がなければ先に安全網を作る
3. 明らかに安全な整理から始める
4. 小さな責務分離を行う
5. 境界・インターフェースを明確にする
6. テストしやすい構造にする
7. 大きな設計変更は、承認なしに実装せず提案に留める

各フェーズに「対象ファイル」「完了条件」「検証コマンド」を書く。書けないフェーズは指示書に載せない。

提案で終わるフェーズには、必ず**分量上限**を書く（1件あたり合計20行以内、案は最大3つ、コード例なし）。上限を書かないと、実装担当モデルは承認前に設計書を書き始め、時間だけを消費する。

### 最終出力の形

1. **実装前に確認すべき質問**（必要な場合のみ。なければ「なし」）
2. **refactor-instructions.md 本文**（人間がそのまま保存できる完全な形）

## Anti-Patterns

| やってはいけない | なぜ |
|---|---|
| 「全体的にリファクタリング」というフェーズを書く | 実装担当モデルが範囲を自分で広げる |
| 根拠なしに「これは古いので書き直す」と書く | 削除の証拠がないまま破壊が起きる |
| 検証コマンドを慣習から推測して書く | baseline が取れず、壊れた時に気づけない |
| 質問すべき仕様を自分で決めて指示書に書く | 誤った仕様が実装で固定される |
| 解析ついでに1行だけ直してしまう | 解析セッションの差分と実装差分が混ざる |
| 負債を全部 `Implement now` にする | 危険な変更が無承認で入る |

## Red Flags — STOP

- 「ついでにこれも直しておくか」と思った → 指示書の Debt Map に書く。手は動かさない。
- 「たぶんこう動くはず」と書こうとした → `file:line` を出すか「不明」と書く。
- 「テストはないが安全なはず」と書こうとした → Phase 2（安全網作成）を先に置く。
- 質問リストが0件で、しかもテストが薄い → 見落としを疑う。仕様の根拠を再確認する。
