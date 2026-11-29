'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const HOOKS = path.join(__dirname, '..');
const BIG = 2 * 1024 * 1024;

// 1MB を超える入力は、途中で切れて JSON として読めなくなる。
const oversized = (command) => JSON.stringify({ tool_input: { command, pad: 'a'.repeat(BIG) }, cwd: process.cwd(), session_id: 's' });

function run(script, args, input) {
  return spawnSync(process.execPath, [path.join(HOOKS, script), ...args], { input, encoding: 'utf8' });
}

test('止める門は、標準入力が上限を超えて切れたとき、終了コード 2 で止める', () => {
  for (const [script, args] of [
    ['coderabbit-merge-gate.js', []],
    ['gitleaks-push-gate.js', []],
    ['security-review-gate.js', ['gate']],
    ['ponytail-review-gate.js', ['gate']],
  ]) {
    const r = run(script, args, oversized('git push'));
    assert.equal(r.status, 2, `${script}: ${r.stderr}`);
    assert.match(r.stderr, /標準入力が上限を超え/, script);
  }
});

test('記録だけの mode は、切れても止めない', () => {
  for (const [script, args] of [['security-review-gate.js', ['mark']], ['security-review-gate.js', ['touch']], ['ponytail-review-gate.js', ['mark']], ['ponytail-review-gate.js', ['touch']]]) {
    assert.equal(run(script, args, oversized('x')).status, 0, `${script} ${args}`);
  }
});

test('上限以内の壊れた入力は、これまでどおり通す', () => {
  for (const [script, args] of [['coderabbit-merge-gate.js', []], ['gitleaks-push-gate.js', []], ['security-review-gate.js', ['gate']], ['ponytail-review-gate.js', ['gate']]]) {
    assert.equal(run(script, args, 'not json').status, 0, script);
  }
});
