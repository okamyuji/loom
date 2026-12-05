#!/usr/bin/env node
'use strict';

// loom の clone（本体の作業ツリー）に reference-transaction hook を複製する。SessionStart で毎回呼ぶ。
// どのセッションもこの作業ツリーの rules/ を読むので、ブランチの切り替えを git 自身に拒ませる。
// リンクにしないのは、hook のファイルを持たない先への checkout がリンク先を先に消し、hook が呼ばれなくなるため。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MARK = '# loom-main-tree-guard';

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

function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

const inside = (base, file) => {
  const rel = path.relative(base, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

// 本体の作業ツリーなら hook の置き場を、それ以外（リンクした worktree、repo の外）なら null を返す。
function hookPath(root) {
  const dirs = revParse(root, '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel');
  if (!dirs || dirs[0] !== dirs[1]) return null;
  const rel = (revParse(root, '--git-path', 'hooks/reference-transaction') || [])[0];
  if (!rel) return null;
  const target = path.resolve(root, rel);
  // 全体設定の core.hooksPath は他の repo と共有なので、そこへ置くと無関係な repo の切り替えまで止める。
  if (![dirs[1], dirs[2], path.resolve(root)].some((base) => inside(base, target))) {
    process.stderr.write(`loom: hook の置き場 ${target} がリポジトリの外なので、main を守る reference-transaction hook を入れませんでした。\n`);
    return null;
  }
  return target;
}

function main() {
  const root = process.argv[2] || process.env.CLAUDE_PLUGIN_ROOT;
  const target = root && hookPath(root);
  if (!target) return;
  const body = readOrNull(path.join(root, 'scripts', 'git-hooks', 'reference-transaction'));
  if (body === null) return;
  const current = readOrNull(target);
  if (current !== null && !current.includes(MARK)) {
    process.stderr.write(`loom: ${target} が既にあるので、main を守る reference-transaction hook を入れませんでした。\n`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, body, { mode: 0o755 });
  fs.chmodSync(target, 0o755);
}

try {
  main();
} catch (e) {
  process.stderr.write(`loom: install-main-tree-guard: ${e.message}\n`);
}
