#!/usr/bin/env node
'use strict';

// loom の clone（本体の作業ツリー）に reference-transaction hook をリンクする。SessionStart で毎回呼ぶ。
// どのセッションもこの作業ツリーの rules/ を読むので、ブランチの切り替えを git 自身に拒ませる。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function revParse(root, ...args) {
  try {
    return execFileSync('git', ['-C', root, 'rev-parse', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim().split('\n');
  } catch {
    return null;
  }
}

// 無ければ null、リンクならその先、ほかのファイルなら空文字を返す。
function linkTarget(file) {
  try {
    return fs.lstatSync(file).isSymbolicLink() ? fs.readlinkSync(file) : '';
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// 本体の作業ツリーなら hook の置き場を、それ以外（リンクした worktree、repo の外）なら null を返す。
function hookPath(root) {
  const dirs = revParse(root, '--path-format=absolute', '--git-dir', '--git-common-dir');
  if (!dirs || dirs[0] !== dirs[1]) return null;
  // absolute 形式はリンクをたどってリンク先を返すので、相対で受けて root から解決する。
  const rel = (revParse(root, '--git-path', 'hooks/reference-transaction') || [])[0];
  return rel ? path.resolve(root, rel) : null;
}

function main() {
  const root = process.argv[2] || process.env.CLAUDE_PLUGIN_ROOT;
  const target = root && hookPath(root);
  if (!target) return;
  const src = path.join(root, 'scripts', 'git-hooks', 'reference-transaction');
  const current = linkTarget(target);
  if (current === src) return;
  if (current !== null) {
    process.stderr.write(`loom: ${target} が既にあるので、main を守る reference-transaction hook を入れませんでした。\n`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.symlinkSync(src, target);
}

try {
  main();
} catch (e) {
  process.stderr.write(`loom: install-main-tree-guard: ${e.message}\n`);
}
