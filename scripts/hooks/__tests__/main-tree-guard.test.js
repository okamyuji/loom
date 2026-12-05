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
fs.writeFileSync(path.join(origin, 'conflict.txt'), 'base\n');
git(origin, 'add', '.');
git(origin, 'commit', '-q', '-m', 'init');
// conflict.txt は topic でだけ書き換え、checkout -m の衝突を作れるようにする。
git(origin, 'switch', '-q', '-c', 'topic');
fs.writeFileSync(path.join(origin, 'conflict.txt'), 'base\ntopic\n');
git(origin, 'commit', '-q', '-am', 'topic');
git(origin, 'switch', '-q', 'main');
fs.mkdirSync(path.join(origin, 'rules'));
fs.writeFileSync(path.join(origin, 'rules', 'a.md'), 'a\n');
git(origin, 'add', '.');
git(origin, 'commit', '-q', '-m', 'rules');
// 本物の loom と同じく hook を main で追跡する。topic と HEAD~1 には hook のファイルが無い。
fs.mkdirSync(path.join(origin, 'scripts', 'git-hooks'), { recursive: true });
fs.copyFileSync(HOOK, path.join(origin, 'scripts', 'git-hooks', 'reference-transaction'));
fs.chmodSync(path.join(origin, 'scripts', 'git-hooks', 'reference-transaction'), 0o755);
git(origin, 'add', '.');
git(origin, 'commit', '-q', '-m', 'hook');
const installed = (dir) => path.join(dir, '.git', 'hooks', 'reference-transaction');

let n = 0;
function install(dir, extraEnv = {}) {
  return spawnSync(process.execPath, [INSTALL, dir], { env: { ...env, ...extraEnv }, encoding: 'utf8' });
}
function bareClone() {
  const dir = path.join(root, `clone${n++}`);
  git(root, 'clone', '-q', origin, dir);
  git(dir, 'branch', '-q', 'topic', 'origin/topic');
  return dir;
}
// 本体の clone に見立てた作業ツリーを作り、hook を入れる。
function clone() {
  const dir = bareClone();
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
  // topic と HEAD~1 には hook のファイルが無い。git はファイルを先に書き換えるので、
  // hook を作業ツリーへのリンクで置くとここで消えて呼ばれない。
  ['checkout', 'HEAD~1'],
  ['switch', '--orphan', 'neworph'],
  ['checkout', '--orphan', 'neworph2'],
  ['branch', '-m', 'renamed'],
]) {
  test(`blocks git ${args.join(' ')} in the main tree and leaves it on main`, () => {
    const dir = clone();
    const r = run(dir, ...args);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /git worktree add/);
    assert.doesNotMatch(r.stderr, /rebase --quit/);
    assert.doesNotMatch(r.stderr, /戻せませんでした|--orphan の始点/);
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
    assert.doesNotMatch(r.stderr, /戻せませんでした/);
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
    assert.doesNotMatch(r.stderr, /戻せませんでした/);
    assert.equal(head(dir), 'refs/heads/main');
    assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), '');
  });
}

test('keeps uncommitted changes when it blocks a branch switch', () => {
  const dir = clone();
  fs.appendFileSync(path.join(dir, 'keep.txt'), 'local\n');
  const r = run(dir, 'switch', 'topic');
  assert.match(r.stderr, /git worktree add/);
  assert.doesNotMatch(r.stderr, /戻せませんでした/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), 'M keep.txt');
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'base\nlocal\n');
  assert.ok(fs.existsSync(path.join(dir, 'rules', 'a.md')));
});

test('keeps staged and unstaged changes to one path and restores the other paths when it blocks a branch switch', () => {
  const dir = clone();
  fs.appendFileSync(path.join(dir, 'keep.txt'), 'staged\n');
  git(dir, 'add', 'keep.txt');
  fs.appendFileSync(path.join(dir, 'keep.txt'), 'unstaged\n');
  const r = run(dir, 'switch', 'topic');
  assert.match(r.stderr, /git worktree add/);
  assert.doesNotMatch(r.stderr, /戻せませんでした/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), 'MM keep.txt');
  assert.equal(git(dir, 'show', ':keep.txt'), 'base\nstaged');
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'base\nstaged\nunstaged\n');
});

test('keeps local changes without a false restore failure when it blocks checkout --orphan', () => {
  const dir = clone();
  fs.appendFileSync(path.join(dir, 'keep.txt'), 'staged\n');
  git(dir, 'add', 'keep.txt');
  const r = run(dir, 'checkout', '--orphan', 'o');
  assert.match(r.stderr, /git worktree add/);
  assert.doesNotMatch(r.stderr, /戻せませんでした/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'status', '--porcelain', '--untracked-files=no'), 'M  keep.txt');
  assert.equal(fs.readFileSync(path.join(dir, 'keep.txt'), 'utf8'), 'base\nstaged\n');
});

test('points to the paths left from the start point when it blocks checkout --orphan with a start point', () => {
  const dir = clone();
  const r = run(dir, 'checkout', '--orphan', 'o', 'topic');
  assert.match(r.stderr, /git worktree add/);
  assert.match(r.stderr, /--orphan の始点/);
  assert.doesNotMatch(r.stderr, /戻せませんでした/);
  assert.equal(head(dir), 'refs/heads/main');
});

test('asks to save local edits when checkout -m merged them cleanly and the restore cannot run', () => {
  const dir = clone();
  // topic は末尾に行を足し、手元は先頭を書き換える。衝突しないが、書き換わった path が残る。
  fs.writeFileSync(path.join(dir, 'conflict.txt'), 'local\n');
  const r = run(dir, 'checkout', '-m', 'topic');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /写しを取り/);
  assert.equal(head(dir), 'refs/heads/main');
});

test('blocks deleting main in a SHA-256 repository, whose null value has 64 zeros', () => {
  const o = path.join(root, `origin256-${n++}`);
  git(root, 'init', '-q', '-b', 'main', '--object-format=sha256', o);
  fs.mkdirSync(path.join(o, 'scripts', 'git-hooks'), { recursive: true });
  fs.copyFileSync(HOOK, path.join(o, 'scripts', 'git-hooks', 'reference-transaction'));
  git(o, 'add', '.');
  git(o, 'commit', '-q', '-m', 'hook');
  assert.equal(install(o).status, 0);
  const wt = path.join(root, `wt${n++}`);
  git(o, 'worktree', 'add', '-q', '-b', 'side', wt);
  const r = run(wt, 'branch', '-m', 'main', 'renamed');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /main ブランチを消す/);
  assert.equal(head(o), 'refs/heads/main');
});

test('reports how to recover when checkout -m leaves conflicts it cannot undo', () => {
  const dir = clone();
  fs.appendFileSync(path.join(dir, 'conflict.txt'), 'local\n');
  const r = run(dir, 'checkout', '-m', 'topic');
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /戻せませんでした/);
  assert.match(r.stderr, /git checkout HEAD -- <path>/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(fs.existsSync(path.join(dir, 'rules', 'a.md')), false);
  // 案内のとおり、衝突していない path を main から戻せる。手元の変更は衝突の印の中に残る。
  git(dir, 'checkout', 'HEAD', '--', 'rules');
  assert.ok(fs.existsSync(path.join(dir, 'rules', 'a.md')));
  assert.match(fs.readFileSync(path.join(dir, 'conflict.txt'), 'utf8'), /local/);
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

test('allows git pack-refs and git gc, which delete the loose main ref after packing it', () => {
  const dir = clone();
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'loose');
  assert.ok(fs.existsSync(path.join(dir, '.git', 'refs', 'heads', 'main')));
  git(dir, 'pack-refs', '--all');
  assert.equal(fs.existsSync(path.join(dir, '.git', 'refs', 'heads', 'main')), false);
  git(dir, 'commit', '-q', '--allow-empty', '-m', 'loose2');
  const r = run(dir, 'gc', '-q');
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(git(dir, 'log', '-1', '--format=%s', 'main'), 'loose2');
});

for (const withOld of [false, true]) test(`blocks git update-ref -d on a packed main${withOld ? ' with its old value' : ''}`, () => {
  const dir = clone();
  git(dir, 'pack-refs', '--all');
  // 古い値を渡しても、本当の削除は packed-refs 側の行（古い値 0）を足すので、pack-refs の片づけと区別できる。
  const old = withOld ? [git(dir, 'rev-parse', 'main')] : [];
  const r = run(dir, 'update-ref', '-d', 'refs/heads/main', ...old);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /main ブランチを消す/);
  assert.equal(head(dir), 'refs/heads/main');
  assert.equal(git(dir, 'rev-parse', '--verify', '-q', 'refs/heads/main').length, 40);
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

test('lets a main tree that is already off main return to main, then guards it', () => {
  const dir = bareClone();
  git(dir, 'switch', '-q', 'topic');
  // topic には hook のファイルが無いので、インストーラは何も置かない。
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(fs.existsSync(installed(dir)), false);
  git(dir, 'switch', '-q', 'main');
  assert.equal(install(dir).status, 0);
  assert.notEqual(run(dir, 'switch', 'topic').status, 0);
  assert.equal(head(dir), 'refs/heads/main');
});

test('install copies the hook as an executable file and is idempotent', () => {
  const dir = clone();
  const file = installed(dir);
  assert.equal(fs.lstatSync(file).isSymbolicLink(), false);
  assert.equal(fs.readFileSync(file, 'utf8'), fs.readFileSync(HOOK, 'utf8'));
  assert.ok(fs.statSync(file).mode & 0o100);
  const before = fs.statSync(file);
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  // 同じ内容なら書き換えない。書き換え中に別のセッションの git が hook を起こすと失敗するため。
  assert.equal(fs.statSync(file).ino, before.ino);
  assert.equal(fs.statSync(file).mtimeMs, before.mtimeMs);
});

// git version の出力だけを差し替えた git で install を流す。
function installWithGitVersion(dir, version) {
  const bin = fs.mkdtempSync(path.join(root, 'fakegit-'));
  const real = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\n[ "$3" = version ] && { echo "git version ${version}"; exit 0; }\nexec "${real}" "$@"\n`, { mode: 0o755 });
  return install(dir, { PATH: `${bin}:${process.env.PATH}` });
}

for (const version of ['2.39.5', '1.99.0', 'unknown']) {
  test(`install refuses git version ${version}, which is older than 2.46 or unreadable, whose HEAD updates skip the hook`, () => {
    const dir = bareClone();
    const r = installWithGitVersion(dir, version);
    assert.equal(r.status, 0);
    assert.match(r.stderr, /2\.46 より古い/);
    assert.equal(fs.existsSync(installed(dir)), false);
  });
}

for (const version of ['2.46.0', '3.0.0']) {
  test(`install accepts git version ${version}`, () => {
    const dir = bareClone();
    const r = installWithGitVersion(dir, version);
    assert.equal(r.stderr, '');
    assert.equal(fs.readFileSync(installed(dir), 'utf8'), fs.readFileSync(HOOK, 'utf8'));
  });
}

test('install refuses a repository-local hook directory that is a link to a shared directory', () => {
  const dir = bareClone();
  const shared = fs.mkdtempSync(path.join(root, 'shared-'));
  fs.symlinkSync(shared, path.join(dir, 'myhooks'));
  git(dir, 'config', 'core.hooksPath', 'myhooks');
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /リポジトリの外/);
  assert.deepEqual(fs.readdirSync(shared), []);
});

test('install replaces an older copy of its own hook', () => {
  const dir = clone();
  fs.writeFileSync(installed(dir), '#!/bin/sh\n# loom-main-tree-guard\nexit 0\n');
  fs.chmodSync(installed(dir), 0o644);
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(fs.readFileSync(installed(dir), 'utf8'), fs.readFileSync(HOOK, 'utf8'));
  assert.ok(fs.statSync(installed(dir)).mode & 0o100);
  assert.deepEqual(fs.readdirSync(path.dirname(installed(dir))).filter((f) => f.endsWith('.tmp')), []);
});

test('install leaves a hook it did not create untouched', () => {
  const dir = bareClone();
  const own = installed(dir);
  fs.writeFileSync(own, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const r = install(dir);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /が既にあるので/);
  assert.equal(fs.readFileSync(own, 'utf8'), '#!/bin/sh\nexit 0\n');
});

test('install follows a repository-local core.hooksPath', () => {
  const dir = bareClone();
  git(dir, 'config', 'core.hooksPath', 'myhooks');
  assert.equal(install(dir).status, 0);
  assert.equal(fs.readFileSync(path.join(dir, 'myhooks', 'reference-transaction'), 'utf8'), fs.readFileSync(HOOK, 'utf8'));
});

test('install refuses a core.hooksPath outside the repository, which other repositories share', () => {
  const dir = bareClone();
  const shared = path.join(root, `shared-hooks${n++}`);
  const cfg = path.join(root, `gitconfig${n++}`);
  fs.writeFileSync(cfg, `[core]\n\thooksPath = ${shared}\n`);
  const r = install(dir, { GIT_CONFIG_GLOBAL: cfg });
  assert.equal(r.status, 0);
  assert.match(r.stderr, /リポジトリの外/);
  assert.equal(fs.existsSync(path.join(shared, 'reference-transaction')), false);
});

test('install does nothing for a linked worktree or a non-repository', () => {
  const dir = bareClone();
  const wt = path.join(root, `wt${n++}`);
  git(dir, 'worktree', 'add', '-q', '-b', 'wt3', wt);
  assert.equal(install(wt).status, 0);
  assert.equal(fs.existsSync(installed(dir)), false);
  const plain = fs.mkdtempSync(path.join(root, 'plain-'));
  const r = install(plain);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
});
