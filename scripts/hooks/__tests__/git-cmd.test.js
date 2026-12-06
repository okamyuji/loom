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

test('pushedRefs は push で送るローカルの ref を返す', () => {
  const cases = [
    ['git push', ['HEAD']],
    ['git push origin', ['HEAD']],
    ['git push -u origin feat', ['feat']],
    ['git -C /a/b push origin one two', ['one', 'two']],
    ['git push origin +x:y', ['x']],
    ['git push origin HEAD:refs/heads/main', ['HEAD']],
    ['git push --all origin', ['--branches']],
    ['git push --mirror origin', ['--all']],
    ['git push --recurse-submodules check origin', ['HEAD']],
    ['git push origin tag v1.0', ['refs/tags/v1.0']],
    ['git push origin feat tag v1.0', ['feat', 'refs/tags/v1.0']],
    ['git push origin a+b', ['a+b']],
    ['git push   origin   feat', ['feat']],
    ['git push origin --tags', ['HEAD', '--tags']],
    ['git push -o ci.skip origin feat', ['feat']],
    ['git push origin --delete old', []],
    ['git push origin :old', []],
    ['git push origin feat # security-ok', ['feat']],
  ];
  for (const [cmd, refs] of cases) assert.deepEqual(pushedRefs(matchPush(cmd)), refs, cmd);
});

test('pushedRefs は読めない旗や - で始まる ref では全 ref と HEAD を検査する側に倒す', () => {
  const wide = ['--all', 'HEAD'];
  const cases = [
    ['git push --al origin', wide],
    ['git push --dele origin old', wide],
    ['git push origin +--output=/tmp/x', wide],
    ['git push origin -- feat', wide],
    ['git push -f origin feat', ['feat']],
    ['git push --force-with-lease origin feat', ['feat']],
    ['git push --force-with-lease=feat:abc origin feat', ['feat']],
    ['git push --no-verify -n origin feat', ['feat']],
    ['git push --branches origin', ['--branches']],
    ['git push -d origin old', []],
  ];
  for (const [cmd, refs] of cases) assert.deepEqual(pushedRefs(matchPush(cmd)), refs, cmd);
});

test('pushedRefs は送る ref を変えない旗をどれも ref と読まない', () => {
  const plain = [
    '-u', '--set-upstream', '-f', '--force', '--force-with-lease', '--force-if-includes', '--no-force-if-includes',
    '--no-verify', '--verify', '-n', '--dry-run', '-q', '--quiet', '-v', '--verbose', '--porcelain', '--atomic',
    '--no-atomic', '--follow-tags', '--no-follow-tags', '--thin', '--no-thin', '--progress', '--no-progress',
    '--signed', '--no-signed', '--recurse-submodules=check', '--push-option=x', '--repo=x', '--receive-pack=x',
    '--exec=x', '-4', '--ipv4', '-6', '--ipv6',
  ];
  for (const opt of plain) {
    assert.deepEqual(pushedRefs(matchPush(`git push ${opt} origin feat`)), ['feat'], opt);
  }
  for (const opt of ['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--recurse-submodules']) {
    assert.deepEqual(pushedRefs(matchPush(`git push ${opt} val origin feat`)), ['feat'], opt);
  }
});

