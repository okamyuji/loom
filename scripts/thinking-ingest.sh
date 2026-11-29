#!/bin/bash
# Stop hook: セッションjsonlのthinking summaryをDuckDBへ取り込む
# 入力: hook stdin JSON (transcript_path)。失敗してもセッションを妨げないよう常にexit 0。
set -u
DB_DIR="$HOME/.claude/thinking"
DB="$DB_DIR/thinking.duckdb"
DUCKDB="$(command -v duckdb || echo /opt/homebrew/bin/duckdb)"

input=$(cat)
transcript=$(printf '%s' "$input" | jq -r '.transcript_path // empty' 2>/dev/null)
[ -n "$transcript" ] && [ -f "$transcript" ] || exit 0
[ -x "$DUCKDB" ] || exit 0

mkdir -p "$DB_DIR"
tmp=$(mktemp "${TMPDIR:-/tmp}/thinking-ingest.XXXXXX")
trap '/bin/rm -f "$tmp"' EXIT

jq -c '
  select(.type=="assistant") | . as $r
  | ($r.message.content // []) | to_entries[]
  | select(.value.type=="thinking" and ((.value.thinking // "") | length > 0))
  | {id: (($r.uuid // "") + "-" + (.key|tostring)),
     session_id: ($r.sessionId // ""),
     ts: ($r.timestamp // ""),
     cwd: ($r.cwd // ""),
     thinking: .value.thinking}
' "$transcript" > "$tmp" 2>/dev/null

[ -s "$tmp" ] || exit 0

"$DUCKDB" "$DB" >/dev/null 2>&1 <<SQL
CREATE TABLE IF NOT EXISTS thinking_log(
  id TEXT PRIMARY KEY,
  session_id TEXT,
  ts TIMESTAMP,
  cwd TEXT,
  thinking TEXT
);
INSERT INTO thinking_log
SELECT id, session_id, ts::TIMESTAMP, cwd, thinking
FROM read_ndjson_auto('$tmp')
ON CONFLICT (id) DO NOTHING;
SQL
exit 0
