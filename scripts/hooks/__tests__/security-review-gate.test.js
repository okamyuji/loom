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

function run(mode, input, home) {
  return spawnSync(process.execPath, [SCRIPT, mode], {
    input: typeof input === 'string' ? input : JSON.stringify(input),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: '' },
  });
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
  assert.ok(r.stderr.includes(`依頼文の最初の行に \`対象: ${fs.realpathSync(repo)}\``), r.stderr);
});

test('allows git push after security-reviewer ran in the same session', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(run('mark', reviewed(repo), home).status, 0);
  assert.equal(run('gate', push(repo), home).status, 0);
});

// transcript の行をそのまま並べて mark に渡し、その後の push の終了コードを返す
function pushAfterLines(repo, home, lines) {
  const file = path.join(tmp('secgate-tr-'), 'agent.jsonl');
  fs.writeFileSync(file, `${lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n')}\n`);
  run('mark', { ...reviewed(repo), agent_transcript_path: file }, home);
  return run('gate', push(repo), home).status;
}
const userLine = (content) => ({ type: 'user', message: { role: 'user', content } });

test('marks when attachment lines come before the prompt', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const attachment = { type: 'attachment', attachment: { type: 'hook_additional_context', content: ['x'] } };
  assert.equal(pushAfterLines(repo, home, [attachment, attachment, userLine(`対象: ${repo}\n点検してください`)]), 0);
});

test('a later user line that names the repo does not mark', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(pushAfterLines(repo, home, [userLine('点検してください'), userLine(`対象: ${repo}`)]), 2);
});

test('a line before the prompt that names the repo does not mark', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  const attachment = { type: 'attachment', message: { content: `対象: ${repo}` } };
  assert.equal(pushAfterLines(repo, home, [attachment, userLine('点検してください')]), 2);
});

test('a broken line before the prompt does not mark', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  assert.equal(pushAfterLines(repo, home, ['{broken', userLine(`対象: ${repo}`)]), 2);
});

test('still blocks when the review ran in a different session', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo, 'old'), home);
  assert.equal(run('gate', push(repo, 'new'), home).status, 2);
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
  const input = JSON.stringify(reviewed(repo));
  spawnSync(process.execPath, [SCRIPT, 'mark'], {
    input,
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_PLUGIN_DATA: data },
  });
  assert.equal(fs.readdirSync(path.join(data, 'security-review')).length, 1);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);
});

test('an edit inside the repo invalidates the review', () => {
  const { repo, home } = setup();
  commitFile(repo, 'src/app.js');
  run('mark', reviewed(repo), home);
  run('touch', { session_id: 's1', cwd: repo, tool_input: { file_path: path.join(repo, 'src/app.js') } }, home);
  assert.equal(run('gate', push(repo), home).status, 2);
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
  assert.equal(run('gate', push(empty), home).status, 2);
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
  assert.equal(fs.existsSync(path.join(home, '.claude', 'state', 'security-review')), false);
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
  assert.match(r.stderr, /usage: gate\|mark\|touch/);
});

test('exits 0 on malformed stdin in every mode', () => {
  const { home } = setup();
  for (const mode of ['gate', 'mark', 'touch']) {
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
