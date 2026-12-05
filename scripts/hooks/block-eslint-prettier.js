#!/usr/bin/env node
// eslint / prettier を、まだそれらを使っていない JS/TS プロジェクトへ足すのを止め、oxlint / oxfmt へ誘導する。
// 既に eslint / prettier を持つプロジェクトの保守（版上げなど）は止めない。
// 経緯: web-frontend-standards の「oxlint / oxfmt を使う」が想起頼みで守られず、新規 repo に eslint が残ったため強制層へ昇格（2026-11-01）。
const fs = require('node:fs');
const path = require('node:path');

const FAMILY = /^(?:eslint|prettier|typescript-eslint|eslint-[\w.-]+|prettier-[\w.-]+|@eslint\/[\w.-]+|@typescript-eslint\/[\w.-]+|@prettier\/[\w.-]+)(?:@.*)?$/;
const ADD = /\b(?:npm|pnpm|yarn|bun)\s+(?:add|install|i)\b([^;&|\n]*)/g;
const INIT = /\b(?:npm|pnpm|yarn|bun)\s+(?:init|create)\s+@eslint\/config\b|\beslint\s+--init\b/;

// 足すコマンドの開始位置。見つからなければ -1
function addIndex(cmd) {
  for (const m of cmd.matchAll(ADD)) {
    if (m[1].trim().split(/\s+/).some((t) => FAMILY.test(t))) return m.index;
  }
  const init = cmd.match(INIT);
  return init ? init.index : -1;
}

// 足すコマンドより前の cd を順にたどる。変数を含む cd は展開できないので無視する
function targetDir(cmd, at, cwd) {
  let dir = cwd;
  for (const m of cmd.slice(0, at).matchAll(/(?:^|[;&|]\s*)cd\s+("[^"]+"|'[^']+'|[^\s;&|]+)/g)) {
    const p = m[1].replace(/^["']|["']$/g, '');
    if (!p.includes('$')) dir = path.resolve(dir, p);
  }
  return dir;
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
  // 引用符の中（commit の文や PR の本文）は足すコマンドではない。位置を保つため同じ長さの空白で埋める
  const at = addIndex(cmd.replace(/"[^"]*"|'[^']*'/g, (q) => ' '.repeat(q.length)));
  if (at < 0) process.exit(0);
  if (usesFamily(targetDir(cmd, at, input.cwd || process.cwd()))) process.exit(0);
  console.error(
    '[Hook] BLOCKED: 新しい JS/TS プロジェクトには eslint / prettier を入れず、ox 系を使ってください。' +
      'Vite+ のプロジェクトは `vp lint` / `vp fmt` / `vp check`、Vite+ でないプロジェクトは devDependencies に oxlint と oxfmt を入れます。'
  );
  process.exit(2);
});
