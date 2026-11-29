const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const DIRS = ['scripts', 'scripts/hooks', 'ja-style', 'bin'];
// この試験自身は走査から外す（正規表現と例の文字列を含むため）
const HOME_FORMS = String.raw`(?:~|\$HOME|\$\{HOME\}|"\$HOME")`;
const FORBIDDEN = new RegExp(`${HOME_FORMS}/\\.claude/(?:scripts|ja-style|hooks)(?![\\w-])`);
// 従来の包み `node ~/.claude/scripts/sbx.js` は元の場所を片づけるまで使われる。
// 試験の2本は `sbx.jsx` の否定の例も持つ。ソースの2本は `sbx.js` だけを許す
const SBX_JS = String.raw`(?:~|\$HOME)/\.claude/scripts/sbx\.js(?![\w.])`;
const SBX_JSX = String.raw`(?:~|\$HOME)/\.claude/scripts/sbx\.jsx(?![\w.])`;
const ALLOW = {
  'scripts/hooks/sbx-unwrap-run.js': [new RegExp(SBX_JS, 'g')],
  'scripts/hooks/home-bulk-delete-gate.js': [new RegExp(SBX_JS, 'g')],
  'scripts/hooks/__tests__/sbx-unwrap-run.test.js': [new RegExp(`${SBX_JS}|${SBX_JSX}`, 'g')],
  'scripts/hooks/__tests__/home-bulk-delete-gate.test.js': [new RegExp(`${SBX_JS}|${SBX_JSX}`, 'g')],
};

function violations(rel, text) {
  const out = [];
  for (const [i, line] of text.split('\n').entries()) {
    const rest = (ALLOW[rel] ?? []).reduce((t, re) => t.replace(re, ''), line);
    if (FORBIDDEN.test(rest)) out.push(`${rel}:${i + 1} ${line.trim()}`);
  }
  return out;
}

function files(dir) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

test('移した物に元の置き場のパスが残っていない', () => {
  const found = [];
  for (const rel of new Set(DIRS.flatMap(files))) {
    if (rel === 'scripts/__tests__/paths.test.js') continue;
    found.push(...violations(rel, fs.readFileSync(path.join(ROOT, rel), 'utf8')));
  }
  assert.deepEqual(found, []);
});

test('許可した sbx の例外は実在するファイルだけ', () => {
  for (const rel of Object.keys(ALLOW)) assert.ok(fs.existsSync(path.join(ROOT, rel)), rel);
});

const H = '.claude';
test('禁止の判定は書き方の違いを捕まえる', () => {
  for (const line of [
    `~/${H}/scripts/x.js`, `$HOME/${H}/scripts/x.js`, `\${HOME}/${H}/scripts/x.js`,
    `"$HOME"/${H}/scripts/x.js`, `cd ~/${H}/scripts`, `~/${H}/ja-style/check.js`, `~/${H}/hooks/a.js`,
    `~/${H}/scripts/sbx.jsx`,
  ]) assert.equal(violations('scripts/x.sh', line).length, 1, line);
});

test('禁止の判定は状態の置き場と別名を通す', () => {
  for (const line of [`~/${H}/thinking`, `$HOME/${H}/logs`, `~/${H}/scripts-old/x`, `/abs/${H}/scripts/x`])
    assert.deepEqual(violations('scripts/x.sh', line), [], line);
});

test('例外の4ファイルでも sbx.js の語尾が違う名前は捕まえる', () => {
  const src = 'scripts/hooks/home-bulk-delete-gate.js';
  assert.deepEqual(violations(src, `x ~/${H}/scripts/sbx.js y`), []);
  for (const line of [`~/${H}/scripts/sbx.jsx`, `~/${H}/scripts/sbx.json`, `~/${H}/scripts/sbx.js.bak`, `~/${H}/scripts/other.js`])
    assert.equal(violations(src, line).length, 1, line);
  assert.deepEqual(violations('scripts/hooks/__tests__/sbx-unwrap-run.test.js', `~/${H}/scripts/sbx.jsx`), []);
});
