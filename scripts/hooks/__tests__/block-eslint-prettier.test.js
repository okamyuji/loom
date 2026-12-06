'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'block-eslint-prettier.js');

function runHook(command, cwd = os.tmpdir()) {
  const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify({ tool_input: { command }, cwd }), encoding: 'utf8' });
  return { status: r.status, err: r.stderr };
}

test('eslint を足すと止め、oxlint を勧める', () => {
  const r = runHook('pnpm add -D eslint @eslint/js');
  assert.equal(r.status, 2);
  assert.match(r.err, /oxlint/);
});

test('prettier と typescript-eslint も止める', () => {
  assert.equal(runHook('npm install --save-dev prettier').status, 2);
  assert.equal(runHook('yarn add -D typescript-eslint').status, 2);
  assert.equal(runHook('bun add -d @typescript-eslint/parser').status, 2);
});

test('既に eslint を使うプロジェクトでも止める', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-gate-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ devDependencies: { eslint: '^9' } }));
  assert.equal(runHook('pnpm add -D eslint@^10', dir).status, 2);
});

test('sbx で包んだ形は、包みをほどいた中身で判断する', () => {
  const unwrapRun = path.join(__dirname, '..', 'sbx-unwrap-run.js');
  const viaUnwrap = (command) =>
    spawnSync(process.execPath, [unwrapRun, SCRIPT], { input: JSON.stringify({ tool_input: { command }, cwd: os.tmpdir() }), encoding: 'utf8' }).status;
  assert.equal(viaUnwrap("sbx -w /x 'pnpm add -D eslint'"), 2);
  assert.equal(viaUnwrap('echo "chore: npm i prettier"'), 0);
});

test('引用符の中の文は、足すコマンドとして読まない', () => {
  assert.equal(runHook('gh pr create --body "run npm i prettier now"').status, 0);
  assert.equal(runHook("echo 'pnpm add -D eslint first'; pnpm add -D oxlint").status, 0);
  assert.equal(runHook('echo "done"; pnpm add -D eslint').status, 2);
  assert.equal(runHook("cat > a.py <<'EOF'\nx = 'pnpm add -D eslint'\nEOF\nls").status, 0);
});

test('eslint の設定を作るコマンドも止める', () => {
  assert.equal(runHook('npm init @eslint/config@latest').status, 2);
  assert.equal(runHook('npx eslint --init').status, 2);
  assert.equal(runHook('pnpm dlx eslint --init').status, 2);
});

test('シェルの -c、eval、予約語、波括弧、サブシェルの中も読む', () => {
  for (const cmd of [
    "bash -lc 'pnpm add -D eslint'",
    'eval "npm i prettier"',
    'pnpm "add" -D "eslint"',
    '{ pnpm add -D eslint; }',
    'if true; then pnpm add -D eslint; fi',
    'for x in 1; do pnpm add -D eslint; done',
    '! pnpm add -D eslint',
    'f() { pnpm add -D eslint; }; f',
    '(cd web && pnpm add -D eslint)',
  ]) {
    assert.equal(runHook(cmd).status, 2, cmd);
  }
});

test('ox 系や関係のないコマンドは通す', () => {
  assert.equal(runHook('pnpm add -D oxlint oxfmt').status, 0);
  assert.equal(runHook('pnpm install --frozen-lockfile').status, 0);
  assert.equal(runHook('grep -r eslint src').status, 0);
  assert.equal(runHook('git add eslint').status, 0);
});

test('install の後の行にある文字は引数として読まない', () => {
  assert.equal(runHook('cat <<EOF\n- `pnpm install --frozen-lockfile`\n- replace eslint with oxlint\nEOF').status, 0);
  assert.equal(runHook('ls\npnpm add -D eslint').status, 2);
});

test('壊れた入力では何もしない', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
});

// 点検で集めた入力の判定を固定する
test('点検で集めた入力の判定が変わらない', () => {
  for (const c of require('./fixtures/eslint-gate-cases.json')) {
    assert.equal(runHook(c.command).status === 2, c.block, c.command);
  }
});
