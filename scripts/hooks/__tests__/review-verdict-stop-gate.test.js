'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'review-verdict-stop-gate.js');

function transcript(turns) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvsg-'));
  const file = path.join(dir, 't.jsonl');
  const lines = [];
  for (const [prompt, reply] of turns) {
    lines.push({ type: 'user', message: { content: prompt } });
    lines.push({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
  }
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  return file;
}

function runHook(input) {
  const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(input), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

test('レビューを頼まれていないのに判定で終わる応答は止め、続きの作業へ進むよう伝える', () => {
  for (const verdict of ['Looks good. Ship.', 'Verdict: Ship.', 'Verdict: fix 1 and 3 first.']) {
    const t = transcript([['続けてください', `What this change does: X を直します。\n\n${verdict}\n\n確かめた内容は次のとおりです。`]]);
    const r = runHook({ transcript_path: t });
    assert.equal(r.status, 0);
    assert.equal(r.out && r.out.decision, 'block', verdict);
    assert.match(r.out.reason, /commit|push|次の作業/);
  }
});

test('利用者がレビューを頼んだターンは判定で終わっても通す', () => {
  for (const prompt of ['この差分をレビューして', 'review my PR', '/ponytail-review']) {
    const t = transcript([[prompt, 'What this change does: X.\n\nLooks good. Ship.']]);
    assert.equal(runHook({ transcript_path: t }).out, null, prompt);
  }
});

test('スキルの本文など isMeta のメッセージは利用者の発言として扱わない', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rvsg-'));
  const file = path.join(dir, 't.jsonl');
  const lines = [
    { type: 'user', origin: { kind: 'human' }, message: { content: '続けてください' } },
    { type: 'user', isMeta: true, message: { content: [{ type: 'text', text: 'Review a change like the senior developer' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'What this change does: X.\n\nLooks good. Ship.' }] } },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  const r = runHook({ transcript_path: file });
  assert.equal(r.out && r.out.decision, 'block');
});

test('判定が無い応答は通す', () => {
  const t = transcript([['続けて', 'PR #5 を merge しました。main の CI も success です。']]);
  assert.equal(runHook({ transcript_path: t }).out, null);
});

test('判定の後に作業の報告が続く応答は通す', () => {
  const reply = 'What this change does: X.\n\nLooks good. Ship.\n\n## 回答\nPR #5 を作り、CI を待っています。';
  assert.equal(runHook({ transcript_path: transcript([['続けて', reply]]) }).out, null);
});

test('コードブロックの中の判定の文字列は判定として数えない', () => {
  const reply = 'テンプレートを直しました。\n```\nVerdict: Ship.\n```';
  assert.equal(runHook({ transcript_path: transcript([['続けて', reply]]) }).out, null);
});

test('stop_hook_active のときと transcript が無いときは何もしない', () => {
  const t = transcript([['続けて', 'Looks good. Ship.']]);
  assert.equal(runHook({ transcript_path: t, stop_hook_active: true }).out, null);
  assert.equal(runHook({}).out, null);
});

test('最後の応答がまだtranscriptに書かれていなくても、判定で終わっていれば止める', () => {
  const t = transcript([['続けて', '差分を確かめます。']]);
  const r = runHook({ transcript_path: t, last_assistant_message: 'What this change does: X.\n\nVerdict: Ship.' });
  assert.equal(r.out && r.out.decision, 'block');
});

test('transcriptが判定で終わっていても、書き込み前の最後の応答が作業の報告なら通す', () => {
  const t = transcript([['続けて', 'Looks good. Ship.']]);
  assert.equal(runHook({ transcript_path: t, last_assistant_message: 'PR #5 を作りました。' }).out, null);
});
