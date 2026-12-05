'use strict';
const path = require('node:path');

const MAX_PATH_CANDIDATES = 50;

// 日本語の依頼文では「/repo（説明）」「/repo、」のようにパスの直後に全角の記号が続く。
// それをパスの一部として読むと、実在しないパスになりリポジトリを決められない。
// 英語の文では「Review /repo.」「/repo, branch x」のように ASCII の句読点が続くので、末尾のものは外す。
// home が null なら `~` のパスを捨てる（security-review-gate が、絶対パスで名指ししたリポジトリだけに印を付けるため）。
// 語の途中の `/` と `~`（`CRITICAL/HIGH`、`https://`、`10~20`）はパスの始まりと読まない。
// 末尾の句読点は、連なりの先頭だけで照合を始める（後戻りで時間が2乗に伸びるのを防ぐ）。
function pathsIn(text, home = process.env.HOME || '/tmp') {
  return (String(text).match(/(?<![\w/:])(?:~|\/)[^\s'"`;&|()<>（）「」『』【】、。，：；！？]+/g) || [])
    .map((p) => p.replace(/(?<![.,:])[.,:]+$/, ''))
    .filter((p) => home !== null || !p.startsWith('~'))
    .map((p) => (p.startsWith('~') ? path.join(home, p.slice(1)) : p))
    .filter((p) => p.length > 1)
    .slice(0, MAX_PATH_CANDIDATES);
}

module.exports = { pathsIn };
