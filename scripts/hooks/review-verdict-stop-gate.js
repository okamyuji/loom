#!/usr/bin/env node
// Stop hook: 利用者がレビューを頼んでいないのに、返答が ponytail-review の判定で終わっていたら止める。
// コミット前のゲートで掛けたレビューの判定を出したところで返答を終え、作業が止まる癖が続いたため。
'use strict';
const fs = require('fs');
const { lastTurnText } = require('./japanese-output-gate.js');

const VERDICT = /Looks good\. Ship\.|Verdict: (?:Ship\.|fix [^\n]*first\.)/g;
const REVIEW_REQUEST = /レビュー|review/i;

function prose(text) {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/`[^`\n]*`/g, ' ');
}

function lastUserPrompt(lines) {
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    // isMeta はスキルの本文やハーネスの通知で、利用者の発言ではない。
    if (entry.type !== 'user' || !entry.message || entry.isMeta) continue;
    const c = entry.message.content;
    if (typeof c === 'string') return c;
    if (Array.isArray(c)) {
      const text = c.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
      if (text) return text;
    }
  }
  return '';
}

// 判定の後ろに作業の報告（見出しや PR、push、merge の記述）が続いていれば、判定で止まったとはみなさない。
function endsOnVerdict(text) {
  let last = null;
  for (const m of text.matchAll(VERDICT)) last = m;
  if (!last) return false;
  const after = text.slice(last.index + last[0].length);
  return !/^#{1,6}\s|PR\s*#|push|merge|コミット|CI/m.test(after);
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  if (input.stop_hook_active || !input.transcript_path) return;
  let lines;
  try { lines = fs.readFileSync(input.transcript_path, 'utf8').trim().split('\n'); } catch { return; }
  if (REVIEW_REQUEST.test(lastUserPrompt(lines))) return;
  if (!endsOnVerdict(prose(lastTurnText(lines, input.last_assistant_message)))) return;
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: '返答がレビューの判定で終わっていますが、利用者はレビューを頼んでいません。' +
      'レビュー結果で止まらず、commit、push、PR、次の作業へ続けてください。' +
      '本当に利用者の判断が要るときだけ、その問いを書いて止めてください。',
  }));
}

if (require.main === module) main();
module.exports = { endsOnVerdict, lastUserPrompt };
