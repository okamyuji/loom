#!/usr/bin/env node
// 警告やエラーを抑制するコメントとアノテーションを、コードに新しく書くことを止める（user directive, 2026-12-10, 全プロジェクト）。
// Edit/Write/MultiEdit は書いた後のファイルを、git commit はその commit に入る変更を見る。Bash の sed や heredoc で書いた分は commit で止まる。
// 既にある抑制を消したり動かしたりする変更は通す（ファイルごとに、どれかの種類の印の出現数が増えたときだけ止める）。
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
  /\bnolint(?:nextline|begin|end)?(?::|\b)/i,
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
const GLOBAL_MARKERS = MARKERS.map((re) => new RegExp(re.source, `${re.flags}g`));

const CODE_EXT = new Set([
  '.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.py', '.go', '.rs', '.rb', '.java', '.kt', '.kts',
  '.swift', '.php', '.cs', '.sh', '.bash', '.zsh', '.dart', '.vue', '.svelte', '.c', '.h', '.cc', '.cpp', '.cxx',
  '.hpp', '.m', '.mm', '.scala', '.ex', '.exs', '.lua', '.pyi', '.css', '.scss', '.less', '.html', '.ps1', '.groovy', '.hs',
]);

// このフックの本体と試験は印を文字列として持つ
const SELF = new Set([__filename, path.join(__dirname, '__tests__', 'suppression-gate.test.js')]);
const isCode = (file, base = '') => CODE_EXT.has(path.extname(file).toLowerCase()) && !SELF.has(path.resolve(base, file));
const hasMarker = (line) => MARKERS.some((re) => re.test(line));

// 1 行に 2 つ目の印を足す変更も、別の種類の印への入れ替えも見逃さないよう、種類ごとに出現を数える
const kindCounts = (text) => GLOBAL_MARKERS.map((re) => (String(text ?? '').match(re) ?? []).length);

function addsMarker(before, after) {
  const was = kindCounts(before);
  return kindCounts(after).some((n, i) => n > was[i]);
}

function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function editsOf(toolName, input) {
  if (toolName === 'Edit') return [{ before: input.old_string ?? '', after: input.new_string ?? '', all: input.replace_all === true }];
  return (input.edits ?? []).map((e) => ({ before: e.old_string ?? '', after: e.new_string ?? '', all: e.replace_all === true }));
}

// Edit は語の一部も置き換えるので、書いた後のファイルを作って比べる。置き換え元が見つからなければ null
function applyEdits(text, edits) {
  let out = text;
  for (const e of edits) {
    if (e.before === '' || !out.includes(e.before)) return null;
    out = e.all ? out.split(e.before).join(e.after) : out.replace(e.before, () => e.after);
  }
  return out;
}

// 書いた後のファイルを作れないとき（新しいファイル、置き換え元が無い）は、置き換える文字列どうしで比べる
function textsOf(toolName, input, current) {
  if (toolName === 'Write') return { before: current ?? '', after: input.content };
  const edits = editsOf(toolName, input);
  const result = current === null ? null : applyEdits(current, edits);
  if (result !== null) return { before: current, after: result };
  return { before: edits.map((e) => e.before).join('\n'), after: edits.map((e) => e.after).join('\n') };
}

function checkFileEdit(toolName, input) {
  const file = input.file_path ?? '';
  if (!isCode(file)) return null;
  const { before, after } = textsOf(toolName, input, readOrNull(file));
  return addsMarker(before, after) ? file : null;
}

// 引用符の中の空白を区切りとみなさず、引用符は外す程度の分割。シェルの完全な解析はしない
function wordsOf(segment) {
  return (segment.match(/(?:[^\s"']|"[^"]*"|'[^']*')+/g) ?? []).map((w) => w.replace(/"([^"]*)"|'([^']*)'/g, '$1$2'));
}

const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
// 読むリポジトリや index を別の場所へ向ける指定。このフックはその先を追わない
const REDIRECTS = /^--(?:git-dir|work-tree|namespace)\b/;
const COMMIT_OPTS_WITH_VALUE = new Set([
  '-m', '-F', '-C', '-c', '-t', '--author', '--date', '--fixup', '--squash', '--file', '--message', '--template',
  '--trailer', '--cleanup', '--reuse-message', '--reedit-message', '--pathspec-from-file',
]);
const PREFIX_WORDS = new Set(['env', 'command', 'sudo', 'time', 'nice', 'nohup', 'exec']);
const SHELLS = new Set(['sh', 'bash', 'zsh']);

// rtk の hook が git を rtk git や rtk proxy git に書き換える。rtk は読む先を変えないので、前置きとは数えない
const skipRtk = (words) => (words[0] === 'rtk' ? words.slice(words[1] === 'proxy' ? 2 : 1) : words);

// 先頭の NAME=value と env などの前置きを飛ばし、飛ばしたかどうかも返す
function dropPrefix(all) {
  const words = skipRtk(all);
  const i = words.findIndex((w) => !/^\w+=/.test(w) && !PREFIX_WORDS.has(w) && !w.startsWith('-'));
  return { words: i < 0 ? [] : words.slice(i), prefixed: i > 0 };
}

const expandHome = (p) => (p !== undefined && p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

// git のグローバルオプションを飛ばし、サブコマンドとその引数と -C の値を返す。
// 前置き（GIT_DIR= などの環境変数を含む）や --git-dir は読む先を変えうるので unsafe とする
function gitCall(all) {
  const { words, prefixed } = dropPrefix(all);
  if (path.basename(words[0] ?? '') !== 'git') return null;
  let dir;
  let redirected = false;
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) {
    if (words[i] === '-C') dir = expandHome(words[i + 1]);
    redirected ||= REDIRECTS.test(words[i]);
    i += GIT_OPTS_WITH_VALUE.has(words[i]) ? 2 : 1;
  }
  return { dir, sub: words[i], args: words.slice(i + 1), unsafe: prefixed || redirected };
}

// 前置きの後ろで git の語に commit の語が続く（env -u X のように前置きの値を飛ばせない形）
function prefixedCommit(words) {
  const at = words.findIndex((w) => path.basename(w) === 'git');
  return dropPrefix(words).prefixed && at >= 0 && words.slice(at + 1).includes('commit');
}

// sh -c '... git commit ...' は中身を読まないので、読めない形として扱う
function shellCommit(words) {
  const at = words.indexOf('-c');
  return SHELLS.has(path.basename(words[0] ?? '')) && at > 0 && /\bgit\b[\s\S]*\bcommit\b/.test(words[at + 1] ?? '');
}

// -a、-i、-p とファイルに書いたパスの指定は、index にまだ無い追跡中のファイルの変更を、どれだけでも commit に入れうる
const WORK_TREE_OPTS = ['--all', '--include', '--patch', '--pathspec-from-file'];

// git は長いオプションの省略形（--pathspec-from など）も受け付けるので、前方一致で見る。
// 曖昧な省略形は git が止めるので、ここで多めに当たっても commit は通らない
function isWorkTreeOpt(a) {
  const name = a.split('=')[0];
  return name.length > 3 && name.startsWith('--') && WORK_TREE_OPTS.some((o) => o.startsWith(name));
}

const isWorkTreeShort = (a) => /^-[a-zA-Z]+$/.test(a) && /[aip]/.test(a.replace(/[mFCct].*$/, ''));
const takesValue = (a) => COMMIT_OPTS_WITH_VALUE.has(a) || /^-[a-zA-Z]*[mFCct]$/.test(a);

// commit の引数から、作業ツリー全体を読む指定と、パスの指定を取り出す
function scanArgs(args) {
  const paths = [];
  let whole = false;
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--') return { whole, paths: [...paths, ...args.slice(i + 1)] };
    if (isWorkTreeOpt(a) || isWorkTreeShort(a)) whole = true;
    else if (!a.startsWith('-')) paths.push(a);
    else if (takesValue(a)) i += 1;
  }
  return { whole, paths };
}

// 同じコマンドの git add が新しく取り込む未追跡のファイルの pathspec。-u は未追跡を取り込まない
function addedPathspecs(adds) {
  return adds
    .filter((c) => !c.args.some((a) => a === '-u' || a === '--update'))
    .map((c) => ({ paths: c.args.filter((a) => !a.startsWith('-')), force: c.args.some((a) => a === '-f' || a === '--force') }));
}

// パスだけを指定した commit は、index に関係なくそのパスの作業ツリーの中身だけを入れる
function commitOf(command) {
  // 引用符の中の ; & | ( ) はメッセージの文字なので、引用符の外でだけ区切る
  const segments = (String(command).match(/(?:"[^"]*"|'[^']*'|[^;&|()\n"']|["'])+/g) ?? []).map(wordsOf);
  const calls = segments.map(gitCall).filter(Boolean);
  const commit = calls.find((c) => c.sub === 'commit');
  if (commit?.unsafe || segments.some((w) => prefixedCommit(w) || shellCommit(dropPrefix(w).words))) return { unreadable: true };
  if (!commit) return null;
  const adds = calls.filter((c) => c.sub === 'add');
  const { whole, paths } = scanArgs(commit.args);
  const onlyPaths = adds.length === 0 && !whole ? paths : [];
  return { dir: commit.dir, tracked: adds.length > 0 || whole || paths.length > 0, paths: onlyPaths, untracked: addedPathspecs(adds) };
}

const MAX_DIFF = 256 * 1024 * 1024;
// hook の timeout（hooks.json の 30 秒）で打ち切られると、判定が無いまま commit が通る。その前に自分で止める
const SCAN_BUDGET_MS = 25_000;

function git(dir, args, deadline, input) {
  const timeout = deadline - Date.now();
  if (timeout <= 0) return null;
  const r = spawnSync('git', ['-C', dir, '-c', 'core.quotePath=false', ...args], { encoding: 'utf8', maxBuffer: MAX_DIFF, timeout, input });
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

// 足した行と消した行は最初の hunk より後にだけある。hunk の無い diff（モードだけの変更など）には無い
function changedLines(block, sign) {
  const at = block.indexOf('\n@@');
  return at < 0 ? [] : block.slice(at + 1).split('\n').filter((l) => l.startsWith(sign));
}

function fileHits(to, block) {
  const added = changedLines(block, '+');
  const removed = changedLines(block, '-');
  if (!addsMarker(removed.join('\n'), added.join('\n'))) return [];
  return added.filter(hasMarker).map((l) => `${to}: ${l.slice(1).trim()}`);
}

// diff は 1 回だけ取り、ファイルの区切りで分ける。見出しのファイル名は空白や引用符で形が変わるので、
// 名前は同じ条件の -z の一覧から同じ順で当てる。-diff の属性で binary 扱いのコードも --text で行として読む。
// 移しただけや字下げだけの印は、消した印と相殺する。
// pathspec は :(top) などの書き方を持つので、手を加えずコマンドの cwd で git に解かせる。出力のパスはどこで走らせてもルートからの相対
function trackedHits(top, dir, range, pathspecs, deadline) {
  const opts = ['-M', '--diff-filter=ACMR', ...range, ...(pathspecs.length > 0 ? ['--', ...pathspecs] : [])];
  const names = git(dir, ['diff', '--name-status', '-z', ...opts], deadline);
  const diff = git(dir, ['diff', '--text', '--no-ext-diff', '--no-textconv', '-U0', '--no-color', ...opts], deadline);
  if (names === null || diff === null) return null;
  const files = changedFiles(names);
  const blocks = diff.split(/\n(?=diff --git )/).filter((block) => block.startsWith('diff --git '));
  if (blocks.length !== files.length) return null;
  return files.flatMap(({ to }, i) => (isCode(to, top) ? fileHits(to, blocks[i]) : []));
}

function untrackedHits(dir, pathspecs, deadline) {
  const hits = [];
  for (const { paths, force } of pathspecs) {
    const list = git(dir, ['ls-files', '--others', ...(force ? [] : ['--exclude-standard']), '-z', '--', ...paths], deadline);
    if (list === null) return null;
    for (const f of namesOf(list).filter((n) => isCode(n, dir))) {
      for (const l of (readOrNull(path.join(dir, f)) ?? '').split('\n').filter(hasMarker)) hits.push(`${f}: ${l.trim()}`);
    }
  }
  return hits;
}

// 作業ツリーを読む commit は HEAD と、HEAD の無い最初の commit は空の tree と比べる。そうでなければ index を読む
function rangeOf(dir, commit, deadline) {
  if (!commit.tracked) return ['--cached'];
  if (git(dir, ['rev-parse', '--verify', '-q', 'HEAD'], deadline) !== null) return ['HEAD'];
  const empty = git(dir, ['hash-object', '-t', 'tree', '--stdin'], deadline, '');
  return empty === null ? null : [empty.trim()];
}

// git add と commit の pathspec はそのコマンドの cwd からの相対なので dir で解く。コードかどうかはルートからのパスで決める
function addedSuppressions(dir, commit, deadline) {
  const top = git(dir, ['rev-parse', '--show-toplevel'], deadline);
  const range = rangeOf(dir, commit, deadline);
  if (top === null || range === null) return null;
  const tracked = trackedHits(top.trim(), dir, range, commit.paths, deadline);
  const untracked = untrackedHits(dir, commit.untracked, deadline);
  return tracked === null || untracked === null ? null : [...tracked, ...untracked];
}

const FILE_TOOLS = new Set(['Edit', 'Write', 'MultiEdit']);

function decideFileEdit(tool, ti) {
  const file = checkFileEdit(tool, ti);
  return file ? `${file} に警告やエラーを抑制する印（disable、ignore、Stryker disable など）を書こうとしています。` : null;
}

function decideCommit(ti, cwd, budgetMs) {
  const commit = commitOf(ti.command ?? '');
  if (!commit) return null;
  if (commit.unreadable) return 'commit のコマンドを読めません。前置き、環境変数、--git-dir、bash -c を付けず、`git [-C <パス>] commit ...` の形で打ってください。';
  const dir = path.resolve(cwd ?? process.cwd(), commit.dir ?? '.');
  const hits = addedSuppressions(dir, commit, Date.now() + budgetMs);
  if (hits === null) return `${dir} の差分を読めません（git の失敗か、${budgetMs / 1000} 秒の時間切れ）。git の状態を確かめてから commit し直してください。`;
  return hits.length > 0 ? `commit に入る変更に抑制の印があります:\n${hits.slice(0, 10).join('\n')}` : null;
}

function decide(input, { budgetMs = SCAN_BUDGET_MS } = {}) {
  const tool = input.tool_name ?? '';
  const ti = input.tool_input ?? {};
  if (FILE_TOOLS.has(tool)) return decideFileEdit(tool, ti);
  return tool === 'Bash' ? decideCommit(ti, input.cwd, budgetMs) : null;
}

module.exports = { decide, commitOf, isCode };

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
