#!/usr/bin/env node
// PreToolUse(Bash): loom の本体の作業ツリーで main 以外へブランチを切り替える操作と、main 以外での commit を止め、worktree へ案内する。
// ~/.claude/CLAUDE.md は本体の作業ツリーの rules/ を直接読み、hook もこの作業ツリーからその場で動く（directory 型の marketplace の相対パス）。
// そのため、1つのセッションが切り替えると、このPCの全セッションの規則と hook が変わる。
// 2026-12-05 に、別のセッションの切り替えで、あるセッションのコミットが他人のブランチに載った。
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { matchGit } = require('./lib/git-cmd.js');

const DEFAULT_BRANCH = 'main';
// 1つの git の呼び出しで、-C の値が裸の絶対パスの形。これ以外は対象を読めないので、止める側に倒す。
const SIMPLE = /^\s*(?:rtk\s+)?git(?:\s+-C\s+(\/[A-Za-z0-9._/-]+))?\s+(checkout|switch|commit)(?:\s+([A-Za-z0-9._/@=:+-]+(?:\s+[A-Za-z0-9._/@=:+-]+)*))?\s*$/;
// 作業ツリーを移る語の後ろのパス。引用符を含む。
const DIR_WORD = /(?:^|[\s;&|(])(?:-C|cd|pushd)\s+("[^"]*"|'[^']*'|[^\s;&|()]+)/g;
// ブランチを作らず、今のブランチも変えない旗。
const SAFE_FLAGS = new Set(['-f', '--force', '--discard-changes', '-q', '--quiet', '-m', '--merge']);

function gitOut(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// loom の本体の作業ツリーなら、開いているブランチ名（detached なら空文字）を返す。そうでなければ null。
function loomMainTreeBranch(dir) {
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
  return fs.existsSync(path.join(dir, arg)) && gitOut(dir, ['rev-parse', '--verify', '--quiet', `refs/heads/${arg}`]) === null;
}

// 作業ツリーのブランチを変えないなら true。
// `--` の後ろにパスがあればファイルを戻す操作。`git checkout feature --` のように後ろが空なら、前の引数で切り替える。
function keepsMain(dir, verb, args) {
  const sep = args.indexOf('--');
  const restoresPaths = sep !== -1 && sep < args.length - 1;
  const pre = sep === -1 ? args : args.slice(0, sep);
  if (pre.some((a) => a.startsWith('-') && !SAFE_FLAGS.has(a))) return false;
  if (restoresPaths) return true;
  const positional = pre.filter((a) => !a.startsWith('-'));
  if (positional[0] === DEFAULT_BRANCH) return true;
  return verb === 'checkout' && positional.every((a) => isRestorablePath(dir, a));
}

function expandDir(word, cwd) {
  const w = word.replace(/^(["'])(.*)\1$/, '$2');
  const home = w === '~' || w.startsWith('~/') ? path.join(os.homedir(), w.slice(1)) : w;
  return path.resolve(cwd || process.cwd(), home);
}

// 形の読めないコマンドで、移る先の候補（cwd と、-C、cd、pushd の後ろのパス）のどれかが本体の作業ツリーなら、そのブランチを返す。
function anyLoomMainTree(cmd, cwd) {
  const dirs = [cwd, ...[...cmd.matchAll(DIR_WORD)].map((m) => expandDir(m[1], cwd))].filter(Boolean);
  for (const d of dirs) {
    const b = loomMainTreeBranch(d);
    if (b !== null) return b;
  }
  return null;
}

// shortcut: 相対パスは cwd から解く。`cd a && git -C b` のように移動を重ねた先は読まない。止める側の候補を足すだけなので、誤検知の向きに倒れる。
function judgeUnparsed(cmd, cwd, verb) {
  const branch = anyLoomMainTree(cmd, cwd);
  if (branch === null || (verb === 'commit' && branch === DEFAULT_BRANCH)) return null;
  return `本体の作業ツリーに届く、形の読めない git ${verb}`;
}

function judge(cmd, cwd) {
  const m = matchGit(cmd, 'checkout|switch|commit');
  if (!m) return null;
  const s = SIMPLE.exec(cmd);
  if (!s) return judgeUnparsed(cmd, cwd, m[4]);
  const dir = s[1] || cwd;
  const branch = loomMainTreeBranch(dir);
  if (branch === null) return null;
  const verb = s[2];
  if (verb === 'commit') return branch === DEFAULT_BRANCH ? null : `main 以外（${branch || 'detached'}）を開いた本体の作業ツリーでの commit`;
  const args = s[3] ? s[3].split(/\s+/) : [];
  return keepsMain(dir, verb, args) ? null : `本体の作業ツリーでの git ${verb} ${args.join(' ')}`;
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
    '本体の作業ツリーが main 以外を開いていたら、そのブランチで作業中のセッションが無いことを確かめてから `git switch main` で戻します。\n',
  );
  process.exitCode = 2;
}

if (require.main === module) main();

module.exports = { judge };
