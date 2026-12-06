const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const DIRS = ['scripts', 'scripts/hooks', 'ja-style', 'bin'];
// この試験自身は走査から外す（正規表現と例の文字列を含むため）
const HOME_FORMS = String.raw`(?:~|\$HOME|\$\{HOME\}|"\$HOME")`;
const FORBIDDEN = new RegExp(`${HOME_FORMS}/\\.claude/(?:scripts|ja-style|hooks)(?![\\w-])`);

function violations(rel, text) {
  const out = [];
  for (const [i, line] of text.split('\n').entries()) {
    if (FORBIDDEN.test(line)) out.push(`${rel}:${i + 1} ${line.trim()}`);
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

const H = '.claude';
test('禁止の判定は書き方の違いを捕まえる', () => {
  for (const line of [
    `~/${H}/scripts/x.js`, `$HOME/${H}/scripts/x.js`, `\${HOME}/${H}/scripts/x.js`,
    `"$HOME"/${H}/scripts/x.js`, `cd ~/${H}/scripts`, `~/${H}/ja-style/check.js`, `~/${H}/hooks/a.js`,
  ]) assert.equal(violations('scripts/x.sh', line).length, 1, line);
});

test('禁止の判定は状態の置き場と別名を通す', () => {
  for (const line of [`~/${H}/thinking`, `$HOME/${H}/logs`, `~/${H}/scripts-old/x`, `/abs/${H}/scripts/x`])
    assert.deepEqual(violations('scripts/x.sh', line), [], line);
});
