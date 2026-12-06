'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { matchGit, matchPush, problemOf, pushedRefs } = require('../lib/git-cmd');

const blocked = (c, verbs = 'push') => {
  const m = matchGit(c, verbs);
  return m !== null && problemOf(m) !== null;
};

test('許す形（git [-C 絶対パス] push|commit ...、rtk 前置き）は通る', () => {
  for (const c of [
    'git push',
    'git push origin main',
    'git push -u origin feat/x',
    'rtk git push',
    '  git push --force-with-lease',
    'git -C /x push',
    'git -C /x/y-z_1.2 push origin main',
  ]) {
    const m = matchPush(c);
    assert.ok(m, c);
    assert.equal(problemOf(m), null, c);
  }
  assert.equal(problemOf(matchGit('git commit -m "fix: x (y) \'z\'"', 'commit|push')), null);
  assert.equal(problemOf(matchGit('git -C /x commit -m "msg"', 'commit|push')), null);
  assert.equal(problemOf(matchGit('rtk git commit --amend --no-edit', 'commit|push')), null);
});

test('末尾の回避の印（# security-ok など）は形の判定から外し、ほかのコメントは止める', () => {
  assert.equal(blocked('git -C /r/x push -u origin b # security-ok'), false);
  assert.equal(blocked('git push origin main # gitleaks-ok'), false);
  assert.equal(matchPush('git -C /r/x push # security-ok')[3], '/r/x');
  assert.equal(blocked('git push origin main # just a note'), true);
  assert.equal(blocked('git push # security-ok; rm -rf x'), true);
  assert.equal(blocked('git push origin a#security-ok'), true);
  assert.equal(blocked('git push #\nsecurity-ok'), true);
  assert.equal(blocked('git push # security-ok\n'), true);
});

test('-C の絶対パスと動詞を返す', () => {
  const m = matchPush('git -C /x/y push origin main');
  assert.equal(m[3], '/x/y');
  assert.equal(m[4], 'push');
  assert.equal(matchPush('git push')[3], undefined);
  assert.equal(matchGit('git commit -m x', 'commit|push')[4], 'commit');
});

test('これまでに挙がった止める形は、すべて止まる', () => {
  const forms = [
    `bash -c 'git push'`,
    `sh -c "git push"`,
    `eval "git push"`,
    `env X=1 sh -c 'git push'`,
    `xargs sh -c 'git push'`,
    `echo ok; echo "$(git push)"`,
    'echo "`git push`"',
    'cd x && git push',
    'grep -nE \'release|git push|tag -a\' x.md',
    'echo "a; git push"',
    'git -c user.name="a b" push',
    'git --git-dir=/x push',
    'env git push',
    'command git push',
    '/usr/bin/git push',
    'FOO=1 git push',
    'env X=y Z=w /opt/homebrew/bin/git -C d push',
    'sudo git push',
    'time git push',
    'exec git push',
    'xargs git push',
    'nohup git push',
    '{ git push; }',
    '! git push',
    'env -i git push',
    'env -u X git push',
    '\\git push',
    "git -c 'a|b&c' push",
    'sudo -u root env -i FOO=1 /usr/bin/git push',
    'git status && git push',
    'git -C a status && git -C b push',
    'pushd a; cd b; git push',
    'cd B && git push',
    '(cd B && git push)',
    'pushd B; git push',
    'git -c a=b -C /B push',
    'git --no-pager -c a=b -C /x push',
    'env -C /z git push',
    'git -C a push',
    'git -C "/x" push',
    'git -C "a"b push',
    'git -C a"b" push',
    "git -C '/x'/y push",
    'env --chdir=/z git push',
    'env --chdir /z git push',
    'GIT_DIR=/x git push',
    'export GIT_WORK_TREE=/x; git push',
    'git --work-tree /x push',
    'env GIT_DIR=/x git push',
    'env GIT_COMMON_DIR=/x git push',
    '"GIT_DIR=x" git push',
    '`GIT_DIR=x` git push',
    "bash -c 'GIT_WORK_TREE=/x git push'",
    'git push; ls',
    'git push && ls',
    'git push | cat',
    'git push $(echo x)',
    'git push `x`',
    'git push > out',
    'git push (x)',
    'git push\nls',
    'chdir /x; git push',
    'popd; git push',
    'sudo -D /x git push',
    'nice git push',
    'doas git push',
    'git log --grep push',
  ];
  for (const c of forms) assert.ok(blocked(c), c);
});

test('commit は引数の引用符と括弧を許し、つなぐ文字と展開の文字は止める', () => {
  assert.ok(!blocked('git commit -m "fix (a)"', 'commit|push'));
  for (const c of ['git commit -m "a" && ls', 'git commit -m "$(x)"', 'git commit -m "`x`"', 'git commit -m x > f', 'git commit -m "a\nb"', 'git commit -m x; ls']) {
    assert.ok(blocked(c, 'commit|push'), c);
  }
});

test('-m に書けない本文で止めたとき、案内はファイルを渡す git commit -F を示し、その形は通る', () => {
  for (const c of ['git commit -m "feat: a" -m "Trailer: Bot <bot@example.com>"', 'git commit -m "feat: a\n\nbody"', 'git commit -m "fix: `name` に合わせる"', "git commit -F - <<'X'\nfeat: a\nX"]) {
    const p = problemOf(matchGit(c, 'commit|push'));
    assert.ok(p, c);
    assert.match(p, /git commit -F <絶対パス>/, c);
  }
  for (const c of ['git commit -F /tmp/work/msg.txt', 'git -C /x commit -q -F /var/folders/ab/T/msg.txt']) {
    assert.equal(problemOf(matchGit(c, 'commit|push')), null, c);
  }
});

test('git の語か動詞の語のどちらかが無ければ、当たりにならない', () => {
  for (const c of ['git status', 'git log --oneline', 'echo gitpush', 'git pushd', 'echo "a;b" push', 'git status; echo x']) {
    assert.equal(matchPush(c), null, c);
  }
});

test('1MB の入力でも1秒以内に終わる', () => {
  const shapes = [
    'git '.repeat(262144),
    ';git x'.repeat(170000),
    ';a=a'.repeat(260000),
    'env '.repeat(262144),
    `${' '.repeat(1048576)}git`,
    'git\n'.repeat(262144),
    '-a '.repeat(349525),
    'sudo '.repeat(209715),
    `git "${'a'.repeat(1048576)}`,
    'git "a" '.repeat(131072),
    '\\'.repeat(1048576),
    `git push ${' '.repeat(1048576)}x`,
    `git -C /${'a'.repeat(1048576)} push`,
    `git push ${'a '.repeat(524288)}`,
  ];
  for (const input of shapes) {
    const t = Date.now();
    matchPush(input);
    assert.ok(Date.now() - t < 1000, `${input.slice(0, 12)} ${Date.now() - t} ms`);
  }
});

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

// 手元の全体設定（タグの署名、push.default など）が結果を変えないようにする
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';

const made = [];
test.after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr);
  return r.stdout.trim();
}

// origin（bare）に main を push 済みで、未 push のブランチ other（上流なし）と feat（上流あり）、タグ v1 を持つ。
function makeRepo() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pushrefs-'));
  made.push(base);
  const remote = path.join(base, 'remote.git');
  const work = path.join(base, 'work');
  spawnSync('git', ['init', '-q', '--bare', remote]);
  spawnSync('git', ['init', '-q', '-b', 'main', work]);
  git(work, 'config', 'user.email', 't@example.invalid');
  git(work, 'config', 'user.name', 't');
  const commit = (name) => {
    fs.writeFileSync(path.join(work, name), `${name}\n`);
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', name);
  };
  commit('init');
  git(work, 'remote', 'add', 'origin', remote);
  git(work, 'push', '-q', '-u', 'origin', 'main');
  git(work, 'switch', '-q', '-c', 'feat');
  git(work, 'push', '-q', '-u', 'origin', 'feat');
  commit('feat-change');
  git(work, 'switch', '-q', '-c', 'other', 'main');
  commit('other-change');
  git(work, 'tag', 'v1');
  git(work, 'switch', '-q', 'main');
  return work;
}

const refsOf = (work, cmd) => pushedRefs(work, matchPush(cmd));

test('pushedRefs は git に問い合わせて、push で送るローカルの ref を返す', () => {
  const work = makeRepo();
  const cases = [
    ['git push origin other', ['refs/heads/other']],
    ['git push origin "other"', ['refs/heads/other']],
    ['git push origin other:x', ['refs/heads/other']],
    ['git push origin other:x--e', ['refs/heads/other']],
    ['git push origin tag v1', ['refs/tags/v1']],
    ['git push origin --delete feat', []],
    ['git push origin main', []],
  ];
  for (const [cmd, refs] of cases) assert.deepEqual(refsOf(work, cmd).sort(), refs, cmd);
});

test('pushedRefs は旗の値、省略形、設定による既定の送り先も git の読み方で返す', () => {
  const work = makeRepo();
  git(work, 'switch', '-q', 'feat');
  assert.deepEqual(refsOf(work, 'git push --recurse-submodules check origin'), ['refs/heads/feat']);
  assert.ok(refsOf(work, 'git push --al origin').includes('refs/heads/other'));
  git(work, 'switch', '-q', 'main');
  git(work, 'config', 'push.default', 'matching');
  assert.deepEqual(refsOf(work, 'git push origin'), ['refs/heads/feat']);
});

test('pushedRefs は引用符の中の旗、tag という名のタグ、: の refspec を git の読み方で扱う', () => {
  const work = makeRepo();
  git(work, 'tag', 'tag');
  git(work, 'config', 'push.default', 'matching');
  git(work, 'switch', '-q', 'feat');
  // 引用符の中の --delete で送る ref が消えて検査を抜けないこと（問い合わせられなければ null で止まる）
  const quoted = refsOf(work, 'git push -o "x --delete y" origin feat');
  assert.ok(quoted === null || quoted.includes('refs/heads/feat'), String(quoted));
  assert.deepEqual(refsOf(work, 'git push origin tag tag'), ['refs/tags/tag']);
  assert.ok(refsOf(work, 'git push origin :').includes('refs/heads/feat'));
  assert.ok(refsOf(work, 'git push origin +:').includes('refs/heads/feat'));
});

test('pushedRefs は打ち消しの旗があっても dry-run の porcelain で問い合わせ、push しない', () => {
  const work = makeRepo();
  const before = git(work, 'ls-remote', 'origin', 'feat');
  assert.deepEqual(refsOf(work, 'git push --no-porcelain origin feat'), ['refs/heads/feat']);
  assert.deepEqual(refsOf(work, 'git push --no-dry-run origin feat'), ['refs/heads/feat']);
  assert.strictEqual(git(work, 'ls-remote', 'origin', 'feat'), before);
  // 最後が値を取る旗なら、後ろに足す --dry-run がその値になって本物の push になるので、問い合わせない
  // GitHub と同じく push options を受け付ける remote にする（受け付けないと git がそこで失敗して試せない）
  git(path.join(work, '..', 'remote.git'), 'config', 'receive.advertisePushOptions', 'true');
  for (const cmd of ['git push origin feat -o', 'git push origin feat -fo', 'git push origin feat --push-opt', 'git push origin feat --recurse-submodules', 'git push origin feat --repo']) {
    assert.strictEqual(refsOf(work, cmd), null, cmd);
  }
  assert.strictEqual(git(work, 'ls-remote', 'origin', 'feat'), before);
  // 末尾が -o の refspec は旗ではない
  assert.deepEqual(refsOf(work, 'git push origin feat:x-o'), ['refs/heads/feat']);
  // -- の後ろに足した旗は refspec と読まれるので、問い合わせない
  assert.strictEqual(refsOf(work, 'git push origin -- feat'), null);
});

test('pushedRefs は git に問い合わせられないとき null を返す', () => {
  const work = makeRepo();
  assert.strictEqual(refsOf(work, 'git push nowhere other'), null);
});

test('pushedRefs は承認の前にコマンドを走らせうる push を問い合わせずに null を返す', () => {
  const work = makeRepo();
  const marker = path.join(work, '..', 'ran');
  // 印を残してから本物の receive-pack に渡す。問い合わせがこれを走らせれば印が残る。
  const pack = path.join(work, '..', 'pack.sh');
  fs.writeFileSync(pack, `#!/bin/sh\ntouch '${marker}'\nexec git-receive-pack "$@"\n`, { mode: 0o755 });
  for (const cmd of [
    `git push --receive-pack=${pack} origin other`,
    `git push --receive-pack ${pack} origin other`,
    `git push --rece=${pack} origin other`,
    `git push --exec=${pack} origin other`,
  ]) {
    assert.strictEqual(refsOf(work, cmd), null, cmd);
  }
  assert.strictEqual(fs.existsSync(marker), false);
});
