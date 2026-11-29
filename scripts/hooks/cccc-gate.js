#!/usr/bin/env node
// Claude Code の Edit/Write/MultiEdit と Codex の apply_patch の PostToolUse で、編集したファイルの関数ごとの認知的・循環的複雑度を cccc で測る。
// 閾値を超えた関数のうち、git HEAD の版より値が増えたもの（HEAD に無い関数を含む）があれば exit 2 で Claude に返す。
// 言語の判定は cccc の拡張子ルーティングに任せる。対応外の拡張子は files: [] になり素通りする。
// 閾値: CCCC_GATE_COGNITIVE_MAX（既定 15 = SonarSource S3776 の既定値）/ CCCC_GATE_CYCLOMATIC_MAX（既定 10 = McCabe）。
// 無効化: CCCC_GATE=off。cccc の場所は CCCC_GATE_BIN で指定できる（既定は PATH 上の cccc）。
// cccc が動かない・parse error がある場合は警告して通す（fail-open）。
// プロジェクトの cccc.toml は読まない（--no-config）。table = true や max-* があると JSON 出力や exit code が変わるため。

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');


async function readStdinJson() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) raw += chunk;
  try {
    return JSON.parse(raw) ?? {};
  } catch {
    return {};
  }
}

const DEFAULT_LIMITS = { cognitive: 15, cyclomatic: 10 };
const METRICS = ['cognitive', 'cyclomatic'];

function flatten(report) {
  const out = [];
  const walk = (fns, prefix) => {
    for (const f of fns || []) {
      const key = `${prefix}${f.name}#${f.kind}`;
      out.push({ key, name: f.name, kind: f.kind, line: f.line, cognitive: f.cognitive, cyclomatic: f.cyclomatic });
      walk(f.children, `${key}/`);
    }
  };
  for (const file of report.files) walk(file.functions, '');
  return out;
}

// ponytail: 同じキーの関数（無名関数・オーバーロード）は HEAD 側の最大値と比べる。
// 既存の重い無名関数より軽い新しい無名関数の超過は見逃す。行範囲で対応付けたくなったら cccc に end line が要る。
function headMax(oldFns) {
  const m = new Map();
  for (const f of oldFns) {
    const cur = m.get(f.key);
    m.set(f.key, cur ? { cognitive: Math.max(cur.cognitive, f.cognitive), cyclomatic: Math.max(cur.cyclomatic, f.cyclomatic) } : f);
  }
  return m;
}

function regressions(oldFns, newFns, limits) {
  const head = headMax(oldFns);
  const out = [];
  for (const f of newFns) {
    const base = head.get(f.key);
    const reasons = METRICS.filter((k) => f[k] > limits[k] && (!base || f[k] > base[k])).map(
      (k) => `${k} ${f[k]} > ${limits[k]} (${base ? `HEAD: ${base[k]}` : '新規'})`
    );
    if (reasons.length) out.push({ name: f.name, kind: f.kind, line: f.line, reasons });
  }
  return out;
}

function readLimits(env) {
  const num = (v, d) => (v !== '' && Number.isFinite(Number(v)) ? Number(v) : d);
  return {
    cognitive: num(env.CCCC_GATE_COGNITIVE_MAX, DEFAULT_LIMITS.cognitive),
    cyclomatic: num(env.CCCC_GATE_CYCLOMATIC_MAX, DEFAULT_LIMITS.cyclomatic),
  };
}

function formatMessage(filePath, regs, limits) {
  return [
    `[Hook] cccc-gate: ${filePath} に、複雑度の閾値（認知的 ${limits.cognitive} / 循環的 ${limits.cyclomatic}）を超えて悪化した関数があります。`,
    ...regs.map((r) => `  - ${r.name} (${r.kind}, line ${r.line}): ${r.reasons.join(', ')}`),
    '関数を分割するか分岐を減らしてください。HEAD より悪化していない関数は対象外です。',
  ].join('\n');
}

// ---- 以下は cccc / git に触る部分 ----

function runCccc(env, file) {
  const bin = env.CCCC_GATE_BIN || 'cccc';
  const r = spawnSync(bin, ['--no-config', file], { encoding: 'utf8' });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`${bin} exit ${r.status}: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout);
}

// HEAD に無い・git 管理外なら git show は何も書かず、空ファイルは関数 0 件として測られる。
// `HEAD:./name` は -C のディレクトリ基準で解決されるので、macOS の /var と /private/var の違いを気にしなくてよい。
function headFunctions(env, file) {
  // Stryker disable next-line StringLiteral: 一時ディレクトリ名の接頭辞は挙動に影響しない
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cccc-gate-'));
  try {
    // 拡張子で言語が決まるので、同じファイル名で書き出す。
    const copy = path.join(tmp, path.basename(file));
    const fd = fs.openSync(copy, 'w');
    spawnSync('git', ['-C', path.dirname(file), 'show', `HEAD:./${path.basename(file)}`], { stdio: ['ignore', fd] });
    fs.closeSync(fd);
    return flatten(runCccc(env, copy));
  } finally {
    fs.rmSync(tmp, { recursive: true });
  }
}

// Codex の apply_patch は file_path を持たず、tool_input.command にパッチ本文が入る（matcher では Edit/Write の別名）。
// 書式は codex-rs/apply-patch/src/parser.rs。Delete File は測る対象が無いので拾わない。
const PATCH_FILE = /^\*\*\* (?:Add File|Update File|Move to): (.+)/gm;

function editedFiles(input) {
  const cwd = input.cwd || '';
  const toolInput = input.tool_input || {};
  if (toolInput.file_path) return [path.resolve(cwd, toolInput.file_path)];
  return [...String(toolInput.command).matchAll(PATCH_FILE)].map((m) => path.resolve(cwd, m[1].trim()));
}

// 指摘も警告も無いときは null。
function gateFile(file, env) {
  if (!fs.existsSync(file)) return null;
  try {
    const report = runCccc(env, file);
    const entry = report.files[0];
    if (!entry) return null;
    if (entry.parse_errors) {
      return { code: 0, message: `[Hook] cccc-gate: ${file} に parse error が ${entry.parse_errors.length} 件あるため判定を省きます。` };
    }
    const limits = readLimits(env);
    const regs = regressions(headFunctions(env, file), flatten(report), limits);
    return regs.length ? { code: 2, message: formatMessage(file, regs, limits) } : null;
  } catch (e) {
    return { code: 0, message: `[Hook] cccc-gate: 計測に失敗したため通します: ${e.message}` };
  }
}

function gate(input, env) {
  if (env.CCCC_GATE === 'off') return { code: 0 };
  const results = editedFiles(input)
    .map((f) => gateFile(f, env))
    .filter(Boolean);
  if (!results.length) return { code: 0 };
  return { code: Math.max(...results.map((r) => r.code)), message: results.map((r) => r.message).join('\n') };
}

async function main() {
  const r = gate(await readStdinJson(), process.env);
  if (r.message) process.stderr.write(`${r.message}\n`);
  process.exit(r.code);
}

if (require.main === module) main();

module.exports = { flatten, regressions, readLimits, formatMessage, editedFiles, gate };
