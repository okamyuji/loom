'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'japanese-description-gate.js');

function runHook(input) {
  const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(input), encoding: 'utf8' });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

test('英語だけの説明文は拒否し、日本語で書き直すよう伝える', () => {
  const r = runHook({ tool_name: 'Bash', tool_input: { command: 'ls', description: 'List files' } });
  assert.equal(r.status, 0);
  assert.equal(r.out.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(r.out.hookSpecificOutput.permissionDecisionReason, /日本語/);
});

test('日本語を含む説明文は通す（識別子の英字が混ざってもよい）', () => {
  const r = runHook({ tool_name: 'Agent', tool_input: { description: 'security-reviewerで差分を確認', prompt: 'x' } });
  assert.equal(r.status, 0);
  assert.equal(r.out, null);
});

test('説明文がない呼び出しや、英字を含まない説明文は通す', () => {
  assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'ls' } }).out, null);
  assert.equal(runHook({ tool_name: 'Bash', tool_input: { command: 'ls', description: '123' } }).out, null);
});

test('壊れた入力では何もしない', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});
