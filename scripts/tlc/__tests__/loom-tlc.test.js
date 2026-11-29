'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const lib = require('../loom-tlc.js');

const FIXTURES = path.join(__dirname, 'fixtures');
const FAKE_JAVA = path.join(FIXTURES, 'fake-java');
const BIN = path.join(__dirname, '..', '..', '..', 'bin', 'loom-tlc');
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-tlc-'));
  const cache = path.join(dir, 'cache');
  const jar = path.join(dir, 'fake.jar');
  fs.writeFileSync(jar, 'not-a-real-jar');
  const log = path.join(dir, 'java.log');
  fs.writeFileSync(log, '');
  process.env.LOOM_CACHE_DIR = cache;
  process.env.FAKE_JAVA_LOG = log;
  return {
    dir,
    cache,
    log,
    opts: { root: dir, java: FAKE_JAVA, jar, jarMeta: { url: 'file:///unused', sha256: sha('not-a-real-jar') } },
    javaCalls: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean),
  };
}

function writeSpec(dir, name, { cfg = 'INVARIANT INV_1\n', broken = { cfg: 'INVARIANT INV_1\n' }, annotations = '\\* loom-inv: INV-1\n' } = {}) {
  fs.writeFileSync(path.join(dir, `${name}.tla`), `---- MODULE ${name} ----\n${annotations}====\n`);
  fs.writeFileSync(path.join(dir, `${name}.cfg`), cfg);
  if (broken) {
    fs.writeFileSync(path.join(dir, `${name}_broken_1.tla`), `---- MODULE ${name}_broken_1 ----\n====\n`);
    fs.writeFileSync(path.join(dir, `${name}_broken_1.cfg`), broken.cfg);
  }
  return path.join(dir, `${name}.tla`);
}

test.afterEach(() => {
  delete process.env.LOOM_CACHE_DIR;
  delete process.env.FAKE_JAVA_LOG;
  delete process.env.LOOM_JAVA;
});

test('parseAnnotations collects design, invs and code lines', () => {
  const src = [
    '---- MODULE M ----',
    '\\* loom-design: docs/design/m.md',
    '\\* loom-inv: INV-1',
    '\\* loom-inv: INV-2',
    '\\* loom-code: src/a.js',
    '\\* loom-code:   src/b.js  ',
    '\\* an ordinary comment',
  ].join('\n');
  assert.deepEqual(lib.parseAnnotations(src), {
    design: 'docs/design/m.md',
    invs: ['INV-1', 'INV-2'],
    code: ['src/a.js', 'src/b.js'],
  });
});

test('parseAnnotations は1行に空白区切りで並んだ値も、複数の行に分けた値も集める', () => {
  const src = [
    '\\* loom-inv: INV-1 INV-2',
    '\\* loom-inv:\tINV-3   INV-4  ',
    '\\* loom-code: src/a.js src/b.js',
    '\\* loom-code: src/c.js',
    '\\* loom-inv:',
  ].join('\n');
  assert.deepEqual(lib.parseAnnotations(src), {
    design: null,
    invs: ['INV-1', 'INV-2', 'INV-3', 'INV-4'],
    code: ['src/a.js', 'src/b.js', 'src/c.js'],
  });
});

test('parseAnnotations は長い空白の行でも一定時間内に終わる', () => {
  const src = `\\* loom-inv: a${' '.repeat(50000)}x\n\\* loom-code:${' '.repeat(50000)}\n`;
  const t = Date.now();
  const r = lib.parseAnnotations(src);
  assert.ok(Date.now() - t < 1000, `${Date.now() - t} ms`);
  assert.deepEqual(r.invs, ['a', 'x']);
});

test('固定データの Counter.tla は1行に複数のコードのパスを持つ', () => {
  const r = lib.parseAnnotations(fs.readFileSync(path.join(FIXTURES, 'Counter.tla'), 'utf8'));
  assert.deepEqual(r.code, ['src/counter.js', 'src/counter.test.js']);
});

test('parseAnnotations returns empty values when no annotation exists', () => {
  assert.deepEqual(lib.parseAnnotations(''), { design: null, invs: [], code: [] });
});

test('specHash changes when the tla or the cfg changes', () => {
  const { dir } = setup();
  const tla = writeSpec(dir, 'H', { broken: null });
  const h1 = lib.specHash(tla);
  assert.match(h1, /^[0-9a-f]{64}$/);
  assert.equal(lib.specHash(tla), h1);
  fs.appendFileSync(path.join(dir, 'H.cfg'), 'CONSTANT A = 1\n');
  const h2 = lib.specHash(tla);
  assert.notEqual(h2, h1);
  fs.appendFileSync(tla, '\\* edit\n');
  assert.notEqual(lib.specHash(tla), h2);
});

test('codeHashes hashes existing files and gives null for missing ones', () => {
  const { dir } = setup();
  fs.writeFileSync(path.join(dir, 'a.js'), 'abc');
  assert.deepEqual(lib.codeHashes(dir, ['a.js', 'missing.js']), { 'a.js': sha('abc'), 'missing.js': null });
});

test('pass: spec passes, broken spec is violated, record is written', () => {
  const { dir, opts, cache } = setup();
  fs.writeFileSync(path.join(dir, 'a.js'), 'abc');
  const tla = writeSpec(dir, 'Good', { annotations: '\\* loom-inv: INV-1\n\\* loom-code: a.js\n' });
  const r = lib.runSpec(tla, opts);
  assert.deepEqual(r, { ok: true, invs: { 'INV-1': 'pass' }, trace: null });
  const hash = lib.specHash(tla);
  assert.ok(fs.existsSync(path.join(cache, 'tlc', `${hash}.json`)));
  const rec = lib.readRecord(hash);
  assert.equal(rec.specHash, hash);
  assert.deepEqual(rec.passed, ['INV-1']);
  assert.deepEqual(rec.code, { 'a.js': sha('abc') });
  assert.equal(rec.spec, 'Good.tla');
  assert.ok(!Number.isNaN(Date.parse(rec.at)));
});

test('readRecord returns null for an unknown hash', () => {
  setup();
  assert.equal(lib.readRecord('0'.repeat(64)), null);
});

test('no-broken: missing broken spec gives no-broken and no record', () => {
  const { dir, opts, cache } = setup();
  const tla = writeSpec(dir, 'NoBroken', { broken: null });
  const r = lib.runSpec(tla, opts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'no-broken' });
  assert.ok(!fs.existsSync(path.join(cache, 'tlc')));
});

test('broken-passed: broken spec without violation gives broken-passed and no record', () => {
  const { dir, opts, cache } = setup();
  const tla = writeSpec(dir, 'Weak');
  const r = lib.runSpec(tla, opts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'broken-passed' });
  assert.ok(!fs.existsSync(path.join(cache, 'tlc')));
});

test('fail: spec violation keeps the TLC output from Error: to the end as trace', () => {
  const { dir, opts, cache } = setup();
  const tla = writeSpec(dir, 'Failing');
  const r = lib.runSpec(tla, opts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'fail' });
  assert.equal(
    r.trace,
    'Error: Invariant INV_1 is violated.\nError: The behavior up to this point is:\nState 1: <Initial predicate>\nx = 0\n',
  );
  assert.ok(!fs.existsSync(path.join(cache, 'tlc')));
});

test('fail without calling java when the cfg lacks INV_n', () => {
  const { dir, opts, javaCalls } = setup();
  const tla = writeSpec(dir, 'NoInv', { cfg: 'SPECIFICATION Spec\n' });
  const r = lib.runSpec(tla, { ...opts, java: path.join(dir, 'no-such-java') });
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'fail' });
  assert.deepEqual(javaCalls(), []);
});

test('fail when the broken cfg has an INVARIANT other than INV_n', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'Extra', { broken: { cfg: 'INVARIANT INV_1\nINVARIANT Other\n' } });
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'fail' });
});

test('fail when the broken cfg has a PROPERTY other than INV_n', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'ExtraProp', { broken: { cfg: 'INVARIANT INV_1\nPROPERTY Live\n' } });
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'fail' });
});

test('pass: a PROPERTY INV_n is judged by "Temporal properties were violated"', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'Temporal', { cfg: 'PROPERTY INV_1\n', broken: { cfg: 'PROPERTY INV_1\n' } });
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'pass' });
});

test('each INV-n is judged on its own broken spec', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'Two', {
    cfg: 'INVARIANT INV_1\nINVARIANT INV_2\n',
    annotations: '\\* loom-inv: INV-1\n\\* loom-inv: INV-2\n',
  });
  fs.writeFileSync(path.join(dir, 'Two_broken_2.tla'), '---- MODULE Two_broken_2 ----\n====\n');
  fs.writeFileSync(path.join(dir, 'Two_broken_2.cfg'), 'INVARIANT INV_2\n');
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'pass', 'INV-2': 'pass' });
});

test('runs java with -cp <jar> tlc2.TLC and -config <cfg> <tla>', () => {
  const { dir, opts, javaCalls } = setup();
  const tla = writeSpec(dir, 'Args');
  lib.runSpec(tla, opts);
  const call = javaCalls()[0];
  assert.ok(call.includes(`-cp ${opts.jar} tlc2.TLC`), call);
  assert.ok(call.endsWith(`-config ${path.join(dir, 'Args.cfg')} ${tla}`), call);
});

test('throws when the jar hash does not match and does not place the jar', () => {
  const { dir, cache } = setup();
  const tla = writeSpec(dir, 'BadJar');
  const src = path.join(dir, 'src.jar');
  fs.writeFileSync(src, 'tampered');
  const placed = path.join(cache, 'tla2tools.jar');
  assert.throws(
    () => lib.runSpec(tla, { root: dir, java: FAKE_JAVA, jar: placed, jarMeta: { url: `file://${src}`, sha256: sha('original') } }),
    /SHA-256/,
  );
  assert.ok(!fs.existsSync(placed));
});

test('downloads the jar from the url when it is missing and the hash matches', () => {
  const { dir, cache } = setup();
  const tla = writeSpec(dir, 'Fetch');
  const src = path.join(dir, 'src.jar');
  fs.writeFileSync(src, 'good-jar');
  const placed = path.join(cache, 'tla2tools.jar');
  const r = lib.runSpec(tla, { root: dir, java: FAKE_JAVA, jar: placed, jarMeta: { url: `file://${src}`, sha256: sha('good-jar') } });
  assert.equal(r.ok, true);
  assert.equal(fs.readFileSync(placed, 'utf8'), 'good-jar');
});

test('throws when an existing jar does not match the hash', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'Stale');
  assert.throws(() => lib.runSpec(tla, { ...opts, jarMeta: { ...opts.jarMeta, sha256: sha('other') } }), /SHA-256/);
});

test('throws and writes no record when java is missing', () => {
  const { dir, opts, cache } = setup();
  const tla = writeSpec(dir, 'NoJava');
  assert.throws(() => lib.runSpec(tla, { ...opts, java: path.join(dir, 'no-such-java') }), /java/);
  assert.ok(!fs.existsSync(path.join(cache, 'tlc')));
});

test('LOOM_JAVA selects the java when opts.java is absent', () => {
  const { dir, opts, javaCalls } = setup();
  const tla = writeSpec(dir, 'Env');
  process.env.LOOM_JAVA = FAKE_JAVA;
  const { java, ...rest } = opts;
  assert.equal(lib.runSpec(tla, rest).ok, true);
  assert.ok(javaCalls().length > 0);
});

test('bin/loom-tlc exits 0 on pass and 1 on fail, and prints the trace to stdout', () => {
  const { dir, opts } = setup();
  const metaPath = path.join(dir, 'jar.json');
  fs.writeFileSync(metaPath, JSON.stringify({ ...opts.jarMeta, url: `file://${opts.jar}` }));
  const env = { ...process.env, LOOM_JAVA: FAKE_JAVA, LOOM_JAR_META: metaPath };
  const good = spawnSync(BIN, [writeSpec(dir, 'CliGood')], { env, encoding: 'utf8' });
  assert.equal(good.status, 0, good.stderr);
  assert.match(good.stdout, /INV-1: pass/);
  const bad = spawnSync(BIN, [writeSpec(dir, 'Failing')], { env, encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /INV-1: fail/);
  assert.match(bad.stdout, /Error: Invariant INV_1 is violated\./);
});

function runBin(dir, opts, cwd, spec) {
  const metaPath = path.join(dir, 'jar.json');
  fs.writeFileSync(metaPath, JSON.stringify({ ...opts.jarMeta, url: `file://${opts.jar}` }));
  const env = { ...process.env, LOOM_JAVA: FAKE_JAVA, LOOM_JAR_META: metaPath };
  return spawnSync(BIN, [spec], { env, cwd, encoding: 'utf8' });
}

function records(cache) {
  const d = path.join(cache, 'tlc');
  return fs.readdirSync(d).map((n) => JSON.parse(fs.readFileSync(path.join(d, n), 'utf8')));
}

test('bin/loom-tlc は docs/tla の中から回しても、記録の仕様とコードを git の根からの相対で書く', () => {
  const { dir, opts, cache } = setup();
  const repo = fs.realpathSync(dir);
  spawnSync('git', ['init', '-q'], { cwd: repo });
  fs.mkdirSync(path.join(repo, 'docs', 'tla'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'one\n');
  writeSpec(path.join(repo, 'docs', 'tla'), 'Root', { annotations: '\\* loom-inv: INV-1\n\\* loom-code: src/a.js\n' });
  const r = runBin(dir, opts, path.join(repo, 'docs', 'tla'), 'Root.tla');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const [rec] = records(cache);
  assert.equal(rec.spec, 'docs/tla/Root.tla');
  assert.equal(rec.code['src/a.js'], sha('one\n'));
});

test('bin/loom-tlc は git の外では回した場所を根にする', () => {
  const { dir, opts, cache } = setup();
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'src', 'a.js'), 'one\n');
  writeSpec(dir, 'Plain', { annotations: '\\* loom-inv: INV-1\n\\* loom-code: src/a.js\n' });
  const r = runBin(dir, opts, dir, 'Plain.tla');
  assert.equal(r.status, 0, r.stderr + r.stdout);
  const [rec] = records(cache);
  assert.equal(rec.spec, 'Plain.tla');
  assert.equal(rec.code['src/a.js'], sha('one\n'));
});

test('bin/loom-tlc exits 1 with a message when the spec file is missing', () => {
  const { dir } = setup();
  const r = spawnSync(BIN, [path.join(dir, 'missing.tla')], { env: process.env, encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing\.tla/);
});

test('judges pass correctly when TLC prints more than 1 MiB', () => {
  const { dir, opts } = setup();
  assert.deepEqual(lib.runSpec(writeSpec(dir, 'Big'), opts).invs, { 'INV-1': 'pass' });
});

test('a CHECK_DEADLOCK line in the broken cfg is not an invariant name', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'Dead', { broken: { cfg: 'INVARIANT INV_1\nCHECK_DEADLOCK FALSE\n' } });
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'pass' });
});

test('a TYPE_CONSTRAINT line in the broken cfg is not an invariant name', () => {
  const { dir, opts } = setup();
  const tla = writeSpec(dir, 'Typed', { broken: { cfg: 'INVARIANT INV_1\nTYPE_CONSTRAINT TypeOK\n' } });
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'pass' });
});

test('writes no record when only some INV-n pass', () => {
  const { dir, opts, cache } = setup();
  const tla = writeSpec(dir, 'Half', {
    cfg: 'INVARIANT INV_1\nINVARIANT INV_2\n',
    annotations: '\\* loom-inv: INV-1\n\\* loom-inv: INV-2\n',
  });
  const r = lib.runSpec(tla, opts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'pass', 'INV-2': 'no-broken' });
  assert.ok(!fs.existsSync(path.join(cache, 'tlc')));
});

test('fail when the broken spec violates a different INV_k', () => {
  const { dir, opts } = setup();
  assert.deepEqual(lib.runSpec(writeSpec(dir, 'Other'), opts).invs, { 'INV-1': 'fail' });
});

test('fail with the whole output as trace when TLC prints neither success nor Error:', () => {
  const { dir, opts } = setup();
  const r = lib.runSpec(writeSpec(dir, 'Silent'), opts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'fail' });
  assert.equal(r.trace, 'something odd\n');
});

test('fail when TLC prints Error: even though it also prints No error has been found', () => {
  const { dir, opts } = setup();
  const r = lib.runSpec(writeSpec(dir, 'Mixed'), opts);
  assert.equal(r.ok, false);
  assert.deepEqual(r.invs, { 'INV-1': 'fail' });
  assert.match(r.trace, /^Error: TLC threw an unexpected exception\./);
});

test('duplicate loom-inv lines run TLC once per INV and record it once', () => {
  const { dir, opts, javaCalls } = setup();
  const tla = writeSpec(dir, 'Dup', { annotations: '\\* loom-inv: INV-1\n\\* loom-inv: INV-1\n' });
  assert.deepEqual(lib.runSpec(tla, opts).invs, { 'INV-1': 'pass' });
  assert.equal(javaCalls().length, 2);
  assert.deepEqual(lib.readRecord(lib.specHash(tla)).passed, ['INV-1']);
});
