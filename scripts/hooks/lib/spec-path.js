'use strict';

const path = require('node:path');

// 本体の仕様は docs/tla/ の直下の .tla だけ。壊した仕様 <名前>_broken_<n>.tla は本体として数えない。
// file は根からの相対パス。
function isMainSpec(file) {
  const p = file.split(path.sep).join('/');
  return /^docs\/tla\/[^/]+\.tla$/.test(p) && !p.includes('_broken_');
}

module.exports = { isMainSpec };
