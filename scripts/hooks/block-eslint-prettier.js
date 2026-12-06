#!/usr/bin/env node
// eslint / prettier を足すコマンドを止め、oxlint / oxfmt へ誘導する。どのプロジェクトも ox 系に移したので例外は置かない。
const path = require('node:path');
const { walk } = require('./lib/shell-words');

const FAMILY = /^(?:eslint|prettier|typescript-eslint|eslint-[\w.-]+|prettier-[\w.-]+|@eslint\/[\w.-]+|@typescript-eslint\/[\w.-]+|@prettier\/[\w.-]+)(?:@.*)?$/;
const MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const ADD = new Set(['add', 'install', 'i']);
const INIT = new Set(['init', 'create']);

// 1つのコマンドの語のどこかに、eslint / prettier を足す並び、または eslint の設定を作る並びがあるか。
// パッケージマネージャーのオプションは解釈しない（pnpm --filter web add などは対象外）
function addsFamily(words) {
  const t = words.map((w) => w.text);
  return t.some((word, j) => {
    const name = path.basename(word);
    if (name === 'eslint') return t[j + 1] === '--init';
    if (!MANAGERS.has(name)) return false;
    if (ADD.has(t[j + 1])) return t.slice(j + 2).some((x) => FAMILY.test(x));
    return INIT.has(t[j + 1]) && (t[j + 2] ?? '').startsWith('@eslint/config');
  });
}

// 足すコマンドがあるか。引用符や heredoc の中の文は語として読まない
function addsAny(cmd) {
  let hit = false;
  walk(cmd, process.env, (words) => {
    hit ||= addsFamily(words);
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
  if (!addsAny(cmd)) process.exit(0);
  console.error(
    '[Hook] BLOCKED: eslint / prettier は入れず、ox 系を使ってください。' +
      'Vite+ のプロジェクトは `vp lint` / `vp fmt` / `vp check`、Vite+ でないプロジェクトは devDependencies に oxlint と oxfmt を入れます。'
  );
  process.exit(2);
});
