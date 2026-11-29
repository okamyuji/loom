const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'thinking-recall.sh');
const DUCKDB = spawnSync('sh', ['-c', 'command -v duckdb || echo /opt/homebrew/bin/duckdb']).stdout.toString().trim();
const HAS_DUCKDB = fs.existsSync(DUCKDB);

const DEFAULT_ROWS = [['abcdef123', 'first'], ['abcdef456', 'second']];
const NO_JQ = spawnSync('jq', ['--version']).error ? 'jq が無い環境では jsonl の経路を通せない' : false;
const NO_DUCKDB = HAS_DUCKDB ? false : 'DuckDB が無い環境では DB の経路を通せない';

function home() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-recall-test-')));
}

function run(args, h, env = {}) {
  return spawnSync('bash', [SCRIPT, ...args], { env: { ...process.env, HOME: h, ...env }, encoding: 'utf8' });
}

function makeDb(h, rows) {
  const dir = path.join(h, '.claude', 'thinking');
  fs.mkdirSync(dir, { recursive: true });
  const sql = 'CREATE TABLE thinking_log(ts TIMESTAMP, session_id VARCHAR, thinking VARCHAR);'
    + ' INSERT INTO thinking_log VALUES ' + rows.map(([sid, text], i) => `(TIMESTAMP '2026-01-0${i + 1} 00:00:00', '${sid}', '${text}')`).join(',') + ';';
  const r = spawnSync(DUCKDB, [path.join(dir, 'thinking.duckdb'), sql], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

for (const n of ['0', '00', '05', '-1', 'abc', '1.5', '', '1; SELECT 1', ' 3']) {
  test(`-n「${n}」は使い方を出して終了コード 1 で止める`, () => {
    const h = home();
    const r = run(['-n', n, '-j', '-p', h], h);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /usage/);
  });
}

test('-n に SQL を渡しても DuckDB に届かず、ファイルが作られない', { skip: HAS_DUCKDB ? false : 'DuckDB が無い環境では SQL の経路を通せない' }, () => {
  const h = home();
  makeDb(h, DEFAULT_ROWS);
  const marker = path.join(h, 'injected.csv');
  const r = run(['-n', `1; COPY (SELECT 1) TO '${marker}'`], h);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.equal(fs.existsSync(marker), false);
});

test('-n が正の整数なら DuckDB の結果を N 件に絞る', { skip: HAS_DUCKDB ? false : 'DuckDB が無い環境では DB の経路を通せない' }, () => {
  const h = home();
  makeDb(h, DEFAULT_ROWS);
  const r = run(['-n', '1'], h);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /second/);
  assert.doesNotMatch(r.stdout, /first/);
});

test('-n が正の整数ならセッションログの経路も通る', () => {
  const h = home();
  const r = run(['-n', '3', '-j', '-p', h], h);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /no session logs found/);
});

const LITERAL_ROWS = [['s1', 'hello'], ['s2', 'h%llo'], ['s3', 'h_llo'], ['s4', 'back\\slash'], ['s%1', 'p'], ['s_2', 'q'], ['sx3', 'r'], ['s5', "it''s"], ['s6', 'C:\\dir']];
const bodies = (stdout) => stdout.split('\n').filter((l) => l && !l.startsWith('---')).sort();

for (const [query, expected] of [['h_llo', ['h_llo']], ['%', ['h%llo']], ['_', ['h_llo']], ['back\\slash', ['back\\slash']], ["it's", ["it's"]], ['C:\\dir', ['C:\\dir']]]) {
  test(`DuckDB の経路は検索語「${query}」を文字どおりに探す`, { skip: NO_DUCKDB }, () => {
    const h = home();
    makeDb(h, LITERAL_ROWS);
    const r = run(['-n', '10', query], h);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(bodies(r.stdout), expected);
  });
}

for (const [session, expected] of [['s%', ['p']], ['s_', ['q']], ['s', ['hello', 'h%llo', 'h_llo', 'back\\slash', 'p', 'q', 'r', "it's", 'C:\\dir'].sort()]]) {
  test(`DuckDB の経路は -s「${session}」を文字どおりの前方一致で探す`, { skip: NO_DUCKDB }, () => {
    const h = home();
    makeDb(h, LITERAL_ROWS);
    const r = run(['-n', '10', '-s', session], h);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(bodies(r.stdout), expected);
  });
}

test('読み取り専用の DB でも検索が通り、DB を書き換えない', { skip: NO_DUCKDB }, (t) => {
  const h = home();
  makeDb(h, DEFAULT_ROWS);
  const dir = path.join(h, '.claude', 'thinking');
  const db = path.join(dir, 'thinking.duckdb');
  fs.chmodSync(db, 0o444);
  fs.chmodSync(dir, 0o555);
  t.after(() => fs.chmodSync(dir, 0o755));
  const before = fs.readFileSync(db);
  const r = run(['-n', '1'], h);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /second/);
  assert.deepEqual(fs.readdirSync(dir), ['thinking.duckdb']);
  assert.deepEqual(fs.readFileSync(db), before);
});

test('AI_AGENT が立っていても出力は -list の行のまま', { skip: NO_DUCKDB }, () => {
  const h = home();
  makeDb(h, DEFAULT_ROWS);
  const r = run(['-n', '1'], h, { AI_AGENT: '1' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^--- 2026-01-02 00:00 \[abcdef45\]\nsecond\n/);
  assert.doesNotMatch(r.stdout + r.stderr, /agent mode|\| ---|^\{/m);
});

test('DuckDB が失敗したら、その終了コードで止まり、標準エラーを出す', { skip: NO_DUCKDB }, () => {
  const h = home();
  const dir = path.join(h, '.claude', 'thinking');
  fs.mkdirSync(dir, { recursive: true });
  const db = path.join(dir, 'thinking.duckdb');
  const made = spawnSync(DUCKDB, [db, 'CREATE TABLE other(x INT);'], { encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
  const missingTable = run(['-n', '1'], h);
  assert.notEqual(missingTable.status, 0, missingTable.stdout);
  assert.match(missingTable.stderr, /Error/);

  fs.writeFileSync(db, 'not a duckdb file');
  const broken = run(['-n', '1'], h);
  assert.notEqual(broken.status, 0, broken.stdout);
  assert.match(broken.stderr, /Error/);
});

for (const [session, expected] of [['s%', ['p']], ['s_', ['q']], ['s[', ['b']], ['s*', ['c']], ['s?', ['d']], ['s\\', ['e']], ['s', ['a', 'b', 'c', 'd', 'e', 'p', 'q']]]) {
  test(`jsonl の経路は -s「${session}」を文字どおりの前方一致で探す`, { skip: NO_JQ }, () => {
    const h = home();
    const dir = path.join(h, 'logs', 'proj');
    fs.mkdirSync(dir, { recursive: true });
    for (const [sid, text] of [['sa', 'a'], ['s[b', 'b'], ['s*c', 'c'], ['s?d', 'd'], ['s\\e', 'e'], ['s%p', 'p'], ['s_q', 'q'], ['xother', 'z']]) {
      const line = { type: 'assistant', timestamp: '2026-01-01T00:00:00Z', sessionId: sid, message: { content: [{ type: 'thinking', thinking: text }] } };
      fs.writeFileSync(path.join(dir, `${sid}.jsonl`), `${JSON.stringify(line)}\n`);
    }
    const r = run(['-n', '10', '-j', '-p', path.join(h, 'logs'), '-s', session], h);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(bodies(r.stdout), expected);
  });
}
