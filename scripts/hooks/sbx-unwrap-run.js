#!/usr/bin/env node
// PreToolUse(Bash) の gate を、sbx.js で包んだコマンドの中身に対して動かす仲介。
//   node sbx-unwrap-run.js <gate.js> [gate の引数...]
// gate は行頭の git commit / git push などを探すので、sbx -w <dir> '<cmd>' や node ~/.claude/scripts/sbx.js -w <dir> '<cmd>' の形では見落とす。
// 包んだ形なら tool_input.command を中身に、cwd を -w の場所に置き換えた入力を gate に渡し、gate の終了コードと出力をそのまま返す。
'use strict';

const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

// 包む形は sbx（plugin の bin）と、従来の node ~/.claude/scripts/sbx.js の2つに限り、home-bulk-delete-gate も同じ正規表現で判定する。-w の場所は、ここで求める場所と
// シェルが展開する場所が一致するよう、~ か ~/... と、変数・グロブ・波括弧を含まない文字だけにする。
// 中身は ' を含まない単一引用符の塊1つ。ほかの形は hook が止めるので、書き換えずに返す。
const DIR = String.raw`~(?:\/[\w./+@%:,-]*)?|[\w./+@%:,-]+`;
// 語と語の間は zsh が語の区切りとみなす空白とタブに限る。改行はコマンドの区切りなので前後にだけ許す。
// \s は全角空白なども含み、シェルが動かす中身とずれる。
const SP = String.raw`[ \t]`;
const SBX_HEAD = String.raw`(?:sbx|node${SP}+~\/\.claude\/scripts\/sbx\.js)`;
const WRAPPED = new RegExp(String.raw`^[ \t\n]*${SBX_HEAD}${SP}+(?:-w${SP}+(${DIR})${SP}+)?'([^']*)'[ \t\n]*$`);

function expandDir(dir, cwd) {
  return path.resolve(cwd, dir.startsWith('~') ? os.homedir() + dir.slice(1) : dir);
}

function unwrap(raw) {
  const input = JSON.parse(raw);
  const m = WRAPPED.exec(input?.tool_input?.command);
  if (!m) return raw;
  const cwd = m[1] ? expandDir(m[1], input.cwd || process.cwd()) : input.cwd;
  return JSON.stringify({ ...input, cwd, tool_input: { ...input.tool_input, command: m[2] } });
}

function main() {
  const [gate, ...args] = process.argv.slice(2);
  if (!gate) {
    console.error('sbx-unwrap-run: 動かす gate を指定してください');
    process.exit(2);
  }
  let data = '';
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => {
    // 読めない入力の扱いは gate に任せるので、そのまま渡す。
    let input = data;
    try {
      input = unwrap(data);
    } catch {}
    const r = spawnSync(process.execPath, [gate, ...args], { input, stdio: ['pipe', 'inherit', 'inherit'] });
    // 終了コードが無い（シグナルで終わった、起動できない）ときは、gate が判定できていない。PreToolUse は 2 以外では止まらないので 2 にする。
    process.exit(r.status ?? 2);
  });
}

if (require.main === module) main();

module.exports = { unwrap, WRAPPED, SBX_HEAD };
