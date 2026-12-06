'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'review-round-budget.js');
const VIEWPOINTS =
  '観点: 入力の網羅、異常な形の入力、文書の正確さ、試験の識別力、中断と並行、移行の途中状態、エラーの伝え方、実行環境の差。同じ形の洗い出し。';
const SOURCE = `ソースコードと公式サイトを一次情報として確認すること。${VIEWPOINTS}`;
const ROOT = '根本原因: 指摘が収束しないのは仕様の曖昧さが原因で、仕様を確定させた。';

function run(home, mode, input, env = {}) {
  const r = spawnSync('node', [SCRIPT, mode], {
    input: JSON.stringify({ session_id: 's1', cwd: home, ...input }),
    encoding: 'utf8',
    env: { ...process.env, HOME: home, CLAUDE_REVIEW_ROUND_BUDGET: '', CLAUDE_PLUGIN_DATA: '', ...env },
  });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Claude に届くのは exit 0 の stdout の additionalContext だけで、stderr は届かない
function context(r) {
  return r.stdout ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '';
}

function review(home, prompt) {
  return run(home, 'check', {
    tool_name: 'Agent',
    tool_input: { subagent_type: 'code-reviewer', prompt },
  });
}

function edit(home) {
  return run(home, 'mark-dirty', { tool_name: 'Edit', tool_input: {} });
}

function newHome() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'rrb-'));
}

function statePath(home, key = 'no-repo') {
  return path.join(home, '.claude', 'state', 'review-rounds', `s1__${key}.json`);
}

function gitRepo(home, name) {
  const dir = path.join(home, name);
  fs.mkdirSync(dir);
  spawnSync('git', ['init', '-q', dir]);
  return fs.realpathSync(dir);
}

function repoKey(dir) {
  return dir.replace(/[^A-Za-z0-9_-]/g, '-');
}

test('既定の上限は5回で、6回目のレビューはブロックされる', () => {
  const home = newHome();
  for (let i = 1; i <= 5; i++) {
    const prompt = i >= 4 ? `${SOURCE}\n${ROOT}` : SOURCE;
    assert.equal(review(home, prompt).code, 0, `round ${i}`);
    edit(home);
  }
  const r = review(home, SOURCE);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /上限5回に達しています/);
});

test('上限を超えても根本原因を書けば自動で1つずつ2回まで上げ、その後は止めて利用者に問わせる', () => {
  const home = newHome();
  spendBudget(home);
  for (const n of [1, 2]) {
    const r = review(home, `${SOURCE}\n${ROOT}`);
    assert.equal(r.code, 0, r.stderr);
    assert.match(context(r), new RegExp(`根本原因の引き上げ ${n}/2`));
    assert.match(context(r), n === 1 ? /根本原因の引き上げは残り1回です/ : /根本原因の引き上げは使い切りました/);
    assert.doesNotMatch(context(r), /ブロック/);
    assert.doesNotMatch(r.stderr, /上げました/);
    const s = JSON.parse(fs.readFileSync(statePath(home), 'utf8'));
    assert.equal(s.budget, 5 + n);
    assert.equal(s.rootCauseRaised, n);
    assert.equal(s.grantedBy, `自動: 根本原因 ${n}/2`);
    edit(home);
  }
  const r = review(home, `${SOURCE}\n${ROOT}`);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /利用者が打った発言/);
  assert.doesNotMatch(r.stderr, /「自動」と書きます/);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home), 'utf8')).round, 7);
});

test('状態ファイルに古い上限3が残っていても既定値5が下限になる', () => {
  const home = newHome();
  fs.mkdirSync(path.dirname(statePath(home)), { recursive: true });
  fs.writeFileSync(
    statePath(home),
    JSON.stringify({ round: 3, dirty: true, budget: 3, grantedBy: null })
  );
  assert.equal(review(home, `${SOURCE}\n${ROOT}`).code, 0);
});

test('一次情報の指示がないレビュー依頼はブロックされ、ラウンドを消費しない', () => {
  const home = newHome();
  const r = review(home, 'このPRをレビューして');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /一次情報/);
  assert.equal(fs.existsSync(statePath(home)), false);
});

test('codex exec のレビューも一次情報の指示を要求する', () => {
  const home = newHome();
  const bad = run(home, 'check', {
    tool_name: 'Bash',
    tool_input: { command: 'codex exec "敵対的レビューして"' },
  });
  assert.equal(bad.code, 2);
  const good = run(home, 'check', {
    tool_name: 'Bash',
    tool_input: { command: `codex exec "敵対的レビューして。${SOURCE}"` },
  });
  assert.equal(good.code, 0);
});

test('4回目は根本原因の記載がないとブロックされ、ラウンドを消費しない', () => {
  const home = newHome();
  for (let i = 1; i <= 3; i++) {
    review(home, SOURCE);
    edit(home);
  }
  const r = review(home, SOURCE);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /根本原因/);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home))).round, 3);
  assert.equal(review(home, `${SOURCE}\n${ROOT}`).code, 0);
});

test('3回目までは根本原因の記載を要求しない', () => {
  const home = newHome();
  for (let i = 1; i <= 3; i++) {
    assert.equal(review(home, SOURCE).code, 0, `round ${i}`);
    edit(home);
  }
});

test('通したレビューには修正も一次情報で裏取りする旨の文脈を返す', () => {
  const home = newHome();
  const r = review(home, SOURCE);
  const out = JSON.parse(r.stdout);
  assert.match(out.hookSpecificOutput.additionalContext, /修正/);
  assert.match(out.hookSpecificOutput.additionalContext, /一次情報/);
});

test('編集を挟まない連続のレビューは同じラウンドとして数える', () => {
  const home = newHome();
  review(home, SOURCE);
  assert.equal(review(home, SOURCE).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home))).round, 1);
});

test('レビューでない呼び出しは素通しする', () => {
  const home = newHome();
  const r = run(home, 'check', {
    tool_name: 'Agent',
    tool_input: { subagent_type: 'general-purpose', prompt: 'ファイルを探して' },
  });
  assert.equal(r.code, 0);
  assert.equal(r.stdout, '');
});

test('ラウンドはリポジトリごとに数え、別リポジトリの消費に影響されない', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  for (let i = 1; i <= 5; i++) {
    const body = i >= 4 ? `${SOURCE}\n${ROOT}` : SOURCE;
    assert.equal(review(home, `${a} ${body}`).code, 0, `a round ${i}`);
    run(home, 'mark-dirty', {
      tool_name: 'Edit',
      tool_input: { file_path: path.join(a, 'x.rb') },
    });
  }
  assert.equal(review(home, `${a} ${SOURCE}`).code, 2);
  assert.equal(review(home, `${b} ${SOURCE}`).code, 0);
});

test('編集先が別リポジトリなら、そのリポジトリだけを次のラウンドに進める', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  review(home, `${a} ${SOURCE}`);
  run(home, 'mark-dirty', {
    tool_name: 'Edit',
    tool_input: { file_path: path.join(b, 'x.rb') },
  });
  review(home, `${a} ${SOURCE}`);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(a)))).round, 1);
});

test('パスの直後に全角の括弧や句読点が続いても、そのリポジトリで数える', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  review(home, `- ${a}（説明）\n- ${b}、${SOURCE}`);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(a)))).round, 1);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(b)))).round, 1);
  assert.equal(fs.existsSync(statePath(home)), false);
});

test('複数のリポジトリを挙げたレビューは、挙げたリポジトリそれぞれで1ラウンドを数える', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  assert.equal(review(home, `${a} ${b} ${SOURCE}`).code, 0);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(a)))).round, 1);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(b)))).round, 1);
});

test('挙げたリポジトリのどれかが上限なら止め、ほかのリポジトリのラウンドも消費しない', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  fs.mkdirSync(path.dirname(statePath(home)), { recursive: true });
  fs.writeFileSync(
    statePath(home, repoKey(b)),
    JSON.stringify({ round: 5, dirty: true, budget: 5, grantedBy: null })
  );
  const r = review(home, `${a} ${b} ${SOURCE}`);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /repo-b のレビューは5ラウンド実施済み/);
  assert.equal(fs.existsSync(statePath(home, repoKey(a))), false);
});

test('Bash のレビューは cd 先のリポジトリで数える', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  run(home, 'check', {
    tool_name: 'Bash',
    tool_input: { command: `cd ${a} && codex exec "敵対的レビューして。${SOURCE}"` },
  });
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(a)))).round, 1);
});

test('利用者の許可で上げた上限は既定値より優先される', () => {
  const home = newHome();
  fs.mkdirSync(path.dirname(statePath(home)), { recursive: true });
  fs.writeFileSync(
    statePath(home),
    JSON.stringify({ round: 5, dirty: true, budget: 6, grantedBy: 'ok' })
  );
  assert.equal(review(home, `${SOURCE}\n${ROOT}`).code, 0);
});

test('観点が欠けたレビュー依頼はブロックされ、欠けた観点を示し、ラウンドを消費しない', () => {
  const home = newHome();
  const r = review(home, 'ソースコードと公式サイトを一次情報として確認すること。観点: 入力の網羅、文書の正確さ。');
  assert.equal(r.code, 2);
  assert.match(r.stderr, /異常な形の入力/);
  assert.match(r.stderr, /試験の識別力/);
  assert.doesNotMatch(r.stderr, /・入力の網羅/);
  assert.equal(fs.existsSync(statePath(home)), false);
});

test('以前の4観点だけの依頼は、足した4観点を示してブロックされる', () => {
  const home = newHome();
  const r = review(
    home,
    'ソースコードと公式サイトを一次情報として確認すること。観点: 入力の網羅、異常な形の入力、文書の正確さ、試験の識別力。'
  );
  assert.equal(r.code, 2);
  for (const v of ['中断と並行', '移行の途中状態', 'エラーの伝え方', '実行環境の差']) {
    assert.match(r.stderr, new RegExp(`・${v}`));
  }
  for (const meaning of ['await や非同期の待ち', '旧版のデータ', '握りつぶし', 'CPU 数']) {
    assert.match(r.stderr, new RegExp(meaning));
  }
  assert.equal(fs.existsSync(statePath(home)), false);
});

test('8観点だけの依頼は、同じ形の洗い出しを示してブロックされる', () => {
  const home = newHome();
  const r = review(
    home,
    'ソースコードと公式サイトを一次情報として確認すること。観点: 入力の網羅、異常な形の入力、文書の正確さ、試験の識別力、'
      + '中断と並行、移行の途中状態、エラーの伝え方、実行環境の差。'
  );
  assert.equal(r.code, 2);
  assert.match(r.stderr, /・同じ形の洗い出し/);
  assert.match(r.stderr, /根本原因ごとに1件/);
  assert.equal(fs.existsSync(statePath(home)), false);
});

test('観点対象外と理由を書いた依頼は観点が無くても通る', () => {
  const home = newHome();
  const r = review(home, 'ソースコードと公式サイトを一次情報として確認すること。観点対象外: 記事の文体だけを見るレビュー。');
  assert.equal(r.code, 0, r.stderr);
});

test('英語の観点名でも通る', () => {
  const home = newHome();
  const r = review(
    home,
    'Cite primary sources. Check input coverage, pathological input, documentation accuracy, test discrimination, '
      + 'interruption and concurrency, partial migration, error propagation, and environment differences. Same-shape sweep.'
  );
  assert.equal(r.code, 0, r.stderr);
});

function securityReview(home, prompt = `push 範囲 main..HEAD を見て。${SOURCE}`) {
  return run(home, 'check', {
    tool_name: 'Agent',
    tool_input: { subagent_type: 'security-reviewer', prompt },
  });
}

test('push 範囲と書いていない security-reviewer は上限で止める', () => {
  const home = newHome();
  spendBudget(home);
  assert.equal(securityReview(home, SOURCE).code, 2);
});

test('loom:security-reviewer でも push 範囲の依頼なら上限を自動で上げる', () => {
  const home = newHome();
  spendBudget(home);
  const r = run(home, 'check', {
    tool_name: 'Agent',
    tool_input: { subagent_type: 'loom:security-reviewer', prompt: `push 範囲 main..HEAD を見て。${SOURCE}` },
  });
  assert.equal(r.code, 0, r.stderr);
  assert.match(context(r), /自動で上限を6に上げました/);
});

test('CLAUDE_PLUGIN_DATA があれば状態はその下の review-rounds に書く', () => {
  const home = newHome();
  const data = path.join(home, 'plugin-data');
  assert.equal(run(home, 'check', { tool_name: 'Agent', tool_input: { subagent_type: 'code-reviewer', prompt: `${SOURCE}` } }, { CLAUDE_PLUGIN_DATA: data }).code, 0);
  assert.ok(fs.readdirSync(path.join(data, 'review-rounds')).length >= 1);
  assert.equal(fs.existsSync(path.join(home, '.claude')), false);
});

function spendBudget(home) {
  for (let i = 1; i <= 5; i++) {
    assert.equal(review(home, `${SOURCE}\n${ROOT}`).code, 0, `round ${i}`);
    edit(home);
  }
}

test('上限に達しても push 前の必須の security-reviewer は上限を自動で1つ上げて通す', () => {
  const home = newHome();
  spendBudget(home);
  const r = securityReview(home);
  assert.equal(r.code, 0, r.stderr);
  assert.match(context(r), /自動で上限を6に上げました/);
  const s = JSON.parse(fs.readFileSync(statePath(home), 'utf8'));
  assert.equal(s.budget, 6);
  assert.equal(s.autoRaised, 1);
});

test('自動の引き上げは3回までで、4回目の security-reviewer は止める', () => {
  const home = newHome();
  spendBudget(home);
  for (let i = 1; i <= 3; i++) {
    assert.equal(securityReview(home).code, 0, `auto ${i}`);
    edit(home);
  }
  const r = securityReview(home);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /上限/);
});

test('push 前の必須レビューは根本原因の引き上げを使わず、自動の3回を使い切れば根本原因があっても止める', () => {
  const home = newHome();
  spendBudget(home);
  const withRoot = `push 範囲 main..HEAD を見て。${SOURCE}\n${ROOT}`;
  for (let i = 1; i <= 3; i++) {
    assert.equal(securityReview(home, withRoot).code, 0, `auto ${i}`);
    edit(home);
  }
  const r = securityReview(home, withRoot);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.stderr, /根本原因を特定して直し/);
  assert.match(r.stderr, /利用者が打った発言/);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home), 'utf8')).rootCauseRaised ?? 0, 0);
});

test('引き上げを知らせる文は、どの上限にも止められなかったときだけ出す', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  fs.mkdirSync(path.dirname(statePath(home)), { recursive: true });
  fs.writeFileSync(statePath(home, repoKey(a)), JSON.stringify({ round: 5, dirty: true, budget: 5 }));
  fs.writeFileSync(statePath(home, repoKey(b)), JSON.stringify({ round: 7, dirty: true, budget: 7, rootCauseRaised: 2 }));
  const r = review(home, `${a} ${b} ${SOURCE}\n${ROOT}`);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.stderr + r.stdout, /上げました/);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(a)), 'utf8')).budget, 5);
});

test('上限ちょうどのラウンドは、根本原因の引き上げが残っていればそれを伝える', () => {
  const home = newHome();
  for (let i = 1; i <= 4; i++) {
    const below = review(home, i >= 4 ? `${SOURCE}\n${ROOT}` : SOURCE);
    assert.match(context(below), /一次情報で示すこと。$/, `round ${i}`);
    edit(home);
  }
  const r = review(home, `${SOURCE}\n${ROOT}`);
  assert.equal(r.code, 0);
  assert.match(context(r), /根本原因の引き上げは残り2回です/);
  assert.doesNotMatch(context(r), /ブロック/);
});

test('上限ちょうどのラウンドで根本原因の引き上げを使い切っていれば、次は止まると伝える', () => {
  const home = newHome();
  fs.mkdirSync(path.dirname(statePath(home)), { recursive: true });
  fs.writeFileSync(statePath(home), JSON.stringify({ round: 6, dirty: true, budget: 7, rootCauseRaised: 2 }));
  const r = review(home, `${SOURCE}\n${ROOT}`);
  assert.equal(r.code, 0);
  assert.match(context(r), /根本原因の引き上げは使い切りました/);
  assert.doesNotMatch(context(r), /引き上げは残り|ブロック/);
});

test('必須レビューの上限ちょうどの案内は、必須レビューの自動の引き上げの残りを伝え、根本原因に触れない', () => {
  const home = newHome();
  spendBudget(home);
  const left = [2, 1];
  for (const n of left) {
    const r = securityReview(home);
    assert.match(context(r), new RegExp(`必須レビューの自動の引き上げは残り${n}回です`));
    assert.doesNotMatch(context(r), /根本原因|ブロック/);
    edit(home);
  }
  const r = securityReview(home);
  assert.match(context(r), /必須レビューの自動の引き上げは使い切りました/);
  assert.doesNotMatch(context(r), /根本原因|ブロック/);
});

test('状態ファイルの無い初回の必須レビューが上限ちょうどなら、自動の引き上げは残り3回と伝える', () => {
  const home = newHome();
  const r = run(home, 'check', {
    tool_name: 'Agent',
    tool_input: { subagent_type: 'security-reviewer', prompt: `push 範囲 main..HEAD を見て。${SOURCE}` },
  }, { CLAUDE_REVIEW_ROUND_BUDGET: '1' });
  assert.equal(r.code, 0, r.stderr);
  assert.match(context(r), /必須レビューの自動の引き上げは残り3回です/);
});

test('必須レビューでも、引き上げを知らせる文はどの上限にも止められなかったときだけ出す', () => {
  const home = newHome();
  const a = gitRepo(home, 'repo-a');
  const b = gitRepo(home, 'repo-b');
  fs.mkdirSync(path.dirname(statePath(home)), { recursive: true });
  fs.writeFileSync(statePath(home, repoKey(a)), JSON.stringify({ round: 5, dirty: true, budget: 5 }));
  fs.writeFileSync(statePath(home, repoKey(b)), JSON.stringify({ round: 8, dirty: true, budget: 8, autoRaised: 3 }));
  const r = securityReview(home, `${a} ${b} push 範囲 main..HEAD を見て。${SOURCE}`);
  assert.equal(r.code, 2);
  assert.doesNotMatch(r.stderr + r.stdout, /上げました/);
});

test('上限で止めたときの案内は、許可の写しに Write の道具を使わせる', () => {
  const home = newHome();
  spendBudget(home);
  const r = review(home, SOURCE);
  assert.match(r.stderr, /Write の道具/);
  assert.match(r.stderr, /根本原因を特定して直し/);
  assert.match(r.stderr, /改行、タブ、引用符、バックスラッシュは JSON の規則でエスケープ/);
  assert.doesNotMatch(r.stderr, /node -e/);
});

test('上限に達したあと根本原因を書かないレビューは上げずに止める', () => {
  const home = newHome();
  spendBudget(home);
  const r = review(home, SOURCE);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /上限5回に達しています/);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home), 'utf8')).budget, 5);
});

test('記事や設計書のレビューは観点が無くても通る', () => {
  const home = newHome();
  const doc = 'ソースコードと公式サイトを一次情報として確認すること。docs/03-basic-design.md を敵対的レビューして。';
  const r = run(home, 'check', {
    tool_name: 'Agent',
    tool_input: { subagent_type: 'general-purpose', prompt: doc },
  });
  assert.equal(r.code, 0, r.stderr);
  const c = run(home, 'check', {
    tool_name: 'Bash',
    tool_input: { command: `codex exec "articles/foo.md をレビューして。${doc}"` },
  });
  assert.equal(c.code, 0, c.stderr);
});

test('汎用のレビュー役でも差分やソースファイルを見る依頼は観点を求める', () => {
  const home = newHome();
  for (const prompt of [
    'ソースコードと公式サイトを一次情報として確認すること。git diff main...HEAD をレビューして。',
    'ソースコードと公式サイトを一次情報として確認すること。src/refcmd.rs をレビューして。',
  ]) {
    const r = run(home, 'check', {
      tool_name: 'Agent',
      tool_input: { subagent_type: 'general-purpose', prompt },
    });
    assert.equal(r.code, 2, prompt);
    assert.match(r.stderr, /入力の網羅/);
  }
});

function planRepo(home, tasks) {
  const repo = gitRepo(home, 'proj');
  const plans = path.join(repo, 'docs', 'superpowers', 'plans');
  fs.mkdirSync(plans, { recursive: true });
  const body = Array.from({ length: tasks }, (_, i) => `### Task ${i + 1}: t\n`).join('\n');
  fs.writeFileSync(path.join(plans, 'p.md'), `# plan\n\n${body}`);
  return repo;
}

// 同じ HEAD のまま Task 番号を変えると数え直さないので、タスクを変えるたびに commit を入れる。
function commit(repo) {
  spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '--allow-empty', '-m', 'x']);
}

function taskReview(home, repo, task, extra = '') {
  return review(home, `Task ${task} を見て。${repo}/.superpowers/sdd/p/task-${task}-brief.md ${SOURCE}${extra}`);
}

test('計画を挙げたレビューは、全体の上限を計画のタスク数×2＋3に自動で上げる', () => {
  const home = newHome();
  const repo = planRepo(home, 4);
  commit(repo);
  for (let t = 1; t <= 4; t++) {
    for (let i = 0; i < 2; i++) {
      assert.equal(taskReview(home, repo, t).code, 0, `task ${t} round ${i + 1}`);
      fs.writeFileSync(path.join(repo, 'f.txt'), `${t}-${i}`);
    }
    commit(repo);
  }
  const s = JSON.parse(fs.readFileSync(statePath(home, repoKey(repo))));
  assert.equal(s.budget, 11);
  assert.match(s.grantedBy, /自動: 計画のタスク数4/);
});

test('自動で上げた全体の上限にも達すれば、タスク付きのレビューも止める', () => {
  const home = newHome();
  const repo = planRepo(home, 1);
  commit(repo);
  // 1タスクの上限は5回だが、全体の上限は1×2＋3＝5なので、タスクを変えた6回目は全体で止まる。
  for (let i = 1; i <= 5; i++) {
    const extra = i >= 4 ? `\n${ROOT}` : '';
    assert.equal(taskReview(home, repo, 1, extra).code, 0, `round ${i}`);
    fs.writeFileSync(path.join(repo, 'f.txt'), String(i));
  }
  commit(repo);
  const r = taskReview(home, repo, 2);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /上限5回に達しています/);
});

test('タスクごとの上限は3回で、根本原因を書けば5回まで通し、6回目は止めてラウンドを消費しない', () => {
  const home = newHome();
  const repo = planRepo(home, 10);
  commit(repo);
  for (let i = 1; i <= 3; i++) {
    assert.equal(taskReview(home, repo, 1).code, 0, `round ${i}`);
    fs.writeFileSync(path.join(repo, 'f.txt'), String(i));
  }
  assert.equal(taskReview(home, repo, 1).code, 2, 'round 4 without root cause');
  for (let i = 4; i <= 5; i++) {
    assert.equal(taskReview(home, repo, 1, `\n${ROOT}`).code, 0, `round ${i}`);
    fs.writeFileSync(path.join(repo, 'f.txt'), String(i));
  }
  const r = taskReview(home, repo, 1, `\n${ROOT}`);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /Task 1 のレビューは5ラウンド/);
  assert.equal(JSON.parse(fs.readFileSync(statePath(home, repoKey(repo)))).round, 5);
});

test('Task 1 と Task 1a は別のタスクとして数える', () => {
  const home = newHome();
  const repo = planRepo(home, 10);
  commit(repo);
  for (let i = 1; i <= 3; i++) {
    taskReview(home, repo, 1);
    fs.writeFileSync(path.join(repo, 'f.txt'), String(i));
  }
  commit(repo);
  assert.equal(taskReview(home, repo, '1a').code, 0);
  const s = JSON.parse(fs.readFileSync(statePath(home, repoKey(repo))));
  assert.deepEqual(s.taskRounds, { 1: 3, '1a': 1 });
});

test('利用者が許可した全体の上限が自動の値より大きければ、そちらを使う', () => {
  const home = newHome();
  const repo = planRepo(home, 2);
  fs.mkdirSync(path.dirname(statePath(home, repoKey(repo))), { recursive: true });
  fs.writeFileSync(
    statePath(home, repoKey(repo)),
    JSON.stringify({ round: 0, dirty: true, budget: 40, grantedBy: '40回' })
  );
  assert.equal(taskReview(home, repo, 1).code, 0);
  const s = JSON.parse(fs.readFileSync(statePath(home, repoKey(repo))));
  assert.equal(s.budget, 40);
  assert.equal(s.grantedBy, '40回');
});

test('計画を挙げないレビューの上限は既定の5回のまま', () => {
  const home = newHome();
  const repo = gitRepo(home, 'proj');
  review(home, `${repo} をレビューして。${SOURCE}`);
  const s = JSON.parse(fs.readFileSync(statePath(home, repoKey(repo))));
  assert.equal(s.budget, 5);
});

test('レビュー役でない Bash コマンドの中に codex exec とレビューの語があっても、ソースファイルを挙げなければ観点を求めない', () => {
  const home = newHome();
  const c = run(home, 'check', {
    tool_name: 'Bash',
    tool_input: { command: "grep -n 'codex exec' notes.md # 一次情報 レビューして" },
  });
  assert.equal(c.code, 0, c.stderr);
});
