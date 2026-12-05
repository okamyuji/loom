'use strict';
const path = require('node:path');

const MAX_PATH_CANDIDATES = 50;

// 日本語の依頼文では「/repo（説明）」「/repo、」のようにパスの直後に全角の記号が続く。
// それをパスの一部として読むと、実在しないパスになりリポジトリを決められない。
// 英語の文では「Review /repo.」「/repo, branch x」のように ASCII の句読点が続くので、末尾のものは外す。
// home が null なら `~` のパスを捨てる（security-review-gate が、絶対パスで名指ししたリポジトリだけに印を付けるため）。
function pathsIn(text, home = process.env.HOME || '/tmp') {
  return (String(text).match(/(?:~|\/)[^\s'"`;&|()<>（）「」『』【】、。，：；！？]+/g) || [])
    .map((p) => p.replace(/[.,:]+$/, ''))
    .filter((p) => home !== null || !p.startsWith('~'))
    .map((p) => (p.startsWith('~') ? path.join(home, p.slice(1)) : p))
    .filter((p) => p.length > 1)
    .slice(0, MAX_PATH_CANDIDATES);
}

module.exports = { pathsIn };
