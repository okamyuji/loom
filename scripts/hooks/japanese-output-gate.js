#!/usr/bin/env node
// Stop hook: 直近ターンの応答本文に英語主体のメッセージがあれば停止をブロックし、日本語での書き直しを求める。
// settings.json の language: "Japanese" だけでは英語応答が続いたため、フックで強制する。
// ターン全体の比率で判定すると、前後の日本語に途中の英語の報告が埋もれて通るため、メッセージごとに判定する。
'use strict';
const fs = require('fs');

const MIN_LATIN_LETTERS = 30;
const MIN_JAPANESE_RATIO = 0.25;

function isUserPrompt(entry) {
  if (entry.type !== 'user' || !entry.message) return false;
  const c = entry.message.content;
  if (typeof c === 'string') return true;
  return Array.isArray(c) && c.some((b) => b.type === 'text');
}

// 最後の応答はtranscriptへの書き込みより先にフックへ渡ることがあるので、入力の値も末尾に足す。
// 書き込み済みなら同じ文が2つ並ぶが、判定の結果は変わらない。
function lastTurnTexts(lines, lastMessage) {
  const texts = typeof lastMessage === 'string' ? [lastMessage] : [];
  for (let i = lines.length - 1; i >= 0; i--) {
    let entry;
    try { entry = JSON.parse(lines[i]); } catch { continue; }
    if (isUserPrompt(entry)) break;
    if (entry.type !== 'assistant' || !entry.message) continue;
    for (const b of entry.message.content || []) {
      if (b.type === 'text' && b.text) texts.unshift(b.text);
    }
  }
  return texts;
}

function lastTurnText(lines, lastMessage) {
  return lastTurnTexts(lines, lastMessage).join('\n');
}

// コード、URL、識別子は英語で当然なので、判定から外す。
function prose(text) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/[\w.-]+\/[\w./-]+/g, ' ');
}

function judge(text) {
  const p = prose(text);
  const japanese = (p.match(/[぀-ヿ㐀-鿿]/g) || []).length;
  const latin = (p.match(/[A-Za-z]/g) || []).length;
  const ratio = japanese / Math.max(1, japanese + latin);
  return { japanese, latin, ratio, english: latin >= MIN_LATIN_LETTERS && ratio < MIN_JAPANESE_RATIO };
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  if (input.stop_hook_active) return;
  // transcriptが読めなくても、最後の応答は入力の値だけで判定できる。
  let lines = [];
  try { lines = fs.readFileSync(input.transcript_path, 'utf8').trim().split('\n'); } catch {}
  const text = lastTurnTexts(lines, input.last_assistant_message).find((t) => judge(t).english);
  if (text === undefined) return;
  const r = judge(text);
  process.stdout.write(JSON.stringify({
    decision: 'block',
    reason: `応答本文に英語主体のメッセージがあります（日本語比率 ${(r.ratio * 100).toFixed(0)}%）。` +
      `該当箇所「${Array.from(text.trim()).slice(0, 80).join('')}」。` +
      'このターンの報告を日本語で書き直してください。コード、コマンド、識別子は原文のままで構いません。',
  }));
}

if (require.main === module) main();
module.exports = { judge, lastTurnText, lastTurnTexts };
