#!/usr/bin/env node
// PreToolUse(Skill) hook: 設計書の不変条件が TLC で確かめられるまで writing-plans を止める。
// 不変条件を確かめずに計画へ進むと、計画の誤りが実装の後に見つかるため、計画の前で強制する。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseAnnotations, specHash, readRecord } = require('../tlc/loom-tlc.js');

const { isMainSpec } = require('./lib/spec-path.js');

// Skill の名前は、superpowers: の有無と先頭の / のどちらの書き方でも来うる。
const WRITING_PLANS_RE = /^\/?(?:superpowers:)?writing-plans$/;
const SPECS_DIR = path.join('docs', 'superpowers', 'specs');
const SPEC_DIR = path.join('docs', 'tla');

function repoRoot(cwd) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : cwd;
}

function latestSpecDoc(root) {
  const dir = path.join(root, SPECS_DIR);
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  const docs = entries
    .filter((n) => n.endsWith('.md'))
    .map((n) => ({ file: path.join(dir, n), mtime: fs.statSync(path.join(dir, n)).mtimeMs }))
    .sort((a, b) => b.mtime - a.mtime);
  return docs.length ? docs[0].file : null;
}

function hasInvSection(file) {
  try {
    if (!fs.statSync(file).isFile()) return false;
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
  return [...linesOutsideFences(fs.readFileSync(file, 'utf8'))].some((l) => l.heading?.title.includes('不変条件'));
}

// 引数の .md のうち、存在して不変条件の節を持つ最初の物。無ければ最後に更新した設計書に戻る。
function targetDoc(root, args) {
  const given = (args || '').split(/\s+/).filter((t) => t.endsWith('.md')).map((t) => path.resolve(root, t));
  return given.find(hasInvSection) ?? latestSpecDoc(root);
}

// 「不変条件」を含む見出しの節（次の同じ深さ以下の見出しまで）から INV-<n> を集める。
function collectInvs(markdown) {
  const ids = new Set();
  let depth = null;
  for (const { text, heading } of linesOutsideFences(markdown)) {
    if (heading) depth = nextDepth(depth, heading);
    if (depth !== null) for (const m of text.matchAll(/\bINV-\d+\b/g)) ids.add(m[0]);
  }
  return [...ids];
}

function* linesOutsideFences(markdown) {
  let fenced = false;
  for (const text of markdown.split('\n')) {
    if (/^\s*(```|~~~)/.test(text)) fenced = !fenced;
    const h = fenced ? null : /^(#{1,6})\s+(.*)$/.exec(text);
    yield { text, heading: h && { depth: h[1].length, title: h[2] } };
  }
}

// 不変条件の節の外なら null、中ならその節の見出しの深さを返す。
function nextDepth(depth, { depth: d, title }) {
  const open = depth !== null && d > depth ? depth : null;
  if (open !== null) return open;
  return title.includes('不変条件') ? d : null;
}

// 仕様の置き場は docs/tla/ の直下だけ。pbt-push-gate と同じ判定にそろえ、リポジトリ全体をたどらない。
function findSpecs(root) {
  let names;
  try {
    names = fs.readdirSync(path.join(root, SPEC_DIR));
  } catch (e) {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return [];
    throw e;
  }
  return names.filter((n) => isMainSpec(path.join(SPEC_DIR, n))).map((n) => path.join(root, SPEC_DIR, n));
}

function isPlanSkill(toolInput) {
  return WRITING_PLANS_RE.test(String(toolInput?.skill ?? ''));
}

function judgePlan({ tool_input: toolInput, cwd }) {
  if (!isPlanSkill(toolInput)) return null;
  const root = repoRoot(cwd);
  const doc = targetDoc(root, toolInput.args);
  if (!doc) return null;
  const invs = collectInvs(fs.readFileSync(doc, 'utf8'));
  if (invs.length === 0) return null;

  const specs = findSpecs(root).filter((tla) => {
    const { design } = parseAnnotations(fs.readFileSync(tla, 'utf8'));
    return design !== null && path.resolve(root, design) === doc;
  });
  const passed = new Set();
  for (const tla of specs) {
    const record = readRecord(specHash(tla));
    if (record) for (const inv of record.passed) passed.add(inv);
  }
  const missing = invs.filter((inv) => !passed.has(inv));
  if (missing.length === 0) return null;

  const rel = path.relative(root, doc);
  const how = specs.length
    ? specs.map((tla) => `loom-tlc ${path.relative(root, tla)}`).join(' / ')
    : `docs/tla/ の直下に仕様 .tla を置き、\`\\* loom-design: ${rel}\` と \`\\* loom-inv: INV-<n>\` を書いて、loom-tlc <仕様.tla> を打つ`;
  return `${rel} の不変条件 ${missing.join(' ')} が TLC で確かめられていません。計画の前に確かめてください。打ち方: ${how}`;
}

function main() {
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return 0;
  }
  if (input === null || typeof input !== 'object') return 0;
  let reason;
  try {
    reason = judgePlan({ tool_input: input.tool_input, cwd: input.cwd || process.cwd() });
  } catch (e) {
    // PreToolUse は exit 2 以外では止まらない。検査できないまま計画へ進ませない。
    process.stderr.write(`[Hook] BLOCKED: 計画の前の検査ができません: ${e.message}\n`);
    return 2;
  }
  if (!reason) return 0;
  process.stderr.write(`${reason}\n`);
  return 2;
}

if (require.main === module) process.exit(main());

module.exports = { judgePlan };
