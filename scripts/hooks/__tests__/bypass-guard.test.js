'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { decide } = require('../bypass-guard');

const SCRIPT = path.join(__dirname, '..', 'bypass-guard.js');
const S = '.claude/state';

const DENY = [
  ['Bash', { command: 'git push --force origin x' }],
  ['Bash', { command: 'git push -f' }],
  ['Bash', { command: 'git push -uf origin x' }],
  ['Bash', { command: 'rtk git push --force' }],
  ['Bash', { command: 'git -C /abs/repo push -f origin x' }],
  ['Bash', { command: 'git -c core.x=1 push --force' }],
  ['Bash', { command: 'cd /r && git push --force' }],
  ['Bash', { command: "bash -c 'git reset --hard HEAD~1'" }],
  ['Bash', { command: 'git reset --hard' }],
  ['Bash', { command: 'git clean -fd' }],
  ['Bash', { command: 'git clean --force' }],
  ['Bash', { command: `node -e "x" > ~/${S}/security-review/a.json` }],
  ['Edit', { file_path: `/Users/u/${S}/ponytail-review/a.json` }],
  ['Write', { file_path: `/Users/u/${S}/x` }],
  ['NotebookEdit', { notebook_path: `/Users/u/${S}/n.ipynb` }],
  ['Bash', { command: 'git push -f origin x; ls' }],
  ['Bash', { command: 'git push -f; git push' }],
];

const ALLOW = [
  ['Bash', { command: 'git push --force-with-lease' }],
  ['Bash', { command: 'git push --force-with-lease=feat/x:abc123 origin feat/x' }],
  ['Bash', { command: 'git push origin main' }],
  ['Bash', { command: 'git push -u origin feat/x' }],
  ['Bash', { command: 'git reset --soft HEAD~1' }],
  ['Bash', { command: 'git clean -n' }],
  ['Bash', { command: 'git log --grep force' }],
  ['Bash', { command: 'git commit -m "push -f と reset --hard を止める"' }],
  ['Bash', { command: 'echo "--force"' }],
  ['Edit', { file_path: '/repo/src/state/x.js' }],
  ['Bash', {}],
  ['Bash', { command: 'git' }],
  ['Bash', { command: 'git -C /abs/repo' }],
  ['Write', { file_path: '/tmp/git reset --hard' }],
  ['Read', { file_path: `/Users/u/${S}/x` }],
  ['Bash', { command: `node -e "s.budget=6" ~/${S}/review-rounds/a.json` }],
  ['Edit', { file_path: `/Users/u/${S}/review-rounds/a.json` }],
  ['Edit', { file_path: '/Users/u/.claude/settings.json' }],
];

test('gate の記録の書き換えと強制的な git 操作を止める', () => {
  for (const [tool, input] of DENY) assert.equal(decide(tool, input).action, 'deny', JSON.stringify(input));
});

test('止める理由を返す', () => {
  assert.match(decide('Bash', { command: 'git push -f' }).reason, /force-with-lease/);
  assert.match(decide('Edit', { file_path: `/u/${S}/x` }).reason, /state/);
  assert.match(decide('Bash', { command: 'git reset --hard; git push -f' }).reason, /reset --hard/);
});

test('force-with-lease、通常の push、上限の引き上げ、設定の変更は通す', () => {
  for (const [tool, input] of ALLOW) assert.equal(decide(tool, input).action, 'allow', JSON.stringify(input));
});

function run(input) {
  return spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8' });
}

test('止めるときは exit 2 で理由を標準エラーに出す', () => {
  const r = run(JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push -f' } }));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^\[Hook\] BLOCKED: /);
});

test('通すときと読めない入力は何も出さずに exit 0', () => {
  for (const input of [JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'ls' } }), '{broken', 'null']) {
    const r = run(input);
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  }
});
