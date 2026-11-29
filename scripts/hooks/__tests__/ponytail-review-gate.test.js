'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'ponytail-review-gate.js');

const made = [];
function tmp(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(d);
  return d;
}
test.after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function repoIn(base) {
  const repo = path.join(base, 'repo');
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  return repo;
}

function mark(repo, home, pluginData) {
  return spawnSync(process.execPath, [SCRIPT, 'mark'], {
    input: JSON.stringify({
      session_id: 's1',
      cwd: repo,
      hook_event_name: 'PostToolUse',
      tool_name: 'Skill',
      tool_input: { skill: 'ponytail:ponytail-review' },
    }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: pluginData },
  });
}

test('CLAUDE_PLUGIN_DATA があれば記録はその下に書き、HOME には書かない', () => {
  const base = tmp('ponytail-gate-');
  const home = path.join(base, 'home');
  const data = path.join(base, 'data');
  fs.mkdirSync(home);
  assert.equal(mark(repoIn(base), home, data).status, 0);
  assert.equal(fs.readdirSync(path.join(data, 'ponytail-review')).length, 1);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);
});

test('CLAUDE_PLUGIN_DATA が無ければ HOME の ~/.claude/state に書く', () => {
  const base = tmp('ponytail-gate-');
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  assert.equal(mark(repoIn(base), home, '').status, 0);
  assert.equal(fs.readdirSync(path.join(home, '.claude', 'state', 'ponytail-review')).length, 1);
});

function gate(repo, command, home, pluginData = '') {
  return spawnSync(process.execPath, [SCRIPT, 'gate'], {
    input: JSON.stringify({ session_id: 's1', cwd: repo, tool_input: { command } }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: pluginData },
  });
}

function fresh() {
  const base = tmp('ponytail-gate-');
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  return { repo: repoIn(base), home };
}

test('引用符の中の commit や push も止め、文字列を実行する形も止める', () => {
  const { repo, home } = fresh();
  for (const c of [`grep -nE 'release|git push|tag -a' x.md`, `bash -c 'git commit -m x'`, `eval "git push"`]) {
    assert.equal(gate(repo, c, home).status, 2, c);
  }
});

function touch(repo, home, file) {
  return spawnSync(process.execPath, [SCRIPT, 'touch'], {
    input: JSON.stringify({ session_id: 's1', cwd: repo, tool_input: { file_path: file } }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: '' },
  });
}

test('gate はレビュー前の commit を止め、mark の後は通し、touch の後はまた止める', () => {
  const { repo, home } = fresh();
  assert.equal(gate(repo, 'git commit -m x', home).status, 2);
  assert.equal(mark(repo, home, '').status, 0);
  assert.equal(gate(repo, 'git commit -m x', home).status, 0);
  assert.equal(touch(repo, home, path.join(repo, 'a.js')).status, 0);
  assert.equal(gate(repo, 'git commit -m x', home).status, 2);
});

test('別のセッションのレビュー記録では通さない', () => {
  const { repo, home } = fresh();
  mark(repo, home, '');
  const other = spawnSync(process.execPath, [SCRIPT, 'gate'], {
    input: JSON.stringify({ session_id: 's2', cwd: repo, tool_input: { command: 'git commit -m x' } }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: '' },
  });
  assert.equal(other.status, 2);
});

test('リポジトリの外のファイルの編集は記録を消さない', () => {
  const { repo, home } = fresh();
  mark(repo, home, '');
  touch(repo, home, path.join(os.tmpdir(), 'not-in-repo-file.txt'));
  assert.equal(gate(repo, 'git commit -m x', home).status, 0);
});

test('git の語や -C や cd が複数ある呼び出しは、レビュー済みでも止め、1つずつ打ち直させる', () => {
  const { repo, home } = fresh();
  assert.equal(mark(repo, home, '').status, 0);
  for (const c of ['git add . && git commit -m x', 'git -C a status && git -C b push']) {
    const r = gate(repo, c, home);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
  assert.equal(gate(repo, 'git commit -m x', home).status, 0);
});

test('cd を使う形は止めて git -C で打ち直させ、絶対パスの -C で別リポジトリを見る', () => {
  const a = fresh();
  const b = fresh();
  assert.equal(mark(a.repo, a.home, '').status, 0);
  for (const c of [`cd ${b.repo} && git commit -m x`, `(cd ${b.repo} && git push)`]) {
    const r = gate(a.repo, c, a.home);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
  const r = gate(a.repo, `git -C ${b.repo} commit -m x`, a.home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /\/ponytail-review が未実行/);
});

test('GIT_DIR や --git-dir がある呼び出しは、レビュー済みでも止め、git -C で打ち直させる', () => {
  const { repo, home } = fresh();
  assert.equal(mark(repo, home, '').status, 0);
  for (const c of ['GIT_DIR=/x git commit -m x', 'git --git-dir=/x push']) {
    const r = gate(repo, c, home);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
});

test('引用符の外の commit と push は止める', () => {
  const { repo, home } = fresh();
  for (const c of ['git commit -m x', 'cd x && git push', 'git commit -m "a b" && git push']) {
    assert.equal(gate(repo, c, home).status, 2, c);
  }
});
