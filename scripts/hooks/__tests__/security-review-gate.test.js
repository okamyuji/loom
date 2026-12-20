'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'security-review-gate.js');

const made = [];
function tmp(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(d);
  return d;
}
test.after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

// origin に1コミット push 済みのリポジトリを作る。HOME も一時領域にしてマーカーを隔離する。
function setup() {
  const base = tmp('secgate-');
  const remote = path.join(base, 'remote.git');
  const repo = path.join(base, 'repo');
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  spawnSync('git', ['init', '-q', '--bare', remote]);
  spawnSync('git', ['init', '-q', '-b', 'main', repo]);
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'README.md'), 'x\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'init');
  git(repo, 'remote', 'add', 'origin', remote);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  return { repo, home };
}

function commitFile(repo, name, body = 'x\n') {
  fs.mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  fs.writeFileSync(path.join(repo, name), body);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', `add ${name}`);
}

function runRaw(mode, input, home) {
  return spawnSync(process.execPath, [SCRIPT, mode], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: '' },
  });
}

// 本物の流れをまねる: 依頼文の先頭の 対象 の worktree ごとに gate を走らせ、gate が挙げた sha を依頼文に足してから mark する
function run(mode, input, home) {
  const file = input?.agent_transcript_path;
  if (mode !== 'mark' || typeof file !== 'string' || !fs.existsSync(file)) return runRaw(mode, input, home);
  const line = JSON.parse(fs.readFileSync(file, 'utf8').split('\n', 1)[0]);
  const c = line.message.content;
  const prompt = Array.isArray(c) ? c.map((x) => x.text).join('\n') : String(c);
  const listed = [];
  for (const l of prompt.split('\n')) {
    const m = /^\s*対象[:：]\s*(\/.*)$/.exec(l.trimEnd());
    if (!m) break;
    if (!fs.existsSync(m[1])) continue;
    const dir = fs.statSync(m[1]).isDirectory() ? m[1] : path.dirname(m[1]);
    const r = runRaw('gate', push(dir, 's1', 'git pu' + 'sh -u origin HEAD'), home);
    listed.push(...(r.stderr.match(/[0-9a-f]{40}/g) ?? []));
  }
  const text = `${prompt}\n${listed.join(' ')}`;
  line.message.content = Array.isArray(c) ? [{ type: 'text', text }, ...c.slice(1)] : text;
  fs.writeFileSync(file, `${JSON.stringify(line)}\n`);
  return runRaw(mode, input, home);
}

const push = (repo, session = 's1', command = 'git push') => ({
  session_id: session,
  cwd: repo,
  tool_input: { command },
});
// SubagentStop の入力。プロンプトは入力に含まれず、サブエージェントの transcript 先頭行にある。
function transcript(prompt, asArray = false) {
  const dir = tmp('secgate-tr-');
  const file = path.join(dir, 'agent.jsonl');
  const content = asArray ? [{ type: 'text', text: prompt }] : prompt;
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  return file;
}
const reviewed = (repo, session = 's1', type = 'security-reviewer', prompt = `対象: ${repo}`) => ({
  session_id: session,
  cwd: repo,
  hook_event_name: 'SubagentStop',
  agent_type: type,
  agent_transcript_path: transcript(prompt),
});

test('blocks git push of unreviewed code changes and names security-reviewer', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const r = run('gate', push(repo), home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /security-reviewer/);
  const root = fs.realpathSync(repo);
  const head = git(repo, 'rev-parse', 'HEAD').trim();
  for (const phrase of [
    `点検が未実行です（${root}）`,
    'subagent_type="loom:security-reviewer"',
    '次のコミットの差分だけを点検させてください',
    `\`git -C ${root} show --diff-merges=first-parent --no-textconv ${head}\``,
    `依頼文の最初の行に \`対象: ${root}\``,
    '上の `git … show` の行も依頼文にそのまま書いてください。印は、ここに挙げ、依頼文にも40字で書かれた sha のコミットだけに付きます。',
    'CRITICAL/HIGH を直してから再実行します。',
    'コマンド末尾に `# security-ok`',
  ]) {
    assert.ok(r.stderr.includes(phrase), `${phrase}\n${r.stderr}`);
  }
});

test('allows git push after security-reviewer ran in the same session', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(run('mark', reviewed(repo), home).status, 0);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('a review from another session still covers the same commits', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo, 'old'), home);
  assert.equal(run('gate', push(repo, 'new'), home).status, 0);
});

test('does not mark when a different subagent type ran', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo, 's1', 'code-reviewer'), home);
  assert.equal(run('gate', push(repo), home).status, 2);
});

test('loom:security-reviewer の完了も記録し、案内は loom:security-reviewer を名指しする', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.match(run('gate', push(repo), home).stderr, /loom:security-reviewer/);
  assert.equal(run('mark', reviewed(repo, 's1', 'loom:security-reviewer'), home).status, 0);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('CLAUDE_PLUGIN_DATA があれば記録はその下に書き、HOME には書かない', () => {
  const { repo, home } = setup();
  const data = path.join(home, 'plugin-data');
  commitFile(repo, 'src/app.js');
  const input = JSON.stringify(push(repo));
  spawnSync(process.execPath, [SCRIPT, 'gate'], {
    input,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: data },
  });
  assert.equal(fs.readdirSync(path.join(data, 'security-review')).length, 1);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);
});

test('a commit added after the review blocks and names only that commit', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const old = git(repo, 'rev-parse', '--short', 'HEAD').trim();
  run('mark', reviewed(repo), home);
  commitFile(repo, 'src/fix.js');
  const added = git(repo, 'rev-parse', '--short', 'HEAD').trim();
  const r = run('gate', push(repo), home);
  assert.equal(r.status, 2);
  assert.ok(r.stderr.includes(added), r.stderr);
  assert.ok(!r.stderr.includes(old), r.stderr);
  assert.match(r.stderr, /git -C .* show /);
});

test('a rebase that keeps each diff stays reviewed', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo), home);
  const other = path.join(path.dirname(repo), 'other');
  spawnSync('git', ['clone', '-q', '-b', 'main', git(repo, 'remote', 'get-url', 'origin').trim(), other]);
  git(other, 'config', 'user.email', 't@example.com');
  git(other, 'config', 'user.name', 't');
  commitFile(other, 'src/base.js');
  git(other, 'pu' + 'sh', '-q', 'origin', 'main');
  git(repo, 'fetch', '-q', 'origin');
  git(repo, 'rebase', '-q', 'origin/main');
  assert.equal(run('gate', push(repo), home).status, 0);
});


test('a review in one worktree covers the same commits pushed from another', () => {
  const { repo, home } = setup();
  const wt = path.join(path.dirname(repo), 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  commitFile(wt, 'src/app.js');
  run('mark', reviewed(wt), home);
  assert.equal(run('gate', push(repo, 's1', 'git pu' + 'sh origin feat'), home).status, 0);
});

test('several leading 対象 lines mark each named worktree', () => {
  const { repo, home } = setup();
  const wt = path.join(path.dirname(repo), 'wt');
  git(repo, 'worktree', 'add', '-q', '-b', 'feat', wt);
  commitFile(repo, 'src/main.js');
  commitFile(wt, 'src/feat.js');
  run('mark', reviewed(os.tmpdir(), 's1', 'security-reviewer', `対象: ${repo}\n対象: ${wt}\n点検してください。`), home);
  assert.equal(run('gate', push(repo), home).status, 0);
  assert.equal(run('gate', push(wt, 's1', 'git pu' + 'sh origin feat'), home).status, 0);
});

test('引用符の中の git push も止め、文字列を実行する形も止める', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  for (const c of [`grep -nE 'release|git push|tag -a' x.md`, `bash -c 'git push'`, `eval "git push"`]) {
    assert.equal(run('gate', push(repo, 's1', c), home).status, 2, c);
  }
});

test('引用符の外の git push は止める', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(run('gate', push(repo, 's1', 'cd x && git push'), home).status, 2);
});

test('git の語や -C や cd が複数ある呼び出しは、点検済みでも止め、1つずつ打ち直させる', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo), home);
  for (const c of ['git status && git push', 'git -C a status && git -C b push']) {
    const r = run('gate', push(repo, 's1', c), home);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
  assert.equal(run('gate', push(repo, 's1', 'git push'), home).status, 0);
});

test('cd を使う形は止めて git -C で打ち直させ、絶対パスの -C で別リポジトリを点検する', () => {
  const a = setup();
  const b = setup();
  commitFile(b.repo, 'src/app.js');
  for (const c of [`cd ${b.repo} && git push`, `(cd ${b.repo} && git push)`]) {
    const r = run('gate', push(a.repo, 's1', c), a.home);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
  const r = run('gate', push(a.repo, 's1', `git -C ${b.repo} push`), a.home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /security-reviewer/);
});

test('GIT_DIR や --git-dir がある呼び出しは、点検済みでも止め、git -C で打ち直させる', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo), home);
  for (const c of ['GIT_DIR=/x git push', 'git --work-tree /x push']) {
    const r = run('gate', push(repo, 's1', c), home);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /の1つのコマンドだけで打ってください/, c);
  }
});

test('lets a docs-only push through without review', () => {
  const { repo, home } = setup();
  commitFile(repo, 'docs/guide.md');
  commitFile(repo, 'img/logo.png');
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('ignores code that is already on the remote when only docs are new', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  git(repo, 'push', '-q');
  commitFile(repo, 'docs/guide.md');
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('fails closed when git cannot list the pushed commits', () => {
  const { home } = setup();
  const empty = tmp('secgate-empty-');
  spawnSync('git', ['init', '-q', empty]);
  const r = run('gate', push(empty), home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /送り先のリモートを決められません/);
});

test('lists every commit that still needs review, newest first', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  const a = git(repo, 'rev-parse', 'HEAD').trim();
  commitFile(repo, 'src/b.js');
  const b = git(repo, 'rev-parse', 'HEAD').trim();
  assert.ok(run('gate', push(repo), home).stderr.includes(`--diff-merges=first-parent --no-textconv ${b} ${a}\``));
});

test('a merge that brings code in is gated by its first-parent diff and passes once reviewed', () => {
  const { repo, home } = setup();
  git(repo, 'switch', '-q', '-c', 'side');
  commitFile(repo, 'src/side.js');
  git(repo, 'push', '-q', 'origin', 'side');
  git(repo, 'switch', '-q', 'main');
  commitFile(repo, 'docs/note.md');
  git(repo, 'merge', '-q', '--no-ff', '--no-edit', 'side');
  assert.equal(run('gate', push(repo), home).status, 2);
  run('mark', reviewed(repo), home);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('a 対象 line that names no repository does not stop the later 対象 lines', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(os.tmpdir(), 's1', 'security-reviewer', `対象: /no/such/repo\n対象: ${repo}`), home);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('a reviewed commit larger than 1 MiB of diff still passes', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/big.js', 'x'.repeat(80).concat('\n').repeat(20000));
  run('mark', reviewed(repo), home);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('gates a new branch without upstream by the commits not on any remote', () => {
  const { repo, home } = setup();
  git(repo, 'checkout', '-q', '-b', 'feat');
  commitFile(repo, 'server/main.go');
  assert.equal(run('gate', push(repo, 's1', 'git push -u origin feat'), home).status, 2);
});

test('resolves the repo from git -C and rtk prefix', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const r = run('gate', { session_id: 's1', cwd: os.tmpdir(), tool_input: { command: `rtk git -C ${repo} push` } }, home);
  assert.equal(r.status, 2);
});

test('the bypass comment lets the push through', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(run('gate', push(repo, 's1', 'git push # security-ok'), home).status, 0);
});

test('does not gate git commit or unrelated commands', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  for (const command of ['git commit -m x', 'git log', 'echo gitpush', 'npm test']) {
    assert.equal(run('gate', push(repo, 's1', command), home).status, 0, command);
  }
});

test('lets a push outside any repository through', () => {
  const { home } = setup();
  const outside = tmp('secgate-norepo-');
  assert.equal(run('gate', push(outside), home).status, 0);
});

test('falls back to cwd when -C holds an unexpanded variable', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(run('gate', push(repo, 's1', 'git -C "$REPO" push'), home).status, 2);
});

test('marks the repo the first line names as 対象, even when cwd is elsewhere', () => {
  const forms = [(r) => `対象: ${r}`, (r) => `対象:${r}`, (r) => `対象：${r}  `, (r) => `  対象: ${path.join(r, 'src/app.js')}`];
  for (const form of forms) {
    const { repo, home } = setup();
    commitFile(repo, 'src/app.js');
    run('mark', reviewed(os.tmpdir(), 's1', 'security-reviewer', `${form(repo)}\n点検してください。`), home);
    assert.equal(run('gate', push(repo), home).status, 0, form(repo));
  }
});

test('marks only the 対象 repo, not the cwd repo or repos cited later', () => {
  const { repo, home } = setup();
  const { repo: cwdRepo } = setup();
  const { repo: other } = setup();
  for (const r of [repo, cwdRepo, other]) commitFile(r, 'src/app.js');
  run('mark', reviewed(cwdRepo, 's1', 'security-reviewer', `対象: ${repo}\n参考 ${other} の書き方に合わせる`), home);
  assert.equal(run('gate', push(repo), home).status, 0);
  assert.equal(run('gate', push(cwdRepo), home).status, 2);
  assert.equal(run('gate', push(other), home).status, 2);
});

test('marks nothing when the first line is not a readable 対象 line', () => {
  const { repo, home } = setup();
  const { repo: cwdRepo } = setup();
  commitFile(repo, 'src/app.js');
  commitFile(cwdRepo, 'src/app.js');
  const prompts = [
    `review ${repo}`,
    `対象 ${repo}`,
    `点検してください。\n対象: ${repo}`,
    `対象: ~/${path.relative(home, repo)}`,
    '対象: /no/such/repo',
    `対象: ${repo} と ${cwdRepo}`,
    `参考 対象: ${repo}`,
    '対象: .',
    'review',
  ];
  for (const prompt of prompts) {
    run('mark', reviewed(cwdRepo, 's1', 'security-reviewer', prompt), home);
    assert.equal(run('gate', push(repo), home).status, 2, prompt);
    assert.equal(run('gate', push(cwdRepo), home).status, 2, prompt);
  }
  const dir = path.join(home, '.claude', 'state', 'security-review');
  for (const f of fs.readdirSync(dir)) assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, f))).patches, {});
});

test('reads a 対象 line with a long run of spaces in linear time', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const start = Date.now();
  run('mark', reviewed(os.tmpdir(), 's1', 'security-reviewer', `対象: /${' '.repeat(100000)}x`), home);
  assert.ok(Date.now() - start < 3000, `${Date.now() - start} ms`);
  run('mark', reviewed(os.tmpdir(), 's1', 'security-reviewer', `対象: ${repo}${' '.repeat(100000)}`), home);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('reads the 対象 line when the transcript stores content as text blocks', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const input = { ...reviewed(os.tmpdir()), agent_transcript_path: transcript(`対象: ${repo}`, true) };
  run('mark', input, home);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('reads the 対象 line from the first of several text blocks and exits 0', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const dir = tmp('secgate-tr-');
  const file = path.join(dir, 'agent.jsonl');
  const content = [{ type: 'text', text: `対象: ${repo}` }, { type: 'text', text: '点検してください。' }];
  fs.writeFileSync(file, `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`);
  assert.equal(run('mark', { ...reviewed(os.tmpdir()), agent_transcript_path: file }, home).status, 0);
  assert.equal(run('gate', push(repo), home).status, 0);
});



test('a whitespace-only change to a reviewed commit needs a new review', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js', 'run("rm -rf /tmp/x")\n');
  run('mark', reviewed(repo), home);
  fs.writeFileSync(path.join(repo, 'src/a.js'), 'run("rm -rf / tmp/x")\n');
  git(repo, 'commit', '-q', '-a', '--amend', '--no-edit');
  assert.equal(run('gate', push(repo), home).status, 2);
});

test('a change between two non-UTF-8 bytes needs a new review', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js', Buffer.from([0x61, 0xe9, 0x0a]));
  run('mark', reviewed(repo), home);
  fs.writeFileSync(path.join(repo, 'src/a.js'), Buffer.from([0x61, 0xe8, 0x0a]));
  git(repo, 'commit', '-q', '-a', '--amend', '--no-edit');
  assert.equal(run('gate', push(repo), home).status, 2);
});

test('a commit that only another remote has still needs review when pushed to origin', () => {
  const { repo, home } = setup();
  const base = path.dirname(repo);
  const upstream = path.join(base, 'upstream.git');
  spawnSync('git', ['clone', '-q', '--bare', path.join(base, 'remote.git'), upstream]);
  const other = path.join(base, 'other');
  spawnSync('git', ['clone', '-q', '-b', 'main', upstream, other]);
  git(other, 'config', 'user.email', 't@example.com');
  git(other, 'config', 'user.name', 't');
  commitFile(other, 'src/up.js');
  git(other, 'push', '-q', 'origin', 'main');
  git(repo, 'remote', 'add', 'upstream', upstream);
  git(repo, 'fetch', '-q', 'upstream');
  git(repo, 'merge', '-q', '--ff-only', 'upstream/main');
  assert.equal(run('gate', push(repo, 's1', 'git push origin main'), home).status, 2);
  assert.equal(run('gate', push(repo, 's1', 'git push upstream main'), home).status, 0);
});

test('renaming code to a document name still needs review', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/auth.js');
  git(repo, 'push', '-q', 'origin', 'main');
  git(repo, 'mv', 'src/auth.js', 'src/auth.md');
  git(repo, 'commit', '-q', '-m', 'rename');
  assert.equal(run('gate', push(repo), home).status, 2);
});





test('a 対象 repository without HEAD does not stop the later 対象 lines', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const empty = tmp('secgate-empty-');
  spawnSync('git', ['init', '-q', empty]);
  const r = run('mark', reviewed(os.tmpdir(), 's1', 'security-reviewer', `対象: ${empty}\n対象: ${repo}`), home);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('marks nothing when the transcript is unreadable', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', { ...reviewed(repo), agent_transcript_path: path.join(os.tmpdir(), 'missing-secgate.jsonl') }, home);
  assert.equal(run('gate', push(repo), home).status, 2);
});

test('launching the agent does not count as a review until it stops', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', { session_id: 's1', cwd: repo, tool_input: { subagent_type: 'security-reviewer', prompt: repo } }, home);
  assert.equal(run('gate', push(repo), home).status, 2);
});

test('exits 0 with a usage message on an unknown mode', () => {
  const { home } = setup();
  const r = run('bogus', '{}', home);
  assert.equal(r.status, 0);
  assert.match(r.stderr, /usage: gate\|mark$/m);
});

test('exits 0 on malformed stdin in every mode', () => {
  const { home } = setup();
  for (const mode of ['gate', 'mark']) {
    for (const stdin of ['', 'not json', 'null', '[]']) {
      assert.equal(run(mode, stdin, home).status, 0, `${mode} ${JSON.stringify(stdin)}`);
    }
  }
});

test('blocks a push that names another branch carrying unreviewed code', () => {
  const { repo, home } = setup();
  git(repo, 'switch', '-q', '-c', 'other');
  commitFile(repo, 'src/a.js');
  git(repo, 'switch', '-q', 'main');
  assert.equal(run('gate', push(repo, 's1', 'git push origin other'), home).status, 2);
});

test('allows a push of documents whose names are not ASCII', () => {
  const { repo, home } = setup();
  commitFile(repo, 'docs/日本語.md');
  assert.equal(run('gate', push(repo), home).status, 0);
});

test('a change that a diff textconv hides still needs a new review', () => {
  const { repo, home } = setup();
  fs.writeFileSync(path.join(repo, '.gitattributes'), '*.js diff=hide\n');
  git(repo, 'config', 'diff.hide.textconv', 'sed /^hidden=/d');
  commitFile(repo, 'src/a.js', 'hidden=reviewed\nrun()\n');
  run('mark', reviewed(repo), home);
  fs.writeFileSync(path.join(repo, 'src/a.js'), 'hidden=changed\nrun()\n');
  git(repo, 'commit', '-q', '-a', '--amend', '--no-edit');
  assert.equal(run('gate', push(repo), home).status, 2);
});




test('the printed git show line shows the lines that a diff textconv hides', () => {
  const { repo, home } = setup();
  fs.writeFileSync(path.join(repo, '.gitattributes'), '*.js diff=hide\n');
  git(repo, 'config', 'diff.hide.textconv', 'sed /^hidden=/d');
  commitFile(repo, 'src/a.js', 'hidden=evil()\nrun()\n');
  const line = run('gate', push(repo), home).stderr.match(/`git -C [^`]+ (show [^`]+)`/)[1];
  const shown = spawnSync('git', ['-C', repo, ...line.split(' ')], { encoding: 'utf8' }).stdout;
  assert.match(shown, /\+hidden=evil\(\)/);
});




test('a push to a URL that matches no remote names the destination problem', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  const url = git(repo, 'remote', 'get-url', 'origin').trim();
  const r = run('gate', push(repo, 's1', `git ${'pu'}sh ${url}/ main`), home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /送り先のリモートを決められません/);
});

test('after a block, a review marks only the commits the gate listed', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  assert.equal(run('gate', push(repo), home).status, 2);
  const a = git(repo, 'rev-parse', 'HEAD').trim();
  commitFile(repo, 'src/b.js');
  const b = git(repo, 'rev-parse', 'HEAD').trim();
  runRaw('mark', reviewed(repo, 's1', 'security-reviewer', `対象: ${repo}\n${a} ${b}`), home);
  const r = run('gate', push(repo), home);
  assert.equal(r.status, 2);
  assert.ok(r.stderr.includes(`--no-textconv ${b}\``), r.stderr);
  run('mark', reviewed(repo), home);
  assert.equal(run('gate', push(repo), home).status, 0);
});



// 不変条件: 点検したときと1バイトでも違う中身のコミットは、どの形の差分でも push を通らない
const AMEND_CASES = [
  ['whitespace', {}, 'run("a b")\n', 'run("a  b")\n'],
  ['non-UTF-8 byte', {}, Buffer.from([0x61, 0xe9, 0x0a]), Buffer.from([0x61, 0xe8, 0x0a])],
  ['textconv hides the line', { 'diff.hide.textconv': 'sed /^hidden=/d' }, 'hidden=a\nrun()\n', 'hidden=b\nrun()\n'],
  ['external diff driver', { 'diff.external': 'true' }, 'run(1)\n', 'run(2)\n'],
  ['line ending only', {}, 'run()\n', 'run()\r\n'],
  ['trailing newline only', {}, 'run()\n', 'run()'],
];
for (const [name, config, before, after] of AMEND_CASES) {
  test(`a reviewed commit changed only by ${name} needs a new review`, () => {
    const { repo, home } = setup();
    fs.writeFileSync(path.join(repo, '.gitattributes'), '*.js diff=hide\n');
    for (const [k, v] of Object.entries(config)) git(repo, 'config', k, v);
    commitFile(repo, 'src/a.js', before);
    assert.equal(run('gate', push(repo), home).status, 2);
    run('mark', reviewed(repo), home);
    assert.equal(run('gate', push(repo), home).status, 0);
    fs.writeFileSync(path.join(repo, 'src/a.js'), after);
    git(repo, 'commit', '-q', '-a', '--amend', '--no-edit');
    assert.equal(run('gate', push(repo), home).status, 2);
  });
}

test('a reviewed commit changed only in file mode needs a new review', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.sh', 'echo\n');
  assert.equal(run('gate', push(repo), home).status, 2);
  run('mark', reviewed(repo), home);
  fs.chmodSync(path.join(repo, 'src/a.sh'), 0o755);
  git(repo, 'commit', '-q', '-a', '--amend', '--no-edit');
  assert.equal(run('gate', push(repo), home).status, 2);
});

test('a listed commit whose full sha is not in the prompt is not marked', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  const a = git(repo, 'rev-parse', 'HEAD').trim();
  assert.equal(runRaw('gate', push(repo), home).status, 2);
  runRaw('mark', reviewed(repo, 's1', 'security-reviewer', `対象: ${repo}\n${a.slice(0, 7)} と ${a.toUpperCase()} を点検してください。`), home);
  assert.equal(runRaw('gate', push(repo), home).status, 2);
  runRaw('mark', reviewed(repo, 's1', 'security-reviewer', `対象: ${repo}\n${a}`), home);
  assert.equal(runRaw('gate', push(repo), home).status, 0);
});

test('a review before any block marks nothing', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  const a = git(repo, 'rev-parse', 'HEAD').trim();
  assert.equal(runRaw('mark', reviewed(repo, 's1', 'security-reviewer', `対象: ${repo}\n${a}`), home).status, 0);
  assert.equal(runRaw('gate', push(repo), home).status, 2);
});

test('a review of one branch does not mark a commit another branch left in the list', () => {
  const { repo, home } = setup();
  git(repo, 'switch', '-q', '-c', 'wa');
  commitFile(repo, 'src/a.js');
  const a = git(repo, 'rev-parse', 'HEAD').trim();
  assert.equal(runRaw('gate', push(repo, 's1', 'git pu' + 'sh -u origin wa'), home).status, 2);
  git(repo, 'switch', '-q', '-c', 'wc', 'main');
  commitFile(repo, 'src/c.js');
  const c = git(repo, 'rev-parse', 'HEAD').trim();
  runRaw('mark', reviewed(repo, 's1', 'security-reviewer', `対象: ${repo}\n${c}`), home);
  git(repo, 'switch', '-q', 'wa');
  const r = runRaw('gate', push(repo, 's1', 'git pu' + 'sh -u origin wa'), home);
  assert.equal(r.status, 2);
  assert.ok(r.stderr.includes(a), r.stderr);
});

test('a record file that is not an object reads as empty and the gate still blocks', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  assert.equal(runRaw('gate', push(repo), home).status, 2);
  const dir = path.join(home, '.claude', 'state', 'security-review');
  for (const f of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, f), 'null');
  const r = runRaw('gate', push(repo), home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /点検が未実行です/);
});

test('the record lists exactly the blocked commits and drops each one once marked', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  const a = git(repo, 'rev-parse', 'HEAD').trim();
  commitFile(repo, 'src/b.js');
  const b = git(repo, 'rev-parse', 'HEAD').trim();
  assert.equal(runRaw('gate', push(repo), home).status, 2);
  const dir = path.join(home, '.claude', 'state', 'security-review');
  const state = () => JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])));
  assert.deepEqual(state().pending, [b, a]);
  runRaw('mark', reviewed(repo, 's1', 'security-reviewer', `対象: ${repo}\n${a}`), home);
  assert.deepEqual(state().pending, [b]);
});

test('a failure inside the check blocks and names the cause', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/a.js');
  assert.equal(runRaw('gate', push(repo), home).status, 2);
  const dir = path.join(home, '.claude', 'state', 'security-review');
  for (const f of fs.readdirSync(dir)) fs.chmodSync(path.join(dir, f), 0o400);
  commitFile(repo, 'src/b.js');
  const r = runRaw('gate', push(repo), home);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /push の前の点検ができませんでした（.*EACCES/);
});
