#!/bin/bash
# 過去のthinking summaryを検索する
# 優先: DuckDB (~/.claude/thinking/thinking.duckdb, Stop hookが自動投入・保持無期限)
# フォールバック: セッションログjsonl直読み (transcript保持期間内のみ)
# 前提: settings.json の showThinkingSummaries: true で summary が記録されていること
# usage: thinking-recall.sh [-n N] [-s SESSION_ID] [-p DIR] [-f] [-j] [query...]
#   -n N          最新N件 (default 5)
#   -s SESSION_ID セッションIDで絞り込み（前方一致）
#   -p DIR        jsonl検索対象ディレクトリ (default ~/.claude/projects)
#   -f            全文表示（既定は先頭400文字）
#   -j            DBがあってもjsonl直読みを強制
#   query         thinking本文の部分一致検索（リテラル、大文字小文字無視）
set -u
DB="$HOME/.claude/thinking/thinking.duckdb"
DUCKDB="$(command -v duckdb || echo /opt/homebrew/bin/duckdb)"
DIR="$HOME/.claude/projects"
N=5; SESSION=""; FULL=0; FORCE_JSONL=0
while getopts "n:s:p:fj" opt; do
  case $opt in
    n) N=$OPTARG ;;
    s) SESSION=$OPTARG ;;
    p) DIR=$OPTARG ;;
    f) FULL=1 ;;
    j) FORCE_JSONL=1 ;;
    *) exit 1 ;;
  esac
done
shift $((OPTIND-1))
# N は SQL の LIMIT にそのまま入るので、正の整数だけを通す。
case $N in
  '' | *[!0-9]* | 0*)
    echo "usage: thinking-recall.sh [-n N] [-s SESSION_ID] [-p DIR] [-f] [-j] [query...]  (N は正の整数)" >&2
    exit 1
    ;;
esac
QUERY="${*:-}"

if [ "$FORCE_JSONL" = 0 ] && [ -f "$DB" ] && [ -x "$DUCKDB" ]; then
  # 検索語は LIKE のワイルドカードにせず文字どおりに探す（jsonl の経路の contains と揃える）。
  # \ % _ を ESCAPE '\' で打ち消してから、単引用符を二重にする。
  esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/%/\\%/g' -e 's/_/\\_/g' -e "s/'/''/g"; }
  WHERE="1=1"
  [ -n "$SESSION" ] && WHERE="$WHERE AND session_id LIKE '$(esc "$SESSION")%' ESCAPE '\\'"
  [ -n "$QUERY" ] && WHERE="$WHERE AND thinking ILIKE '%$(esc "$QUERY")%' ESCAPE '\\'"
  COL="substr(thinking,1,400)"
  [ "$FULL" = 1 ] && COL="thinking"
  "$DUCKDB" -readonly -noheader -list "$DB" <<SQL
SELECT '--- ' || strftime(ts, '%Y-%m-%d %H:%M') || ' [' || substr(session_id,1,8) || ']' || chr(10) || $COL || chr(10)
FROM thinking_log
WHERE $WHERE
ORDER BY ts DESC
LIMIT $N;
SQL
  exit $?
fi

# フォールバック: jsonl直読み（サブエージェントのthinkingも含む）
if [ -n "$SESSION" ]; then
  # find の -name はグロブなので、セッションIDの \ * ? [ を打ち消して文字どおりの前方一致にする。
  PATTERN=$(printf '%s' "$SESSION" | sed 's/[][\\*?]/\\&/g')
  FILES=$(find "$DIR" -maxdepth 2 -name "${PATTERN}*.jsonl" 2>/dev/null)
else
  FILES=$(find "$DIR" -maxdepth 2 -name "*.jsonl" 2>/dev/null)
fi
[ -n "$FILES" ] || { echo "no session logs found under $DIR"; exit 0; }

# 壊れた行（途中で切れた書き込みなど）は fromjson? で行ごとに飛ばし、後ろの正しい行を読み続ける。
# jq 自体の失敗は隠さない。パイプの途中では終了コードが消えるので、結果を変数に受けてから整形する。
# shellcheck disable=SC2086
MATCHED=$(jq -R -c --arg q "$QUERY" '
  (fromjson? // empty) | objects
  | select(.type=="assistant") | . as $r
  | (($r | .message? | .content? // []) | if type=="array" then .[] else empty end)
  | objects
  | select(.type=="thinking" and ((.thinking | type) == "string") and (.thinking | length > 0))
  | select($q=="" or ((.thinking | ascii_downcase) | contains($q | ascii_downcase)))
  | {ts: ($r.timestamp // "?"), sid: ($r.sessionId // ""), thinking}
' $FILES) || exit $?
[ -n "$MATCHED" ] || exit 0
printf '%s\n' "$MATCHED" \
  | sort -r \
  | head -n "$N" \
  | jq -r --argjson full "$FULL" '
      "--- " + .ts + " [" + (.sid[0:8]) + "]\n"
      + (if $full == 1 then .thinking else .thinking[0:400] end) + "\n"'
