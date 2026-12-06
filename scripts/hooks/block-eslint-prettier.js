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

const RUNNERS = new Set(['npx', 'bunx']);
const RUNNER_SUBS = new Set(['dlx', 'exec']);

// npx や pnpm dlx のように、別のコマンドを動かす前置きを外す
function dropRunner(texts) {
  const name = path.basename(texts[0]);
  if (RUNNERS.has(name)) return texts.slice(1);
  return MANAGERS.has(name) && RUNNER_SUBS.has(texts[1]) ? texts.slice(2) : texts;
}

// eslint / prettier を足す、または eslint の設定を作るコマンドか
function isAdd(words) {
  const [cmd = '', sub, ...rest] = dropRunner(words.map((w) => w.text));
  if (path.basename(cmd) === 'eslint') return sub === '--init';
  if (!MANAGERS.has(path.basename(cmd))) return false;
  if (ADD.has(sub)) return rest.some((t) => FAMILY.test(t));
  return INIT.has(sub) && rest.some((t) => t.startsWith('@eslint/config'));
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
    hit ||= isAdd(words) && !usesFamily(dir);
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
