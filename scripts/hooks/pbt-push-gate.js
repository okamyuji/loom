#!/usr/bin/env node
// PreToolUse(Bash) hook: push の前に、TLA+ の不変条件ごとの property-based test があることと、
// TLC の記録が今のコードに対して古くないことを確かめる。仕様だけ通ってコードが仕様から離れる事態を push 前に止める。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseAnnotations, specHash, codeHashes, readRecord } = require('../tlc/loom-tlc.js');
const { targetDir } = require('./gitleaks-push-gate.js');
const { isMainSpec } = require('./lib/spec-path.js');

// 各ライブラリの公式の例にある読み込みの形だけを数える。単語の言及（文書や注釈）では通さない。
// 行頭に固定し、コメント内の言及を除く。
const FAST_CHECK = String.raw`['"](?:@fast-check\/[\w-]+|fast-check)['"]`;
const PBT_IMPORT = [
  /^[ \t]*(?:import\s+)?(?:\w+\s+)?"pgregory\.net\/rapid"/m,
  // `[^\n]*?` と `\s*` が隣り合って重ならないよう、`\s*` は改行を先頭に置いた形でだけ使う。
  new RegExp(String.raw`^[ \t]*(?:import\b[^\n]*?(?:\n\s*)?|\}\s*)(?:from\s*)?${FAST_CHECK}`, 'm'),
  new RegExp(String.raw`^[ \t]*(?:(?:const|let|var)\s+[^=\n]+=\s*)?(?:await\s+)?(?:require|import)\(\s*${FAST_CHECK}`, 'm'),
  /^[ \t]*(?:use\s+proptest\b|proptest!)/m,
  /^[ \t]*(?:import|from)\s+hypothesis\b/m,
];
// shortcut: src/*.rs の #[cfg(test)] は試験のパスの外なので数えない、Rust の単体試験で PBT を書く運用にするとき TEST_PATH を広げる。
const TEST_PATH = [
  /_test\.go$/,
  /\.(?:test|spec)\.[^/]+$/,
  /(?:^|\/)test_[^/]*\.py$/,
  /_test\.py$/,
  /(?:^|\/)(?:tests?|__tests__)\//,
];
// 巨大な生成物や lock ファイルを読まないための上限。
const MAX_TEST_BYTES = 1024 * 1024;

function gitRun(cwd, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
}

// rev-parse の失敗はリポジトリの外として通す。ls-files の失敗は検査できないので throw し、main が止める。
function trackedFiles(root) {
  const r = gitRun(root, ['ls-files', '-z']);
  if (r.error || r.status !== 0) {
    throw new Error(`git ls-files が失敗しました: ${r.error ? r.error.message : String(r.stderr).trim()}`);
  }
  return r.stdout.split('\0').filter(Boolean);
}

// INV-1 が INV-10 に当たらないよう、数字の続きを除く。
const mentions = (text, inv) => new RegExp(`${inv.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\d)`).test(text);

const isTestPath = (f) => {
  const p = f.split(path.sep).join('/');
  return !p.startsWith('docs/') && TEST_PATH.some((re) => re.test(p));
};

function loadCandidates(root, files) {
  const out = [];
  for (const f of files.filter(isTestPath)) {
    const full = path.join(root, f);
    try {
      const st = fs.statSync(full);
      // サブモジュールやディレクトリへのリンクは ls-files に載るが読めない。
      if (!st.isFile() || st.size > MAX_TEST_BYTES) continue;
      const text = fs.readFileSync(full, 'utf8');
      if (PBT_IMPORT.some((re) => re.test(text))) out.push({ file: f, text });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  return out;
}

// 壊れた記録や読めない記録は、記録が無いのと同じに扱う。
function safeRecord(hash) {
  try {
    return readRecord(hash);
  } catch {
    return null;
  }
}

// used には、判定に使ったファイルを足す。push するコミットの中身と作業ツリーが一致するかを後で確かめるため。
function judgeSpec(root, spec, cands, files, used) {
  const tla = path.join(root, spec);
  let src;
  try {
    src = fs.readFileSync(tla, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    return [`${spec} は git にありますが作業ツリーにありません。戻すか、削除をコミットしてください。`];
  }
  const ann = parseAnnotations(src);
  const reasons = [];
  const base = spec.replace(/\.tla$/, '');
  used.add(spec);
  used.add(`${base}.cfg`);
  for (const f of files) if (f.startsWith(`${base}_broken_`)) used.add(f);
  for (const p of ann.code) used.add(p);
  for (const c of cands) if (ann.invs.some((inv) => mentions(c.text, inv))) used.add(c.file);

  const untested = [...new Set(ann.invs)].filter((inv) => !cands.some((c) => mentions(c.text, inv)));
  if (untested.length) {
    reasons.push(`${untested.join(' ')} の property-based test がありません（${spec}）。INV の名前を書き、rapid / fast-check / proptest / hypothesis のどれかを使う試験を git に入れてください。`);
  }

  const hashes = codeHashes(root, ann.code);
  if (!Object.values(hashes).some((h) => h !== null)) {
    reasons.push(`${spec} の \`\\* loom-code:\` が無いか、指すファイルがどれもありません。コードのパスを書いてください。`);
    return reasons;
  }
  const record = safeRecord(specHash(tla));
  const changed = ann.code.filter((p) => (record?.code ?? {})[p] !== hashes[p]);
  if (changed.length) {
    reasons.push(`${spec} の TLC の記録が今のコードと合いません（${changed.join(' ')}）。loom-tlc ${spec} を回し直してください。`);
  }
  return reasons;
}

// HEAD と違うパスを返す。変更、ステージ済み、未追跡のすべてを含む。比べられないときは throw し、main が止める。
function uncommitted(root, paths) {
  const r = gitRun(root, ['--literal-pathspecs', 'status', '--porcelain', '-z', '--no-renames', '--untracked-files=all', '--', ...paths]);
  if (r.error || r.status !== 0) {
    throw new Error(`git status が失敗しました: ${r.error ? r.error.message : String(r.stderr).trim()}`);
  }
  return r.stdout.split('\0').filter(Boolean).map((e) => e.slice(3));
}

function judgePush({ tool_input: toolInput, cwd }) {
  const dir = targetDir(String(toolInput?.command ?? ''), cwd);
  if (!dir) return null;
  const top = gitRun(dir, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0) return null;
  const root = top.stdout.trim();
  const files = trackedFiles(root);
  const specs = files.filter(isMainSpec);
  if (specs.length === 0) return null;

  const cands = loadCandidates(root, files);
  const used = new Set();
  const reasons = specs.flatMap((s) => judgeSpec(root, s, cands, files, used));
  const dirty = uncommitted(root, [...used]);
  if (dirty.length) {
    reasons.push(`${dirty.join(' ')} が HEAD と違います（未コミット、またはステージだけ）。push するのはコミットの中身なので、先にコミットしてから push してください。`);
  }
  return reasons.length ? reasons.join('\n') : null;
}

function main() {
  let input;
  try {
    input = JSON.parse(fs.readFileSync(0, 'utf8'));
  } catch {
    return 0;
  }
  if (input === null || typeof input !== 'object') return 0;
  const args = { tool_input: input.tool_input, cwd: input.cwd || process.cwd() };
  let reason;
  try {
    reason = judgePush(args);
  } catch (e) {
    // PreToolUse は exit 2 以外では止まらない。検査できないまま push を通さない。
    process.stderr.write(`[Hook] BLOCKED: push 前の検査ができません: ${e.message}\n`);
    return 2;
  }
  if (!reason) return 0;
  process.stderr.write(`[Hook] BLOCKED: ${reason}\n`);
  return 2;
}

if (require.main === module) process.exit(main());

module.exports = { judgePush };
