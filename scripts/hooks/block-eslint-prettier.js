#!/usr/bin/env node
// eslint / prettier を、まだそれらを使っていない JS/TS プロジェクトへ足すのを止め、oxlint / oxfmt へ誘導する。
// 既に eslint / prettier を持つプロジェクトの保守（版上げなど）は止めない。
const fs = require('node:fs');
const path = require('node:path');
const { walk } = require('./lib/shell-words');

const FAMILY = /^(?:eslint|prettier|typescript-eslint|eslint-[\w.-]+|prettier-[\w.-]+|@eslint\/[\w.-]+|@typescript-eslint\/[\w.-]+|@prettier\/[\w.-]+)(?:@.*)?$/;
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const ADD = new Set(['add', 'install', 'i']);
const INIT = new Set(['init', 'create']);

const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const RUNNER_SUBS = new Set(['dlx', 'exec', 'x']);
// パッケージマネージャーのオプションのうち、次の語を値に取るもの。DIR_OPTS は動く場所を変える
const DIR_OPTS = new Set(['-C', '--dir', '--prefix', '--cwd']);
const VALUE_OPTS = new Set(['--filter', '-F', '--workspace']);
// npm の -w は --workspace <名前> だが、pnpm の -w は値を取らない --workspace-root
const NPM_VALUE_OPTS = new Set(['-w']);

// 先頭の - で始まる語を外す。場所を変えるオプションがあれば、その場所も返す
function dropOptions(texts, dir, manager) {
  let k = 0;
  let at = dir;
  while (k < texts.length && texts[k].startsWith('-')) {
    const takesValue = DIR_OPTS.has(texts[k]) || VALUE_OPTS.has(texts[k]) || (manager === 'npm' && NPM_VALUE_OPTS.has(texts[k]));
    if (DIR_OPTS.has(texts[k]) && texts[k + 1]) at = path.resolve(dir, texts[k + 1]);
    k += takesValue ? 2 : 1;
  }
  return { rest: texts.slice(k), at };
}

// npx や pnpm dlx のように、別のコマンドを動かす前置きを、そのオプションごと外す
function dropRunner(texts) {
  const name = path.basename(texts[0] ?? '');
  if (RUNNERS.has(name)) return dropOptions(texts.slice(1), '').rest;
  return MANAGERS.has(name) && RUNNER_SUBS.has(texts[1]) ? dropOptions(texts.slice(2), '').rest : texts;
}

// eslint / prettier を足す、または eslint の設定を作るコマンドなら、それが働く場所を返す。違えば null
function addTarget(words, dir) {
  const texts = dropRunner(words.map((w) => w.text));
  const cmd = path.basename(texts[0] ?? '');
  if (cmd === 'eslint') return texts.includes('--init') ? dir : null;
  if (!MANAGERS.has(cmd)) return null;
  const { rest: [sub, ...args], at } = dropOptions(texts.slice(1), dir, cmd);
  if (ADD.has(sub)) return args.some((t) => FAMILY.test(t)) ? at : null;
  return INIT.has(sub) && args.some((t) => t.startsWith('@eslint/config')) ? at : null;
}

function usesFamily(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const p = path.join(d, 'package.json');
    if (fs.existsSync(p)) {
      let pkg;
      try {
        pkg = JSON.parse(fs.readFileSync(p, 'utf8'));
      } catch {
        return false;
      }
      const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
      return deps.some((n) => FAMILY.test(n));
    }
    if (path.dirname(d) === d) return false;
  }
}

// 足すコマンドのうち、eslint / prettier をまだ使っていない場所で動くものがあるか
function addsToFreshProject(cmd, cwd) {
  let hit = false;
  walk(cmd, cwd, process.env, (words, dir) => {
    const at = hit ? null : addTarget(words, dir);
    hit ||= at !== null && !usesFamily(at);
  });
  return hit;
}

let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(data);
  } catch {
    process.exit(0);
  }
  const cmd = (input.tool_input && input.tool_input.command) || '';
  if (!addsToFreshProject(cmd, input.cwd || process.cwd())) process.exit(0);
  console.error(
    '[Hook] BLOCKED: 新しい JS/TS プロジェクトには eslint / prettier を入れず、ox 系を使ってください。' +
      'Vite+ のプロジェクトは `vp lint` / `vp fmt` / `vp check`、Vite+ でないプロジェクトは devDependencies に oxlint と oxfmt を入れます。'
  );
  process.exit(2);
});
