#!/bin/bash
# PreCompact フック
#
# 以前はモデルへリマインドを注入する目的で
#   {"hookSpecificOutput":{"hookEventName":"PreCompact","additionalContext":"..."}}
# を出力していたが、現行のClaude Codeでは PreCompact イベントの hookSpecificOutput に
# additionalContext は許可されておらず(スキーマは PreToolUse/UserPromptSubmit/PostToolUse/
# PostToolBatch のみ対応)、"Hook JSON output validation failed" で毎回エラーになっていた。
#
# Compaction前の重要コンテキスト保全は別フック(scripts/hooks/pre-compact.js)が担うため、
# 当フックは検証を通る無害な空オブジェクトのみを出力する no-op とする。
echo '{}'
