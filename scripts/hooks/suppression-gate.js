#!/usr/bin/env node
// 警告やエラーを抑制するコメントとアノテーションを、コードに新しく書くことを止める（user directive, 2026-12-10, 全プロジェクト）。
// Edit/Write/MultiEdit は書き込む文字列を、git commit はその commit に入る追加行を見る。Bash の sed や heredoc で書いた分は commit で止まる。
// 既にある抑制を消す編集は通す（新しい文字列の印の数が、置き換える前より増えたときだけ止める）。
const { spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const MARKERS = [
  /\b(?:eslint|oxlint|biome)-disable\b/,
  /\bbiome-ignore\b/,
  /\bstylelint-disable\b/,
  /\bdeno-lint-ignore\b/,
  /\bStryker\s+disable\b/,
  /@ts-(?:ignore|expect-error|nocheck)\b/,
  /\b(?:istanbul|c8|v8)\s+ignore\b/,
  /#\s*(?:\w+:\s*)?noqa\b/,
  /#\s*type:\s*ignore\b/,
  /#\s*pyright:\s*ignore\b/,
  /#\s*mypy:\s*ignore/,
  /#\s*pragma:\s*no\s*cover\b/,
  /#\s*nosec\b/,
  /\bpylint:\s*disable\b/,
  /\bnolint(?::|\b)/i,
  /#!?\[(?:allow|expect)\(/,
  /#pragma\s+warning\s+disable\b/,
  /@SuppressWarnings\b/,
  /@(?:file:)?Suppress\(/,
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
  '.hpp', '.m', '.mm', '.scala', '.ex', '.exs', '.lua', '.pyi', '.css', '.scss', '.less', '.html', '.ps1', '.groovy', '.hs',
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
const PREFIX_WORDS = new Set(['env', 'command', 'sudo', 'time', 'nice', 'nohup', 'exec']);

// 先頭の NAME=value と env などの前置きを飛ばす
function dropPrefix(words) {
  const i = words.findIndex((w) => !/^\w+=/.test(w) && !PREFIX_WORDS.has(w) && !w.startsWith('-'));
  return i < 0 ? [] : words.slice(i);
}

const expandHome = (p) => (p !== undefined && p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

// git のグローバルオプションを飛ばし、サブコマンドとその引数と -C の値を返す
function gitCall(all) {
  const words = dropPrefix(all);
  if (path.basename(words[0] ?? '') !== 'git') return null;
  let dir;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-C') dir = expandHome(words[i + 1]);
    i += GIT_OPTS_WITH_VALUE.has(words[i]) ? 2 : 1;
  }
  return { dir, sub: words[i], args: words.slice(i + 1) };
}

// -a、-i、パスの指定があると、index にまだ無い追跡中のファイルの変更も commit に入る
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

// 同じコマンドの git add が新しく取り込む未追跡のファイルの pathspec。-u は未追跡を取り込まない
function addedPathspecs(adds) {
  return adds
    .filter((c) => !c.args.some((a) => a === '-u' || a === '--update'))
    .map((c) => ({ paths: c.args.filter((a) => !a.startsWith('-')), force: c.args.some((a) => a === '-f' || a === '--force') }));
}

// git と commit の語があるのに git の呼び出しとして読めない区切り（前置き、bash -c、引用符の崩れ）
const SHELLS = new Set(['sh', 'bash', 'zsh']);
function looksLikeCommit(segment) {
  const first = wordsOf(segment)[0] ?? '';
  const prefixed = /^\w+=/.test(first) || PREFIX_WORDS.has(first) || SHELLS.has(path.basename(first));
  return prefixed && /(^|[\s'"/])git\b[\s\S]*\bcommit\b/.test(segment);
}

function commitOf(command) {
  const segments = String(command).split(/[;&|()\n]+/);
  const parsed = segments.map((s) => gitCall(wordsOf(s)));
  const calls = parsed.filter(Boolean);
  const commit = calls.find((c) => c.sub === 'commit');
  if (!commit) return segments.some((s, i) => parsed[i] === null && looksLikeCommit(s)) ? { unreadable: true } : null;
  const adds = calls.filter((c) => c.sub === 'add');
  return { dir: commit.dir, tracked: adds.length > 0 || readsWorkTree(commit.args), untracked: addedPathspecs(adds) };
}

const MAX_DIFF = 256 * 1024 * 1024;

function git(dir, args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: MAX_DIFF });
  return r.error || r.status !== 0 ? null : r.stdout;
}

const namesOf = (out) => out.split('\0').filter(Boolean);

// --name-status -z は「状態 NUL パス」、名前を変えたときだけ「状態 NUL 元 NUL 先」と並ぶ
function changedFiles(out) {
  const parts = namesOf(out);
  const files = [];
  for (let i = 0; i < parts.length; i += parts[i].startsWith('R') ? 3 : 2) {
    files.push(parts[i].startsWith('R') ? { from: parts[i + 1], to: parts[i + 2] } : { to: parts[i + 1] });
  }
  return files;
}

// 追加行は最初の hunk より後にだけある。hunk の無い diff（モードだけの変更など）には追加行が無い
function addedLines(diff) {
  const at = diff.indexOf('\n@@');
  return at < 0 ? [] : diff.slice(at + 1).split('\n').filter((l) => l.startsWith('+'));
}

// diff の見出しのファイル名は空白や引用符で形が変わるので、名前は -z の一覧から取り、ファイルごとに追加行を読む。
// 名前を変えたファイルは元のパスも渡し、移しただけの行を追加と数えない
function trackedHits(top, range) {
  const out = git(top, ['diff', '-M', '--name-status', '-z', '--diff-filter=ACMR', ...range]);
  if (out === null) return null;
  const hits = [];
  for (const { from, to } of changedFiles(out).filter((f) => isCode(f.to, top))) {
    const paths = [from, to].filter(Boolean).map((f) => `:(literal)${f}`);
    const diff = git(top, ['diff', '-M', '--no-ext-diff', '--no-textconv', '-U0', '--no-color', ...range, '--', ...paths]);
    if (diff === null) return null;
    for (const line of addedLines(diff)) if (hasMarker(line)) hits.push(`${to}: ${line.slice(1).trim()}`);
  }
  return hits;
}

function untrackedHits(dir, pathspecs) {
  const hits = [];
  for (const { paths, force } of pathspecs) {
    const list = git(dir, ['ls-files', '--others', ...(force ? [] : ['--exclude-standard']), '-z', '--', ...paths]);
    if (list === null) return null;
    for (const f of namesOf(list).filter((n) => isCode(n, dir))) {
      for (const l of readOrEmpty(path.join(dir, f)).split('\n').filter(hasMarker)) hits.push(`${f}: ${l.trim()}`);
    }
  }
  return hits;
}

// diff の一覧はルートからの相対なのでルートで読む。git add の pathspec はそのコマンドの cwd からの相対なので dir で読む
function addedSuppressions(dir, commit) {
  const top = git(dir, ['rev-parse', '--show-toplevel']);
  if (top === null) return null;
  const hasHead = git(dir, ['rev-parse', '--verify', '-q', 'HEAD']) !== null;
  const tracked = trackedHits(top.trim(), commit.tracked && hasHead ? ['HEAD'] : ['--cached']);
  const untracked = untrackedHits(dir, commit.untracked);
  return tracked === null || untracked === null ? null : [...tracked, ...untracked];
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

function decideFileEdit(tool, ti) {
  const file = checkFileEdit(tool, ti);
  return file ? `${file} に警告やエラーを抑制する印（disable、ignore、Stryker disable など）を書こうとしています。` : null;
}

function decideCommit(ti, cwd) {
  const commit = commitOf(ti.command ?? '');
  if (!commit) return null;
  if (commit.unreadable) return 'commit のコマンドを読めません。前置きや bash -c を付けず、`git [-C <パス>] commit ...` の形で打ってください。';
  const dir = commit.dir ?? cwd ?? process.cwd();
  const hits = addedSuppressions(dir, commit);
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
