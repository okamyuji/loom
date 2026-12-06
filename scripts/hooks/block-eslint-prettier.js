#!/usr/bin/env node
// eslint / prettier を、まだそれらを使っていない JS/TS プロジェクトへ足すのを止め、oxlint / oxfmt へ誘導する。
// 既に eslint / prettier を持つプロジェクトの保守（版上げなど）は止めない。
const fs = require('node:fs');
const path = require('node:path');
const { walk } = require('./lib/shell-words');

const FAMILY = /^(?:eslint|prettier|typescript-eslint|eslint-[\w.-]+|prettier-[\w.-]+|@eslint\/[\w.-]+|@typescript-eslint\/[\w.-]+|@prettier\/[\w.-]+)(?:@.*)?$/;
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
// npm install の別名は npm install --help の aliases による
const ADD = new Set(['add', 'install', 'i', 'in', 'ins', 'inst', 'insta', 'instal', 'isnt', 'isnta', 'isntal', 'isntall']);
const INIT = new Set(['init', 'create']);

const RUNNERS = new Set(['npx', 'bunx', 'pnpx']);
const RUNNER_SUBS = new Set(['dlx', 'exec', 'x']);
// 次の語（または = の後ろ）を値に取るオプション。DIR_OPTS は動く場所を変え、WORKSPACE_OPTS は workspace を選ぶ
const DIR_OPTS = new Set(['-C', '--dir', '--prefix', '--cwd']);
const WORKSPACE_OPTS = new Set(['--filter', '-F', '--workspace']);
// npm の -w は --workspace <名前> だが、pnpm の -w は値を取らない --workspace-root
const NPM_WORKSPACE_OPTS = new Set(['-w']);

function isOption(t) {
  return t.startsWith('-');
}

// texts[k] のオプションの名前と値と、それが占める語の数
function readOption(texts, k, manager) {
  const t = texts[k];
  const eq = t.startsWith('--') ? t.indexOf('=') : -1;
  const name = eq < 0 ? t : t.slice(0, eq);
  const workspace = WORKSPACE_OPTS.has(name) || (manager === 'npm' && NPM_WORKSPACE_OPTS.has(name));
  const takesValue = DIR_OPTS.has(name) || workspace;
  if (eq >= 0) return { name, workspace, value: t.slice(eq + 1), width: 1 };
  return { name, workspace, value: takesValue ? texts[k + 1] : undefined, width: takesValue ? 2 : 1 };
}

// workspace の名前をフォルダとして読む。名前とフォルダが違っても、usesFamily が上へたどって at の package.json を読む
function workspaceDir(name, at) {
  return path.resolve(at, name);
}

// オプションを外した語と、オプションが指す場所
function readCommand(texts, dir, manager) {
  const plain = [];
  let at = dir;
  for (let k = 0; k < texts.length; ) {
    if (!isOption(texts[k])) {
      plain.push(texts[k++]);
      continue;
    }
    const o = readOption(texts, k, manager);
    if (o.value && DIR_OPTS.has(o.name)) at = path.resolve(dir, o.value);
    else if (o.value && o.workspace) at = workspaceDir(o.value, at);
    k += o.width;
  }
  return { plain, at };
}

function dropLeadingOptions(texts) {
  let k = 0;
  while (k < texts.length && isOption(texts[k])) k++;
  return texts.slice(k);
}

// npx や pnpm dlx のように、別のコマンドを動かす前置きを、そのオプションごと外す
function dropRunner(texts) {
  const name = path.basename(texts[0] ?? '');
  if (RUNNERS.has(name)) return dropLeadingOptions(texts.slice(1));
  if (!MANAGERS.has(name)) return texts;
  let k = 1;
  while (k < texts.length && isOption(texts[k])) k += readOption(texts, k, name).width;
  return RUNNER_SUBS.has(texts[k]) ? dropLeadingOptions(texts.slice(k + 1)) : texts;
}

// eslint / prettier を足す、または eslint の設定を作るコマンドなら、それが働く場所を返す。違えば null
function addTarget(words, dir) {
  const texts = dropRunner(words.map((w) => w.text));
  const cmd = path.basename(texts[0] ?? '');
  if (cmd === 'eslint') return texts.includes('--init') ? dir : null;
  if (!MANAGERS.has(cmd)) return null;
  let { plain, at } = readCommand(texts.slice(1), dir, cmd);
  if (cmd === 'yarn' && plain[0] === 'workspace' && plain[1]) {
    at = workspaceDir(plain[1], at);
    plain = plain.slice(2);
  }
  const [sub, ...pkgs] = plain;
  if (ADD.has(sub)) return pkgs.some((t) => FAMILY.test(t)) ? at : null;
  return INIT.has(sub) && pkgs.some((t) => t.startsWith('@eslint/config')) ? at : null;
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
