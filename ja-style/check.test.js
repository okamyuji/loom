// node --test check.test.js
// .ja-style.json を対象ファイルの所属ディレクトリから上位へ探す挙動の検査。cwd がリポジトリ外でも exclude / scene が効くこと。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'jastyle-data-'));
process.env.LOOM_JA_STYLE_DIR = DATA_DIR;
process.on('exit', () => fs.rmSync(DATA_DIR, { recursive: true, force: true }));
const c = require('./check.js');

const NG = 'これは日本語の本文で Stripe が 3 回動く例です。'; // halfwidth-space-jp-alnum (error) を確実に踏む
const sessionId = `jastyle-test-${process.pid}`;
const sessionFile = path.join(DATA_DIR, `session-${sessionId}.jsonl`);

function mk(root) {
  fs.mkdirSync(path.join(root, 'repo', 'sub'), { recursive: true });
  fs.mkdirSync(path.join(root, 'off'), { recursive: true });
  fs.writeFileSync(path.join(root, 'repo', '.ja-style.json'), JSON.stringify({ exclude: ['LOG.md'] }));
  fs.writeFileSync(path.join(root, 'off', '.ja-style.json'), JSON.stringify({ scene: 'off' }));
  fs.writeFileSync(path.join(root, 'repo', 'sub', 'LOG.md'), NG);
  fs.writeFileSync(path.join(root, 'repo', 'sub', 'doc.md'), NG);
  fs.writeFileSync(path.join(root, 'off', 'x.md'), NG);
}

test('per-file project config', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jastyle-'));
  mk(root);
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); try { fs.unlinkSync(sessionFile); } catch { /* none */ } });
  const log = path.join(root, 'repo', 'sub', 'LOG.md');
  const doc = path.join(root, 'repo', 'sub', 'doc.md');
  const offDoc = path.join(root, 'off', 'x.md');

  await t.test('loadProjectConfigForFile walks up from the file directory', () => {
    assert.deepEqual(c.loadProjectConfigForFile(log, root), { exclude: ['LOG.md'] });
    assert.deepEqual(c.loadProjectConfigForFile(offDoc, root), { scene: 'off' });
  });

  await t.test('loadProjectConfigForFile falls back to cwd config when none is found', () => {
    fs.writeFileSync(path.join(root, '.ja-style.json'), JSON.stringify({ disabled: ['x'] }));
    fs.mkdirSync(path.join(root, 'plain'), { recursive: true });
    assert.deepEqual(c.loadProjectConfigForFile(path.join(root, 'plain', 'y.md'), root), { disabled: ['x'] });
    fs.unlinkSync(path.join(root, '.ja-style.json'));
  });

  await t.test('post: excluded file in repo is skipped even when cwd is outside the repo', () => {
    const r = c.runPost({ cwd: root, session_id: sessionId, tool_input: { file_path: log, content: NG } });
    assert.deepEqual(r, {});
  });

  await t.test('post: non-excluded file in the same repo is still blocked', () => {
    const r = c.runPost({ cwd: root, session_id: sessionId, tool_input: { file_path: doc, content: NG } });
    assert.equal(r.decision, 'block');
  });

  await t.test('post: scene off in the file repo disables the check', () => {
    const r = c.runPost({ cwd: root, session_id: sessionId, tool_input: { file_path: offDoc, content: NG } });
    assert.deepEqual(r, {});
  });

  await t.test('stop: re-check honors the file repo exclude', () => {
    c.appendSession(sessionId, { t: 'file', p: log });
    const r = c.runStop({ cwd: root, session_id: sessionId });
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /doc\.md/);
    assert.doesNotMatch(r.reason, /LOG\.md/);
  });
});

const LOOM_ROOT = path.resolve(__dirname, '..');
const BASE = [{ id: 'a', pattern: 'x', severity: 'warn', message: '', good: ['y'], scenes: ['*'] }, { id: 'b', pattern: 'z', severity: 'error', message: '', good: ['w'], scenes: ['*'] }];

function overlay(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jastyle-ovl-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const files = { base: path.join(dir, 'rules.json'), local: path.join(dir, 'sub', 'rules.local.json') };
  fs.writeFileSync(files.base, `${JSON.stringify(BASE, null, 2)}\n`);
  const readLocal = () => JSON.parse(fs.readFileSync(files.local, 'utf8'));
  const readBase = () => JSON.parse(fs.readFileSync(files.base, 'utf8'));
  return { files, readLocal, readBase };
}

test('add writes to the local overlay', async (t) => {
  const quiet = (tt) => tt.mock.method(console, 'error', () => {});
  await t.test('adds to local.rules, creates the directory, and leaves base untouched', () => {
    const o = overlay(t);
    assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: 'ok', severity: 'error', scenes: 'business, novel', scope: 'body' }, o.files), 0);
    assert.deepEqual(o.readLocal(), { rules: [{ id: 'n', pattern: 'q', severity: 'error', message: '', good: ['ok'], scenes: ['business', 'novel'], scope: 'body' }], severity: {} });
    assert.deepEqual(o.readBase(), BASE);
  });
  await t.test('defaults to warn and all scenes', () => {
    const o = overlay(t);
    assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: ['ok'] }, o.files), 0);
    assert.deepEqual(o.readLocal().rules[0], { id: 'n', pattern: 'q', severity: 'warn', message: '', good: ['ok'], scenes: ['*'] });
  });
  await t.test('fails with rule exists for an id in base', (tt) => {
    const o = overlay(t); const err = quiet(tt);
    assert.equal(c.runAdd({ id: 'a', pattern: 'q', good: 'ok' }, o.files), 1);
    assert.equal(err.mock.calls[0].arguments[0], 'rule exists: a');
    assert.equal(fs.existsSync(o.files.local), false);
  });
  await t.test('fails with rule exists for an id already in local', (tt) => {
    const o = overlay(t); const err = quiet(tt);
    assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files), 0);
    assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files), 1);
    assert.equal(err.mock.calls[0].arguments[0], 'rule exists: n');
    assert.equal(o.readLocal().rules.length, 1);
  });
  await t.test('reports a write failure instead of throwing', (tt) => {
    const o = overlay(t); const err = quiet(tt);
    fs.writeFileSync(path.dirname(o.files.local), 'not a directory');
    assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files), 1);
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'error' }, o.files), 1);
    assert.match(err.mock.calls[0].arguments[0], /^cannot write: /);
    assert.match(err.mock.calls[1].arguments[0], /^cannot write: /);
  });
  await t.test('prints usage and rejects an invalid pattern', (tt) => {
    const o = overlay(t); const err = quiet(tt);
    assert.equal(c.runAdd({ id: 'n', pattern: 'q' }, o.files), 1);
    assert.match(err.mock.calls[0].arguments[0], /^usage: check\.js add/);
    assert.equal(c.runAdd({ id: 'n', pattern: '(', good: 'ok' }, o.files), 1);
    assert.match(err.mock.calls[1].arguments[0], /^invalid pattern/);
    assert.equal(fs.existsSync(o.files.local), false);
  });
  await t.test('refuses to overwrite a local file that cannot be parsed', (tt) => {
    const o = overlay(t); quiet(tt);
    fs.mkdirSync(path.dirname(o.files.local), { recursive: true });
    fs.writeFileSync(o.files.local, '{broken');
    assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files), 1);
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'error' }, o.files), 1);
    assert.equal(fs.readFileSync(o.files.local, 'utf8'), '{broken');
  });
});

test('malformed local shapes do not crash add or set-severity', async (t) => {
  const quiet = (tt) => { tt.mock.method(console, 'log', () => {}); tt.mock.method(console, 'error', () => {}); };
  const shapes = { 'null element in rules': { rules: [null, 1, 'x'], severity: {} }, 'rules is a string': { rules: 'x', severity: {} }, 'severity is a string': { rules: [], severity: 'x' }, 'severity is an array': { rules: [], severity: ['error'] } };
  for (const [name, shape] of Object.entries(shapes)) {
    await t.test(name, (tt) => {
      quiet(tt);
      const o = overlay(t);
      fs.mkdirSync(path.dirname(o.files.local), { recursive: true });
      fs.writeFileSync(o.files.local, JSON.stringify(shape));
      assert.equal(c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files), 0);
      assert.equal(c.runSetSeverity({ id: 'a', severity: 'error' }, o.files), 0);
      assert.equal(c.runSetSeverity({ id: 'n', severity: 'error' }, o.files), 0);
      assert.deepEqual(o.readLocal(), { rules: [{ id: 'n', pattern: 'q', severity: 'error', message: '', good: ['ok'], scenes: ['*'] }], severity: { a: 'error' } });
    });
  }
});

test('output format of the local file and add', async (t) => {
  await t.test('local file ends with one newline and is 2-space indented', () => {
    const o = overlay(t);
    c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files);
    const raw = fs.readFileSync(o.files.local, 'utf8');
    assert.ok(raw.endsWith('}\n') && !raw.endsWith('\n\n'));
    assert.ok(raw.startsWith('{\n  "rules"'));
  });
  await t.test('add prints the total of base and local rules', (tt) => {
    const o = overlay(t);
    const log = tt.mock.method(console, 'log', () => {});
    c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files);
    c.runAdd({ id: 'm', pattern: 'q', good: 'ok' }, o.files);
    assert.equal(log.mock.calls[0].arguments[0], 'added n (3 rules)');
    assert.equal(log.mock.calls[1].arguments[0], 'added m (4 rules)');
  });
});

test('default paths through bin/ja-style-check', async (t) => {
  const { execFileSync } = require('node:child_process');
  const bin = path.join(LOOM_ROOT, 'bin', 'ja-style-check');
  const run = (env) => execFileSync(bin, ['add', '--id', 'default-path-demo', '--pattern', 'q', '--good', 'ok'], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'jastyle-bin-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
  await t.test('LOOM_JA_STYLE_DIR decides where rules.local.json goes', () => {
    const d = tmp();
    assert.match(run({ LOOM_JA_STYLE_DIR: d }), /^added default-path-demo/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(d, 'rules.local.json'), 'utf8')).rules[0].id, 'default-path-demo');
  });
  await t.test('without LOOM_JA_STYLE_DIR it writes under HOME/.local/share/loom/ja-style', () => {
    const h = tmp();
    run({ HOME: h });
    const f = path.join(h, '.local', 'share', 'loom', 'ja-style', 'rules.local.json');
    assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).rules[0].id, 'default-path-demo');
  });
});

test('set-severity', async (t) => {
  const quiet = (tt) => tt.mock.method(console, 'error', () => {});
  await t.test('records a base rule override in local.severity and leaves base untouched', () => {
    const o = overlay(t);
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'error' }, o.files), 0);
    assert.deepEqual(o.readLocal(), { rules: [], severity: { a: 'error' } });
    assert.deepEqual(o.readBase(), BASE);
  });
  await t.test('lowers a base error rule to warn', () => {
    const o = overlay(t);
    assert.equal(c.runSetSeverity({ id: 'b', severity: 'warn' }, o.files), 0);
    assert.deepEqual(o.readLocal().severity, { b: 'warn' });
  });
  await t.test('rewrites the severity of a local rule in place', () => {
    const o = overlay(t);
    c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files);
    assert.equal(c.runSetSeverity({ id: 'n', severity: 'error' }, o.files), 0);
    assert.deepEqual(o.readLocal().rules[0].severity, 'error');
    assert.deepEqual(o.readLocal().severity, {});
  });
  await t.test('returns 0 without writing when the effective severity already matches', () => {
    const o = overlay(t);
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'warn' }, o.files), 0);
    assert.equal(fs.existsSync(o.files.local), false);
    c.runSetSeverity({ id: 'a', severity: 'error' }, o.files);
    fs.utimesSync(o.files.local, new Date(0), new Date(0));
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'error' }, o.files), 0);
    assert.equal(fs.statSync(o.files.local).mtimeMs, 0);
  });
  await t.test('fails when the id does not exist', (tt) => {
    const o = overlay(t); quiet(tt);
    assert.equal(c.runSetSeverity({ id: 'missing', severity: 'error' }, o.files), 1);
    assert.equal(fs.existsSync(o.files.local), false);
  });
  await t.test('prints usage when --id or a valid --severity is missing', (tt) => {
    const o = overlay(t); const err = quiet(tt);
    assert.equal(c.runSetSeverity({ severity: 'error' }, o.files), 1);
    assert.match(err.mock.calls[0].arguments[0], /^usage: check\.js set-severity/);
    assert.equal(c.runSetSeverity({ id: 'a' }, o.files), 1);
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'true' }, o.files), 1);
    assert.equal(c.runSetSeverity({ id: 'a', severity: 'fatal' }, o.files), 1);
    assert.equal(fs.existsSync(o.files.local), false);
  });
});

test('loadRules layers base, local, then project rules', async (t) => {
  const ids = (rules) => rules.map(r => r.id);
  await t.test('orders base, local.rules, project rules', () => {
    const o = overlay(t);
    c.runAdd({ id: 'n', pattern: 'q', good: 'ok' }, o.files);
    assert.deepEqual(ids(c.loadRules({ rules: [{ id: 'p', pattern: 'r' }] }, o.files)), ['a', 'b', 'n', 'p']);
  });
  await t.test('local.severity overrides the severity of base rules', () => {
    const o = overlay(t);
    c.runSetSeverity({ id: 'a', severity: 'error' }, o.files);
    c.runSetSeverity({ id: 'b', severity: 'warn' }, o.files);
    const sev = Object.fromEntries(c.loadRules({}, o.files).map(r => [r.id, r.severity]));
    assert.deepEqual(sev, { a: 'error', b: 'warn' });
  });
  await t.test('reads base only when the local file is missing', () => {
    const o = overlay(t);
    assert.deepEqual(ids(c.loadRules({}, o.files)), ['a', 'b']);
  });
  await t.test('reads base only when the local file is broken', () => {
    const o = overlay(t);
    fs.mkdirSync(path.dirname(o.files.local), { recursive: true });
    fs.writeFileSync(o.files.local, 'null');
    assert.deepEqual(ids(c.loadRules({}, o.files)), ['a', 'b']);
    fs.writeFileSync(o.files.local, '{broken');
    assert.deepEqual(ids(c.loadRules({}, o.files)), ['a', 'b']);
  });
  await t.test('ignores a malformed local shape and an invalid severity value', () => {
    const o = overlay(t);
    fs.mkdirSync(path.dirname(o.files.local), { recursive: true });
    fs.writeFileSync(o.files.local, JSON.stringify({ rules: 'x', severity: { a: 'fatal' } }));
    const rules = c.loadRules({}, o.files);
    assert.deepEqual(rules.map(r => [r.id, r.severity]), [['a', 'warn'], ['b', 'error']]);
  });
  await t.test('reads no rules when base is missing', () => {
    const o = overlay(t);
    fs.unlinkSync(o.files.base);
    assert.deepEqual(c.loadRules({}, o.files), []);
  });
});

test('isTargetPath: moved documents stay out, new documents stay in', async (t) => {
  const at = (...p) => path.join(LOOM_ROOT, ...p);
  await t.test('excludes rules/, user-agents/ and skills/ except skills/statechart/', () => {
    assert.equal(c.isTargetPath(at('rules', 'common', 'x.md'), {}), false);
    assert.equal(c.isTargetPath(at('user-agents', 'x.md'), {}), false);
    assert.equal(c.isTargetPath(at('skills', 'foo', 'SKILL.md'), {}), false);
  });
  await t.test('includes README.md, agents/security-reviewer.md and skills/statechart/SKILL.md', () => {
    assert.equal(c.isTargetPath(at('README.md'), {}), true);
    assert.equal(c.isTargetPath(at('agents', 'security-reviewer.md'), {}), true);
    assert.equal(c.isTargetPath(at('skills', 'statechart', 'SKILL.md'), {}), true);
  });
  await t.test('does not exclude a same-named directory outside the loom root', () => {
    assert.equal(c.isTargetPath(path.join(os.tmpdir(), 'rules', 'x.md'), {}), true);
    assert.equal(c.isTargetPath(path.join(os.tmpdir(), 'skills', 'x.md'), {}), true);
  });
  await t.test('runScan reports README.md without excluded', (tt) => {
    const log = tt.mock.method(console, 'log', () => {});
    c.runScan({ _: [path.join(LOOM_ROOT, 'README.md')] });
    assert.equal(log.mock.calls.some(x => /excluded/.test(String(x.arguments[0]))), false);
  });
  await t.test('runScan reports excluded for a moved document', (tt) => {
    const log = tt.mock.method(console, 'log', () => {});
    c.runScan({ _: [at('rules', 'x.md')] });
    assert.match(log.mock.calls[0].arguments[0], /excluded$/);
  });
});

test('isTargetPath: a Claude Code worktree under .claude/worktrees/ is checked like its repository', () => {
  const wt = path.join(os.tmpdir(), 'repo', '.claude', 'worktrees', 'w1');
  assert.equal(c.isTargetPath(path.join(wt, 'docs', 'a.md'), {}), true);
  assert.equal(c.isTargetPath(path.join(wt, '.claude', 'notes.md'), {}), false);
  assert.equal(c.isTargetPath(path.join(os.tmpdir(), 'home', '.claude', 'rules', 'a.md'), {}), false);
  assert.equal(c.isTargetPath(path.join(os.tmpdir(), 'repo', '.claude', 'worktrees', 'a.md'), {}), false);
});

test('stop: re-check limits git-tracked files to lines changed since HEAD', async (t) => {
  const { execFileSync } = require('node:child_process');
  const OK = 'これは問題のない日本語の文です。';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jastyle-git-'));
  const git = (...a) => execFileSync('git', ['-C', root, '-c', 'user.email=t@example.com', '-c', 'user.name=t', ...a], { stdio: 'ignore' });
  git('init', '-q');
  const doc = path.join(root, 'doc.md');
  t.after(() => { fs.rmSync(root, { recursive: true, force: true }); try { fs.unlinkSync(sessionFile); } catch { /* none */ } });
  const stopAfter = (committed, current) => {
    try { fs.unlinkSync(sessionFile); } catch { /* none */ }
    fs.writeFileSync(doc, committed);
    git('add', '-A'); git('commit', '-qm', 'base', '--allow-empty');
    fs.writeFileSync(doc, current);
    c.appendSession(sessionId, { t: 'file', p: doc });
    return c.runStop({ cwd: root, session_id: sessionId });
  };

  await t.test('ignores an error on a line left unchanged since HEAD', () => {
    assert.deepEqual(stopAfter(`${NG}\n`, `${NG}\n${OK}\n`), {});
  });

  await t.test('blocks on an error in a line added since HEAD', () => {
    const r = stopAfter(`${OK}\n`, `${OK}\n${NG}\n`);
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /L2/);
  });

  await t.test('blocks on an error in the last line of a multi-line hunk', () => {
    const r = stopAfter(`${OK}\n`, `${OK}\n${OK}\n${NG}\n`);
    assert.equal(r.decision, 'block');
    assert.match(r.reason, /L3/);
  });

  await t.test('ignores an error on the unchanged line right after an edited line', () => {
    assert.deepEqual(stopAfter(`${OK}\n${NG}\n`, `これも問題のない日本語の文です。\n${NG}\n`), {});
  });

  await t.test('does not block on a warn-only finding in an added line', () => {
    assert.deepEqual(stopAfter(`${OK}\n`, `${OK}\nこの設定は管理画面から変更することができます。\n`), {});
  });

  await t.test('checks the whole file when it is untracked', () => {
    git('rm', '-q', '--cached', 'doc.md'); git('commit', '-qm', 'untrack');
    fs.writeFileSync(doc, `${NG}\n`);
    c.appendSession(sessionId, { t: 'file', p: doc });
    assert.equal(c.runStop({ cwd: root, session_id: sessionId }).decision, 'block');
  });
});

// stdin を開いたままにして、手で呼んだときに入力待ちで止まらないかを見る。
function runWithOpenStdin(args) {
  const { spawn } = require('node:child_process');
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(__dirname, 'check.js'), ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    let err = '';
    p.stderr.on('data', (d) => { err += d; });
    const timer = setTimeout(() => { p.kill(); resolve({ hung: true, err }); }, 3000);
    p.on('exit', (code) => { clearTimeout(timer); resolve({ hung: false, code, err }); });
  });
}

test('unknown mode exits with usage instead of waiting on stdin', async () => {
  const r = await runWithOpenStdin(['doc.md']);
  assert.equal(r.hung, false);
  assert.equal(r.code, 2);
  assert.match(r.err, /usage: ja-style-check scan/);
});

test('a name inherited from Object.prototype is not taken as a mode', async () => {
  const r = await runWithOpenStdin(['toString']);
  assert.equal(r.hung, false);
  assert.equal(r.code, 2);
});

test('each CLI mode reaches its own handler through the command line', () => {
  const { spawnSync } = require('node:child_process');
  const run = (...args) => spawnSync(process.execPath, [path.join(__dirname, 'check.js'), ...args], { input: '', encoding: 'utf8' });
  assert.match(run('set-severity').stderr, /usage: check\.js set-severity/);
  assert.match(run('stats', '--days', '1').stdout, /^ja-style detections/);
  assert.match(run('scan', path.join(os.tmpdir(), 'jastyle-no-such-file.md')).stderr, /cannot read/);
});

test('hook modes still read the JSON on stdin', () => {
  const { spawnSync } = require('node:child_process');
  for (const mode of ['post', 'stop', 'session-start']) {
    const r = spawnSync(process.execPath, [path.join(__dirname, 'check.js'), mode], { input: '{}', encoding: 'utf8' });
    assert.equal(r.status, 0, mode);
    assert.doesNotMatch(r.stderr, /usage/, mode);
  }
});

test('no mode exits with usage instead of waiting on stdin', async () => {
  const r = await runWithOpenStdin([]);
  assert.equal(r.hung, false);
  assert.equal(r.code, 2);
});
