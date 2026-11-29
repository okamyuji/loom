'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'sbx-unwrap-run.js');
const { unwrap } = require(SCRIPT);

const HOME = os.homedir();
const SBX = '~/.claude/scripts/sbx.js';

function raw(command, cwd = '/start') {
  return JSON.stringify({ tool_name: 'Bash', tool_input: { command, description: 'd' }, cwd });
}

function parsed(command, cwd) {
  return JSON.parse(unwrap(raw(command, cwd)));
}

test('sbx.js で包んでいないコマンドは、入力をそのまま返す', () => {
  for (const c of ['git push', `echo node ${SBX} 'git push'`, `cd x && node ${SBX} 'git push'`, 'node other.js a']) {
    assert.equal(unwrap(raw(c)), raw(c), c);
  }
});

test('command の無い入力はそのまま返し、JSON でない入力は例外にする', () => {
  for (const r of ['null', '{}', JSON.stringify({ tool_input: { command: 1 } })]) {
    assert.equal(unwrap(r), r);
  }
  assert.throws(() => unwrap('not json'), SyntaxError);
});

test('-w なしは中身のコマンドに置き換え、作業場所は変えない', () => {
  const p = parsed(`node ${SBX} 'git push'`);
  assert.equal(p.tool_input.command, 'git push');
  assert.equal(p.tool_input.description, 'd');
  assert.equal(p.cwd, '/start');
  assert.equal(p.tool_name, 'Bash');
});

test('-w は作業場所にし、~ と相対パスを展開する', () => {
  assert.equal(parsed(`node ${SBX} -w ~/devs/x 'git commit -m "m"'`).cwd, path.join(HOME, 'devs', 'x'));
  assert.equal(parsed(`node ${SBX} -w ~ 'git push'`).cwd, HOME);
  assert.equal(parsed(`node ${SBX} -w rel/a-b_c.d 'git push'`, '/start').cwd, '/start/rel/a-b_c.d');
  assert.equal(parsed(`node ${SBX} -w rel/dir 'git push'`, '/start').cwd, '/start/rel/dir');
  assert.equal(parsed(`node ${SBX} -w rel/dir 'git push'`, '').cwd, path.resolve('rel/dir'));
  assert.equal(parsed(`node ${SBX} 'git push'`, '').cwd, '');
  assert.equal(parsed(`node ${SBX} -w /abs 'cd a && git push'`).tool_input.command, 'cd a && git push');
});

test('前後と語の間の空白、中身の改行を許す', () => {
  assert.equal(parsed(`  node   ${SBX}   'git push'  `).tool_input.command, 'git push');
  assert.equal(parsed(`node ${SBX}\t-w\t/abs\t'a\nb'`).tool_input.command, 'a\nb');
  assert.equal(parsed(`node ${SBX} -w  /abs  'x'`).cwd, '/abs');
  assert.equal(parsed(`\n\nnode ${SBX} 'git push'\n\n`).tool_input.command, 'git push');
});

// home-bulk-delete-gate が包む形をこの1つに限るので、ここでほどけない形はそもそも動かない。
test('単一引用符の塊1つでない中身や、引用符を使った -w は、入力をそのまま返す', () => {
  for (const c of [
    `node ${SBX} 'git push`,
    `node ${SBX} a b`,
    `node ${SBX}`,
    `node ${SBX} git push`,
    `node ${SBX} "git push"`,
    `node ${SBX} 'a'\\''b'`,
    `node ${SBX} -w 'git push'`,
    `node ${SBX} -w "$HOME/x" 'git push'`,
    // シェルが展開する書き方は、ここで同じ場所を求められないので受け付けない。
    `node ${SBX} -w $HOME/x 'git push'`,
    `node ${SBX} -w \${HOME}/x 'git push'`,
    `node ${SBX} -w $TMPDIR/x 'git push'`,
    `node ${SBX} -w ~x 'git push'`,
    `node ${SBX} -w ~/d* 'git push'`,
    `node ${SBX} -w ~/{a,b} 'git push'`,
    `node ${SBX} -w =ls 'git push'`,
    `node ${SBX} -w rel/~ 'git push'`,
    `node ${SBX} -w a b c`,
    `node ${SBX} 'git push' x`,
    // zsh が空白と見ない文字は語の一部になり、gate が見る中身とシェルが動かす中身がずれる。
    `node ${SBX}　'git push'`,
    `node ${SBX} 'git push'　`,
    `node ${SBX} 'git push' `,
    `node ${SBX} -w　~/x 'git push'`,
    `node ${SBX} 'git push'`,
    `node ${SBX} 'git push'\r`,
    // 語と語の間の改行は zsh ではコマンドの区切りで、2行目が別のコマンドとして動く。
    `node ${SBX} -w\neval 'echo INNER'`,
    `node ${SBX}\n'git push'`,
    `node\n${SBX} 'git push'`,
    `node ${SBX} -w ~/x\n'git push'`,
  ]) {
    assert.equal(unwrap(raw(c)), raw(c), c);
  }
});

test('包んだ入力を書き換えて gate に渡し、gate の終了コードと出力をそのまま返す', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unwrap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const gate = path.join(dir, 'gate.js');
  fs.writeFileSync(
    gate,
    [
      "let d = '';",
      "process.stdin.on('data', (c) => (d += c));",
      "process.stdin.on('end', () => {",
      '  const i = JSON.parse(d);',
      '  process.stdout.write(`out:${process.argv[2]}`);',
      '  process.stderr.write(`${i.tool_input.command}|${i.cwd}`);',
      "  process.exit(i.tool_input.command === 'git push' ? 2 : 0);",
      '});',
      '',
    ].join('\n')
  );
  const run = (command) => spawnSync(process.execPath, [SCRIPT, gate, 'arg1'], { input: raw(command), encoding: 'utf8' });
  const blocked = run(`node ${SBX} -w /abs 'git push'`);
  assert.equal(blocked.status, 2);
  assert.equal(blocked.stdout, 'out:arg1');
  assert.equal(blocked.stderr, 'git push|/abs');
  const passed = run('ls');
  assert.equal(passed.status, 0);
  assert.equal(passed.stderr, 'ls|/start');
  const echo = path.join(dir, 'echo.js');
  fs.writeFileSync(echo, "process.stdin.pipe(process.stdout);\n");
  const bad = spawnSync(process.execPath, [SCRIPT, echo], { input: 'not json', encoding: 'utf8' });
  assert.equal(bad.stdout, 'not json');
});

test('gate の異常終了は終了コードをそのまま返し、gate の指定が無い設定の誤りは止める', () => {
  const r = spawnSync(process.execPath, [SCRIPT, '/nonexistent/gate.js'], { input: raw('ls'), encoding: 'utf8' });
  assert.equal(r.status, 1);
  const none = spawnSync(process.execPath, [SCRIPT], { input: raw('ls'), encoding: 'utf8' });
  assert.equal(none.status, 2);
  assert.match(none.stderr, /gate/);
});

test('sbx の形（plugin の bin）も、従来の形と同じようにほどく', () => {
  const p = parsed(`sbx -w /tmp/r 'git push'`);
  assert.equal(p.tool_input.command, 'git push');
  assert.equal(p.cwd, '/tmp/r');
  assert.equal(parsed(`sbx 'git push'`).cwd, '/start');
  assert.equal(parsed(`  sbx\t-w ~/devs/x 'git commit -m "m"'\n`).cwd, path.join(HOME, 'devs', 'x'));
});

test('sbx の形でも、単一引用符の塊1つでない中身や、sbx から始まらない語は、入力をそのまま返す', () => {
  for (const c of [`sbx git push`, `sbx "git push"`, `sbx 'a'\\''b'`, `sbx`, `sbx -w $HOME/x 'git push'`, `sbxx 'git push'`, `echo sbx 'git push'`, `cd x && sbx 'git push'`]) {
    assert.equal(unwrap(raw(c)), raw(c), c);
  }
});

test('gate がシグナルで終わったとき（終了コードが無いとき）は、通さず終了コード 2 で止める', () => {
  const gate = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')), 'gate.js');
  fs.writeFileSync(gate, "process.stdin.resume();process.stdin.on('end',()=>process.kill(process.pid,'SIGKILL'))");
  const r = spawnSync(process.execPath, [SCRIPT, gate], { input: raw('git status'), encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('包んだ sbx の中の git push を、gate に渡して終了コードと出力を返す', () => {
  const gate = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gate-')), 'gate.js');
  fs.writeFileSync(gate, "let d='';process.stdin.on('data',c=>d+=c).on('end',()=>{const i=JSON.parse(d);console.error(i.tool_input.command+'@'+i.cwd);process.exit(i.tool_input.command==='git push'?2:0)})");
  const r = spawnSync(process.execPath, [SCRIPT, gate], { input: raw(`sbx -w /tmp/r 'git push'`), encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.equal(r.stderr.trim(), 'git push@/tmp/r');
});
