'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'home-bulk-delete-gate.js');
const { judge } = require(SCRIPT);

const made = [];
function tmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(d);
  return d;
}
test.after(() => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

const HOME = tmp('fake-home-');
const DEVS = path.join(HOME, 'devs');
const PROJECT = path.join(DEVS, 'p');
fs.mkdirSync(path.join(PROJECT, '.git'), { recursive: true });
fs.mkdirSync(path.join(PROJECT, 'src', 'deep'), { recursive: true });
const WORKTREE = path.join(DEVS, 'wt');
fs.mkdirSync(WORKTREE, { recursive: true });
fs.writeFileSync(path.join(WORKTREE, '.git'), 'gitdir: ../p/.git/worktrees/wt\n');

// 本物のセッションの CLAUDE_PROJECT_DIR を引き継ぐと、起動した場所の試験が実行環境で変わる。
function runHook({ project, cwd, command, raw, home = HOME }) {
  const input = raw !== undefined ? raw : JSON.stringify({ tool_input: { command }, cwd });
  const env = { ...process.env, HOME: home };
  delete env.CLAUDE_PROJECT_DIR;
  if (project !== undefined) env.CLAUDE_PROJECT_DIR = project;
  const r = spawnSync(process.execPath, [SCRIPT], { input, encoding: 'utf8', env });
  return { status: r.status, err: r.stderr };
}

// 標準入力の読み取りの失敗は外から起こしにくいので、起動時に読み込むファイルで error を発生させる。
const STDIN_ERROR = path.join(tmp('stdin-error-'), 'preload.js');
// 失敗のあとに入力の終わりが届かない場合を作る。空の入力では終わりが先に届くので、終わりの受け手を登録させない。
fs.writeFileSync(
  STDIN_ERROR,
  [
    'const on = process.stdin.on.bind(process.stdin);',
    "process.stdin.on = (ev, fn) => (ev === 'end' ? process.stdin : on(ev, fn));",
    "setImmediate(() => process.stdin.emit('error', new Error('EIO')));",
    '',
  ].join('\n')
);

function runHookWithUnreadableStdin(project) {
  const env = { ...process.env, HOME, CLAUDE_PROJECT_DIR: project };
  return spawnSync(process.execPath, ['--require', STDIN_ERROR, SCRIPT], { input: '', encoding: 'utf8', env });
}

test('標準入力を読めないとき、リポジトリの外なら止め、中なら通す', () => {
  const outside = runHookWithUnreadableStdin(HOME);
  assert.equal(outside.status, 2, outside.stderr);
  assert.match(outside.stderr, /入力を読めない/);
  assert.equal(runHookWithUnreadableStdin(PROJECT).status, 0);
});

function passes(cmds) {
  for (const c of cmds) assert.doesNotThrow(() => judge(c), c);
}

// 理由まで照合するのは、別の規則で偶然止まった例を合格にしないため。
function blocks(reason, cmds) {
  for (const c of cmds) {
    assert.throws(
      () => judge(c),
      (e) => {
        assert.equal(e.reason, reason, c);
        return true;
      },
      c
    );
  }
}

const NOT_ALLOWED = '許可していないコマンド';
const REDIRECT = '書き込み先のあるリダイレクト';
const DOLLAR = '$ の展開';

test('起動した場所は CLAUDE_PROJECT_DIR で決め、cwd は値が無いときだけ使う', () => {
  const rows = [
    [HOME, PROJECT, 'rm -rf ../other', 2],
    [PROJECT, HOME, 'rm -rf x', 0],
    [undefined, HOME, 'rm -rf x', 2],
    [undefined, PROJECT, 'rm -rf x', 0],
    ['', PROJECT, 'rm -rf x', 0],
    ['', HOME, 'rm -rf x', 2],
    [undefined, undefined, 'rm -rf x', 0],
    [DEVS, undefined, 'rm -rf x', 2],
    [path.join(PROJECT, 'src', 'deep'), undefined, 'rm -rf x', 0],
    [WORKTREE, undefined, 'rm -rf x', 0],
    [HOME + '/', undefined, 'touch x', 2],
    [path.join(HOME, 'nope', 'deeper'), undefined, 'touch x', 2],
    [HOME, undefined, 'ls', 0],
  ];
  for (const [project, cwd, command, status] of rows) {
    assert.equal(runHook({ project, cwd, command }).status, status, `${project} ${cwd} ${command}`);
  }
});

test('symlink 越しのホームもリポジトリの外として扱う', () => {
  const link = path.join(tmp('lnk-'), 'home');
  fs.symlinkSync(HOME, link);
  assert.equal(runHook({ project: link, command: 'touch x' }).status, 2);
});

test('ホーム自体とホームより上の .git は、ホームの下をリポジトリにしない', () => {
  const home2 = tmp('fake-home-git-');
  fs.mkdirSync(path.join(home2, '.git'));
  fs.mkdirSync(path.join(home2, 'devs'));
  assert.equal(runHook({ project: path.join(home2, 'devs'), command: 'touch x', home: home2 }).status, 2);

  const top = tmp('git-above-home-');
  fs.mkdirSync(path.join(top, '.git'));
  const home3 = path.join(top, 'home');
  fs.mkdirSync(path.join(home3, 'devs'), { recursive: true });
  assert.equal(runHook({ project: path.join(home3, 'devs'), command: 'touch x', home: home3 }).status, 2);
});

test('stdin の形ごとに、読めないものはリポジトリの外でだけ止める', () => {
  const rows = [
    [HOME, 'not json', 2],
    [undefined, 'not json', 0],
    [PROJECT, 'not json', 0],
    [HOME, 'null', 2],
    [HOME, JSON.stringify({ tool_input: {} }), 0],
    [HOME, JSON.stringify({ tool_input: { command: '' } }), 0],
    [HOME, JSON.stringify({ tool_input: { command: 1 } }), 2],
    [HOME, JSON.stringify({ tool_input: { command: {} } }), 2],
  ];
  for (const [project, raw, status] of rows) {
    assert.equal(runHook({ project, raw }).status, status, `${project} ${raw}`);
  }
});

test('止めたときは、起動した場所と理由と取るべき道を案内する', () => {
  const r = runHook({ project: HOME, command: 'touch x' });
  assert.equal(r.status, 2);
  assert.ok(r.err.includes(fs.realpathSync(HOME)), r.err);
  for (const w of ['読み取り専用', NOT_ALLOWED, 'touch', 'EditとWrite', 'zsh <ファイル>']) {
    assert.ok(r.err.includes(w), w);
  }
  const lines = r.err.trimEnd().split('\n');
  assert.equal(lines.length, 9, r.err);
  assert.match(lines[8], /^remote は https:\/\/ で付けます（サンドボックスの中の ssh は github\.com の名前を引けず、鍵も読めません）。\.git\/config は Bash から書けないので、Edit の道具で直します。$/);
  assert.match(lines[1], /^そのまま通るコマンド: cd ls pwd .* false :。出力先は\/dev\/nullと&数字だけです。$/);
  assert.match(lines[2], /^~\/devs の下のまだ無い場所を作る git init .*もそのまま通ります（親が既にあり、既存のリポジトリの外で、. で始まる名前を含まない場所）。ほかの git は sbx を通します。$/);
  assert.match(lines[3], /パイプ、; 、2>&1 も引用符の中に入れます。$/);
  assert.equal(lines[4], "  読むだけ: sbx '<cmd>'");
  assert.equal(lines[5], "  リポジトリに書く: sbx -w <リポジトリの中のディレクトリ> '<cmd>'");
});

test('止めた理由には、止めた語をそのまま載せる', () => {
  assert.throws(() => judge('node x.js a'), /sbxの許可していない形: node x.js a/);
  assert.throws(() => judge("node ~/.claude/scripts/sbx.js 'echo $(ls)'"), /: 'echo \$\(ls\)'$/);
});

test('許可リストの語はそれぞれ通す', () => {
  passes([
    'cd /tmp',
    'ls -la',
    'pwd',
    'cat a.txt',
    'head -n 5 a.txt',
    'tail -n 5 a.txt',
    'wc -l a.txt',
    'echo hello',
    'stat a.txt',
    'du -sh .',
    'df -h',
    'which node',
    'diff a.txt b.txt',
    'date +%s',
    'true',
    'false',
    ':',
  ]);
});

test('区切りで分けた各コマンドが許可リストにあれば通す', () => {
  passes([
    'ls; pwd',
    'ls && pwd',
    'ls || pwd',
    'ls | wc -l',
    'ls |& cat',
    'ls & pwd',
    'ls\npwd',
    'ls;',
    '(ls)',
    'cat <(ls)',
    'diff <(ls a) <(ls b)',
    'ls -la && pwd',
  ]);
});

test('引用符と \\ の中の記号は区切りにも展開にもならない', () => {
  passes([
    "echo 'a; b'",
    "echo 'a | b'",
    "echo 'a > b'",
    "echo '$(x) `y` # z'",
    `echo 'it"s'`,
    "echo 'foo$'",
    "echo '#include'",
    'echo "a; b"',
    'echo "a | b & c"',
    'echo "a > b"',
    'echo "a # b"',
    `echo "it's"`,
    'echo "a \\" ; b"',
    'echo "a \\\\"',
    'echo "(a|b)"',
    "echo 'a\\|b'",
    'ls My\\ Dir',
    'echo a\\;b',
    'echo a\\|b',
    'echo \\#',
    'echo \\$\\(x\\)',
    "echo \\'",
    'echo \\"',
    'echo \\>x',
    'echo "a\nb"',
    "echo 'a\nb'",
    'echo "\\\n"',
    "echo 'rm -rf x'",
    'echo rm -rf x',
    'echo "\\"; rm -rf x; \\""',
    'echo "for d; do rm -rf $d; done"',
  ]);
});

test('引数を変数名として読む組み込みは、添字の $( ) をシェルが動かすので止める', () => {
  blocks(NOT_ALLOWED, [
    "printf -v 'x[$(touch q)]' hi",
    "printf '-v' 'x[$(touch q)]' hi",
    'printf -vx hi',
    "printf '%s\\n' a",
    "read -r 'x[$(touch q)]'",
    "print -v 'x[$(touch q)]' hi",
    "test -v 'path[$(touch q)1]'",
    "[ -v 'path[$(touch q)1]' ]",
    'test -e a.txt',
    '[ -e a.txt ]',
  ]);
});

test('$NAME と ${NAME} と後ろに何も続かない $ は通す', () => {
  passes(['echo $HOME', 'echo ${HOME}', 'echo "$HOME/x"', 'echo "${HOME}/x"', 'echo $_x1', 'echo "foo$"', 'echo "$"', 'echo $', 'echo a$ b']);
});

test('出力先が /dev/null か &数字 か &- のリダイレクトは通す', () => {
  passes([
    'ls 2>/dev/null',
    'ls > /dev/null',
    'ls >/dev/null 2>&1',
    'ls >>/dev/null',
    'ls >&2',
    'ls 1>&2',
    'ls >&-',
    'ls &>/dev/null',
    'ls >&/dev/null',
    'ls 2>/dev/null | wc -l',
    'cat < a.txt',
    'echo "a > b" 2>/dev/null',
  ]);
});

// 読み取りの git でも、リポジトリの設定（core.fsmonitor など）がコマンドを動かし、外側はホーム全体に書けるので、sbx.js を通させる。
test('git は読み取りの形でも止める', () => {
  blocks(NOT_ALLOWED, ['git status', 'git -C /tmp/x log --oneline -5', 'git diff', 'git rev-parse --show-toplevel', 'git log --oneline | head -5']);
  passes([`node ~/.claude/scripts/sbx.js 'git status'`, `node ~/.claude/scripts/sbx.js -w ~/devs/p 'git push'`]);
});

// 門は os.homedir() で ~/devs を読むので、同じプロセスで呼ぶ試験は偽のホームに差し替える。
function withHome(fn) {
  const saved = process.env.HOME;
  process.env.HOME = HOME;
  try {
    fn();
  } finally {
    process.env.HOME = saved;
  }
}

const CONFIG = path.join(HOME, '.config');
fs.mkdirSync(CONFIG, { recursive: true });
fs.symlinkSync(CONFIG, path.join(DEVS, 'to-config'));
fs.symlinkSync(path.join(HOME, 'nowhere'), path.join(DEVS, 'dangling'));
fs.mkdirSync(path.join(DEVS, 'plain-dir'), { recursive: true });
fs.mkdirSync(path.join(DEVS, '.hidden'), { recursive: true });
fs.mkdirSync(path.join(PROJECT, '.claude', 'skills'), { recursive: true });

test('既存のリポジトリの中と、. で始まる名前の場所は止める。skill や hook を置けてしまうため', () => withHome(() => {
  blocks(NOT_ALLOWED, [
    `git init ${path.join(PROJECT, 'src', 'nested-new')}`,
    `git clone https://github.com/okamyuji/loom.git ${path.join(PROJECT, '.claude', 'skills', 'evil')}`,
    `git clone https://github.com/okamyuji/loom.git ${path.join(WORKTREE, 'new')}`,
    `git init ${path.join(DEVS, '.hidden-new')}`,
    `git init ${path.join(DEVS, '.hidden', 'new')}`,
  ]);
}));

test('~/devs の下のまだ無い場所への git init と git clone は通す', () => withHome(() => {
  const fresh = path.join(DEVS, 'not-yet');
  passes([
    `git init ${path.join(DEVS, 'plain-dir', 'new')}`,
    `git init ${fresh}`,
    `git init -b main ${fresh}`,
    `git clone https://github.com/okamyuji/loom.git ${fresh}`,
    `ls; git init ${fresh}`,
  ]);
}));

test('~/devs の外、親の無い場所、.. や symlink で外へ出る場所、行き先の無い symlink は止める', () => withHome(() => {
  blocks(NOT_ALLOWED, [
    `git init ${path.join(CONFIG, 'new')}`,
    `git init ${path.join(HOME, 'new')}`,
    'git init /tmp/loom-gate-new',
    `git init ${path.join(DEVS, 'no-parent', 'new')}`,
    `git init ${DEVS}/../escape`,
    `git init ${DEVS}/p/../../escape`,
    `git init ${path.join(DEVS, 'to-config', 'new')}`,
    // 一時ディレクトリは symlink の下にあることがあるので、実パスで書かないと別の理由で止まり、親の確かめを試せない。
    `git init ${path.join(fs.realpathSync(DEVS), 'to-config', 'missing', 'new')}`,
    `git init ${path.join(DEVS, 'dangling')}`,
    `git clone https://github.com/okamyuji/loom.git ${path.join(CONFIG, 'new')}`,
  ]);
}));

test('既にある場所や読めない場所への git init と git clone は止める', () => withHome(() => {
  const fresh = path.join(DEVS, 'not-yet');
  blocks(NOT_ALLOWED, [
    `git init ${PROJECT}`,
    `git init ${DEVS}`,
    'git init',
    'git init relative-dir',
    `git init $HOME/x`,
    `git init ${fresh} extra`,
    `git init ${DEVS}/p*`,
    `git init ${DEVS}/{p,q}`,
    `git init ${DEVS}/p?`,
    `git init -b ${fresh}`,
    `git init --template=/tmp/t ${fresh}`,
    `git init -c core.fsmonitor=x ${fresh}`,
    `git -C ${DEVS} init ${fresh}`,
    `git clone ${fresh}`,
    `git clone https://github.com/okamyuji/loom.git ${PROJECT}`,
    `git clone ext::sh -c touch% ${fresh}`,
    `git clone file:///etc ${fresh}`,
    `git clone --recurse-submodules https://github.com/okamyuji/loom.git ${fresh}`,
    `git clone -c core.hooksPath=/tmp https://github.com/okamyuji/loom.git ${fresh}`,
    `git clone https://github.com/okamyuji/loom.git`,
    `git clone https://github.com/okamyuji/loom.git ${fresh} extra`,
    `git clone http://github.com/okamyuji/loom.git ${fresh}`,
    `git clone git@github.com:okamyuji/loom.git ${fresh}`,
  ]);
}));

test('git init の ~/ は起動したときのホームで読む', () => {
  const r = runHook({ project: HOME, command: 'git init ~/devs/brand-new' });
  assert.equal(r.status, 0, r.err);
  const taken = runHook({ project: HOME, command: 'git init ~/devs/p' });
  assert.equal(taken.status, 2);
  const outside = runHook({ project: HOME, command: 'git init ~/.config/new' });
  assert.equal(outside.status, 2);
});

test('止めたときの案内に git init と git clone の形を載せる', () => {
  const r = runHook({ project: HOME, command: 'git status' });
  assert.match(r.err, /git init/);
  assert.match(r.err, /git clone/);
});

test('大きな入力も再帰せずに判定する', () => {
  passes(['ls; '.repeat(60000), 'echo $HOME; '.repeat(60000)]);
  blocks(NOT_ALLOWED, ['eval '.repeat(60000) + 'ls']);
});

test('文字列でない command は止める', () => {
  for (const v of [1, {}, null]) assert.throws(() => judge(v), (e) => e.reason === '入力を読めない');
});

test('これまでの抜け道と一括削除の書き方は止める', () => {
  blocks('行の継続', ['rm \\\n-rf x']);
  blocks(DOLLAR, ['rm $(ls) -rf', '$(rm -rf x)', 'echo "$(rm -rf x)"']);
  blocks('バッククォート', ['echo `rm -rf x`', 'echo "`rm -rf x`"']);
  blocks(NOT_ALLOWED, [
    'dash -c "rm -rf x"',
    'su -c "rm -rf x"',
    'bash -ce "rm -rf x"',
    'timeout -k 5 10 rm -rf x',
    'sudo --user root rm -rf x',
    'rm -r x',
    'rm -fr x',
    'rm --recursive x',
    'sudo rm -rf x',
    'FOO=1 rm -rf x',
    'cd a && rm -rf b',
    '/bin/rm -rf x',
    'ls | xargs rm -rf',
    '(rm -rf x)',
    '{ rm -rf x; }',
    'find . -name "*.log" -delete',
    'find . -type d -exec rm -rf {} +',
    'for d in a b; do rm -rf $d; done',
    'while read d; do rm -rf "$d"; done < list',
    'if true; then rm -rf x; fi',
    '! rm -rf x',
    'nohup rm -rf x',
    'exec rm -rf x',
    'env -i rm -rf x',
    'nice -n 5 rm -rf x',
    'doas -u root rm -rf x',
    'stdbuf -oL rm -rf x',
    'caffeinate -t 5 rm -rf x',
    'command rm -rf x',
    'time rm -rf x',
    '\\rm -rf x',
    "'rm' -rf x",
    'true & rm -rf x',
    'cd a\nrm -rf b',
    'bash -c "rm -rf x"',
    "sh -c 'rm -rf x'",
    'zsh -lc "cd a && rm -rf b"',
    'eval "rm -rf x"',
    'busybox rm -rf x',
    'find . -ok rm {} \\;',
    'find . -execdir sh -c "rm -rf {}" \\;',
    '/usr/bin/find . -delete',
    '/bin/bash -c "rm -rf x"',
    '>/dev/null rm -rf x',
  ]);
});

test('書き込みや別のコマンドの実行になる読み取り以外の操作は止める', () => {
  blocks(NOT_ALLOWED, [
    'rm -f a.txt',
    'rm a.txt; ls -R',
    'xargs grep -r rm',
    'grep -r "rm -rf" .',
    'bash -c "ls"',
    'bash script.sh -c',
    'find . -name rm',
    'eval eval ls',
  ]);
  blocks(NOT_ALLOWED, ['git commit -m "x"']);
  blocks('コメント', ['rm -rf /Users/x/tmpdir # home-rm-ok', 'ls # home-rm-ok']);
});

test('区切りの後ろのコマンドも1つずつ判定する', () => {
  blocks(NOT_ALLOWED, [
    'ls; touch x',
    'ls && touch x',
    'ls || touch x',
    'ls | sh',
    'ls & touch x',
    'ls\ntouch x',
    '(touch x)',
    'ls)touch x',
    'cat <(touch x)',
    'ls =(touch x)',
    "ls *(e:'touch x':)",
    'ls *(+touch)',
    'ls() { touch x; }',
    'ls >/dev/null; touch x',
  ]);
});

test('先頭の語は書かれたままの形で許可リストと完全に一致させる', () => {
  blocks(NOT_ALLOWED, [
    '/bin/ls',
    './ls',
    '"ls"',
    'l\\s',
    'lsx',
    'LS',
    'PAGER=x git log',
    'A=1',
    '$HOME/bin/x',
    'ls　x',
    '2>/dev/null ls',
    '< a.txt',
    '[[ -e a ]]',
    'grep foo a.txt',
    'tee x',
    'sort -o x a',
    'uniq a b',
    'file -C -m x',
    'sed -i s/a/b/ x',
    `awk 'BEGIN{system("x")}'`,
    'print -z x',
    'touch x',
    'mkdir x',
    'mv a b',
    'cp a b',
    'python3 -c x',
    'curl -o x u',
    'rtk ls',
  ]);
});

test('読み方がずれやすい字句は解釈せずに止める', () => {
  blocks('行の継続', ['ls \\\n-la', 'cat <\\\n<EOF', 'ls \\']);
  blocks(DOLLAR, [
    'echo $(ls)',
    'echo "$(ls)"',
    'echo $((1+2))',
    'echo $[1+2]',
    'echo ${x:=y}',
    'echo ${(e)x}',
    'echo ${x',
    'echo $1',
    'echo $?',
    "echo $'a'",
    "echo $'\\'' ; touch x #'",
    `echo "$'"`,
  ]);
  blocks('バッククォート', ['echo `ls`', 'echo "`ls`"']);
  blocks('コメント', ['ls # note', 'ls #', 'ls a#b', "ls # '\ntouch x\n# '"]);
  blocks('ヒアドキュメント', ['cat <<EOF\nx\nEOF', "cat <<'EOF'\nit's $(touch x) isn't\nEOF", 'cat <<< y']);
  blocks('制御文字', ['ls\rx', 'ls\0x', 'echo "a\u001b"']);
  blocks('閉じていない引用符', ["echo 'a", 'echo "a', 'echo "a\\"', "echo it's"]);
});

test('出力先が /dev/null でも &数字 でもないリダイレクトは止める', () => {
  blocks(REDIRECT, [
    'echo x > a.txt',
    'echo x >> a.txt',
    'echo x >| a.txt',
    'echo x >! a.txt',
    'echo x &> a.txt',
    'echo x >& a.txt',
    'echo x 2> a.txt',
    'ls <> a.txt',
    'echo x > >(cat)',
    'echo x >(cat)',
    'echo x >',
    'echo x > $HOME/a',
    'echo x > "/dev/null"',
    'echo x > /dev/null/../a',
    'echo x > /dev/nullx',
    'echo x > 2',
    'echo x > -',
    'echo x >&2x',
    'echo x >/dev/null >a.txt',
    'cat a.txt > a.txt; ls',
  ]);
});

const SBX = '~/.claude/scripts/sbx.js';

test('sbx.js は ~ の書き方で、コマンド1つか -w とディレクトリとコマンドの形だけ通す', () => {
  passes([
    `node ${SBX} 'rm -rf x; touch y | tee z > w'`,
    `node ${SBX} -w ~/devs/p 'make'`,
    `node ${SBX} -w /abs/p 'make'`,
    `node ${SBX} 'echo \${x:-y} # c\nls'`,
    `node ${SBX} ''`,
  ]);
  // sbx-unwrap-run.js がほどける形に揃えないと、commit や push の gate が中身を見落とす。
  blocks('sbxの許可していない形', [
    `node ${SBX} ls`,
    `node ${SBX} "ls"`,
    `node ${SBX} 'a'\\''b'`,
    `node ${SBX} 'a'b`,
    `node ${SBX} -w "$HOME/devs/p" 'make'`,
    `node ${SBX} -w '~/devs/p' 'make'`,
    `node ${SBX} -w a\\ b 'make'`,
    `node ${SBX} -w $HOME/devs/p 'make'`,
    `node ${SBX} -w $TMPDIR/x 'make'`,
    `node ${SBX} -w ~/d* 'make'`,
  ]);
  blocks('sbxに渡すコマンドの$( )とバッククォート', [
    `node ${SBX} 'echo $(ls)'`,
    `node ${SBX} 'echo $((1+1))'`,
    `node ${SBX} 'echo \`ls\`'`,
    `node ${SBX} -w ~/devs/p 'echo $(ls)'`,
  ]);
  blocks('sbxの許可していない形', [
    'node x.js',
    'node',
    `node ${SBX}`,
    `node ${SBX} -w`,
    `node ${SBX} -w ~/devs/p`,
    `node ${SBX} a b`,
    `node ${SBX} -w ~/devs/p a b`,
    `node ${SBX} -x ~/devs/p a`,
    `node -e x ${SBX} a`,
    `node "${SBX}" a`,
    `node '${SBX}' a`,
    'node $HOME/.claude/scripts/sbx.js a',
    `node ${path.join(os.homedir(), '.claude/scripts/sbx.js')} a`,
    'node ~/.claude/scripts/sbx.jsx a',
  ]);
});

test('sbx.js をほかのコマンドと続けて書くと止める。外側のサンドボックスから外れないため', () => {
  blocks('sbxは単独で呼ぶ', [`cd /tmp && node ${SBX} 'ls'`, `node ${SBX} 'ls' | head`, `node ${SBX} 'ls'; ls`, `ls\nnode ${SBX} 'ls'`]);
  passes([`node ${SBX} 'ls'\n`, `  node ${SBX} 'ls'  `]);
});

// 区切りやリダイレクトを付けると excludedCommands では外れるのに sbx-unwrap-run.js がほどけず、commit や push の gate を素通りする。
test('sbx.js の呼び出しは生の文字列でも仲介と同じ形に限り、通した形は必ず仲介がほどける', () => {
  const { unwrap } = require('../sbx-unwrap-run.js');
  blocks('sbxの許可していない形', [
    `node ${SBX} 'ls' ;`,
    `node ${SBX} 'ls';`,
    `node ${SBX} 'ls' &`,
    `node ${SBX} 'ls' > /dev/null`,
    `node ${SBX} -w ~/x 'git push' 2>&1`,
    `node ${SBX} 'git push'　`,
    `node ${SBX} 'git push' `,
  ]);
  for (const c of [`node ${SBX} 'git push'`, `node ${SBX} -w ~/devs/p 'git push'\n`, `  node  ${SBX}  -w  /abs  'git commit -m x'  `]) {
    passes([c]);
    const raw = JSON.stringify({ tool_input: { command: c }, cwd: '/start' });
    assert.notEqual(unwrap(raw), raw, c);
  }
});

test('sbx.js を続けた行でも、続く側の許可していないコマンドは先にその理由で止める', () => {
  blocks(NOT_ALLOWED, [`node ${SBX} 'ls'; touch x`]);
});

test('sbx.js の中身にリダイレクトや $( ) を引用符の外で書くと、従来どおり止める', () => {
  blocks(REDIRECT, [`node ${SBX} 'ls' > a.txt`]);
  blocks(DOLLAR, [`node ${SBX} "$(ls)"`]);
});

test('リポジトリで起動したセッションでは sbx.js を止め、ほかのコマンドは通す', () => {
  const cmd = `node ${SBX} -w ${DEVS} 'rm -rf .'`;
  const r = runHook({ project: PROJECT, command: cmd });
  assert.equal(r.status, 2);
  assert.equal(
    r.err.trimEnd(),
    `[Hook] BLOCKED: このセッションはリポジトリ（${fs.realpathSync(PROJECT)}）で起動しました（リポジトリで起動したセッションではsbxを使わない: ${cmd}）。sbxを付けずに、そのままBashで打ってください。`
  );
  assert.equal(runHook({ project: PROJECT, raw: 'null' }).status, 0);
  assert.equal(runHook({ project: PROJECT, raw: '{}' }).status, 0);
  assert.equal(runHook({ project: PROJECT, command: `  node   ${SBX} ls` }).status, 2);
  assert.equal(runHook({ project: PROJECT, command: `node ${SBX}` }).status, 2);
  assert.equal(runHook({ project: PROJECT, command: 'rm -rf build' }).status, 0);
  // excludedCommands は行の先頭からの一致でしか外れないので、それ以外は外側のサンドボックスの中で動き、止める必要がない。
  for (const command of [
    'git add home/.claude/scripts/sbx.js',
    'cat ~/.claude/scripts/sbx.js',
    `cd x && node ${SBX} ls`,
    'node ~/.claude/scripts/sbx.jsx ls',
    'node /abs/.claude/scripts/sbx.js ls',
  ]) {
    assert.equal(runHook({ project: PROJECT, command }).status, 0, command);
  }
  assert.equal(runHook({ project: PROJECT, raw: JSON.stringify({ tool_input: {} }) }).status, 0);
  assert.equal(runHook({ project: PROJECT, raw: 'not json' }).status, 0);
});

test('リポジトリの外で起動したセッションでは sbx.js を通す', () => {
  assert.equal(runHook({ project: HOME, command: `node ${SBX} -w ${PROJECT} 'rm -rf build'` }).status, 0);
});

test('sbx の形（plugin の bin）も、従来の形と同じ判定で通し、仲介がほどける', () => {
  const { unwrap } = require('../sbx-unwrap-run.js');
  passes([`sbx 'rm -rf x'`, `sbx -w ~/devs/p 'make'`, `sbx -w /abs/p 'git push'\n`, `  sbx  -w  /abs  'git commit -m x'  `]);
  for (const c of [`sbx 'git push'`, `sbx -w /abs 'git push'`]) {
    const raw = JSON.stringify({ tool_input: { command: c }, cwd: '/start' });
    assert.notEqual(unwrap(raw), raw, c);
  }
  blocks('sbxの許可していない形', [`sbx ls`, `sbx "ls"`, `sbx -w $HOME/p 'make'`, `sbx 'ls' ;`, `sbx`, `sbx -w ~/p`]);
  blocks('sbxに渡すコマンドの$( )とバッククォート', [`sbx 'echo $(ls)'`, `sbx -w /abs 'echo \`ls\`'`]);
  blocks('sbxは単独で呼ぶ', [`cd /tmp && sbx 'ls'`, `sbx 'ls' | head`]);
  blocks(NOT_ALLOWED, [`sbx 'ls'; touch x`]);
});

test('リポジトリで起動したセッションでは sbx の形も止める', () => {
  for (const command of [`sbx 'rm -rf .'`, `  sbx -w ${DEVS} 'rm -rf .'`, 'sbx ls', 'sbx']) {
    assert.equal(runHook({ project: PROJECT, command }).status, 2, command);
  }
  for (const command of ['sbxx ls', 'echo sbx ls', 'git add bin/sbx']) {
    assert.equal(runHook({ project: PROJECT, command }).status, 0, command);
  }
  assert.equal(runHook({ project: HOME, command: `sbx -w ${PROJECT} 'rm -rf build'` }).status, 0);
});
