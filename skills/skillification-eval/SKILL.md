---
name: skillification-eval
description: Use when a tip, prompt technique, or config change should be adopted or rejected based on measurement — 「SKILL化すべきか実測して判断」「常に適用させるべきか」「効果を測定してから」 — or when building an A/B probe over ~/.claude configuration. Covers the local experiment harness; adoption judgment itself (ceiling effect, variance, cost) is already in always-loaded memory and superpowers:writing-skills.
---

# Skillification Eval — 実測判定ハーネス

## Overview

外部の tips・プロンプト手法・設定変更を採用する前に回す A/B 実測の「装置」を固定する。判定の考え方（既存重複の事前チェック、適用前から達成済みかの確認、分散、コスト比較、メモリ記録）は常時ロードのメモリと superpowers:writing-skills の micro-test 節が既に持っているため、ここには置かない。このスキルは装置の組み方だけを扱う。

## 手順

1. **実験ディレクトリ**: `~/.claude/experiments/YYYYMMDD-<topic>/` を作る。置くファイルは README.md（判定基準）、run.sh（1 run を回す）、run_all.sh（条件を交互に並べて回す）、score.py（採点の候補を出す）、正解データ。
2. **README.md を最初に書く**: 「何を測るか」「実行手順」「判定基準」を測定前に固定する。判定基準には合格条件だけでなく**不合格条件**（罠に落ちた痕跡となる具体的な数値・文字列）まで書く。測定後に書いた基準は後付け解釈になる。probe 課題には対象の失敗モードが表面化する罠を仕込む。
3. **退避・復元の事前検証**: base 条件が `~/.claude` 配下を書き換える場合、本番前に必ず `DRY_RUN=1` で退避→復元を検証し、実行後に対象ファイルの存在を確認する。復元が壊れたまま本番を回さない。
4. **実行**: run_all.sh で `claude -p` を条件×タスク×試行で回し、stream.jsonl を `runs/` に保存する。5〜8 run/条件、毎回 fresh context。作業ディレクトリは `~/.claude` の外に置く（`claude -p` は配下への書き込みを sensitive file として拒否し、全 run が無効になる）。バックグラウンドで走らせ `runs/progress.log` で追う（20〜30分/8run が目安）。`claude -p` の代わりに `~/.claude/scripts/claude-p-credit -p` を呼ぶと、プラン枠でなく月100ドルの API クレジットで回る。API キー認証では claude.ai コネクタ（5 server / 59 tools）が載らず初回 context が約3k 小さいので、全条件を同じ認証で回し、OAuth で測った過去値と絶対値を比べない。
5. **採点**: score.py の出力は**候補提示であって判定ではない**。正規表現のヒット数を結論にしない（2026-07-26 に実際に外した前例あり）。最終判定は最終応答の全文を読んで行う。比率を出すときは分母を条件間で揃える。
6. **主張の上限**: n<10 では統計的有意差は言えない。言えるのは方向の一貫性まで。品質同等でコスト（出力トークン・所要時間）だけ増えるなら棄却。
7. **記録**: 採用/棄却と根拠（run数・効果の方向・コスト差）を auto-memory に1件残す。棄却済みの提案は再測定しない。

## 過去の判定実績

| 実験 | 判定 |
|---|---|
| 20260726-verification-anchor（検証条項+中間宣言、8run） | 適用前から達成済みで差なし → 条項は撤去 |
| superpowers 検証強制系4本の常時ロード（A/B） | 品質同等・出力+19%/時間+21% → 常時ロードから撤去 |
| SNS 7プロンプト（2026-08-02、5run） | 既存設定で足りていた → 不採用 |
| Opus5 設定最適化（r1〜r7 反復計測） | ctx -20.2%/コスト -24.6% → 採用 |

## Common mistakes

- score.py の数値をそのまま結論として提示する → 全応答を読んでから判定する
- 判定基準を測定後に書く → README への事前固定が先
- 復元未検証のまま `~/.claude` を書き換える probe を回す → DRY_RUN が先
- 判定基準・棄却理由をこのスキルに書き足して常時ロード側と二重化する → 正本はメモリ、ここは装置のみ
