'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseArgs, profile, resolveRepo, settingsLists, tmpDir, plan } = require('../sbx.js');

// sbx は macOS の sandbox-exec と macOS の一時領域の並びを前提にする。
const NOT_DARWIN = process.platform === 'darwin' ? false : 'sbx は macOS だけで動く';

const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sbx-test-')));
test.after(() => fs.rmSync(BASE, { recursive: true, force: true }));
const HOME = path.join(BASE, 'home');
const REPO = path.join(HOME, 'devs', 'a');
const SIBLING = path.join(HOME, 'devs', 'b');
const PLAIN = path.join(HOME, 'devs', 'plain');
for (const d of [REPO, SIBLING, PLAIN]) fs.mkdirSync(d, { recursive: true });
for (const d of [REPO, SIBLING]) execFileSync('git', ['init', '-q', d]);
fs.mkdirSync(path.join(REPO, 'src'));

const SETTINGS = path.join(BASE, 'settings.json');
fs.writeFileSync(
  SETTINGS,
  JSON.stringify({
    sandbox: {
      filesystem: { allowWrite: ['~/.cache', '/abs/cache', 'relative', 7], denyWrite: ['~/.cache/init.zsh'] },
      network: { allowUnixSockets: ['~/.colima/default/docker.sock'] },
    },
  })
);

test('引数は「コマンド1つ」か「-w ディレクトリ コマンド」だけを受け付ける', () => {
  assert.deepEqual(parseArgs(['ls']), { dir: null, cmd: 'ls' });
  assert.deepEqual(parseArgs(['-w', REPO, 'make']), { dir: REPO, cmd: 'make' });
  for (const bad of [[], ['-w'], ['-w', REPO], ['a', 'b'], ['-w', REPO, 'a', 'b'], ['-x', REPO, 'a']]) {
    assert.throws(() => parseArgs(bad), /使い方/, JSON.stringify(bad));
  }
});

test('settings.json の allowWrite と denyWrite を、~ を展開した絶対パスで読み、文字列でないものと相対パスは捨てる', () => {
  const s = settingsLists(SETTINGS, HOME);
  assert.deepEqual(s.allow, [path.join(HOME, '.cache'), '/abs/cache']);
  assert.deepEqual(s.deny, [path.join(HOME, '.cache', 'init.zsh')]);
});

test('settings.json を読めないとき、sandbox や filesystem が無いときは、何も許さない', () => {
  assert.deepEqual(settingsLists(path.join(BASE, 'nope.json'), HOME), { allow: [], deny: [] });
  const broken = path.join(BASE, 'broken.json');
  fs.writeFileSync(broken, '{');
  assert.deepEqual(settingsLists(broken, HOME), { allow: [], deny: [] });
  const bare = path.join(BASE, 'bare.json');
  fs.writeFileSync(bare, '{}');
  assert.deepEqual(settingsLists(bare, HOME), { allow: [], deny: [] });
  fs.writeFileSync(bare, '{"sandbox":{"filesystem":{"allowWrite":"~/x"}}}');
  assert.deepEqual(settingsLists(bare, HOME), { allow: [], deny: [] });
});

test('~ だけの項目はホームに展開する', () => {
  const only = path.join(BASE, 'tilde.json');
  fs.writeFileSync(only, '{"sandbox":{"filesystem":{"denyWrite":["~"]}}}');
  assert.deepEqual(settingsLists(only, HOME).deny, [HOME]);
});

test('TMPDIR はシステムの一時領域の下にあるときだけ使い、ホームなどを指していれば捨てる', { skip: NOT_DARWIN }, () => {
  assert.equal(tmpDir({ TMPDIR: os.tmpdir() }), fs.realpathSync(os.tmpdir()));
  assert.equal(tmpDir({ TMPDIR: os.userInfo().homedir }), null);
  assert.equal(tmpDir({ TMPDIR: '/' }), null);
  assert.equal(tmpDir({ TMPDIR: '/private/tmp' }), null);
  assert.equal(tmpDir({ TMPDIR: '/private/var/folders' }), null);
  assert.equal(tmpDir({ TMPDIR: path.join(BASE, 'missing') }), null);
  assert.equal(tmpDir({}), null);
});

// sandbox の規則は後に書いたものが勝つので、拒否、許可、denyWrite の順でなければならない。
test('プロファイルは書き込みを全面拒否してから、許す先だけを開け、denyWrite を最後に重ねる', () => {
  const p = profile({ writable: ['/w/a'], denied: ['/w/a/x'] });
  const order = ['(deny file-write*)', '(allow file-write* (subpath "/dev") (subpath "/w/a"))', '(deny file-write* (subpath "/w/a/x"))'];
  let at = -1;
  for (const s of order) {
    const i = p.indexOf(s);
    assert.ok(i > at, `${s} が順に並んでいない: ${p}`);
    at = i;
  }
  assert.ok(!p.includes('network'), p);
});

test('プロファイルの全文は、既定で許し、書き込みを拒み、許す先を空白で並べ、denyWrite を重ねた形になる', () => {
  assert.equal(
    profile({ writable: ['/w/a', '/w/b'], denied: ['/w/a/x', '/w/b/y'] }),
    '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "/dev") (subpath "/w/a") (subpath "/w/b"))(deny file-write* (subpath "/w/a/x") (subpath "/w/b/y"))'
  );
});

test('denyWrite が空なら、拒否の重ねを書かない', () => {
  assert.equal(profile({ writable: [], denied: [] }), '(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "/dev") )');
});

test('パスの " と \\ はプロファイルの中で文字列として閉じる', () => {
  const p = profile({ writable: ['/a"b\\c'], denied: [] });
  assert.ok(p.includes('(subpath "/a\\"b\\\\c")'), p);
});

test('リポジトリの中のディレクトリから、その最上位と .git を返す', () => {
  const r = resolveRepo(path.join(REPO, 'src'), HOME);
  assert.equal(r.top, REPO);
  assert.equal(r.common, path.join(REPO, '.git'));
});

test('リポジトリでない場所、無い場所、ホームとその上のリポジトリは拒む', () => {
  assert.throws(() => resolveRepo(PLAIN, HOME), /gitのリポジトリではありません/);
  assert.throws(() => resolveRepo(path.join(BASE, 'missing'), HOME), /ディレクトリがありません/);
  const gitHome = path.join(BASE, 'githome');
  fs.mkdirSync(path.join(gitHome, 'devs'), { recursive: true });
  execFileSync('git', ['init', '-q', gitHome]);
  assert.throws(() => resolveRepo(path.join(gitHome, 'devs'), gitHome), /ホームとその上/);
});

test('ホームより上にあるリポジトリは拒み、名前がホームの前方と一致するだけのリポジトリは受け付ける', () => {
  const above = path.join(BASE, 'above');
  fs.mkdirSync(path.join(above, 'u', 'home'), { recursive: true });
  execFileSync('git', ['init', '-q', above]);
  assert.throws(() => resolveRepo(above, path.join(above, 'u', 'home')), /ホームとその上/);
  const prefix = path.join(BASE, 'hom');
  execFileSync('git', ['init', '-q', prefix]);
  assert.equal(resolveRepo(prefix, path.join(BASE, 'home')).top, prefix);
});

// 指した先にも .git があるので、最上位の .git の有無だけでは止まらない。
test('core.worktree で別のリポジトリを指したリポジトリは拒む', () => {
  const repo = path.join(BASE, 'wt-attacker');
  const victim = path.join(BASE, 'wt-victim');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['init', '-q', victim]);
  execFileSync('git', ['-C', repo, 'config', 'core.worktree', victim]);
  assert.throws(() => resolveRepo(repo, HOME), /最上位の下にありません/);
});

// 渡したディレクトリ自体がリポジトリで、core.worktree がその親を指すと、渡した先は最上位の下に入ってしまう。
test('core.worktree で親を指し、最上位に .git が無いリポジトリは拒む', () => {
  const victim = path.join(BASE, 'victim2');
  const repo = path.join(victim, 'inner');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'config', 'core.worktree', victim]);
  assert.throws(() => resolveRepo(repo, HOME), /ディレクトリのリポジトリだけ/);
});

// worktree は消しても共有の .git に記録が残り、Claude の書ける場所で作り直すと記録と一致させられる。
test('git worktree の作業ツリーは、本物でも、消して作り直した偽物でも拒む', () => {
  const main = path.join(BASE, 'wt-main');
  const linked = path.join(BASE, 'wt-linked');
  execFileSync('git', ['init', '-q', main]);
  execFileSync('git', ['-C', main, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'init']);
  execFileSync('git', ['-C', main, 'worktree', 'add', '-q', linked]);
  assert.throws(() => resolveRepo(linked, HOME), /ディレクトリのリポジトリだけ/);
  const record = fs.readFileSync(path.join(linked, '.git'), 'utf8');
  fs.rmSync(linked, { recursive: true });
  fs.mkdirSync(linked);
  fs.writeFileSync(path.join(linked, '.git'), record);
  assert.throws(() => resolveRepo(linked, HOME), /ディレクトリのリポジトリだけ/);
  assert.throws(() => plan(['-w', linked, 'ls'], { home: HOME, env: {}, settingsPath: SETTINGS, cwd: PLAIN }), /ディレクトリのリポジトリだけ/);
});

// サブモジュールの git ディレクトリは -w で書けるので、その core.worktree を書き換えて範囲を祖先へ広げられる。
test('サブモジュールは拒み、親のリポジトリを渡せばサブモジュールの中も書き込み先に入る', () => {
  const sub = path.join(BASE, 'sm-sub');
  const parent = path.join(BASE, 'sm-parent');
  const id = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];
  for (const d of [sub, parent]) {
    execFileSync('git', ['init', '-q', d]);
    execFileSync('git', ['-C', d, ...id, 'commit', '-q', '--allow-empty', '-m', 'init']);
  }
  execFileSync('git', ['-C', parent, '-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', sub, 'mod']);
  assert.throws(() => resolveRepo(path.join(parent, 'mod'), HOME), /ディレクトリのリポジトリだけ/);
  assert.deepEqual(resolveRepo(parent, HOME), { top: parent, common: path.join(parent, '.git') });
});

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];

function initWithCommit(d) {
  execFileSync('git', ['init', '-q', d]);
  execFileSync('git', ['-C', d, ...ID, 'commit', '-q', '--allow-empty', '-m', 'init']);
}

test('偽の gitfile で別のリポジトリの .git を指したものは拒む', () => {
  const victim = path.join(BASE, 'gf-victim');
  const fake = path.join(BASE, 'gf-fake');
  initWithCommit(victim);
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, '.git'), `gitdir: ${path.join(victim, '.git')}\n`);
  assert.throws(() => resolveRepo(fake, HOME), /ディレクトリのリポジトリだけ/);
});

test('偽の gitfile で別のリポジトリのサブモジュールの git ディレクトリを指したものは拒む', () => {
  const sub = path.join(BASE, 'gs-sub');
  const parent = path.join(BASE, 'gs-parent');
  const fake = path.join(BASE, 'gs-fake');
  initWithCommit(sub);
  initWithCommit(parent);
  execFileSync('git', ['-C', parent, '-c', 'protocol.file.allow=always', 'submodule', '-q', 'add', sub, 'mod']);
  fs.mkdirSync(fake);
  fs.writeFileSync(path.join(fake, '.git'), `gitdir: ${path.join(parent, '.git', 'modules', 'mod')}\n`);
  // git はその git ディレクトリの core.worktree に従い本来の作業ツリーを最上位に返すので、最上位の下かの検査で先に止まる。
  assert.throws(() => resolveRepo(fake, HOME), /最上位の下にありません|ディレクトリのリポジトリだけ/);
});

test('偽の worktree の git ディレクトリで commondir を別のリポジトリへ向けたものは拒む', () => {
  const victim = path.join(BASE, 'fw-victim');
  const fake = path.join(BASE, 'fw-fake');
  const g = path.join(BASE, 'fw-gitdir');
  initWithCommit(victim);
  fs.mkdirSync(fake);
  fs.cpSync(path.join(victim, '.git', 'HEAD'), path.join(g, 'HEAD'));
  fs.writeFileSync(path.join(g, 'commondir'), `${path.join(victim, '.git')}\n`);
  fs.writeFileSync(path.join(g, 'gitdir'), `${path.join(fake, '.git')}\n`);
  fs.writeFileSync(path.join(fake, '.git'), `gitdir: ${g}\n`);
  assert.throws(() => resolveRepo(fake, HOME), /ディレクトリのリポジトリだけ/);
});

test('.git が別のリポジトリの .git や gitfile への symlink なら拒む', () => {
  const victim = path.join(BASE, 'ln-victim');
  initWithCommit(victim);
  const dirLink = path.join(BASE, 'ln-dir');
  fs.mkdirSync(dirLink);
  fs.symlinkSync(path.join(victim, '.git'), path.join(dirLink, '.git'));
  assert.throws(() => resolveRepo(dirLink, HOME), /ディレクトリのリポジトリだけ/);
  const gitfile = path.join(BASE, 'ln-gitfile');
  fs.writeFileSync(gitfile, `gitdir: ${path.join(victim, '.git')}\n`);
  const fileLink = path.join(BASE, 'ln-file');
  fs.mkdirSync(fileLink);
  fs.symlinkSync(gitfile, path.join(fileLink, '.git'));
  assert.throws(() => resolveRepo(fileLink, HOME), /ディレクトリのリポジトリだけ/);
});

test('上位のリポジトリの中に置いた入れ子のリポジトリが core.worktree で上位を指すものは拒む', () => {
  const outer = path.join(BASE, 'nest-outer');
  const inner = path.join(outer, 'inner');
  execFileSync('git', ['init', '-q', outer]);
  execFileSync('git', ['init', '-q', inner]);
  execFileSync('git', ['-C', inner, 'config', 'core.worktree', outer]);
  assert.throws(() => resolveRepo(inner, HOME), /ディレクトリのリポジトリだけ/);
});

test('.git がディレクトリなのに commondir で別の共有の .git を指すものは拒む', () => {
  const victim = path.join(BASE, 'dc-victim');
  const repo = path.join(BASE, 'dc-repo');
  initWithCommit(victim);
  execFileSync('git', ['init', '-q', repo]);
  fs.writeFileSync(path.join(repo, '.git', 'commondir'), `${path.join(victim, '.git')}\n`);
  assert.throws(() => resolveRepo(repo, HOME), /ディレクトリのリポジトリだけ/);
});

test('GIT_DIR や GIT_WORK_TREE を差しても、リポジトリでない場所はリポジトリにならない', (t) => {
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
  process.env.GIT_DIR = path.join(REPO, '.git');
  process.env.GIT_WORK_TREE = PLAIN;
  assert.throws(() => resolveRepo(PLAIN, HOME), /gitのリポジトリではありません/);
});

test('-w なしの計画は、キャッシュと一時領域だけに書かせ、リポジトリには書かせない', { skip: NOT_DARWIN }, () => {
  const p = plan(['echo hi'], { home: HOME, env: { TMPDIR: os.tmpdir() }, settingsPath: SETTINGS, cwd: PLAIN });
  assert.equal(p.cwd, PLAIN);
  assert.equal(p.args[0], '-p');
  assert.deepEqual(p.args.slice(2), ['/bin/zsh', '-c', 'echo hi']);
  assert.ok(p.args[1].includes(`(subpath ${JSON.stringify(path.join(HOME, '.cache'))})`));
  assert.ok(p.args[1].includes(`(subpath ${JSON.stringify(fs.realpathSync(os.tmpdir()))})`));
  assert.ok(!p.args[1].includes(REPO), p.args[1]);
});

test('zsh のヒアドキュメントの一時ファイルを、書ける一時領域へ向ける。一時領域が無ければ環境を変えない', { skip: NOT_DARWIN }, () => {
  const env = { TMPDIR: os.tmpdir(), KEEP: '1' };
  const p = plan(['cat <<EOF'], { home: HOME, env, settingsPath: SETTINGS, cwd: PLAIN });
  assert.equal(p.env.TMPPREFIX, path.join(fs.realpathSync(os.tmpdir()), 'zsh'));
  assert.equal(p.env.KEEP, '1');
  assert.equal(env.TMPPREFIX, undefined);
  const q = plan(['ls'], { home: HOME, env: { KEEP: '1' }, settingsPath: SETTINGS, cwd: PLAIN });
  assert.deepEqual(q.env, { KEEP: '1' });
});

test('-w の計画は、そのリポジトリだけを足し、隣のリポジトリは足さない。作業場所は渡したディレクトリ', () => {
  const p = plan(['-w', path.join(REPO, 'src'), 'make'], { home: HOME, env: {}, settingsPath: SETTINGS, cwd: PLAIN });
  assert.equal(p.cwd, path.join(REPO, 'src'));
  assert.ok(p.args[1].includes(`(subpath ${JSON.stringify(REPO)})`));
  assert.ok(!p.args[1].includes(SIBLING), p.args[1]);
});

// 起動まで進む経路は sandbox-exec の入れ子になり Claude のサンドボックスの中では動かないので、手前で止まる経路だけを試す。
test('CLI は誤った引数とリポジトリでない -w を終了コード2で止め、コマンドを動かさない', () => {
  const { spawnSync } = require('node:child_process');
  const cli = path.join(__dirname, '..', 'sbx.js');
  const marker = path.join(BASE, 'should-not-exist');
  for (const args of [[], ['a', 'b'], ['-w', PLAIN, `touch ${marker}`], ['-w', path.join(BASE, 'missing'), `touch ${marker}`]]) {
    const r = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
    assert.equal(r.status, 2, JSON.stringify(args));
    assert.match(r.stderr, /^sbx: /, JSON.stringify(args));
  }
  assert.equal(fs.existsSync(marker), false);
});

// Claude のサンドボックスの中では入れ子を拒まれて 71、外では 0 になる。どちらでも sandbox-exec を起動できたことは分かる。
test('CLI は正しい引数なら /usr/bin/sandbox-exec を起動する', { skip: NOT_DARWIN }, () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'sbx.js'), 'true'], { encoding: 'utf8' });
  assert.ok(r.status === 0 || (r.status === 71 && r.stderr.includes('sandbox_apply')), `${r.status} ${r.stderr}`);
});

// 作るだけで消さないプローブにして、守りが壊れていてもホームに空のファイルが1つ残るだけにする。
test('外側のサンドボックスが無い環境では、-w なしの CLI はホームへ書けない', { skip: NOT_DARWIN }, (t) => {
  const { spawnSync } = require('node:child_process');
  const cli = path.join(__dirname, '..', 'sbx.js');
  const run = (cmd) => spawnSync(process.execPath, [cli, cmd], { encoding: 'utf8' });
  if (run('true').status === 71) return t.skip('Claude のサンドボックスの中では sandbox-exec を入れ子にできない');
  const probe = path.join(os.userInfo().homedir, `.sbx-test-probe-${process.pid}`);
  const r = run(`touch '${probe}'`);
  const created = fs.existsSync(probe);
  if (created) fs.unlinkSync(probe);
  assert.notEqual(r.status, 0, r.stderr);
  assert.equal(created, false);
  const ok = path.join(fs.realpathSync(os.tmpdir()), `sbx-ok-${process.pid}`);
  t.after(() => fs.rmSync(ok, { force: true }));
  assert.equal(run(`touch '${ok}'`).status, 0);
});

test('-w の先がリポジトリでなければ、計画を作らない', () => {
  assert.throws(() => plan(['-w', PLAIN, 'make'], { home: HOME, env: {}, settingsPath: SETTINGS, cwd: PLAIN }), /gitのリポジトリではありません/);
});

test('bin/sbx は sbx.js を起動し、引数なしなら使い方を出す', () => {
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(path.join(__dirname, '..', '..', 'bin', 'sbx'), [], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^sbx: 使い方: sbx '<cmd>'/);
});
