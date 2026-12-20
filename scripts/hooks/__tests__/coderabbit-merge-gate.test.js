'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { parseMergeArgs } = require('../coderabbit-merge-gate.js');

const GATE = path.join(__dirname, '..', 'coderabbit-merge-gate.js');
const run = (command) =>
  spawnSync(process.execPath, [GATE], { input: JSON.stringify({ tool_input: { command }, cwd: process.cwd() }), encoding: 'utf8' });
const problemOf = (c) => parseMergeArgs(c)[0]?.problem;

test('許す形は、番号と repo を読む', () => {
  const ok = (c, number, repo) => assert.deepEqual(parseMergeArgs(c), [{ number, repo, problem: null }], c);
  ok('gh pr merge 12', '12', null);
  ok('gh pr merge 12 -R owner/repo --squash', '12', 'owner/repo');
  ok('rtk gh pr merge 12 -R o.w-n/r_e.po', '12', 'o.w-n/r_e.po');
  ok('gh pr merge 12 --squash --subject "fix: x"', '12', null);
  ok("gh pr merge 12 -b 'body' -R a/b --delete-branch", '12', 'a/b');
  ok('gh pr merge 12 -d --auto --admin --rebase --merge', '12', null);
  ok('  gh pr merge 7  ', '7', null);
});

test('gh の語か merge を含む語のどちらかが無ければ、当たりにならない', () => {
  for (const c of ['gh pr view 5', 'echo ghpr merge', 'git merge main', 'gh pr list']) assert.deepEqual(parseMergeArgs(c), [], c);
});

test('merge の状態を読むだけの項目名は当たりにせず、merge の操作を含めば止める', () => {
  for (const c of [
    'gh pr view 7 --json mergeStateStatus',
    'gh pr view 7 -R a/b --json state,mergeable,mergedAt,mergedBy,mergeCommit',
    'gh pr list --json number,MERGEABLE',
    "rtk gh pr status --json mergeStateStatus --jq '.currentBranch | .mergeStateStatus'",
  ]) {
    assert.deepEqual(parseMergeArgs(c), [], c);
  }
  for (const c of [
    'gh pr view 7 --json mergeable && gh pr merge 7',
    'gh pr view 7 --json mergeStateStatus; gh api -X PUT repos/a/b/pulls/7/merge',
    "gh api graphql -f query='mutation{mergePullRequest(input:{pullRequestId:\"x\"}){clientMutationId}}'",
    "gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{pullRequestId:\"x\"}){clientMutationId}}'",
    'gh pr view 7 --json mergeableX',
    'gh pr view 7 --json automergeable',
    'gh pr view 7 --json mergeable && gh pr m""erge 7',
    "gh pr view 7 --json mergeable; gh pr m''erge 7",
    'gh pr view 7 --json mergeable\ngh pr m""erge 7',
    'gh pr view 7 --json mergeable $(gh pr m""erge 7)',
    'gh pr view 7 --json mergeable `gh pr m""erge 7`',
    `gh pr view 7 --json mergeable "a'" ; gh pr m''erge 7`,
    "gh api repos/a/b/pulls/7 --jq '.mergeable'",
    'gh pr view 7 --json mergeable ${IFS}x',
    "gh pr view 7 --json mergeable `gh pr m''erge 7`",
    'gh pr comment 7 --body mergeable',
    'gh run list --json mergeable',
  ]) {
    assert.equal(problemOf(c), 'form', c);
  }
});

test('これまでに挙がった止める形は、すべて止まる', () => {
  for (const c of [
    'gh pr merge "12"',
    'gh pr merge --squash 12',
    'gh pr merge',
    'gh pr merge 12x',
    `bash -c 'gh pr merge 12'`,
    'gh pr -R a/b merge 5',
    'gh pr view 5 && echo merge',
    'gh pr \\\nmerge 5',
    'gh pr merge 1 && gh pr merge 2 -R a/b',
    'gh pr merge 12 && gh pr merge "13"',
    'gh pr merge 12 -R "a/b"',
    'gh pr merge 12 -R a',
    'gh pr merge 12 --repo=a/b/c',
    'gh pr merge 12 -R',
    'gh pr merge 12 --subject "$X"',
    'gh pr merge 12 -b "`x`"',
    'gh pr merge 12 -R $R',
    'gh pr merge $N',
    'cd /other && gh pr merge 5',
    'GH_REPO=a/b gh pr merge 5',
    'pushd x; gh pr merge 5',
    'git -C /x status && gh pr merge 5',
    'GH_HOST=h.example gh pr merge 5',
    'export GH_REPO=a/b; gh pr merge 5',
    'env GH_REPO=a/b gh pr merge 5',
    'cd /x && gh pr merge 5 -R a/b',
    'gh pr merge 5 && cd /x',
    'gh api repos/o/r/pulls/5/merge -X PUT',
    'gh api -X PUT /repos/o/r/pulls/12/merge -f merge_method=squash',
    'sudo gh api repos/o/r/pulls/5/merge --method PUT',
    'gh api repos/o/r/pulls/$N/merge -X PUT',
    `gh api graphql -f query='mutation{ mergePullRequest(input:{pullRequestId:"x"}){clientMutationId}}'`,
    `gh api graphql -f query='mutation{enablePullRequestAutoMerge(input:{pullRequestId:"x"}){clientMutationId}}'`,
    'gh "api" repos/o/r/pulls/5/merge -X PUT',
    `/opt/homebrew/bin/gh 'api' repos/o/r/pulls/5/MERGE`,
    'gh pr view 5 -R x/y; gh pr merge 5',
    'gh pr merge 5 && gh  "pr" merge 6',
    'gh pr merge 12 -R a/b -R "c/d"',
    'echo merge; gh pr merge 5',
    'gh issue list -R x/y; gh pr merge 5 -R a/b',
    'export GH_REPO=a/b; gh pr merge 5',
    'gh pr merge 5 -b "a;b;c;d" -R "x/y"',
    'command gh pr merge 5',
    'FOO=1 gh pr merge 5',
    'sudo /opt/homebrew/bin/gh pr merge 5 -R a/b',
    'gh pr merge 5\n--squash',
    'gh pr merge 5\nls',
    'gh pr merge 5 --subject "a\\"b"',
  ]) {
    assert.equal(problemOf(c), 'form', c);
  }
});

test('1MB の入力でも1秒以内に終わる', () => {
  const shapes = [
    'git '.repeat(262144),
    'gh pr '.repeat(174762),
    ';gh pr merge 1'.repeat(74898),
    'env '.repeat(262144),
    'gh pr merge 1 -R a/b '.repeat(49932),
    `gh${' '.repeat(1048576)}x`,
    'merge '.repeat(174762),
    'gh merge '.repeat(116508),
    `gh pr merge 5${' --squash'.repeat(116508)}x`,
    `gh pr merge 5 --squash${' '.repeat(1048576)}x`,
    `gh pr merge 5${' -d'.repeat(349525)}`,
    `gh pr merge 5 -b "${'a'.repeat(1048576)}`,
  ];
  for (const input of shapes) {
    const t = Date.now();
    parseMergeArgs(input);
    assert.ok(Date.now() - t < 1000, `${input.slice(0, 12)} ${Date.now() - t} ms`);
  }
});

test('問題がある merge は、gh を呼ぶ前に終了コード 2 で止め、打ち直しを案内する', () => {
  for (const c of ['gh pr merge "12"', 'gh pr merge --squash 12', 'gh pr merge 12 -R "a/b"', 'gh pr merge 12 --subject "$X"', 'gh pr merge 1 ; gh pr merge 2', 'cd /other && gh pr merge 5', 'gh api repos/o/r/pulls/5/merge -X PUT']) {
    const r = run(c);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /gh pr merge <番号> \[-R owner\/repo\] \[旗\]` の1つのコマンドだけで打ってください/, c);
  }
});

function stubGh(graphqlBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-gate-gh-'));
  const body = `#!/bin/sh\ncase "$1" in\n  pr) echo '{"url":"https://github.com/o/r/pull/12"}' ;;\n  api) echo '${graphqlBody}' ;;\nesac\n`;
  fs.writeFileSync(path.join(dir, 'gh'), body, { mode: 0o755 });
  return dir;
}

function runWith(input, env) {
  return spawnSync(process.execPath, [GATE], { input: JSON.stringify(input), encoding: 'utf8', env: { ...process.env, ...env } });
}

test('gh が時間内に終わらないとき、またはシグナルで終わったときは、通さず止める', () => {
  const slow = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-gate-slow-'));
  fs.writeFileSync(path.join(slow, 'gh'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
  const t = Date.now();
  const r1 = runWith({ tool_input: { command: 'gh pr merge 12' }, cwd: process.cwd() }, { PATH: `${slow}:${process.env.PATH}`, LOOM_GH_TIMEOUT_MS: '300' });
  assert.equal(r1.status, 2, r1.stderr);
  assert.match(r1.stderr, /時間内に終わらない|シグナル/);
  assert.ok(Date.now() - t < 4000);
  const killed = fs.mkdtempSync(path.join(os.tmpdir(), 'merge-gate-kill-'));
  fs.writeFileSync(path.join(killed, 'gh'), '#!/bin/sh\nkill -9 $$\n', { mode: 0o755 });
  const r2 = runWith({ tool_input: { command: 'gh pr merge 12' }, cwd: process.cwd() }, { PATH: `${killed}:${process.env.PATH}` });
  assert.equal(r2.status, 2, r2.stderr);
  assert.match(r2.stderr, /時間内に終わらない|シグナル/);
});

test('例外が出ても通さず、終了コード 2 で止める', () => {
  const r = runWith({ tool_input: { command: 'gh pr merge 12' }, cwd: 5 }, {});
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /検査ができません/);
});

test('PR が取れない（pullRequest が null）ときは誤りとして止める', () => {
  const dir = stubGh('{"data":{"repository":{"pullRequest":null}}}');
  const r = runWith({ tool_input: { command: 'gh pr merge 12' }, cwd: process.cwd() }, { PATH: `${dir}:${process.env.PATH}` });
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /PR/);
});

test('題や本文の中の -R は対象のリポジトリとして読まず、-R が2つあれば止める', () => {
  assert.deepEqual(parseMergeArgs('gh pr merge 12 --subject " -R evil/repo"'), [{ number: '12', repo: null, problem: null }]);
  assert.deepEqual(parseMergeArgs('gh pr merge 12 -R a/b --body " -R evil/repo"'), [{ number: '12', repo: 'a/b', problem: null }]);
  assert.notEqual(problemOf('gh pr merge 12 -R a/b -R evil/repo'), null);
});

test('git の -C の glob の文字と、commit の引用符の外の括弧と glob の文字は止める', () => {
  const { matchGit } = require('../lib/git-cmd.js');
  const verb = 'commit';
  for (const c of ['git -C /tmp/* commit -m x', 'git -C /tmp/{a,b} commit -m x', 'git commit -m x *(e:touch:)', 'git commit -m x ~/a']) {
    assert.ok(matchGit(c, verb)?.problem, c);
  }
  // バックスラッシュで引用符を打ち消すと、引用符の値を外す処理がずれて、外の glob の文字を見落とす
  assert.ok(matchGit('git commit -m \\" *(e:touch:) \\"', verb)?.problem);
  assert.ok(matchGit('git commit -m "a\\"b"', verb)?.problem);
  assert.equal(matchGit('git commit -m "fix: x (y)"', verb)?.problem, null);
  assert.equal(matchGit('git -C /tmp/a-b.c commit -m x', verb)?.problem, null);
});

// 1文字ずつの試験にして、どの文字を判定から外しても落ちるようにする
test('引用符の外の glob の文字は1文字ずつ止め、バックスラッシュは push と commit の両方で止める', () => {
  const { matchGit } = require('../lib/git-cmd.js');
  const blocked = (c, v) => Boolean(matchGit(c, v)?.problem);
  for (const ch of ['(', ')', '*', '?', '[', ']', '{', '}', '~', '^', '#', '!']) {
    assert.ok(blocked(`git commit -m x ${ch}a`, 'commit'), `commit ${ch}`);
  }
  assert.ok(blocked('git push origin a\\b', 'push'), 'push backslash');
  assert.ok(blocked('git commit -m a\\b', 'commit'), 'commit backslash');
});

test('レビュースレッドを自分で resolve するコマンドは、脱出口があっても止める', () => {
  const q = `gh api graphql -f query='mutation{resolveReviewThread(input:{threadId:"x"}){thread{isResolved}}}'`;
  for (const c of [q, `${q} # coderabbit-ok`, q.replace('resolveReviewThread', 'ResolveReviewThread')]) {
    const r = run(c);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /CodeRabbit が resolve/);
  }
  assert.equal(run('gh api graphql -f query=\'{viewer{login}}\'').status, 0);
  assert.equal(run("sed -i '' 's/x/blocks `resolveReviewThread`/' rules/common/review.md").status, 0);
});
