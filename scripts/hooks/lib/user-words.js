'use strict';

const fs = require('node:fs');

// 横の agent の覚え書きは利用者の欄で届くが、書いたのは利用者ではない
const SIDE_NOTE = /^Here is a note offered by a side agent/;
// 利用者の欄に Claude Code が書く記録（! の実行結果、スラッシュコマンドの出力）。task-notification は origin で除かれる
const SYSTEM_RECORD = /^<(?:bash-|command-|local-command-)/;

function textOf(content) {
  if (typeof content === 'string') return content;
  // 道具の結果の塊は text を持たないので、文字の塊だけが残る
  return Array.isArray(content) ? content.map((b) => b?.text ?? '').join('\n') : '';
}

// 利用者が自分で打った発言か。origin の無い古い形と、入力の提案を受け入れた文は数えない
function typedByUser(entry) {
  return entry?.type === 'user' && !entry.isMeta
    && entry.origin?.kind === 'human' && entry.promptSource !== 'suggestion_accepted';
}

// transcript から、利用者が自分で打った発言だけを返す。
// 除くもの: skill の本文などの差し込み（isMeta）、道具の結果、横の agent の覚え書き、Claude Code が利用者の欄に書く記録。
// 読めないときは空の配列を返し、呼び出し側は「利用者の発言が無い」として扱う。
function typedUserTexts(transcriptPath) {
  let raw;
  try { raw = fs.readFileSync(transcriptPath, 'utf8'); } catch { return []; }
  const texts = [];
  for (const line of raw.split('\n')) {
    let entry;
    try { entry = JSON.parse(line); } catch { continue; }
    if (!typedByUser(entry)) continue;
    const text = textOf(entry.message?.content);
    if (text && !SIDE_NOTE.test(text) && !SYSTEM_RECORD.test(text)) texts.push(text);
  }
  return texts;
}

module.exports = { typedUserTexts };
