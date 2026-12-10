#!/usr/bin/env node
// 警告やエラーを抑制するコメントとアノテーションを、コードに新しく書くことを止める（user directive, 2026-12-10, 全プロジェクト）。
// Edit/Write/MultiEdit は書き込む文字列を、git commit は stage した追加行を見る。Bash の sed や heredoc で書いた分は commit で止まる。
// 既にある抑制を消す編集は通す（新しい文字列の印の数が、置き換える前より増えたときだけ止める）。
const { spawnSync } = require('child_process');
const path = require('path');

const MARKERS = [
  /\b(?:eslint|oxlint|biome)-disable\b/,
  /\bbiome-ignore\b/,
  /\bStryker\s+disable\b/,
  /@ts-(?:ignore|expect-error|nocheck)\b/,
  /\b(?:istanbul|c8|v8)\s+ignore\b/,
  /#\s*noqa\b/,
  /#\s*type:\s*ignore\b/,
  /\bpylint:\s*disable\b/,
  /\bnolint(?::|\b)/,
  /#!?\[allow\(/,
  /@SuppressWarnings\b/,
  /@Suppress\(/,
  /\brubocop:disable\b/,
  /\bswiftlint:disable\b/,
  /\bNOSONAR\b/,
  /@phpstan-ignore/,
  /\bshellcheck\s+disable=/,
];

const CODE_EXT = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.rb',
  '.java', '.kt', '.kts', '.swift', '.php', '.cs', '.sh', '.bash', '.zsh', '.dart', '.vue', '.svelte',
]);

// このフック自身とその試験は印を文字列として持つ
const isSelf = (file) => /suppression-gate/.test(path.basename(file));
const isCode = (file) => CODE_EXT.has(path.extname(file).toLowerCase()) && !isSelf(file);

function countMarkers(text) {
  let n = 0;
  for (const line of String(text ?? '').split('\n')) if (MARKERS.some((re) => re.test(line))) n += 1;
  return n;
}

function editsOf(toolName, input) {
  if (toolName === 'Write') return [{ before: '', after: input.content }];
  if (toolName === 'Edit') return [{ before: input.old_string, after: input.new_string }];
  if (toolName === 'MultiEdit') return (input.edits ?? []).map((e) => ({ before: e.old_string, after: e.new_string }));
  return [];
}

// Write は既存のファイルを丸ごと置き換えるので、元のファイルの印の数と比べる
function beforeOfWrite(file) {
  try {
    return require('fs').readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function checkFileEdit(toolName, input) {
  const file = input.file_path ?? '';
  if (!isCode(file)) return null;
  const edits = editsOf(toolName, input);
  const before = toolName === 'Write' ? countMarkers(beforeOfWrite(file)) : edits.reduce((n, e) => n + countMarkers(e.before), 0);
  const after = edits.reduce((n, e) => n + countMarkers(e.after), 0);
  return after > before ? file : null;
}

const COMMIT_RE = /(^|[\s;&|])git\s+(?:-C\s+(\S+)\s+)?commit\b/;

function addedSuppressions(dir) {
  const r = spawnSync('git', ['-C', dir, 'diff', '--cached', '-U0', '--no-color'], { encoding: 'utf8' });
  if (r.status !== 0) return [];
  const hits = [];
  let file = '';
  for (const line of r.stdout.split('\n')) {
    if (line.startsWith('+++ ')) file = line.replace(/^\+\+\+ (b\/)?/, '');
    else if (line.startsWith('+') && isCode(file) && MARKERS.some((re) => re.test(line))) hits.push(`${file}: ${line.slice(1).trim()}`);
  }
  return hits;
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

function decideFileEdit(tool, ti) {
  const file = checkFileEdit(tool, ti);
  return file ? `${file} に警告やエラーを抑制する印（disable、ignore、Stryker disable など）を書こうとしています。` : null;
}

function decideCommit(ti, cwd) {
  const m = COMMIT_RE.exec(String(ti.command ?? ''));
  if (!m) return null;
  const hits = addedSuppressions(m[2] ?? cwd ?? process.cwd());
  return hits.length > 0 ? `stage した変更に抑制の印があります:\n${hits.slice(0, 10).join('\n')}` : null;
}

function decide(input) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  if (FILE_TOOLS.has(tool)) return decideFileEdit(tool, ti);
  return tool === 'Bash' ? decideCommit(ti, input.cwd) : null;
}

module.exports = { decide, countMarkers, isCode };

if (require.main === module) {
  let data = '';
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    let input;
    try {
      input = JSON.parse(data);
    } catch {
      process.exit(0);
    }
    const reason = decide(input);
    if (reason) {
      console.error(
        `[Hook] BLOCKED: ${reason}\n抑制は品質を下げるので禁止です。警告や変異が出る原因のコードを書き直してください` +
          '（順番が要るループは再帰に、並べてよいものは Promise.all に、等価変異は形を変えて生まれないように、生き残る変異は試験で殺す）。',
      );
      process.exit(2);
    }
    process.exit(0);
  });
}
