'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync, execFileSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'loom-main-tree-gate.js');

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function makeRepo(root, name, pluginName) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.invalid');
  git(dir, 'config', 'user.name', 'test');
  if (pluginName) {
    fs.mkdirSync(path.join(dir, '.claude-plugin'));
    fs.writeFileSync(path.join(dir, '.claude-plugin', 'plugin.json'), JSON.stringify({ name: pluginName }));
  }
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  return fs.realpathSync(dir);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-main-tree-'));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const loom = makeRepo(root, 'loom', 'loom');
const other = makeRepo(root, 'other', 'something-else');
const noPlugin = makeRepo(root, 'no-plugin', null);
const wt = path.join(root, 'loom-wt');
git(loom, 'worktree', 'add', '-q', '-b', 'feature', wt);
const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-main-tree-plain-'));
process.on('exit', () => fs.rmSync(plain, { recursive: true, force: true }));

function run(command, cwd) {
  return spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ tool_input: { command }, cwd }),
    encoding: 'utf8',
  });
}
const blocked = (command, cwd) => {
  const r = run(command, cwd);
  assert.equal(r.status, 2, `${command} @ ${cwd}\n${r.stderr}`);
  assert.match(r.stderr, /ブランチの作業は worktree で行って/);
  assert.match(r.stderr, /git switch main/);
};
const passes = (command, cwd) => {
  const r = run(command, cwd);
  assert.equal(r.status, 0, `${command} @ ${cwd}\n${r.stderr}`);
  assert.equal(r.stderr, '');
};

test('loom の本体の作業ツリーで別のブランチへ切り替える操作を止める', () => {
  blocked('git switch feature-x', loom);
  blocked('git switch -c feature-x', loom);
  blocked('git checkout -b feature-x', loom);
  blocked('git checkout feature', loom);
  blocked('git switch -', loom);
  blocked(`git -C ${loom} switch feature-x`, plain);
});

test('main へ戻る切り替えと、ファイルを戻す checkout は通す', () => {
  passes('git switch main', loom);
  passes('git checkout main', loom);
  passes('git checkout -- a.txt', loom);
  passes('git checkout HEAD -- a.txt', loom);
  passes('git checkout', loom);
  passes('git checkout main a.txt', loom);
});

test('loom の worktree、ほかの repo、git の外では止めない', () => {
  passes('git switch -c feature-y', wt);
  passes(`git -C ${wt} checkout -b feature-z`, plain);
  passes('git switch -c feature-x', other);
  passes('git switch -c feature-x', noPlugin);
  passes('git switch -c feature-x', plain);
});

test('本体の作業ツリーが main 以外を開いているときの commit を止める', () => {
  passes(`git -C ${loom} commit -m x`, plain);
  git(loom, 'switch', '-q', '-c', 'stray');
  try {
    blocked(`git -C ${loom} commit -m x`, plain);
    blocked('git commit -m x', loom);
    passes('git switch main', loom);
  } finally {
    git(loom, 'switch', '-q', 'main');
  }
  git(loom, 'switch', '-q', '--detach');
  try {
    blocked('git commit -m x', loom);
  } finally {
    git(loom, 'switch', '-q', 'main');
  }
});

test('hooks.json の登録どおり sbx-unwrap-run を通すと、sbx で包んだ切り替えも止める', () => {
  const unwrap = path.join(__dirname, '..', 'sbx-unwrap-run.js');
  const via = (command) => spawnSync(process.execPath, [unwrap, SCRIPT], {
    input: JSON.stringify({ tool_input: { command }, cwd: plain }),
    encoding: 'utf8',
  });
  assert.equal(via(`sbx -w ${loom} 'git switch -c feature-x'`).status, 2);
  assert.equal(via(`sbx -w ${wt} 'git switch -c feature-q'`).status, 0);
});

test('git の切り替えや commit でないコマンドと、読めない入力は通す', () => {
  passes('git status', loom);
  passes('git log --oneline', loom);
  passes('ls', loom);
  const r = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
});
