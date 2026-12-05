'use strict';
const path = require('node:path');

const MAX_PATH_CANDIDATES = 50;

// 日本語の依頼文では「/repo（説明）」「/repo、」のようにパスの直後に全角の記号が続く。
// それをパスの一部として読むと、実在しないパスになりリポジトリを決められない。
// home が null なら `~` のパスを捨てる。点検の記録は、依頼文が絶対パスで名指ししたリポジトリだけに書くため。
function pathsIn(text, home = process.env.HOME || '/tmp') {
  return (String(text).match(/(?:~|\/)[^\s'"`;&|()<>（）「」『』【】、。，：；！？]+/g) || [])
    .filter((p) => home !== null || !p.startsWith('~'))
    .map((p) => (p.startsWith('~') ? path.join(home, p.slice(1)) : p))
    .filter((p) => p.length > 1)
    .slice(0, MAX_PATH_CANDIDATES);
}

module.exports = { pathsIn };
