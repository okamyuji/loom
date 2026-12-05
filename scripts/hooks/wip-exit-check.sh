#!/bin/sh
# セッション終了時、作業ディレクトリのgitリポジトリに未コミット変更が10ファイル以上
# 残っていたら注意を表示する（rules/common/ops.md の Project exit の自動検知。ブロックはしない）。
cwd=$(pwd)
git -C "$cwd" rev-parse --is-inside-work-tree >/dev/null 2>&1 || exit 0
n=$(git -C "$cwd" status --porcelain 2>/dev/null | wc -l | tr -d ' ')
if [ "$n" -ge 10 ]; then
  echo "[project-exit] 未コミット変更が${n}ファイル残っています。finish / archive / kill のいずれかを検討してください（rules/common/ops.md の Project exit）。"
fi
exit 0
