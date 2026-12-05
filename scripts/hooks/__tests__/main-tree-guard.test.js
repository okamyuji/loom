'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const INSTALL = path.join(__dirname, '..', 'install-main-tree-guard.js');
const HOOK = path.join(__dirname, '..', '..', 'git-hooks', 'reference-transaction');

// 利用者の全体設定（pull.rebase や core.hooksPath）に左右されないようにする。
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const run = (cwd, ...args) => spawnSync('git', args, { cwd, env, encoding: 'utf8' });
const git = (cwd, ...args) => {
  const r = run(cwd, ...args);
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'main-tree-guard-')));
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
const origin = path.join(root, 'origin');
git(root, 'init', '-q', '-b', 'main', origin);
// keep.txt は両方のブランチにあるので、書き換えたままでも git 自身は切り替えを断らない。
fs.writeFileSync(path.join(origin, 'keep.txt'), 'base\n');
git(origin, 'add', '.');
git(origin, 'commit', '-q', '-m', 'init');
git(origin, 'branch', 'topic');
fs.mkdirSync(path.join(origin, 'rules'));
fs.writeFileSync(path.join(origin, 'rules', 'a.md'), 'a\n');
git(origin, 'add', '.');
git(origin, 'commit', '-q', '-m', 'rules');

let n = 0;
function install(dir) {
  return spawnSync(process.execPath, [INSTALL, dir], { env, encoding: 'utf8' });
}
// 本体の clone に見立てた作業ツリーを作り、hook を入れる。
function clone() {
  const dir = path.join(root, `clone${n++}`);
  git(root, 'clone', '-q', origin, dir);
  git(dir, 'branch', '-q', 'topic', 'origin/topic');
  fs.mkdirSync(path.join(dir, 'scripts', 'git-hooks'), { recursive: true });
  fs.copyFileSync(HOOK, path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'));
  fs.chmodSync(path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'), 0o755);
  assert.equal(install(dir).status, 0);
  return dir;
}
const head = (dir) => run(dir, 'symbolic-ref', '-q', 'HEAD').stdout.trim() || 'DETACHED';
const rebasing = (dir) => ['rebase-merge', 'rebase-apply'].some((d) => fs.existsSync(path.join(dir, '.git', d)));

for (const args of [
  ['switch', 'topic'],
  ['checkout', 'topic'],
  ['checkout', 'topic', '--'],
  ['switch', '-c', 'x'],
  ['checkout', '-b', 'x'],
  ['switch', '--detach'],
  ['checkout', 'HEAD~1'],
  ['branch', '-m', 'renamed'],
]) {
  test(`blocks git ${args.join(' ')} in the main tree and leaves it on main`, () => {
    const dir = clone();
    const r = run(dir, ...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /git worktree add/);
    assert.doesNotMatch(r.stderr, /rebase --quit/);
    assert.equal(head(dir), 'refs/heads/main');
    assert.equal(rebasing(dir), false);
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.ok(fs.existsSync(path.join(dir, 'rules', 'a.md')));
  });
}

for (const args of [
  ['rebase', '--root', 'topic'],
  ['rebase', 'main', 'topic'],
]) {
  test(`blocks git ${args.join(' ')} and points to rebase --quit, which leaves main intact`, () => {
    const dir = clone();
    const r = run(dir, ...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /git rebase --quit/);
    assert.equal(head(dir), 'refs/heads/main');
    git(dir, 'rebase', '--quit');
    assert.equal(rebasing(dir), false);
    assert.equal(head(dir), 'refs/heads/main');
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
    assert.ok(fs.existsSync(path.join(dir, 'rules', 'a.md')));
  });
}

// コマンドの書き方によらず止まることを、本物のシェルで確かめる。
for (const [name, script] of [
  ['a quoted branch name', 'git checkout "topic"'],
  ['a clustered -fm rename', 'git branch -fm renamed'],
  ['a variable reassigned after the call', 'L="$LOOM"; git -C "$L" switch topic; L=/tmp'],
  ['stacked -C options', 'git -C "$(dirname "$LOOM")" -C "$(basename "$LOOM")" switch topic'],
  ['a switch after a commit on main', 'git commit -q --allow-empty -m note; git -c color.ui=false switch topic'],
]) {
  test(`blocks ${name} run through a shell`, () => {
    const dir = clone();
    // $LOOM を使う形は、指摘と同じく loom の外から打つ。
    const cwd = script.includes('$LOOM') ? os.tmpdir() : dir;
    const r = spawnSync('sh', ['-c', script], { cwd, env: { ...env, LOOM: dir }, encoding: 'utf8' });
    assert.match(r.stderr, /git worktree add/);
    assert.equal(head(dir), 'refs/heads/main');
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  });
}

test('keeps uncommitted changes when it blocks a branch switch', () => {
  const dir = clone();
  fs.appendFileSync(path.join(dir, 'keep.txt'), 'local\n');
  const r = run(dir, 'switch', 'topic');
  assert.match(r.stderr, /git worktree add/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), 'M keep.txt');
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'base\nlocal\n');
  assert.ok(fs.existsSync(path.join(dir, 'rules', 'a.md')));
  assert.equal(fs.existsSync(path.join(dir, '.git', 'loom-main-guard-target')), false);
});

test('allows a commit on main', () => {
  const dir = clone();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'local');
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'local');
});

test('allows git pull --rebase with local and upstream commits', () => {
  const dir = clone();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'local');
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'upstream');
  git(dir, 'pull', '-q', '--rebase');
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'log', '-2', '--format=%s'), 'local\nupstream');
});

test('allows git pull --ff-only', () => {
  const dir = clone();
  git(origin, 'commit', '-q', '--allow-empty', '-m', 'upstream-ff');
  git(dir, 'pull', '-q', '--ff-only');
  assert.equal(git(dir, 'log', '-1', '--format=%s'), 'upstream-ff');
});

test('allows switching to main when already on main', () => {
  const dir = clone();
  git(dir, 'switch', '-q', 'main');
  assert.equal(head(dir), 'refs/heads/main');
});

test('allows worktree add and branch switches inside the linked worktree', () => {
  const dir = clone();
  const wt = path.join(root, `wt${n++}`);
  git(dir, 'worktree', 'add', '-q', '-b', 'wt1', wt);
  git(wt, 'switch', '-q', '-c', 'wt2');
  git(wt, 'checkout', '-q', 'topic');
  assert.equal(head(wt), 'refs/heads/topic');
  assert.equal(head(dir), 'refs/heads/main');
});

test('blocks renaming main from a linked worktree, which would move the main tree HEAD', () => {
  const dir = clone();
  const wt = path.join(root, `wt${n++}`);
  git(dir, 'worktree', 'add', '-q', '-b', 'wt4', wt);
  const r = run(wt, 'branch', '-m', 'main', 'renamed');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /main ブランチを消す/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'branch', '--list', 'main', '--format=%(refname:short)'), 'main');
});

test('lets a main tree that is already off main return to main', () => {
  const dir = path.join(root, `clone${n++}`);
  git(root, 'clone', '-q', origin, dir);
  git(dir, 'switch', '-q', 'topic');
  fs.mkdirSync(path.join(dir, 'scripts', 'git-hooks'), { recursive: true });
  fs.copyFileSync(HOOK, path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'));
  fs.chmodSync(path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'), 0o755);
  assert.equal(install(dir).status, 0);
  git(dir, 'switch', '-q', 'main');
  assert.equal(head(dir), 'refs/heads/main');
});

test('install links the hook and is idempotent', () => {
  const dir = clone();
  const link = path.join(dir, '.git', 'hooks', 'reference-transaction');
  assert.equal(fs.readlinkSync(link), path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'));
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(fs.readlinkSync(link), path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'));
});

test('install leaves a hook it did not create untouched', () => {
  const dir = path.join(root, `clone${n++}`);
  git(root, 'clone', '-q', origin, dir);
  const own = path.join(dir, '.git', 'hooks', 'reference-transaction');
  fs.writeFileSync(own, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /が既にあるので/);
  assert.equal(fs.readFileSync(own, 'utf8'), '#!/bin/sh\nexit 0\n');
});

test('install follows core.hooksPath', () => {
  const dir = path.join(root, `clone${n++}`);
  git(root, 'clone', '-q', origin, dir);
  git(dir, 'config', 'core.hooksPath', 'myhooks');
  fs.mkdirSync(path.join(dir, 'scripts', 'git-hooks'), { recursive: true });
  fs.copyFileSync(HOOK, path.join(dir, 'scripts', 'git-hooks', 'reference-transaction'));
  assert.equal(install(dir).status, 0);
  assert.ok(fs.lstatSync(path.join(dir, 'myhooks', 'reference-transaction')).isSymbolicLink());
});

test('install does nothing for a linked worktree or a non-repository', () => {
  const dir = clone();
  fs.rmSync(path.join(dir, '.git', 'hooks', 'reference-transaction'));
  const wt = path.join(root, `wt${n++}`);
  git(dir, 'worktree', 'add', '-q', '-b', 'wt3', wt);
  assert.equal(install(wt).status, 0);
  // existsSync はリンクをたどるので、リンク先の無いリンクも無いと答える。lstat で見る。
  assert.throws(() => fs.lstatSync(path.join(dir, '.git', 'hooks', 'reference-transaction')), { code: 'ENOENT' });
  const plain = fs.mkdtempSync(path.join(root, 'plain-'));
  const r = install(plain);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
});
