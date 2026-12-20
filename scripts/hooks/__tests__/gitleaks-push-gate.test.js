'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const HOOK = path.join(__dirname, '..', 'gitleaks-push-gate.js');
// 本物の gitleaks が要る試験は、PATH に無い環境（CI の runner など）で skip する。
const NO_GITLEAKS = spawnSync('gitleaks', ['version']).error ? 'gitleaks が PATH に無い' : false;

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

const made = [];
test.after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

// origin（bare）と、origin に push 済みの main を持つ作業リポジトリを作る
function makeRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'glgate-'));
  made.push(base);
  const remote = path.join(base, 'remote.git');
  const work = path.join(base, 'work');
  spawnSync('git', ['init', '-q', '--bare', remote]);
  spawnSync('git', ['init', '-q', '-b', 'main', work]);
  git(work, 'config', 'user.email', 't@example.invalid');
  git(work, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(work, 'README.md'), 'hello\n');
  git(work, 'add', '.');
  git(work, 'commit', '-q', '-m', 'init');
  git(work, 'remote', 'add', 'origin', remote);
  git(work, 'push', '-q', '-u', 'origin', 'main');
  return work;
}

function commitFile(work, name, body) {
  fs.writeFileSync(path.join(work, name), body);
  git(work, 'add', name);
  git(work, 'commit', '-q', '-m', `add ${name}`);
}

function entropy(s) {
  const counts = {};
  for (const ch of s) counts[ch] = (counts[ch] || 0) + 1;
  return -Object.values(counts).reduce((sum, n) => sum + (n / s.length) * Math.log2(n / s.length), 0);
}

// 検出させたい値は実行時に作る。リポジトリにリテラルを残さないため
// gitleaks の generic-api-key は entropy 3.5 未満を見逃し、40 桁の乱数の 16 進は約 5% がそれに当たる
function fakeSecretLine() {
  let value;
  do value = crypto.randomBytes(20).toString('hex');
  while (entropy(value) < 3.7);
  return `api_key = "${value}"\n`;
}

function run(command, cwd) {
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: 's' });
  return spawnSync('node', [HOOK], { input, encoding: 'utf8' });
}

test('blocks git push when an unpushed commit contains a secret', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  const r = run('git push', work);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /config\.py/);
});

test('scans commits that only another remote has when pushing to origin', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  const base = path.dirname(work);
  const upstream = path.join(base, 'upstream.git');
  spawnSync('git', ['clone', '-q', '--bare', path.join(base, 'remote.git'), upstream]);
  const other = path.join(base, 'other');
  spawnSync('git', ['clone', '-q', '-b', 'main', upstream, other]);
  git(other, 'config', 'user.email', 't@example.invalid');
  git(other, 'config', 'user.name', 't');
  commitFile(other, 'config.py', fakeSecretLine());
  git(other, 'push', '-q', 'origin', 'main');
  git(work, 'remote', 'add', 'upstream', upstream);
  git(work, 'fetch', '-q', 'upstream');
  git(work, 'merge', '-q', '--ff-only', 'upstream/main');
  const r = run('git push origin main', work);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /config\.py/);
});

test('allows git push when unpushed commits are clean', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'notes.md', 'nothing secret here\n');
  assert.strictEqual(run('git push', work).status, 0);
});

// gitleaks は検出が無くても報告ファイルを書くので、どの終わり方でも消さないと一時領域にたまる。
test('removes the gitleaks report whether or not it finds anything', { skip: NO_GITLEAKS }, () => {
  const left = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('gitleaks-push-gate-')).sort();
  const before = left();
  const clean = makeRepo();
  commitFile(clean, 'notes.md', 'nothing secret here\n');
  assert.strictEqual(run('git push', clean).status, 0);
  const dirty = makeRepo();
  commitFile(dirty, 'config.py', fakeSecretLine());
  assert.strictEqual(run('git push', dirty).status, 2);
  assert.deepStrictEqual(left(), before);
});

// gitleaks 8.30.1 は git のオブジェクトを読めなくても、0 commits scanned のまま終了コード 0 で終わる。
test('blocks git push when gitleaks reports a read error even with exit code 0', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'notes.md', 'clean\n');
  const blob = git(work, 'rev-parse', 'HEAD:notes.md');
  fs.rmSync(path.join(work, '.git', 'objects', blob.slice(0, 2), blob.slice(2)));
  const r = run('git push', work);
  assert.strictEqual(r.status, 2);
  const tail = r.stderr.split('gitleaks が git を読めませんでした: ')[1];
  assert.ok(tail.endsWith('no leaks found\n'), JSON.stringify(tail));
  assert.ok(tail.includes('0 commits scanned') && !tail.includes('\x1b['), tail);
  assert.ok(tail.length <= 301, String(tail.length));
});

test('resolves the repository from a preceding cd', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  const r = run(`cd ${work} && git push -q origin main`, os.tmpdir());
  assert.strictEqual(r.status, 2);
});

test('resolves the repository from git -C', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  assert.strictEqual(run(`git -C ${work} push`, os.tmpdir()).status, 2);
});

test('catches a secret added and then removed in later commits', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  commitFile(work, 'config.py', 'api_key = ENV["API_KEY"]\n');
  assert.strictEqual(run('git push', work).status, 2);
});

test('ignores commands that are not git push', () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  assert.strictEqual(run('git status', work).status, 0);
  assert.strictEqual(run('echo gitpush', work).status, 0);
});

// 行末の gitleaks:allow は書いた本人が検査を外せるので、gate では効かせない。
test('blocks a secret even when its line carries a gitleaks:allow comment', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine().replace('\n', ' # gitleaks:allow\n'));
  const r = run('git push', work);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /config\.py/);
});

test('lets the user-approved bypass marker through', () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  assert.strictEqual(run('git push # gitleaks-ok', work).status, 0);
});

test('blocks git push when gitleaks cannot run', () => {
  const work = makeRepo();
  commitFile(work, 'notes.md', 'clean\n');
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: work });
  const env = { ...process.env, PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` };
  const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /gitleaks を起動できません/);
});

test('blocks git push and shows the tail of stderr when gitleaks exits abnormally', () => {
  const work = makeRepo();
  commitFile(work, 'notes.md', 'clean\n');
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'glgate-bin-'));
  made.push(bin);
  fs.writeFileSync(path.join(bin, 'gitleaks'), `#!/bin/sh\nprintf 'HEAD%0400dTAIL\\n  ' 0 >&2\nexit 3\n`, { mode: 0o755 });
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push' }, cwd: work });
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
  const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env });
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /gitleaks が異常終了しました（exit 3）: 0+TAIL$/m);
  assert.doesNotMatch(r.stderr, /HEAD/);
  assert.strictEqual((r.stderr.match(/0+TAIL/) || [''])[0].length, 300);
});

test('引用符の中の git push も止め、文字列を実行する形も止める', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  commitFile(work, 'config.py', fakeSecretLine());
  for (const c of [`grep -nE 'release|git push|tag -a' x.md`, `bash -c 'git push'`, `eval "git push"`]) {
    assert.strictEqual(run(c, work).status, 2, c);
  }
});

test('git の語や -C や cd が複数ある呼び出しは、gitleaks を回す前に止め、1つずつ打ち直させる', () => {
  const work = makeRepo();
  for (const c of ['git status && git push', 'git -C a status && git -C b push']) {
    const r = run(c, work);
    assert.strictEqual(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
});

test('cd を使う形は、gitleaks を回す前に止め、git -C で打ち直させる', () => {
  const work = makeRepo();
  for (const c of [`cd ${work} && git push`, `(cd ${work} && git push)`, 'pushd x; git push']) {
    const r = run(c, os.tmpdir());
    assert.strictEqual(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
});

test('GIT_DIR や --git-dir がある呼び出しは、gitleaks を回す前に止め、git -C で打ち直させる', () => {
  const work = makeRepo();
  for (const c of ['GIT_DIR=/x git push', 'git --git-dir=/x push']) {
    const r = run(c, work);
    assert.strictEqual(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
});

test('明示の -C がリポジトリに解決できないときは、通さず止める', () => {
  const r = run('git -C /nonexistent/not-a-repo push', os.tmpdir());
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /-C の対象をリポジトリとして読めません/);
});

test('ignores git push outside any repository', () => {
  assert.strictEqual(run('git push', os.tmpdir()).status, 0);
});

test('blocks a push that names another branch carrying a secret', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  git(work, 'switch', '-q', '-c', 'other');
  commitFile(work, 'config.py', fakeSecretLine());
  git(work, 'switch', '-q', 'main');
  const r = run('git push origin other', work);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /config\.py/);
});

test('does not scan unpushed work on a branch the push does not send', { skip: NO_GITLEAKS }, () => {
  const work = makeRepo();
  git(work, 'switch', '-q', '-c', 'other');
  commitFile(work, 'config.py', fakeSecretLine());
  git(work, 'switch', '-q', 'main');
  commitFile(work, 'notes.md', 'nothing secret here\n');
  assert.strictEqual(run('git push origin main', work).status, 0);
});

test('blocks when git cannot tell what the push sends', () => {
  const work = makeRepo();
  const r = run('git push nowhere main', work);
  assert.strictEqual(r.status, 2);
  assert.match(r.stderr, /問い合わせられません/);
});

test('does not start gitleaks for a push that sends no commits', () => {
  const work = makeRepo();
  git(work, 'push', '-q', 'origin', 'main:gone');
  // PATH には git だけを置く。gitleaks を起動しようとすれば、起動できずに止まる。
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'glgate-bin-'));
  made.push(bin);
  const gitPath = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  fs.symlinkSync(gitPath, path.join(bin, 'git'));
  const input = JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'git push origin --delete gone' }, cwd: work, session_id: 's' });
  const r = spawnSync(process.execPath, [HOOK], { input, encoding: 'utf8', env: { ...process.env, PATH: bin } });
  assert.strictEqual(r.status, 0, r.stderr);
});
