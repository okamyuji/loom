#!/usr/bin/env node
// リポジトリの外で起動したセッションの Bash を、書き込み先を絞った sandbox-exec の中で動かす。
// Claude Code のサンドボックスは起動した場所の下への書き込みを許すので、ホームで起動すると範囲がホーム全体になる。
// macOS は sandbox の入れ子を拒むので、このスクリプトは settings.json の sandbox.excludedCommands で外側から外し、
// 外側の代わりに、書き込みを全面拒否から始めるプロファイルを当てる。
//   sbx '<cmd>'                                書けるのは settings.json の allowWrite と一時領域だけ
//   sbx -w <dir> '<cmd>'                       <dir> を含む git リポジトリにも書ける
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';
const SHELL = '/bin/zsh';
const TMP_ROOTS = ['/private/tmp/', '/private/var/folders/'];
const EMPTY = { allow: [], deny: [] };

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

function expandHome(p, home) {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

function absList(list, home) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((p) => typeof p === 'string')
    .map((p) => expandHome(p, home))
    .filter((p) => path.isAbsolute(p))
    .map(real);
}

// 外側のサンドボックスと同じ置き場への書き込みを許し、同じ場所への書き込みを拒む。読めなければ何も許さない。
// 外側が持つ読み取りの拒否は引き継がない。
function settingsLists(settingsPath, home) {
  let sb;
  try {
    sb = JSON.parse(fs.readFileSync(settingsPath)).sandbox || {};
  } catch {
    return EMPTY;
  }
  const fsl = sb.filesystem || {};
  return { allow: absList(fsl.allowWrite, home), deny: absList(fsl.denyWrite, home) };
}

// TMPDIR は呼び出し側の環境で変えられるので、システムの一時領域の中にある場合だけ書き込み先にする。
// 根の実パスは末尾に / が付かないので、startsWith で根そのものは当たらない。
function tmpDir(env) {
  let p;
  try {
    p = fs.realpathSync(env.TMPDIR);
  } catch {
    return null;
  }
  return TMP_ROOTS.some((r) => p.startsWith(r)) ? p : null;
}

function q(s) {
  return JSON.stringify(s);
}

function subpaths(list) {
  return list.map((p) => `(subpath ${q(p)})`).join(' ');
}

// 通信は絞らない。外側のプロキシの設定は excludedCommands で外れたコマンドに渡らないため（利用者の決定）。
function profile({ writable, denied }) {
  return [
    '(version 1)',
    '(allow default)',
    '(deny file-write*)',
    `(allow file-write* (subpath "/dev") ${subpaths(writable)})`,
    denied.length ? `(deny file-write* ${subpaths(denied)})` : '',
  ].join('');
}

function isAtOrAbove(dir, home) {
  return dir === home || home.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
}

// GIT_DIR や GIT_WORK_TREE で上位のディレクトリをリポジトリに見せかけられるので、環境変数を渡さずに問う。
// git が無いときは r.stdout が null で例外になり、main が終了コード2で止める。
function resolveRepo(dir, home) {
  let abs;
  try {
    abs = fs.realpathSync(dir);
  } catch {
    throw new Error(`ディレクトリがありません: ${dir}`);
  }
  const r = spawnSync('git', ['-C', abs, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir'], { encoding: 'utf8', env: {} });
  const out = r.stdout.split('\n');
  if (!out[0]) throw new Error(`gitのリポジトリではありません: ${abs}`);
  const top = real(out[0]);
  if (isAtOrAbove(top, home)) throw new Error(`ホームとその上はリポジトリとして扱いません: ${top}`);
  if (abs !== top && !abs.startsWith(top + path.sep)) throw new Error(`渡したディレクトリがリポジトリの最上位の下にありません: ${abs}`);
  // .git がファイルの形（worktree とサブモジュール）は、指す先の記録（共有 .git の worktrees、core.worktree）を偽装したり
  // -w で書き換えたりして、範囲を別の場所や祖先へ広げられる。書ける場所は列挙しきれないので扱わず、
  // 共有 .git の実パスが <最上位>/.git そのものである形だけを受け付ける。.git が symlink なら実パスは先へ解決されて一致しない。
  const dotGit = path.join(top, '.git');
  if (real(out[1]) !== dotGit) {
    throw new Error(`-w に渡せるのは .git がディレクトリのリポジトリだけです。worktree はそこで Claude を起動し、サブモジュールは親を渡してください: ${top}`);
  }
  return { top, common: dotGit };
}

function parseArgs(argv) {
  if (argv.length === 3 && argv[0] === '-w') return { dir: argv[1], cmd: argv[2] };
  if (argv.length === 1 && argv[0] !== '-w') return { dir: null, cmd: argv[0] };
  throw new Error("使い方: sbx '<cmd>' または sbx -w <dir> '<cmd>'");
}

function plan(argv, { home, env, settingsPath, cwd }) {
  const { dir, cmd } = parseArgs(argv);
  const s = settingsLists(settingsPath, home);
  const writable = [...s.allow];
  const tmp = tmpDir(env);
  const childEnv = { ...env };
  if (tmp) {
    writable.push(tmp);
    // zsh はヒアドキュメントの一時ファイルを既定で /tmp に作り、そこは書けないので、書ける一時領域へ向ける。
    childEnv.TMPPREFIX = path.join(tmp, 'zsh');
  }
  let workdir = cwd;
  if (dir !== null) {
    const { top, common } = resolveRepo(dir, home);
    writable.push(top, common);
    workdir = fs.realpathSync(dir);
  }
  return { cwd: workdir, env: childEnv, args: ['-p', profile({ writable, denied: s.deny }), SHELL, '-c', cmd] };
}

function main() {
  // HOME は環境変数で差し替えられるので、パスワードデータベースのホームを使う。
  const home = real(os.userInfo().homedir);
  let p;
  try {
    p = plan(process.argv.slice(2), { home, env: process.env, settingsPath: path.join(home, '.claude', 'settings.json'), cwd: process.cwd() });
  } catch (e) {
    console.error(`sbx: ${e.message}`);
    process.exit(2);
  }
  const r = spawnSync(SANDBOX_EXEC, p.args, { cwd: p.cwd, env: p.env, stdio: 'inherit' });
  if (r.error) {
    console.error(`sbx: sandbox-exec を起動できません: ${r.error.message}`);
    process.exit(2);
  }
  process.exit(r.status === null ? 1 : r.status);
}

if (require.main === module) main();

module.exports = { parseArgs, profile, resolveRepo, settingsLists, tmpDir, plan };
