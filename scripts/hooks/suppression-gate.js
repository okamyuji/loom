#!/usr/bin/env node
// 警告やエラーを抑制するコメントとアノテーションを、コードに新しく書くことを止める（user directive, 2026-12-10, 全プロジェクト）。
// Edit/Write/MultiEdit は書き込む文字列を、git commit はその commit に入る追加行を見る。Bash の sed や heredoc で書いた分は commit で止まる。
// 既にある抑制を消す編集は通す（新しい文字列の印の数が、置き換える前より増えたときだけ止める）。
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MARKERS = [
  /\b(?:eslint|oxlint|biome)-disable\b/,
  /\bbiome-ignore\b/,
  /\bdeno-lint-ignore\b/,
  /\bStryker\s+disable\b/,
  /@ts-(?:ignore|expect-error|nocheck)\b/,
  /\b(?:istanbul|c8|v8)\s+ignore\b/,
  /#\s*noqa\b/,
  /#\s*type:\s*ignore\b/,
  /#\s*pyright:\s*ignore\b/,
  /#\s*mypy:\s*ignore/,
  /#\s*pragma:\s*no\s*cover\b/,
  /#\s*nosec\b/,
  /\bpylint:\s*disable\b/,
  /\bnolint(?::|\b)/i,
  /#!?\[allow\(/,
  /#pragma\s+warning\s+disable\b/,
  /@SuppressWarnings\b/,
  /@Suppress\(/,
  /\brubocop:disable\b/,
  /\bswiftlint:disable\b/,
  /\bNOSONAR\b/,
  /@phpstan-ignore/,
  /\bphpcs:(?:ignore|disable)\b/,
  /\bshellcheck\s+disable=/,
];

const CODE_EXT = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.rb', '.java', '.kt', '.kts',
  '.swift', '.php', '.cs', '.sh', '.bash', '.zsh', '.dart', '.vue', '.svelte', '.c', '.h', '.cc', '.cpp', '.cxx',
  '.hpp', '.m', '.mm', '.scala', '.ex', '.exs', '.lua',
]);

// このフックの本体と試験は印を文字列として持つ
const SELF = new Set([__filename, path.join(__dirname, '__tests__', 'suppression-gate.test.js')]);
const isCode = (file, base = '') => CODE_EXT.has(path.extname(file).toLowerCase()) && !SELF.has(path.resolve(base, file));
const hasMarker = (line) => MARKERS.some((re) => re.test(line));

function countMarkers(text) {
  return String(text ?? '').split('\n').filter(hasMarker).length;
}

function editsOf(toolName, input) {
  if (toolName === 'Write') return [{ before: '', after: input.content }];
  if (toolName === 'Edit') return [{ before: input.old_string, after: input.new_string }];
  return (input.edits ?? []).map((e) => ({ before: e.old_string, after: e.new_string }));
}

function readOrEmpty(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

// Write は既存のファイルを丸ごと置き換えるので、元のファイルの印の数と比べる
function checkFileEdit(toolName, input) {
  const file = input.file_path ?? '';
  if (!isCode(file)) return null;
  const edits = editsOf(toolName, input);
  const before = toolName === 'Write' ? countMarkers(readOrEmpty(file)) : edits.reduce((n, e) => n + countMarkers(e.before), 0);
  const after = edits.reduce((n, e) => n + countMarkers(e.after), 0);
  return after > before ? file : null;
}

// 引用符の中の空白を区切りとみなさない程度の分割。シェルの完全な解析はしない
function wordsOf(segment) {
  return [...segment.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
}

const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const COMMIT_OPTS_WITH_VALUE = new Set(['-m', '-F', '-C', '-c', '-t', '--author', '--date', '--fixup', '--squash', '--file', '--message', '--template']);

// git のグローバルオプションを飛ばし、サブコマンドとその引数と -C の値を返す
function gitCall(words) {
  if (path.basename(words[0] ?? '') !== 'git') return null;
  let dir;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-C') dir = words[i + 1];
    i += GIT_OPTS_WITH_VALUE.has(words[i]) ? 2 : 1;
  }
  return { dir, sub: words[i], args: words.slice(i + 1) };
}

// -a、-i、パスの指定があると、index にまだ無い変更も commit に入る
function readsWorkTree(args) {
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--all' || a === '--include' || a === '--') return true;
    if (/^-[a-zA-Z]+$/.test(a) && /[ai]/.test(a.replace(/[mFCct].*$/, ''))) return true;
    if (!a.startsWith('-')) return true;
    if (COMMIT_OPTS_WITH_VALUE.has(a) || /^-[a-zA-Z]*[mFCct]$/.test(a)) i += 1;
  }
  return false;
}

function commitOf(command) {
  const calls = String(command).split(/[;&|()\n]+/).map((s) => gitCall(wordsOf(s))).filter(Boolean);
  const commit = calls.find((c) => c.sub === 'commit');
  if (!commit) return null;
  const added = calls.some((c) => c.sub === 'add');
  return { dir: commit.dir, worktree: added || readsWorkTree(commit.args) };
}

const MAX_DIFF = 256 * 1024 * 1024;

function git(dir, args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: MAX_DIFF });
  return r.error || r.status !== 0 ? null : r.stdout;
}

// hunk の中の "+++ " は追加行なので、ファイル名として読まない
function hitsInDiff(diff, dir) {
  const hits = [];
  let file = '';
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) inHunk = false;
    else if (!inHunk && line.startsWith('+++ ')) file = line.replace(/^\+\+\+ (b\/)?/, '');
    else if (line.startsWith('@@')) inHunk = true;
    else if (inHunk && line.startsWith('+') && isCode(file, dir) && hasMarker(line)) hits.push(`${file}: ${line.slice(1).trim()}`);
  }
  return hits;
}

function untrackedHits(dir) {
  const list = git(dir, ['ls-files', '--others', '--exclude-standard', '-z']);
  if (list === null) return null;
  return list.split('\0').filter((f) => f && isCode(f, dir)).flatMap((f) =>
    readOrEmpty(path.join(dir, f)).split('\n').filter(hasMarker).map((l) => `${f}: ${l.trim()}`));
}

function addedSuppressions(dir, worktree) {
  const base = ['diff', '--no-ext-diff', '--no-textconv', '-U0', '--no-color'];
  const hasHead = git(dir, ['rev-parse', '--verify', '-q', 'HEAD']) !== null;
  const diff = git(dir, worktree && hasHead ? [...base, 'HEAD'] : [...base, '--cached']);
  const extra = worktree ? untrackedHits(dir) : [];
  return diff === null || extra === null ? null : [...hitsInDiff(diff, dir), ...extra];
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

function decideFileEdit(tool, ti) {
  const file = checkFileEdit(tool, ti);
  return file ? `${file} に警告やエラーを抑制する印（disable、ignore、Stryker disable など）を書こうとしています。` : null;
}

function decideCommit(ti, cwd) {
  const commit = commitOf(ti.command ?? '');
  if (!commit) return null;
  const dir = commit.dir ?? cwd ?? process.cwd();
  const hits = addedSuppressions(dir, commit.worktree);
  if (hits === null) return `${dir} の差分を読めません。git の状態を確かめてから commit し直してください。`;
  return hits.length > 0 ? `commit に入る変更に抑制の印があります:\n${hits.slice(0, 10).join('\n')}` : null;
}

function decide(input) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  if (FILE_TOOLS.has(tool)) return decideFileEdit(tool, ti);
  return tool === 'Bash' ? decideCommit(ti, input.cwd) : null;
}

module.exports = { decide, commitOf, countMarkers, isCode };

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
