#!/usr/bin/env node
'use strict';

// PostToolUse matcher "Agent|Task" : node agent-launch-notice.js
//
// A background subagent prints nothing until it finishes, which reads as a hang. Measured over
// 60 days (63 launches, up to 2026-09-19): no launch ever hung, but the silent stretch ran past
// 3 minutes in 27 of them. The numbers below are that measurement; re-measure before changing them.
const ESTIMATE = '目安は中央値6分、9割が12分以内、最長20分（過去60日63件の実測）';

function buildNotice(input) {
  const toolInput = input.tool_input ?? {};
  const label = toolInput.description || toolInput.subagent_type || '';
  return (
    `サブエージェント起動${label ? ` ${label}` : ''}。${ESTIMATE}。` +
    '完了通知が届くまで画面は動きませんが、停止ではありません。実行中のタスクは /tasks で確認できます。'
  );
}

let raw = '';
process.stdin.on('data', (chunk) => {
  raw += chunk;
});
process.stdin.on('end', () => {
  let input = null;
  try {
    input = JSON.parse(raw);
  } catch {
    // unreadable stdin: input stays null
  }
  // A notice is never worth failing a launch over: unreadable input means stay silent, exit 0.
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return;
  process.stdout.write(`${JSON.stringify({ systemMessage: buildNotice(input) })}\n`);
});
