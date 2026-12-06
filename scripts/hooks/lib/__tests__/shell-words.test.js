'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, walk } = require('../shell-words.js');

const texts = (src, env) => parse(src, env).map((c) => c.map((w) => w.text));

test('区切りの文字でコマンドを分け、引用符とエスケープを解く', () => {
  assert.deepEqual(texts(`a 'b c' "d e"; f && g || h | i & j\nk`), [['a', 'b c', 'd e'], ['f'], ['g'], ['h'], ['i'], ['j'], ['k']]);
  assert.deepEqual(texts(String.raw`echo a\ b "x\"y" 'p\q'`), [['echo', 'a b', 'x"y', String.raw`p\q`]]);
  assert.deepEqual(texts(`echo $'a\\tb'`), [['echo', 'a\tb']]);
});

test('引用符の中の区切りや語は、語の一部として読む', () => {
  assert.deepEqual(texts('git commit -m "x; pnpm add eslint"'), [['git', 'commit', '-m', 'x; pnpm add eslint']]);
});

test('コメントとヒアドキュメントの本文は読み飛ばす', () => {
  assert.deepEqual(texts("cat <<'EOF'\nrm -rf ~\nEOF\necho ok # rm -rf ~"), [['cat'], ['echo', 'ok']]);
  assert.deepEqual(texts('cat <<-EOF > f\n\trm -rf ~\n\tEOF\nls'), [['cat'], ['ls']]);
});

test('二重引用符の中のコマンド置換は、中の引用符ごと1つの語にする', () => {
  const c = parse(`gh pr create --body "$(cat <<'EOF'\n- run "npm i prettier"\nEOF\n)"`);
  assert.equal(c.length, 1);
  assert.equal(c[0].length, 5);
  assert.equal(c[0][4].dynamic, true);
});

test('既知の環境変数とチルダは展開し、ほかの展開は dynamic にする', () => {
  const [[, a, b, c, d, e]] = parse('rm ~/x $HOME/y "${TMPDIR}z" $NOPE `pwd`', { HOME: '/h', TMPDIR: '/t/' });
  assert.deepEqual([a.text, b.text, c.text], ['/h/x', '/h/y', '/t/z']);
  assert.equal(a.dynamic || b.dynamic || c.dynamic, false);
  assert.equal(d.dynamic, true);
  assert.equal(e.dynamic, true);
  assert.equal(parse("echo '~/x'", { HOME: '/h' })[0][1].text, '~/x');
});

const walked = (src, env = {}) => {
  const seen = [];
  walk(src, env, (words) => seen.push(words.map((w) => w.text).join(' ')));
  return seen;
};

test('walk は前置きを外し、包んだコマンドの中身をたどる', () => {
  assert.deepEqual(walked(`FOO=1 sudo -u me rm -rf a; cd /x && bash -lc 'cd y; rm b' ; sbx -w /w 'pnpm add z'; sbx 'ls s'; node /p/sbx.js -w /w 'ls n'; eval "ls q"; ls | xargs -0 rm -rf`), [
    'rm -rf a',
    'cd /x',
    'bash -lc cd y; rm b',
    'cd y',
    'rm b',
    'sbx -w /w pnpm add z',
    'pnpm add z',
    'sbx ls s',
    'ls s',
    'node /p/sbx.js -w /w ls n',
    'ls n',
    'eval ls q',
    'ls q',
    'ls',
    'rm -rf',
  ]);
});

test('サブシェルの中と、予約語の後ろのコマンドを読む。引用した予約語は外さない', () => {
  assert.deepEqual(walked("(cd /y; ls) ; if x; then rm a; fi; { cd /z; }; echo '{' b; 'then' q"), [
    'cd /y',
    'ls',
    'x',
    'rm a',
    'fi',
    'cd /z',
    '}',
    'echo { b',
    'then q',
  ]);
});

test('入れ子が深すぎる中身は、それ以上たどらない', () => {
  let src = 'rm x';
  for (let i = 0; i < 20; i++) src = `bash -c ${JSON.stringify(src)}`;
  let n = 0;
  walk(src, {}, () => n++);
  assert.ok(n <= 9);
});
