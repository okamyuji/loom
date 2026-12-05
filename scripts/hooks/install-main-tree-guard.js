#!/usr/bin/env node
'use strict';

// loom の clone（本体の作業ツリー）に reference-transaction hook を複製する。SessionStart で毎回呼ぶ。
// どのセッションもこの作業ツリーの rules/ を読むので、ブランチの切り替えを git 自身に拒ませる。
// リンクにしないのは、hook のファイルを持たない先への checkout がリンク先を先に消し、hook が呼ばれなくなるため。
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const MARK = '# loom-main-tree-guard';
// symbolic ref（HEAD）の更新が reference-transaction を通るのは git 2.46 から。それより前は switch が素通りする。
const MIN_GIT = [2, 46];

function git(root, ...args) {
  try {
    return execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

const warn = (msg) => process.stderr.write(`loom: ${msg}main を守る reference-transaction hook を入れませんでした。\n`);

function readOrNull(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

// まだ無い部分を残し、あるところまではリンクをたどった実際の場所を返す。
function physical(p) {
  try {
    return fs.realpathSync(p);
  } catch (e) {
    if (e.code !== 'ENOENT' || path.dirname(p) === p) throw e;
    return path.join(physical(path.dirname(p)), path.basename(p));
  }
}

const inside = (base, file) => {
  const rel = path.relative(base, file);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
};

function gitTooOld(root) {
  const m = /(\d+)\.(\d+)/.exec(git(root, 'version') || '');
  if (!m) return true;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major < MIN_GIT[0] || (major === MIN_GIT[0] && minor < MIN_GIT[1]);
}

// 本体の作業ツリーなら hook の置き場を、それ以外（リンクした worktree、repo の外）なら null を返す。
function hookPath(root) {
  const dirs = git(root, 'rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel');
  if (!dirs) return null;
  const [gitDir, common, top] = dirs.split('\n');
  if (gitDir !== common) return null;
  const rel = git(root, 'rev-parse', '--git-path', 'hooks/reference-transaction');
  if (!rel) return null;
  const target = path.resolve(root, rel);
  // 全体設定の core.hooksPath や、外を指すリンクの置き場は他の repo と共有なので、無関係な repo の切り替えまで止める。
  if (![common, top, root].some((base) => inside(physical(base), physical(target)))) {
    warn(`hook の置き場 ${target} がリポジトリの外なので、`);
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
  if (gitTooOld(root)) {
    warn(`git が ${MIN_GIT.join('.')} より古いので、`);
    return;
  }
  const current = readOrNull(target);
  // 同じなら書かない。書き換えの途中に別のセッションの git が hook を起こすと、取引が失敗する。
  if (current === body) return;
  if (current !== null && !current.includes(MARK)) {
    warn(`${target} が既にあるので、`);
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // 名前の付け替えは一度に起きるので、git は古い版か新しい版のどちらかを丸ごと読む。
  const tmp = `${target}.${process.pid}.tmp`;
  // 一時ファイルは毎回新しく作るので、mode は作った時点で付く。
  fs.writeFileSync(tmp, body, { mode: 0o755 });
  fs.renameSync(tmp, target);
}

try {
  main();
} catch (e) {
  process.stderr.write(`loom: install-main-tree-guard: ${e.message}\n`);
}
