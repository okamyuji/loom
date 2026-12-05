#!/usr/bin/env node
// PreToolUse(Bash): loom の本体の作業ツリーで main 以外へブランチを切り替える操作と、main 以外での commit を止め、worktree へ案内する。
// ~/.claude/CLAUDE.md は本体の作業ツリーの rules/ を直接読み、hook もこの作業ツリーからその場で動く（directory 型の marketplace の相対パス）。
// そのため、1つのセッションが切り替えると、このPCの全セッションの規則と hook が変わる。
// 2026-12-05 に、別のセッションの切り替えで、あるセッションのコミットが他人のブランチに載った。
// shortcut: コマンドの文字列を読むので、--git-dir、GIT_DIR、alias、バックスラッシュで隠した形は見ない。事故で打つ形に限って塞ぐ。
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { matchGit } = require('./lib/git-cmd.js');

const DEFAULT_BRANCH = 'main';
const VERBS = 'checkout|switch|commit|rebase|branch';
const DIR_TOKEN = String.raw`"[^"]*"|'[^']*'|[^\s;&|()'"]+`;
// 呼び出しの中の区切りは空白とタブだけ。改行は次のコマンドの始まりなので、引数として読まない。
const ARGS = String.raw`((?:[ \t]+[A-Za-z0-9._/@=:+-]+)*)`;
// 1つの git の呼び出しだけのコマンド。
const SINGLE = new RegExp(String.raw`^\s*(?:rtk[ \t]+)?git(?:[ \t]+-C[ \t]+(${DIR_TOKEN}))?[ \t]+(${VERBS})${ARGS}\s*$`);
// 複数のコマンドの中の git の呼び出し。引数は、コマンドをつなぐ文字か引用符か改行の手前まで読む。
const SEGMENT = new RegExp(String.raw`(?:^|[\s;&|('"])git(?:[ \t]+-C[ \t]+(${DIR_TOKEN}))?[ \t]+(${VERBS})${ARGS}[ \t]*(?=$|[\n;&|)'"])`, 'g');
const GIT_CALL = /(?:^|[\s;&|('"])git\s/g;
// 作業ツリーを移る語の後ろのパス。`bash -c '...'` の中も読む。
const DIR_WORD = new RegExp(String.raw`(?:^|[\s;&|('"])(-C|cd|pushd)\s+(${DIR_TOKEN})`, 'g');
// ブランチを作らず、今のブランチも変えない旗。
const SAFE_FLAGS = new Set(['-f', '--force', '--discard-changes', '-q', '--quiet', '-m', '--merge']);

function gitOut(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// 呼び出しと候補の組ごとに git を起動すると、hook の打ち切り（10秒）を超えるので、ディレクトリごとに覚える。
const branchCache = new Map();
function loomMainTreeBranch(dir) {
  if (!branchCache.has(dir)) branchCache.set(dir, readLoomMainTreeBranch(dir));
  return branchCache.get(dir);
}

// loom の本体の作業ツリーなら、開いているブランチ名（detached なら空文字）を返す。そうでなければ null。
function readLoomMainTreeBranch(dir) {
  const out = gitOut(dir, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel']);
  if (!out) return null;
  const [gitDir, commonDir, top] = out.split('\n');
  if (gitDir !== commonDir) return null;
  try {
    if (JSON.parse(fs.readFileSync(path.join(top, '.claude-plugin', 'plugin.json'), 'utf8')).name !== 'loom') return null;
  } catch {
    return null;
  }
  return gitOut(dir, ['branch', '--show-current']);
}

// checkout で、実在するファイルで、同じ名前のローカルブランチが無いなら、ファイルを戻す操作と読む（git の曖昧さの判定と同じ向き）。
function isRestorablePath(dir, arg) {
  return dir !== null && fs.existsSync(path.join(dir, arg)) && gitOut(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${arg}`]) === null;
}

// checkout と switch が作業ツリーのブランチを変えないなら true。
// `--` の後ろにパスがあればファイルを戻す操作。`git checkout x --` のように末尾の `--` は、前の語をブランチとして読ませる。
function keepsMain(dir, verb, args) {
  const sep = args.indexOf('--');
  const pre = sep === -1 ? args : args.slice(0, sep);
  if (pre.some((a) => a.startsWith('-') && !SAFE_FLAGS.has(a))) return false;
  if (sep !== -1 && sep < args.length - 1) return true;
  const positional = pre.filter((a) => !a.startsWith('-'));
  if (positional[0] === DEFAULT_BRANCH) return true;
  return sep === -1 && verb === 'checkout' && positional.every((a) => isRestorablePath(dir, a));
}

// rebase は2つ目の位置引数（--onto の値を除く）のブランチへ移る。--root の形（1つ目が移る先）は見ない。
function rebaseSwitches(args) {
  const rest = args.filter((a, i) => a !== '--onto' && args[i - 1] !== '--onto');
  return rest.filter((a) => !a.startsWith('-')).length >= 2;
}

// 本体の作業ツリー（開いているブランチは branch、読めない場所なら dir は null）で、この操作が問題なら理由を返す。
function verdict(dir, branch, verb, args) {
  if (verb === 'commit') {
    return branch === null || branch === DEFAULT_BRANCH ? null : `main 以外（${branch || 'detached'}）を開いた本体の作業ツリーでの commit`;
  }
  const bad =
    verb === 'branch' ? args.some((a) => ['-m', '-M', '--move'].includes(a))
      : verb === 'rebase' ? rebaseSwitches(args)
        : !keepsMain(dir, verb, args);
  return bad ? `本体の作業ツリーでの git ${verb} ${args.join(' ')}` : null;
}

const VAR = /\$(?:\{([A-Za-z_]\w*)\}|([A-Za-z_]\w*))/g;
const ASSIGN = /(?:^|[\s;&|('"])([A-Za-z_]\w*)=("[^"]*"|'[^']*'|[^\s;&|()'"]+)/g;

function expandVars(text, vars) {
  return text.replace(VAR, (all, a, b) => (vars[a || b] === undefined ? all : vars[a || b]));
}

// 環境変数と、コマンドの中の代入（`S=/path;`）。代入の値は、それより前の値で展開する。
function varsOf(cmd) {
  const vars = { ...process.env };
  for (const m of cmd.matchAll(ASSIGN)) vars[m[1]] = expandVars(m[2].replace(/^(["'])(.*)\1$/, '$2'), vars);
  return vars;
}

// 変数と ~ を展開し、引用符を外す。中身の分からない変数が残れば null（移る先を読めない）。
function expandDir(word, base, vars) {
  const w = expandVars(word.replace(/^(["'])(.*)\1$/, '$2'), vars);
  if (w.includes('$')) return null;
  const home = w === '~' || w.startsWith('~/') ? path.join(os.homedir(), w.slice(1)) : w;
  return path.resolve(base, home);
}

// 移る先の候補。cwd と、-C、cd、pushd の後ろのパス。cd を重ねた先も読む。読めない値があれば unknown を立てる。
function candidates(cmd, cwd) {
  const base = cwd || process.cwd();
  const dirs = [base];
  let unknown = false;
  let here = base;
  const vars = varsOf(cmd);
  for (const m of cmd.matchAll(DIR_WORD)) {
    const fromCwd = expandDir(m[2], base, vars);
    if (fromCwd === null) { unknown = true; continue; }
    const fromHere = expandDir(m[2], here, vars);
    dirs.push(fromCwd, fromHere);
    if (m[1] !== '-C') here = fromHere;
  }
  return { dirs: [...new Set(dirs)], unknown };
}

// 1つの git の呼び出しの移る先。-C の値が読めなければ unknown。
function singleDirs(single, cwd) {
  const base = cwd || process.cwd();
  const d = single[1] ? expandDir(single[1], base, process.env) : base;
  return d === null ? { dirs: [], unknown: true } : { dirs: [d], unknown: false };
}

// 1つの git の呼び出しを判定する。移る先を読めないときは、本体の作業ツリーと見なす（commit は今のブランチを読めないので通す）。
function judgeCall({ dirs, unknown }, verb, rawArgs) {
  const args = rawArgs.trim() ? rawArgs.trim().split(/\s+/) : [];
  for (const d of dirs) {
    const b = loomMainTreeBranch(d);
    if (b !== null) return verdict(d, b, verb, args);
  }
  return unknown ? verdict(null, null, verb, args) : null;
}

// 動詞と引数を読めない git の呼び出しが、本体の作業ツリーに届くなら止める。
function judgeUnparsed(cmd, cwd, verb) {
  for (const d of candidates(cmd, cwd).dirs) {
    const b = loomMainTreeBranch(d);
    if (b !== null && !(verb === 'commit' && b === DEFAULT_BRANCH)) return `本体の作業ツリーに届く、形の読めない git ${verb}`;
  }
  return null;
}

function judge(cmd, cwd) {
  const m = matchGit(cmd, VERBS);
  if (!m) return null;
  const single = SINGLE.exec(cmd);
  if (single) return judgeCall(singleDirs(single, cwd), single[2], single[3]);
  const segs = [...cmd.matchAll(SEGMENT)];
  const where = candidates(cmd, cwd);
  for (const s of segs) {
    const r = judgeCall(where, s[2], s[3]);
    if (r) return r;
  }
  // 読めた呼び出しより git の語が多ければ、読めなかった呼び出しがある。
  return segs.length < (cmd.match(GIT_CALL) || []).length ? judgeUnparsed(cmd, cwd, m[4]) : null;
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const reason = judge(input?.tool_input?.command || '', input?.cwd);
  if (!reason) return;
  process.stderr.write(
    `[Hook] BLOCKED: loom の本体の作業ツリーは main のままにします（${reason}）。` +
    'このPCの全セッションが、本体の作業ツリーの rules/ を規則として読み、hook もそこから動かすためです。' +
    'ブランチの作業は worktree で行ってください。例 `git -C <loom> worktree add -b <ブランチ> <loom>/.claude/worktrees/<名前> origin/main`。' +
    '本体の作業ツリーが main 以外を開いていたら、そのブランチで作業中のセッションが無いことを確かめてから `git switch main` で戻します。' +
    'この門が止めたときは、`git -C <絶対パス> switch main` のように、1つの git の呼び出しで打ち直してください。\n',
  );
  process.exitCode = 2;
}

if (require.main === module) main();

module.exports = { judge };
