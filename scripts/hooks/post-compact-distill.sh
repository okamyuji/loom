#!/bin/bash
# PostCompact → 知識の蒸留
# Compaction要約を永続ファイルに保存し、次回セッションで活用可能にする

INPUT=$(cat)
SUMMARY=$(echo "$INPUT" | jq -r '.tool_response // empty')

if [ -z "$SUMMARY" ] || [ "$SUMMARY" = "null" ]; then
  exit 0
fi

DIR="$HOME/.claude/knowledge/compaction-summaries"
mkdir -p "$DIR"

TIMESTAMP=$(date +%Y%m%d_%H%M%S)
NANOS=$(python3 -c 'import time; print(f"{time.time_ns() % 1000000:06d}")' 2>/dev/null || echo "000000")
SESSION_ID=$(echo "$INPUT" | jq -r '.session_id // "unknown"' | head -c 12)

cat > "$DIR/${TIMESTAMP}_${NANOS}.md" << EOF
---
date: $(date +%Y-%m-%d)
session: ${SESSION_ID}
---

${SUMMARY}
EOF

# 古いサマリーを自動クリーンアップ（30件超えたら古い順に削除）
FILE_COUNT=$(ls -1 "$DIR"/*.md 2>/dev/null | wc -l | tr -d ' ')
if [ "$FILE_COUNT" -gt 30 ]; then
  ls -1t "$DIR"/*.md | tail -n +31 | xargs rm -f
fi

# モデルに蒸留を促すコンテキストを注入
cat << 'JSONEOF'
{"hookSpecificOutput":{"hookEventName":"PostCompact","additionalContext":"[System: Compaction summaryが ~/.claude/knowledge/compaction-summaries/ に保存されました。この会話で発見された重要な知見（バグ修正パターン、API仕様、設計判断の理由、ユーザーの好み）がauto-memoryにまだ反映されていない場合は、適切なmemoryファイルに保存してください。]"}}
JSONEOF
