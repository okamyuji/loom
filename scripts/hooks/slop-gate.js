#!/usr/bin/env node
// git commit の PreToolUse で、staged なソースの Verbosity / Erosion（SlopCodeBench 定義）を測り、
// 人手リポ基準（平均+1σ: verbosity 0.21 / erosion 0.48）を超えたら exit 2 で止める。
//   Python/Rust/JS/TS/C++ : scb-check（ast-grep slop ルール + clone + CC mass）
//   Go/Ruby               : lizard（CCN/NLOC から mass を自前計算、-Eduplicate の行範囲を clone 扱い、行数は SLOC 基準）
// 脱出口: コマンド末尾に `# slop-ok`。計測ツールが使えない場合は警告して通す（fail-open）。
// 既知の性質: staged ファイルだけを測るので、CC>10 の関数 1 つだけの小さなコミットは erosion 1.0 になる。

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BYPASS = '# slop-ok';
const IGNORE_FILE = '.slop-gate-ignore';
const MAX_STDIN = 1024 * 1024;
const TOOL_TIMEOUT_MS = 90_000;
const SCB_CHECK = 'scb-check@0.2.0';
const LIZARD = 'lizard@1.24.0';
const SCB_EXT = new Set(['.py', '.pyw', '.rs', '.js', '.mjs', '.cjs', '.ts', '.cpp', '.cc', '.cxx', '.c++', '.hpp', '.hh', '.hxx']);
const LIZARD_EXT = new Set(['.go', '.rb']);
const HIGH_CC = 10;
const DEFAULT_LIMITS = { verbosityMax: 0.21, erosionMax: 0.48 };

// ponytail-review-gate.js と同じ検出規則。commit のみ対象。
const GIT_RE = /(?:^|[;&|]\s*|\bdo\s+|\bthen\s+)(?:rtk\s+)?git\s+(?:-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))\s+)?(?:[-\w=.]+\s+)*?commit\b/m;

function parseGitOp(cmd) {
  const m = GIT_RE.exec(cmd);
  if (!m) return null;
  return { dir: m[1] || m[2] || m[3] || null };
}

function partition(files) {
  const scb = [];
  const lizard = [];
  for (const f of files) {
    const ext = path.extname(f).toLowerCase();
    if (SCB_EXT.has(ext)) scb.push(f);
    else if (LIZARD_EXT.has(ext)) lizard.push(f);
  }
  return { scb, lizard };
}

function parseScbReport(stdout) {
  let j;
  try {
    j = JSON.parse(stdout);
  } catch {
    return null;
  }
  if (!j || typeof j.verbosity !== 'number') return null;
  return { loc: j.total_loc, flagged: j.verbosity_flagged_loc, totalMass: j.total_mass, highMass: j.high_cc_mass };
}

function splitCsvRow(line) {
  const cells = [];
  let cur = '';
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === ',' && !quoted) {
      cells.push(cur);
      cur = '';
    } else cur += ch;
  }
  cells.push(cur);
  return cells;
}

// lizard --csv: NLOC,CCN,token,PARAM,length,location,file,function,long_name,start,end
function parseLizardCsv(text) {
  const out = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const c = splitCsvRow(line);
    if (c.length < 8) continue;
    out.push({ file: c[6], name: c[7], nloc: Number(c[0]), ccn: Number(c[1]) });
  }
  return out;
}

function parseLizardDuplicates(text) {
  const m = new Map();
  for (const line of text.split('\n')) {
    const hit = /^(.+):(\d+) ~ (\d+)\s*$/.exec(line);
    if (!hit) continue;
    if (!m.has(hit[1])) m.set(hit[1], []);
    m.get(hit[1]).push([Number(hit[2]), Number(hit[3])]);
  }
  return m;
}

// scb-check の total_loc（コメント・空行を除く SLOC）と同じ基準に揃えるための行分類。
// 行頭のコメントだけを除外し、末尾コメント付きの行はコードとして数える。
const COMMENT_SYNTAX = {
  '.go': { line: '//', blockStart: '/*', blockEnd: '*/' },
  '.rb': { line: '#', blockStart: '=begin', blockEnd: '=end' },
};

function slocMask(content, ext) {
  const syn = COMMENT_SYNTAX[ext] || COMMENT_SYNTAX['.go'];
  let inBlock = false;
  return content.split('\n').map((raw) => {
    const line = raw.trim();
    if (inBlock) {
      const end = line.indexOf(syn.blockEnd);
      if (end < 0) return false;
      inBlock = false;
      return line.slice(end + syn.blockEnd.length).trim().length > 0;
    }
    if (!line || line.startsWith(syn.line)) return false;
    if (line.startsWith(syn.blockStart)) {
      const end = line.indexOf(syn.blockEnd, syn.blockStart.length);
      if (end < 0) {
        inBlock = true;
        return false;
      }
      return line.slice(end + syn.blockEnd.length).trim().length > 0;
    }
    return true;
  });
}

function countSloc(content, ext) {
  return slocMask(content, ext).filter(Boolean).length;
}

function countFlaggedLines(content, ranges, ext) {
  const mask = slocMask(content, ext);
  const flagged = new Set();
  for (const [s, e] of ranges) {
    for (let i = s; i <= e && i <= mask.length; i++) if (mask[i - 1]) flagged.add(i);
  }
  return flagged.size;
}

function lizardMetrics(fns, files) {
  let loc = 0;
  let flagged = 0;
  for (const f of files.values()) {
    loc += f.loc;
    flagged += f.flagged;
  }
  let totalMass = 0;
  let highMass = 0;
  const highFns = [];
  for (const fn of fns) {
    const mass = fn.ccn * Math.sqrt(fn.nloc);
    totalMass += mass;
    if (fn.ccn > HIGH_CC) {
      highMass += mass;
      highFns.push(`${fn.name} (CC ${fn.ccn}, ${fn.file})`);
    }
  }
  return { loc, flagged, totalMass, highMass, highFns };
}

function combine(parts) {
  let loc = 0;
  let flagged = 0;
  let totalMass = 0;
  let highMass = 0;
  for (const p of parts) {
    loc += p.loc;
    flagged += p.flagged;
    totalMass += p.totalMass;
    highMass += p.highMass;
  }
  return { verbosity: loc ? flagged / loc : 0, erosion: totalMass ? highMass / totalMass : 0 };
}

function readLimits(env) {
  const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d);
  return {
    verbosityMax: num(env.SLOP_GATE_VERBOSITY_MAX, DEFAULT_LIMITS.verbosityMax),
    erosionMax: num(env.SLOP_GATE_EROSION_MAX, DEFAULT_LIMITS.erosionMax),
  };
}

function decide(metrics, limits) {
  const reasons = [];
  if (metrics.verbosity > limits.verbosityMax) reasons.push(`verbosity ${metrics.verbosity.toFixed(3)} > ${limits.verbosityMax}`);
  if (metrics.erosion > limits.erosionMax) reasons.push(`erosion ${metrics.erosion.toFixed(3)} > ${limits.erosionMax}`);
  return reasons;
}

// ---- 以下は git / 外部ツールに触る部分 ----

function git(root, args, input) {
  return spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', input, timeout: 30_000 });
}

function repoRoot(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// リポジトリ直下の .slop-gate-ignore に書いたパスを計測対象から外す。
// erosion は staged ファイル全体の CC>10 関数を分子に取るため、既存の複雑な関数を
// 抱えたファイルはテスト追加のような小さな変更でも必ず上限を超える。その回避口。
function ignoredPaths(root) {
  try {
    const lines = fs.readFileSync(path.join(root, IGNORE_FILE), 'utf8').split('\n');
    return new Set(lines.map((l) => l.trim()).filter((l) => l && !l.startsWith('#')));
  } catch {
    return new Set();
  }
}

function stagedSourceFiles(root) {
  const r = git(root, ['diff', '--cached', '--name-only', '-z', '--diff-filter=ACMR']);
  if (r.status !== 0) return [];
  const ignored = ignoredPaths(root);
  return r.stdout.split('\0').filter((f) => f && !ignored.has(f));
}

function exportStaged(root, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-gate-'));
  const r = git(root, ['checkout-index', '-z', '--stdin', `--prefix=${tmp}/`], files.join('\0') + '\0');
  if (r.status !== 0) throw new Error(`git checkout-index failed: ${r.stderr.trim()}`);
  return tmp;
}

function uvxPath() {
  const dirs = (process.env.PATH || '').split(path.delimiter);
  dirs.push(path.join(os.homedir(), '.local', 'bin'));
  for (const d of dirs) {
    const p = path.join(d, 'uvx');
    if (d && fs.existsSync(p)) return p;
  }
  return null;
}

function runTool(uvx, args, cwd) {
  const r = spawnSync(uvx, args, { encoding: 'utf8', cwd, timeout: TOOL_TIMEOUT_MS, env: process.env });
  if (r.error) throw new Error(`${args[0]}: ${r.error.message}`);
  return r.stdout || '';
}

function measureScb(uvx, dir) {
  const out = runTool(uvx, [SCB_CHECK, 'check', dir, '--report'], dir);
  const m = parseScbReport(out);
  if (!m) throw new Error(`scb-check の出力を解釈できません: ${out.trim().slice(0, 200)}`);
  return m;
}

function measureLizard(uvx, dir, files) {
  const abs = files.map((f) => path.join(dir, f));
  const fns = parseLizardCsv(runTool(uvx, [LIZARD, '--csv', ...abs], dir)).map((fn) => ({ ...fn, file: path.relative(dir, fn.file) }));
  const dups = parseLizardDuplicates(runTool(uvx, [LIZARD, '-Eduplicate', ...abs], dir));
  const perFile = new Map();
  for (const f of abs) {
    const content = fs.readFileSync(f, 'utf8');
    const ext = path.extname(f).toLowerCase();
    perFile.set(f, { loc: countSloc(content, ext), flagged: countFlaggedLines(content, dups.get(f) || [], ext) });
  }
  return lizardMetrics(fns, perFile);
}

function locDelta(root) {
  const r = git(root, ['diff', '--cached', '--numstat']);
  let added = 0;
  let removed = 0;
  for (const line of r.stdout.split('\n')) {
    const [a, d] = line.split('\t');
    if (/^\d+$/.test(a)) added += Number(a);
    if (/^\d+$/.test(d)) removed += Number(d);
  }
  return { added, removed };
}

function gate(input) {
  const cmd = String(input.tool_input?.command ?? '');
  if (!cmd || cmd.includes(BYPASS)) return 0;
  const hit = parseGitOp(cmd);
  if (!hit) return 0;

  const cwd = input.cwd || process.cwd();
  const root = repoRoot(hit.dir ? path.resolve(cwd, hit.dir) : cwd) || repoRoot(cwd);
  if (!root) return 0;

  const targets = partition(stagedSourceFiles(root));
  if (targets.scb.length + targets.lizard.length === 0) return 0;

  const uvx = uvxPath();
  if (!uvx) {
    console.error('[Hook] slop-gate: uvx が見つからないため計測を省略しました（uv を導入してください）');
    return 0;
  }

  let tmp = null;
  try {
    tmp = exportStaged(root, [...targets.scb, ...targets.lizard]);
    const parts = [];
    let highFns = [];
    if (targets.scb.length) parts.push(measureScb(uvx, tmp));
    if (targets.lizard.length) {
      const m = measureLizard(uvx, tmp, targets.lizard);
      highFns = m.highFns;
      parts.push(m);
    }
    const metrics = combine(parts);
    const limits = readLimits(process.env);
    const reasons = decide(metrics, limits);
    const delta = locDelta(root);
    const summary =
      `verbosity ${metrics.verbosity.toFixed(3)} (max ${limits.verbosityMax}), ` +
      `erosion ${metrics.erosion.toFixed(3)} (max ${limits.erosionMax}), ` +
      `LOC +${delta.added}/-${delta.removed}, files ${targets.scb.length + targets.lizard.length}`;
    if (reasons.length === 0) {
      console.error(`[Hook] slop-gate PASS: ${summary}`);
      return 0;
    }
    console.error(
      `[Hook] BLOCKED: staged ソースが SlopCodeBench の人手リポ基準を超えています（${reasons.join(', ')}）。${summary}。` +
        (highFns.length ? ` CC>10: ${highFns.join('; ')}.` : '') +
        ` 重複と巨大関数を減らしてから再実行してください。ユーザーの明示指示がある場合のみ、コマンド末尾に \`${BYPASS}\` を付けて回避できます。`
    );
    return 2;
  } catch (e) {
    console.error(`[Hook] slop-gate: 計測に失敗したため通します: ${e.message}`);
    return 0;
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function main() {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (d) => {
    if (raw.length < MAX_STDIN) raw += d.substring(0, MAX_STDIN - raw.length);
  });
  process.stdin.on('end', () => {
    let input;
    try {
      input = JSON.parse(raw.replace(/^﻿/, ''));
    } catch {
      process.exit(0);
    }
    process.exit(gate(input));
  });
}

if (require.main === module) main();

module.exports = {
  parseGitOp,
  partition,
  parseScbReport,
  parseLizardCsv,
  parseLizardDuplicates,
  slocMask,
  countSloc,
  countFlaggedLines,
  lizardMetrics,
  combine,
  readLimits,
  decide,
  gate,
};
