#!/usr/bin/env node
// TLA+ の仕様を TLC で回す。仕様の INV-n ごとに、仕様本体が通ることと、
// 壊した仕様 <名前>_broken_<n>.tla が INV_<n> の違反を出すことの両方を確かめる。
// 壊した仕様でも違反が出ない INV は、何も検査していないのと同じなので pass にしない。
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const CFG_KEYWORDS = new Set([
  'SPECIFICATION', 'INIT', 'NEXT', 'INVARIANT', 'INVARIANTS', 'PROPERTY', 'PROPERTIES',
  'CONSTANT', 'CONSTANTS', 'CONSTRAINT', 'CONSTRAINTS', 'ACTION_CONSTRAINT', 'ACTION_CONSTRAINTS',
  'SYMMETRY', 'VIEW', 'ALIAS', 'POSTCONDITION',
  'CHECK_DEADLOCK', 'TYPE_CONSTRAINT',
]);

// 既定の 1 MiB を超えると子が殺されて ENOBUFS になり、java の不在と取り違える。
const MAX_OUTPUT = 256 * 1024 * 1024;

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

function cacheDir() {
  return process.env.LOOM_CACHE_DIR || path.join(os.homedir(), '.cache', 'loom');
}

function parseAnnotations(src) {
  const out = { design: null, invs: [], code: [] };
  // 値は行末まで取ってから切る。`(.*?)[ \t]*$` は長い空白の行で二乗の時間になる。
  for (const m of src.matchAll(/^\\\* loom-(design|inv|code):(.*)$/gm)) {
    const [, kind, rest] = m;
    const values = rest.split(/\s+/).filter(Boolean);
    if (kind === 'design') out.design = rest.trim();
    else if (kind === 'inv') out.invs.push(...values);
    else out.code.push(...values);
  }
  return out;
}

function cfgPathOf(tlaPath) {
  return tlaPath.replace(/\.tla$/, '.cfg');
}

function readCfg(tlaPath) {
  try {
    return fs.readFileSync(cfgPathOf(tlaPath), 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return '';
    throw e;
  }
}

function specHash(tlaPath) {
  return sha256(`${fs.readFileSync(tlaPath)}\0${readCfg(tlaPath)}`);
}

function codeHashes(root, paths) {
  const out = {};
  for (const p of paths) {
    try {
      out[p] = sha256(fs.readFileSync(path.join(root, p)));
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
      out[p] = null;
    }
  }
  return out;
}

// .cfg の INVARIANT / PROPERTY に並んだ名前を返す。名前は次のキーワードの行まで続く。
function parseCfg(cfg) {
  const out = { invariants: [], properties: [] };
  let target = null;
  for (const line of cfg.split('\n')) {
    const tokens = line.replace(/\\\*.*$/, '').trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let names = tokens;
    if (CFG_KEYWORDS.has(tokens[0])) {
      const kw = tokens[0];
      names = tokens.slice(1);
      if (kw.startsWith('INVARIANT')) target = out.invariants;
      else if (kw.startsWith('PROPERTIES') || kw === 'PROPERTY') target = out.properties;
      else target = null;
    }
    if (target) target.push(...names);
  }
  return out;
}

function loadJarMeta() {
  const file = process.env.LOOM_JAR_META || path.join(__dirname, 'jar.json');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function ensureJar(jarPath, meta) {
  if (!fs.existsSync(jarPath)) {
    fs.mkdirSync(path.dirname(jarPath), { recursive: true });
    const part = `${jarPath}.part`;
    const r = spawnSync('curl', ['-fsSL', '-o', part, meta.url], { encoding: 'utf8' });
    if (r.error || r.status !== 0) {
      fs.rmSync(part, { force: true });
      throw new Error(`jar の取得に失敗しました: ${meta.url} ${r.error ? r.error.message : r.stderr}`);
    }
    if (sha256(fs.readFileSync(part)) !== meta.sha256) {
      fs.rmSync(part, { force: true });
      throw new Error(`jar の SHA-256 が jar.json と合いません: ${meta.url}`);
    }
    fs.renameSync(part, jarPath);
    return;
  }
  if (sha256(fs.readFileSync(jarPath)) !== meta.sha256) {
    throw new Error(`jar の SHA-256 が jar.json と合いません: ${jarPath}`);
  }
}

function runTlc(java, jar, tla) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'loom-tlc-run-'));
  try {
    // TLC は標準モジュールを java.io.tmpdir に書き出し、状態を metadir に書く。どちらも使い捨ての場所に向ける。
    const args = [`-Djava.io.tmpdir=${cwd}`, '-cp', jar, 'tlc2.TLC', '-metadir', path.join(cwd, 'states'), '-config', cfgPathOf(tla), tla];
    const r = spawnSync(java, args, { cwd, encoding: 'utf8', maxBuffer: MAX_OUTPUT });
    if (r.error) throw new Error(`java を実行できません (${java}): ${r.error.message}`);
    return `${r.stdout}${r.stderr}`;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function errorTrace(output) {
  const i = output.search(/^Error:/m);
  return i >= 0 ? output.slice(i) : output;
}

const invName = (inv) => `INV_${inv.replace(/^INV-/, '')}`;

function allWith(invs, status) {
  return Object.fromEntries(invs.map((inv) => [inv, status]));
}

// 壊した仕様 1 本を回し、INV の判定を返す。
function judgeBroken(inv, tla, java, jar) {
  const name = invName(inv);
  const brokenTla = `${tla.replace(/\.tla$/, '')}_broken_${inv.replace(/^INV-/, '')}.tla`;
  if (!fs.existsSync(brokenTla)) return 'no-broken';
  const cfg = parseCfg(readCfg(brokenTla));
  const names = [...cfg.invariants, ...cfg.properties];
  if (!names.includes(name) || names.some((n) => n !== name)) return 'fail';
  const out = runTlc(java, jar, brokenTla);
  const violated = cfg.invariants.includes(name)
    ? out.includes(`Invariant ${name} is violated`)
    : out.includes('Temporal properties were violated');
  if (violated) return 'pass';
  return /^Error:/m.test(out) ? 'fail' : 'broken-passed';
}

function runSpec(tlaPath, opts) {
  const tla = path.resolve(tlaPath);
  const java = opts.java || process.env.LOOM_JAVA || 'java';
  const ann = parseAnnotations(fs.readFileSync(tla, 'utf8'));
  ann.invs = [...new Set(ann.invs)];
  const cfg = parseCfg(readCfg(tla));
  const declared = new Set([...cfg.invariants, ...cfg.properties]);

  if (ann.invs.length === 0 || ann.invs.some((inv) => !declared.has(invName(inv)))) {
    return { ok: false, invs: allWith(ann.invs, 'fail'), trace: null };
  }

  const jar = opts.jar || path.join(cacheDir(), 'tla2tools.jar');
  ensureJar(jar, opts.jarMeta || loadJarMeta());

  const main = runTlc(java, jar, tla);
  if (!/No error has been found/.test(main) || /^Error:/m.test(main)) {
    return { ok: false, invs: allWith(ann.invs, 'fail'), trace: errorTrace(main) };
  }

  const invs = Object.fromEntries(ann.invs.map((inv) => [inv, judgeBroken(inv, tla, java, jar)]));
  const ok = Object.values(invs).every((v) => v === 'pass');
  if (ok) writeRecord(tla, opts.root, ann);
  return { ok, invs, trace: null };
}

function recordPath(hash) {
  return path.join(cacheDir(), 'tlc', `${hash}.json`);
}

function writeRecord(tla, root, ann) {
  const hash = specHash(tla);
  const record = {
    // git の根は実パスで返るので、両方を実パスにそろえて比べる（macOS の /var と /private/var など）。
    spec: path.relative(fs.realpathSync(root), fs.realpathSync(tla)),
    specHash: hash,
    code: codeHashes(root, ann.code),
    passed: ann.invs,
    at: new Date().toISOString(),
  };
  fs.mkdirSync(path.dirname(recordPath(hash)), { recursive: true });
  fs.writeFileSync(recordPath(hash), `${JSON.stringify(record, null, 2)}\n`);
}

function readRecord(hash) {
  try {
    return JSON.parse(fs.readFileSync(recordPath(hash), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// 記録の仕様とコードのパスは根からの相対で書く。どのディレクトリから回しても同じになるよう、根は仕様の置き場の git の根にする。
// git の外や git の失敗のときだけ、回した場所を根にする。
function rootOf(spec) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: path.dirname(path.resolve(spec)), encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : process.cwd();
}

function main(argv) {
  const spec = argv[0];
  if (!spec || !fs.existsSync(spec)) {
    process.stderr.write(`使い方: loom-tlc <spec.tla> (仕様が見つかりません: ${spec || ''})\n`);
    return 1;
  }
  try {
    const r = runSpec(spec, { root: rootOf(spec) });
    const names = Object.keys(r.invs);
    if (names.length === 0) {
      process.stderr.write('仕様に `\\* loom-inv: INV-<n>` の行がありません\n');
      return 1;
    }
    for (const inv of names) process.stdout.write(`${inv}: ${r.invs[inv]}\n`);
    if (r.trace) process.stdout.write(r.trace.endsWith('\n') ? r.trace : `${r.trace}\n`);
    return r.ok ? 0 : 1;
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    return 1;
  }
}

module.exports = { parseAnnotations, specHash, codeHashes, runSpec, readRecord, writeRecord };

if (require.main === module) process.exit(main(process.argv.slice(2)));
