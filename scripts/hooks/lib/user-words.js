'use strict';

const fs = require('node:fs');

// 横の agent の覚え書きは利用者の欄で届くが、書いたのは利用者ではない
const SIDE_NOTE = /^Here is a note offered by a side agent/;

function textOf(content) {
  if (typeof content === 'string') return content;
  // 道具の結果の塊は text を持たないので、文字の塊だけが残る
  return Array.isArray(content) ? content.map((b) => b?.text ?? '').join('\n') : '';
}

// transcript から利用者が打った発言だけを返す。skill の本文などの差し込み（isMeta）、道具の結果、横の agent の覚え書きは除く。
// 読めないときは空の配列を返し、呼び出し側は「利用者の発言が無い」として扱う。
function typedUserTexts(transcriptPath) {
  let raw;
  try { raw = fs.readFileSync(transcriptPath, 'utf8'); } catch { return []; }
  const texts = [];
  for (const line of raw.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (entry?.type !== 'user' || entry.isMeta) continue;
    const text = textOf(entry.message?.content);
    if (text && !SIDE_NOTE.test(text)) texts.push(text);
  }
  return texts;
}

module.exports = { typedUserTexts };
