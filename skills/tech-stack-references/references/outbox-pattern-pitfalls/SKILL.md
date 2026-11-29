---
name: outbox-pattern-pitfalls
description: Use when implementing or debugging a transactional outbox pattern (relay, publisher, message dispatch) with Go and MySQL, or when outbox rows are mysteriously not picked up, handlers deadlock on insert, or fixed-clock tests miss rows. Covers three recurring failure modes with known fixes.
---

# Outboxパターンの典型的な罠

Go + MySQLでトランザクショナルOutboxパターンを実装・デバッグするときに繰り返し発生する3つの障害と、確定済みの対処をまとめます。

## 1. gap lockとハンドラ内INSERTの衝突

REPEATABLE READのSELECT FOR UPDATEがgap lockを取り、ハンドラ内の同テーブルINSERTがブロックされます。

対処はリレーのトランザクションだけ分離レベルを下げることです。

```go
db.BeginTx(ctx, &sql.TxOptions{Isolation: sql.LevelReadCommitted})
```

## 2. MySQLセッションタイムゾーンとGo UTCのズレ

NOW()はセッションタイムゾーン（+09:00）で評価され、GoのUTC時刻と9時間ズレてSELECTに引っかかりません。

対処はNOW()ではなくUTC_TIMESTAMP(6)を使うことです。Go側はtime.Now().UTC()をドライバに渡します。

## 3. テスト固定時刻の日付またぎ

publisherがtime.Now()でINSERTし、Relayが過去の固定時刻を使うと、next_attempt_atがRelayのnowより未来になりマッチしません。

対処はpublisher側もNewSQLPublisherWithClockで時刻を固定し、Relayにはt0.Add(time.Hour)以降を渡すことです。
