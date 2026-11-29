'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const { judgePush } = require('../pbt-push-gate.js');
const { parseAnnotations, writeRecord } = require('../../tlc/loom-tlc.js');

const GATE = path.join(__dirname, '..', 'pbt-push-gate.js');
const PUSH = 'git push origin main';

function git(dir, ...args) {
  const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pbt-push-gate-'));
  process.env.LOOM_CACHE_DIR = path.join(dir, 'cache');
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q');
  return repo;
}

function put(repo, rel, text) {
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

function commit(repo) {
  git(repo, 'add', '-A');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'x');
}

const SPEC = 'docs/tla/m.tla';
const specText = ({ invs = ['INV-1'], code = ['src/a.js'] } = {}) =>
  `---- MODULE m ----\n${invs.map((i) => `\\* loom-inv: ${i}`).join('\n')}\n${code.map((c) => `\\* loom-code: ${c}`).join('\n')}\n====\n`;

// 記録は loom-tlc 自身の書き方で書く。記録の鍵や形が変わったとき、門の試験も追従して落ちる。
function putRecord(repo, spec = SPEC) {
  const tla = path.join(repo, spec);
  writeRecord(tla, repo, parseAnnotations(fs.readFileSync(tla, 'utf8')));
}

// 全条件を満たす状態を作る。個々の試験が1か所だけ壊す。
function healthy({ spec = specText(), pbt = "// INV-1\nimport fc from 'fast-check';\n" } = {}) {
  const repo = setup();
  put(repo, SPEC, spec);
  put(repo, 'src/a.js', 'one\n');
  if (pbt !== null) put(repo, 'test/a.test.js', pbt);
  commit(repo);
  putRecord(repo);
  return repo;
}

const judge = (repo, command = PUSH) => judgePush({ tool_input: { command }, cwd: repo });

test.afterEach(() => {
  delete process.env.LOOM_CACHE_DIR;
});

test('全部そろえば null', () => {
  assert.equal(judge(healthy()), null);
});

test('1行に空白区切りで並べた INV とコードのパスも数える', () => {
  const repo = setup();
  put(repo, SPEC, '---- MODULE m ----\n\\* loom-inv: INV-1 INV-2\n\\* loom-code: src/a.js src/b.js\n====\n');
  put(repo, 'src/a.js', 'one\n');
  put(repo, 'src/b.js', 'two\n');
  put(repo, 'test/a.test.js', "// INV-1 INV-2\nimport fc from 'fast-check';\n");
  commit(repo);
  putRecord(repo);
  assert.equal(judge(repo), null);
  put(repo, 'src/b.js', 'changed\n');
  commit(repo);
  assert.match(judge(repo), /src\/b\.js/);
});

test('まだコミットしていない試験ファイルは、ステージ済みでも止める', () => {
  const repo = healthy({ pbt: null });
  put(repo, 'test/a.test.js', "// INV-1\nimport fc from 'fast-check';\n");
  git(repo, 'add', '-A');
  const reason = judge(repo);
  assert.match(reason, /コミット/);
  assert.match(reason, /test\/a\.test\.js/);
});

test('まだコミットしていない loom-code の変更は、記録が合っていても止める', () => {
  const repo = healthy();
  put(repo, 'src/a.js', 'two\n');
  putRecord(repo);
  const reason = judge(repo);
  assert.match(reason, /コミット/);
  assert.match(reason, /src\/a\.js/);
});

test('git add していない loom-code と .cfg は、未追跡でも止める', () => {
  const repo = setup();
  put(repo, SPEC, specText({ code: ['src/a.js src/b.js'] }));
  put(repo, 'src/a.js', 'one\n');
  put(repo, 'test/a.test.js', "// INV-1\nimport fc from 'fast-check';\n");
  commit(repo);
  put(repo, 'src/b.js', 'new\n');
  put(repo, 'docs/tla/m.cfg', 'INVARIANT INV_1\n');
  putRecord(repo);
  const reason = judge(repo);
  assert.match(reason, /コミット/);
  assert.match(reason, /src\/b\.js/);
  assert.match(reason, /docs\/tla\/m\.cfg/);
});

test('loom-code に pathspec の除外の書き方があっても、そのままの文字として調べる', () => {
  const repo = setup();
  put(repo, SPEC, specText({ code: ['src/a.js :^src/a.js'] }));
  put(repo, 'test/a.test.js', "// INV-1\nimport fc from 'fast-check';\n");
  commit(repo);
  put(repo, 'src/a.js', 'new\n');
  putRecord(repo);
  assert.match(judge(repo), /src\/a\.js/);
});

test('ステージだけの仕様の変更は止める', () => {
  const repo = healthy();
  fs.appendFileSync(path.join(repo, SPEC), '\\* 変更\n');
  git(repo, 'add', '-A');
  putRecord(repo);
  const reason = judge(repo);
  assert.match(reason, /コミット/);
  assert.match(reason, /docs\/tla\/m\.tla/);
});

test('試験ファイルが空行だらけでも一定時間内に終わる', () => {
  const repo = healthy({ pbt: `${'\n'.repeat(200000)}// INV-1\nimport fc from 'fast-check';\n` });
  const t = Date.now();
  assert.equal(judge(repo), null);
  assert.ok(Date.now() - t < 2000, `${Date.now() - t} ms`);
});

test('import の行の次の行に from がある形も数える', () => {
  assert.equal(judge(healthy({ pbt: "// INV-1\nimport fc\n  from 'fast-check';\n" })), null);
});

test('import の後に長い空白が続く行でも一定時間内に終わる', () => {
  const repo = healthy({ pbt: `// INV-1\nimport${' '.repeat(65536)}x\n` });
  const t = Date.now();
  const reason = judge(repo);
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  assert.match(reason, /property-based test/);
});

test('git の語や -C や cd が複数ある呼び出しは、1つずつ打ち直させる（止める側）', () => {
  const repo = healthy();
  for (const c of ['git status && git push', 'git -C a status && git -C b push']) {
    assert.throws(() => judge(repo, c), /の1つのコマンドだけで打ってください/, c);
  }
  const r = spawnSync('node', [GATE], { input: JSON.stringify({ tool_input: { command: 'git status && git push' }, cwd: repo }), encoding: 'utf8' });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /の1つのコマンドだけで打ってください/);
});

test('cd を使う形は、git -C で打ち直させる（止める側）', () => {
  const repo = healthy();
  for (const c of [`cd ${repo} && git push`, `(cd ${repo} && git push)`]) {
    assert.throws(() => judge(repo, c), /の1つのコマンドだけで打ってください/, c);
  }
});

test('GIT_DIR や --git-dir がある呼び出しは、git -C で打ち直させる（止める側）', () => {
  const repo = healthy();
  for (const c of ['GIT_DIR=/x git push', 'git --work-tree=/x push']) {
    assert.throws(() => judge(repo, c), /の1つのコマンドだけで打ってください/, c);
  }
});

test('コマンドに push が無ければ null', () => {
  const repo = healthy({ pbt: null });
  assert.equal(judge(repo, 'git status'), null);
});

test('コミットした docs/tla/*.tla が無ければ null', () => {
  const repo = setup();
  put(repo, 'a.txt', 'x');
  commit(repo);
  assert.equal(judge(repo), null);
});

test('コミットしていない仕様は数えない', () => {
  const repo = setup();
  put(repo, 'a.txt', 'x');
  commit(repo);
  put(repo, SPEC, specText());
  assert.equal(judge(repo), null);
});

test('壊した仕様は本体として数えない', () => {
  const repo = setup();
  put(repo, 'docs/tla/m_broken_1.tla', specText());
  commit(repo);
  assert.equal(judge(repo), null);
});

test('INV の PBT が無ければ止める', () => {
  const reason = judge(healthy({ pbt: null }));
  assert.match(reason, /INV-1/);
  assert.match(reason, /property-based test/);
});

test('INV の文字列を含まない試験は数えない', () => {
  const reason = judge(healthy({ pbt: "import fc from 'fast-check';\n" }));
  assert.match(reason, /INV-1/);
});

test('INV-10 の試験は INV-1 の試験として数えない', () => {
  const repo = healthy({ pbt: "// INV-10\nimport fc from 'fast-check';\n" });
  assert.match(judge(repo), /INV-1 /);
});

test('PBT の library を読み込まない試験は数えない', () => {
  const reason = judge(healthy({ pbt: '// INV-1\nassert.ok(true)\n' }));
  assert.match(reason, /INV-1/);
});

const IMPORTS = [
  ['pkg/a_test.go', 'import (\n\t"testing"\n\t"pgregory.net/rapid"\n)\n// INV-1\n'],
  ['test/a.test.js', "const fc = require('fast-check');\n// INV-1\n"],
  ['test/a.test.js', 'const fc = require("fast-check");\n// INV-1\n'],
  ['test/a.test.js', "import fc from 'fast-check';\n// INV-1\n"],
  ['test/a.test.js', 'import * as fc from "fast-check";\n// INV-1\n'],
  ['tests/p.rs', 'use proptest::prelude::*;\n// INV-1\n'],
  ['tests/p.rs', 'proptest! { #[test] fn t() {} }\n// INV-1\n'],
  ['test_a.py', 'import hypothesis\n# INV-1\n'],
  ['a_test.py', 'from hypothesis import given\n# INV-1\n'],
  ['web/a.spec.ts', "import fc from 'fast-check';\n// INV-1\n"],
];

test('各言語の読み込みの構文なら数える', () => {
  for (const [rel, text] of IMPORTS) {
    const repo = healthy({ pbt: null });
    put(repo, rel, text);
    commit(repo);
    assert.equal(judge(repo), null, rel + ' ' + text);
  }
});

test('名前を書いただけの文書や試験でないファイルは数えない', () => {
  const body = '# INV-1 is checked with fast-check, hypothesis, proptest, pgregory.net/rapid\n';
  for (const rel of ['docs/notes.md', 'src/b.js', 'README.md']) {
    const repo = healthy({ pbt: null });
    put(repo, rel, body);
    commit(repo);
    assert.match(judge(repo), /INV-1/, rel);
  }
});

test('試験のファイルでも読み込みが無く名前だけなら数えない', () => {
  const body = '// INV-1 hypothesis proptest fast-check pgregory.net/rapid\n';
  for (const rel of ['test/a.test.js', 'test_a.py', 'tests/p.rs', 'pkg/a_test.go']) {
    const repo = healthy({ pbt: null });
    put(repo, rel, body);
    commit(repo);
    assert.match(judge(repo), /INV-1/, rel);
  }
});

test('docs の下の試験らしいファイルは数えない', () => {
  const repo = healthy({ pbt: null });
  put(repo, 'docs/tests/a.test.js', "import fc from 'fast-check';\n// INV-1\n");
  commit(repo);
  assert.match(judge(repo), /INV-1/);
});

test('gitで管理していない試験は数えない', () => {
  const repo = healthy({ pbt: null });
  put(repo, 'test/a.test.js', "// INV-1\nimport fc from 'fast-check';\n");
  assert.match(judge(repo), /INV-1/);
});

test('1MB を超える試験は読まない', () => {
  const big = `// INV-1\nimport fc from 'fast-check';\n${'x'.repeat(1024 * 1024)}`;
  assert.match(judge(healthy({ pbt: big })), /INV-1/);
});

test('ディレクトリへのリンクがあっても落ちない', () => {
  const repo = healthy();
  fs.symlinkSync('src', path.join(repo, 'linkdir'));
  commit(repo);
  assert.equal(judge(repo), null);
});

test('1MB ちょうどの試験は読む', () => {
  const head = "// INV-1\nimport fc from 'fast-check';\n";
  const exact = head + 'x'.repeat(1024 * 1024 - Buffer.byteLength(head));
  assert.equal(judge(healthy({ pbt: exact })), null);
});

test('INV ごとに PBT を求め、足りない INV だけ名指しする', () => {
  const repo = healthy({ spec: specText({ invs: ['INV-1', 'INV-2'] }) });
  const reason = judge(repo);
  assert.match(reason, /INV-2/);
  assert.doesNotMatch(reason, /INV-1(?!\d)/);
});

test('loom-code が無い仕様は止める', () => {
  const reason = judge(healthy({ spec: specText({ code: [] }) }));
  assert.match(reason, /loom-code/);
  assert.doesNotMatch(reason, /TLC の記録/);
});

test('loom-code のファイルがどれもリポジトリに無ければ止める', () => {
  const reason = judge(healthy({ spec: specText({ code: ['src/none.js'] }) }));
  assert.match(reason, /loom-code/);
  assert.doesNotMatch(reason, /TLC の記録/);
});

test('loom-code のどれか1つがあれば存在確認は通る', () => {
  const repo = healthy({ spec: specText({ code: ['src/none.js', 'src/a.js'] }) });
  putRecord(repo);
  assert.equal(judge(repo), null);
});

test('loom-code のファイルを1行変えると止め、loom-tlc の案内を出す', () => {
  const repo = healthy();
  put(repo, 'src/a.js', 'two\n');
  const reason = judge(repo);
  assert.match(reason, /(?<![\w/])loom-tlc docs\/tla\/m\.tla/);
  assert.match(reason, /src\/a\.js/);
});

test('TLC の記録が無ければ止める', () => {
  const repo = healthy();
  fs.rmSync(process.env.LOOM_CACHE_DIR, { recursive: true });
  assert.match(judge(repo), /(?<![\w/])loom-tlc docs\/tla\/m\.tla/);
});

test('複数の仕様の理由を全部返す', () => {
  const repo = healthy({ pbt: null });
  put(repo, 'docs/tla/n.tla', specText().replace('MODULE m', 'MODULE n'));
  commit(repo);
  const reason = judge(repo);
  assert.match(reason, /m\.tla/);
  assert.match(reason, /n\.tla/);
});

test('git -C で対象のリポジトリが変わる（cd は止める）', () => {
  const repo = healthy({ pbt: null });
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'pbt-other-'));
  assert.match(judgePush({ tool_input: { command: `git -C ${repo} push origin main` }, cwd: other }), /INV-1/);
  assert.throws(() => judgePush({ tool_input: { command: `cd ${repo} && ${PUSH}` }, cwd: other }), /の1つのコマンドだけで打ってください/);
});

test('git のリポジトリの外なら null', () => {
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'pbt-nogit-'));
  assert.equal(judge(other), null);
});

function run(stdin, cwd) {
  return spawnSync('node', [GATE], { input: stdin, encoding: 'utf8', cwd, env: process.env });
}

test('入力が空、JSON でない、object でない JSON は通す', () => {
  for (const s of ['', 'not json', '3', 'null']) assert.equal(run(s).status, 0, s);
});

test('止めるときは標準エラーに理由を書いて exit 2', () => {
  const repo = healthy({ pbt: null });
  const r = run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo }));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /INV-1/);
});

test('通るときは exit 0', () => {
  const repo = healthy();
  assert.equal(run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo })).status, 0);
});

test('作業ツリーで消した仕様は止める理由にする', () => {
  const repo = healthy();
  fs.rmSync(path.join(repo, SPEC));
  assert.match(judge(repo), /docs\/tla\/m\.tla/);
  const r = run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo }));
  assert.equal(r.status, 2);
});

test('壊れた記録は無いものとして扱い、止める', () => {
  const repo = healthy();
  const dir = path.join(process.env.LOOM_CACHE_DIR, 'tlc');
  for (const n of fs.readdirSync(dir)) fs.writeFileSync(path.join(dir, n), '{ not json');
  assert.match(judge(repo), /(?<![\w/])loom-tlc docs\/tla\/m\.tla/);
  assert.equal(run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo })).status, 2);
});

test('判定中に例外が出ても exit 2 で止める', (t) => {
  if (process.getuid && process.getuid() === 0) return t.skip('root は読める');
  const repo = healthy();
  const file = path.join(repo, 'test', 'a.test.js');
  fs.chmodSync(file, 0);
  try {
    const r = run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo }));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /検査ができません/);
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

test('push でないコマンドでは止めない', () => {
  const r = run(JSON.stringify({ tool_input: { command: 'ls' }, cwd: '/nonexistent-dir-for-test' }));
  assert.equal(r.status, 0);
});

test('仕様が読めない（ENOENT 以外）ときは作業ツリーに無いとは言わない', (t) => {
  if (process.getuid && process.getuid() === 0) return t.skip('root は読める');
  const repo = healthy();
  const file = path.join(repo, SPEC);
  fs.chmodSync(file, 0);
  try {
    const r = run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo }));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /検査ができません/);
  } finally {
    fs.chmodSync(file, 0o644);
  }
});

test('ls-files が失敗したら exit 2 で止める', () => {
  const repo = healthy();
  fs.writeFileSync(path.join(repo, '.git', 'index'), 'broken');
  const r = run(JSON.stringify({ tool_input: { command: PUSH }, cwd: repo }));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /検査ができません/);
});

test('コメントの中の言及は読み込みとして数えない', () => {
  const comments = [
    ['test/a.test.rs', '// use proptest here\n'],
    ['pkg/a_test.go', '// see "pgregory.net/rapid"\n'],
    ['test/a.test.js', '// data from "fast-check"\n'],
    ['tests/p.rs', '// proptest! later\n'],
    ['test/a.test.js', "// const fc = require('fast-check')\n"],
    ['test_a.py', '# import hypothesis\n'],
    ['test/a.test.js', '// import fc from "fast-check"\n'],
    ['test/a.test.js', "// } from 'fast-check'\n"],
  ];
  for (const [rel, text] of comments) {
    const repo = healthy({ pbt: null });
    put(repo, rel, text + '// INV-1\n');
    commit(repo);
    assert.match(judge(repo), /INV-1/, rel + ' ' + text);
  }
});

test('別名付きの Go の import と括弧内の行と複数行の JS import を数える', () => {
  const forms = [
    ['pkg/a_test.go', 'import rapid "pgregory.net/rapid"\n'],
    ['pkg/a_test.go', 'import "pgregory.net/rapid"\n'],
    ['test/a.test.js', "import {\n  assert,\n} from 'fast-check';\n"],
  ];
  for (const [rel, text] of forms) {
    const repo = healthy({ pbt: null });
    put(repo, rel, text + '// INV-1\n');
    commit(repo);
    assert.equal(judge(repo), null, rel + ' ' + text);
  }
});

test('fast-check の連携 package、裸の import、動的 import を数える', () => {
  const forms = [
    "import { test } from '@fast-check/vitest';\n",
    'const { test } = require("@fast-check/jest");\n',
    "import 'fast-check';\n",
    "const fc = await import('fast-check');\n",
    "await import('fast-check');\n",
  ];
  for (const text of forms) {
    const repo = healthy({ pbt: null });
    put(repo, 'test/a.test.js', text + '// INV-1\n');
    commit(repo);
    assert.equal(judge(repo), null, text);
  }
});
