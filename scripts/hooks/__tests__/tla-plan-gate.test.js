'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { judgePlan } = require('../tla-plan-gate.js');
const { writeRecord, specHash } = require('../../tlc/loom-tlc.js');

const GATE = path.join(__dirname, '..', 'tla-plan-gate.js');
const FIXTURES = path.join(__dirname, 'fixtures');
const PLAN = { skill: 'superpowers:writing-plans' };
const DESIGN = 'docs/superpowers/specs/m.md';

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tla-plan-gate-'));
  process.env.LOOM_CACHE_DIR = path.join(dir, 'cache');
  return dir;
}

function put(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

const design = (invs) => `# 設計\n\n## 不変条件\n\n${invs.map((i) => `- ${i} 何かが守られる`).join('\n')}\n`;

function putSpec(dir, { design: d = DESIGN, invs = ['INV-1'], name = 'm', oneLine = false } = {}) {
  const lines = oneLine ? `\\* loom-inv: ${invs.join(' ')}` : invs.map((i) => `\\* loom-inv: ${i}`).join('\n');
  return put(dir, `docs/tla/${name}.tla`, `---- MODULE ${name} ----\n\\* loom-design: ${d}\n${lines}\n====\n`);
}

// 記録は loom-tlc 自身の書き方で書く。passed は loom-tlc が仕様の注釈の loom-inv から取る。
function putRecord(spec, passed) {
  writeRecord(spec, path.dirname(spec), { invs: passed, code: [] });
}

const judge = (dir, tool_input = PLAN) => judgePlan({ tool_input, cwd: dir });

test.afterEach(() => {
  delete process.env.LOOM_CACHE_DIR;
});

test('writing-plans 以外の skill は通す', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  assert.equal(judge(dir, { skill: 'superpowers:brainstorming' }), null);
});

test('skill 名は superpowers: の有無と先頭の / があっても writing-plans として判定する', () => {
  for (const skill of ['writing-plans', '/writing-plans', '/superpowers:writing-plans']) {
    const dir = setup();
    put(dir, DESIGN, design(['INV-1']));
    assert.match(judge(dir, { skill }), /INV-1/, skill);
  }
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  assert.equal(judge(dir, { skill: 'my-writing-plans' }), null);
});

test('引数が無くても skill 名だけで判定し、対象が無ければ通す', () => {
  const dir = setup();
  assert.equal(judge(dir), null);
});

test('引数の設計書のパスを対象にする', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  put(dir, 'docs/superpowers/specs/other.md', design([]));
  const reason = judge(dir, { ...PLAN, args: `${DESIGN} を計画にする` });
  assert.match(reason, /INV-1/);
});

test('引数が無ければ specs で最後に更新した md を対象にする', () => {
  const dir = setup();
  // 名前順では最新の md が最後になるので、sort を外すと古い方が選ばれる。
  const old = put(dir, 'docs/superpowers/specs/aaa-old.md', design(['INV-9']));
  put(dir, 'docs/superpowers/specs/zzz-new.md', design(['INV-1']));
  fs.utimesSync(old, new Date(2020, 0, 1), new Date(2020, 0, 1));
  const reason = judge(dir);
  assert.match(reason, /INV-1/);
  assert.doesNotMatch(reason, /INV-9/);
});

test('引数の設計書が存在しなければ通す', () => {
  const dir = setup();
  assert.equal(judge(dir, { ...PLAN, args: 'docs/superpowers/specs/none.md' }), null);
});

test('INV は不変条件の節の中だけから集める', () => {
  const dir = setup();
  put(dir, DESIGN, '# 設計\n\n## 概要\n\n- INV-7 概要に書いた\n\n## 不変条件\n\n- INV-1 守る\n\n### 補足\n\n- INV-2 子の節\n\n## 次の節\n\n- INV-8 外\n');
  const reason = judge(dir);
  assert.match(reason, /INV-1/);
  assert.match(reason, /INV-2/);
  assert.doesNotMatch(reason, /INV-7|INV-8/);
});

test('見出しの深さが同じ次の見出しで節が終わる', () => {
  const dir = setup();
  put(dir, DESIGN, '# 設計\n\n### 不変条件\n\n- INV-1 守る\n\n### 別の節\n\n- INV-2 外\n');
  const reason = judge(dir);
  assert.match(reason, /INV-1/);
  assert.doesNotMatch(reason, /INV-2/);
});

test('コードブロックの中の # は見出しとみなさない', () => {
  const dir = setup();
  put(dir, DESIGN, '## 不変条件\n\n```sh\n# 例\n```\n\n- INV-1 守る\n');
  assert.match(judge(dir), /INV-1/);
});

test('不変条件の節が無ければ通す', () => {
  const dir = setup();
  put(dir, DESIGN, '# 設計\n\n## 概要\n\n- INV-1 概要にだけある\n');
  assert.equal(judge(dir), null);
});

test('注釈の例に INV-1 INV-2 を含み不変条件の節を持たない設計書は通す', () => {
  const dir = setup();
  put(dir, DESIGN, fs.readFileSync(path.join(FIXTURES, 'design-annotation-example.md'), 'utf8'));
  assert.equal(judge(dir), null);
});

test('節が「不変条件 なし」なら通す', () => {
  const dir = setup();
  put(dir, DESIGN, '# 設計\n\n## 不変条件\n\n不変条件 なし\n');
  assert.equal(judge(dir), null);
});

test('不変条件があり仕様が無ければ止め、loom-tlc の打ち方を示す', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1', 'INV-2']));
  const reason = judge(dir);
  assert.match(reason, /INV-1/);
  assert.match(reason, /INV-2/);
  assert.match(reason, /(?<![\w/])loom-tlc/);
});

test('全 INV が今のハッシュの記録の passed にあれば通す', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1', 'INV-2']));
  putRecord(putSpec(dir, { invs: ['INV-1', 'INV-2'] }), ['INV-1', 'INV-2']);
  assert.equal(judge(dir), null);
});

test('1行に空白区切りで INV を並べた仕様の記録も数える', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1', 'INV-2']));
  const spec = putSpec(dir, { invs: ['INV-1', 'INV-2'], oneLine: true });
  assert.match(fs.readFileSync(spec, 'utf8'), /loom-inv: INV-1 INV-2\n/);
  putRecord(spec, ['INV-1', 'INV-2']);
  assert.equal(judge(dir), null);
});

test('足りない INV だけを挙げ、仕様のパスを含む打ち方を返す', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1', 'INV-2']));
  putRecord(putSpec(dir, { invs: ['INV-1', 'INV-2'] }), ['INV-1']);
  const reason = judge(dir);
  assert.match(reason, /INV-2/);
  assert.doesNotMatch(reason, /INV-1(?!\d)/);
  assert.match(reason, /(?<![\w/])loom-tlc docs\/tla\/m\.tla/);
});

test('仕様を書き換えるとハッシュが変わり、古い記録は効かない', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  const spec = putSpec(dir);
  putRecord(spec, ['INV-1']);
  fs.appendFileSync(spec, '\\* 変更\n');
  assert.match(judge(dir), /INV-1/);
});

test('別の設計書を指す仕様の記録は数えない', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  putRecord(putSpec(dir, { design: 'docs/superpowers/specs/other.md' }), ['INV-1']);
  assert.match(judge(dir), /INV-1/);
});

test('壊した仕様の記録は本体の仕様として数えない', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  putRecord(putSpec(dir, { name: 'm_broken_1' }), ['INV-1']);
  assert.match(judge(dir), /INV-1/);
});

test('複数の仕様が同じ設計書を指すときは記録を合わせて数える', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1', 'INV-2']));
  putRecord(putSpec(dir, { name: 'a', invs: ['INV-1'] }), ['INV-1']);
  putRecord(putSpec(dir, { name: 'b', invs: ['INV-2'] }), ['INV-2']);
  assert.equal(judge(dir), null);
});

test('node_modules と .git の下の仕様は探さない', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  for (const sub of ['node_modules/x', '.git/x']) {
    const file = path.join(dir, sub, 'm.tla');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `\\* loom-design: ${DESIGN}\n\\* loom-inv: INV-1\n`);
    putRecord(file, ['INV-1']);
  }
  assert.match(judge(dir), /INV-1/);
});

test('docs/tla の直下だけを読み、ほかの場所の仕様は数えない', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  const other = put(dir, 'other/m.tla', `\\* loom-design: ${DESIGN}\n\\* loom-inv: INV-1\n`);
  putRecord(other, ['INV-1']);
  const nested = put(dir, 'docs/tla/sub/n.tla', `\\* loom-design: ${DESIGN}\n\\* loom-inv: INV-1\n`);
  putRecord(nested, ['INV-1']);
  const reason = judge(dir);
  assert.match(reason, /INV-1/);
  assert.match(reason, /docs\/tla\//);
});

test('読めないディレクトリがあっても例外にせず、終了コード 1 にならない', { skip: process.getuid?.() === 0 && 'root は権限で止まらない' }, () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  const locked = path.join(dir, 'locked');
  fs.mkdirSync(locked);
  fs.chmodSync(locked, 0o000);
  try {
    const r = run(JSON.stringify({ tool_input: PLAN, cwd: dir }), dir);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /INV-1/);
  } finally {
    fs.chmodSync(locked, 0o755);
  }
});

test('引数の .md が存在しないときは、最後に更新した設計書に戻る', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  assert.match(judge(dir, { ...PLAN, args: 'docs/superpowers/specs/none.md' }), /INV-1/);
});

test('引数の .md が不変条件の節を持たないときは、節を持つ別の .md か最後の設計書に戻る', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  put(dir, 'README.md', '# 説明\n\n不変条件の節は無い\n');
  assert.match(judge(dir, { ...PLAN, args: 'README.md を読んでから進める' }), /INV-1/);
  put(dir, 'docs/superpowers/specs/n.md', design(['INV-5']));
  assert.match(judge(dir, { ...PLAN, args: 'README.md docs/superpowers/specs/n.md' }), /INV-5/);
});

test('記録が壊れていて読めないときは、例外にせず終了コード 2 で止める', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  const spec = putSpec(dir);
  const file = path.join(process.env.LOOM_CACHE_DIR, 'tlc', `${specHash(spec)}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{not json');
  const r = run(JSON.stringify({ tool_input: PLAN, cwd: dir }), dir);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /検査ができません/);
});

test('サブディレクトリから呼ばれても git の根を基準にする', () => {
  const dir = setup();
  spawnSync('git', ['init', '-q'], { cwd: dir });
  put(dir, DESIGN, design(['INV-1']));
  fs.mkdirSync(path.join(dir, 'sub'));
  assert.match(judge(path.join(dir, 'sub')), /INV-1/);
});

function run(stdin, cwd) {
  return spawnSync('node', [GATE], { input: stdin, encoding: 'utf8', cwd, env: process.env });
}

test('標準入力が空なら通す', () => {
  assert.equal(run('', os.tmpdir()).status, 0);
});

test('標準入力が JSON でなければ通す', () => {
  assert.equal(run('not json', os.tmpdir()).status, 0);
});

test('標準入力が object でない JSON なら通す', () => {
  for (const text of ['null', '1', '"x"', '[]']) assert.equal(run(text, os.tmpdir()).status, 0, text);
});

test('止めるときは理由を標準エラーに出して終了コード 2 で終える', () => {
  const dir = setup();
  put(dir, DESIGN, design(['INV-1']));
  const r = run(JSON.stringify({ tool_input: PLAN, cwd: dir }), dir);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /INV-1/);
});

test('通すときは終了コード 0', () => {
  const dir = setup();
  const r = run(JSON.stringify({ tool_input: PLAN, cwd: dir }), dir);
  assert.equal(r.status, 0);
});
