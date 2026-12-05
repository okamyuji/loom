#!/usr/bin/env node
// PreToolUse(Bash): loom の本体の作業ツリーで main 以外へブランチを切り替える操作と、main 以外での commit を止め、worktree へ案内する。
// ~/.claude/CLAUDE.md は本体の作業ツリーの rules/ を直接読むので、1つのセッションが切り替えると、このPCの全セッションの規則が変わる。
// 2026-12-05 に、別のセッションの切り替えで、あるセッションのコミットが他人のブランチに載った。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { matchGit } = require('./lib/git-cmd.js');

const DEFAULT_BRANCH = 'main';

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

// main へ戻る切り替え（`git checkout main <path>` を含む）、ファイルを戻す checkout（`--` を含む）、引数なしは作業ツリーのブランチを変えない。
function keepsMain(args) {
  return args.length === 0 || args.includes('--') || args[0] === DEFAULT_BRANCH;
}

function judge(cmd, cwd) {
  const m = matchGit(cmd, 'checkout|switch|commit');
  if (!m) return null;
  // shortcut: -C が無ければ cwd を対象にする。`cd <dir> && git switch` の dir は読まない。commit はほかの門がこの形に絞っている。
  const branch = loomMainTreeBranch(m[3] || cwd);
  if (branch === null) return null;
  const verb = m[4];
  if (verb === 'commit') return branch === DEFAULT_BRANCH ? null : `main 以外（${branch || 'detached'}）を開いた本体の作業ツリーでの commit`;
  const words = cmd.trim().split(/\s+/);
  const args = words.slice(words.indexOf(verb) + 1);
  return keepsMain(args) ? null : `本体の作業ツリーでの git ${verb} ${args.join(' ')}`;
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const reason = judge(input?.tool_input?.command || '', input?.cwd);
  if (!reason) return;
  process.stderr.write(
    `[Hook] BLOCKED: loom の本体の作業ツリーは main のままにします（${reason}）。` +
    'このPCの全セッションが、本体の作業ツリーの rules/ を規則として読むためです。' +
    'ブランチの作業は worktree で行ってください。例 `git -C <loom> worktree add -b <ブランチ> <loom>/.claude/worktrees/<名前> origin/main`。' +
    '本体の作業ツリーが main 以外を開いていたら、そのブランチで作業中のセッションが無いことを確かめてから `git switch main` で戻します。\n',
  );
  process.exitCode = 2;
}

if (require.main === module) main();

module.exports = { judge };
