#!/usr/bin/env bash
# Weekly auto-update for Claude Code plugins and marketplaces.
# Installed via crontab; safe to re-run manually.
set -uo pipefail

export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"

LOG_DIR="$HOME/.claude/logs"
LOG="$LOG_DIR/plugin-update-$(date +%Y%m%d-%H%M%S).log"
mkdir -p "$LOG_DIR"

{
  echo "=== $(date '+%Y-%m-%d %H:%M:%S') plugin auto-update start ==="

  echo "--- marketplace update ---"
  claude plugin marketplace update || echo "[warn] marketplace update exited non-zero"

  echo "--- plugin updates ---"
  claude plugin list 2>/dev/null \
    | sed -nE 's/^[[:space:]]+❯[[:space:]]+(.+)$/\1/p' \
    | while IFS= read -r plugin; do
        [ -z "$plugin" ] && continue
        echo ">> $plugin"
        claude plugin update "$plugin" 2>&1 | tail -3
      done

  echo "=== $(date '+%Y-%m-%d %H:%M:%S') done ==="
} >> "$LOG" 2>&1

find "$LOG_DIR" -maxdepth 1 -name 'plugin-update-*.log' -mtime +60 -delete 2>/dev/null || true
