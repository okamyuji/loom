#!/usr/bin/env node
// Stop hook: 作業の終わりの応答に、残件や気になる点が残っていれば止める（user directive, 2026-11-22, 全プロジェクト）。
// 残件を報告の末尾に書き、後のターンで後出しする癖が2回の指示の後も続いたため、フックで強制する。
// 「待ち」の行がある応答は、裏の作業が続いている途中経過なので通す（rules/common/ops.md の待ち行）。
'use strict';
const fs = require('fs');
const { lastTurnText } = require('./japanese-output-gate.js');

const LEFTOVER = /未計測|未確認|未検証|未測定|未実施|懸念|見送り|今後の課題|残件/g;
// 「懸念はありません」「残件はゼロ」のような否定の形は、残っていないという報告なので数えない。
const NEGATED = /^[はがもの]?(ありません|ない|なし|0件|ゼロ)/;
const REMAINING_SECTION = /^#{1,6}\s*残作業\s*\n+([\s\S]*?)(?=^#{1,6}\s|(?![\s\S]))/m;
const WAITING_LINE = /^待ち\s/m;

function prose(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/「[^」\n]*」/g, ' ');
}

function leftoverWord(text) {
  for (const m of text.matchAll(LEFTOVER)) {
    if (!NEGATED.test(text.slice(m.index + m[0].length))) return m[0];
  }
  return null;
}

function remainingItems(text) {
  const m = text.match(REMAINING_SECTION);
  if (!m) return null;
  const body = m[1].trim();
  return body === '' || /^なし[。.]?$/.test(body) ? null : body.split('\n')[0];
}

function judge(text) {
  const t = prose(text);
  if (WAITING_LINE.test(t)) return null;
  const item = remainingItems(t);
  if (item) return `「残作業」に「${item}」が残っています。`;
  const word = leftoverWord(t);
  if (word) return `応答に「${word}」があります。`;
  return null;
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  if (input.stop_hook_active) return;
  // 最後の応答はtranscriptへの書き込みより先にフックへ渡ることがあり、ターン途中の文は終わりの報告ではない。
  let text = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : null;
  if (text === null) {
    if (!input.transcript_path) return;
    try { text = lastTurnText(fs.readFileSync(input.transcript_path, 'utf8').trim().split('\n')); } catch { return; }
  }
  const found = judge(text);
  if (!found) return;
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: found +
      '作業の終わりに残件や気になる点を残さないでください（~/.claude/CLAUDE.md「作業は残件ゼロで終える」）。' +
      '報告の前に片づけてください。測れるものは今測り、直せるものは今直します。' +
      '利用者の判断が要るものは、今 AskUserQuestion で質問して決着させてください。' +
      '裏の作業が続いている途中経過なら、末尾に「待ち <何を待つか>（終わる目安）。<終わったら何をするか>」の行を書いてください。',
  }));
}

if (require.main === module) main();

module.exports = { judge };
