'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'block-eslint-prettier.js');

function project(devDependencies) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ox-gate-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'p', devDependencies }));
  return dir;
}

function runHook(command, cwd) {
  const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify({ tool_input: { command }, cwd }), encoding: 'utf8' });
  return { status: r.status, err: r.stderr };
}

test('eslint を使っていないプロジェクトに eslint を足すと止め、oxlint を勧める', () => {
  const r = runHook('pnpm add -D eslint @eslint/js', project({ typescript: '^6' }));
  assert.equal(r.status, 2);
  assert.match(r.err, /oxlint/);
});

test('prettier と typescript-eslint も止める', () => {
  const dir = project({});
  assert.equal(runHook('npm install --save-dev prettier', dir).status, 2);
  assert.equal(runHook('yarn add -D typescript-eslint', dir).status, 2);
  assert.equal(runHook('bun add -d @typescript-eslint/parser', dir).status, 2);
});

test('sbx -w で包んだ形は、包みをほどいて -w の場所で判断する', () => {
  const fresh = project({});
  const legacy = project({ eslint: '^9' });
  const unwrapRun = path.join(__dirname, '..', 'sbx-unwrap-run.js');
  const viaUnwrap = (command, cwd) =>
    spawnSync(process.execPath, [unwrapRun, SCRIPT], { input: JSON.stringify({ tool_input: { command }, cwd }), encoding: 'utf8' }).status;
  assert.equal(viaUnwrap(`sbx -w ${fresh} 'pnpm add -D eslint'`, legacy), 2);
  assert.equal(viaUnwrap(`sbx -w ${legacy} 'pnpm add -D eslint'`, fresh), 0);
  assert.equal(viaUnwrap('echo "chore: npm i prettier"', fresh), 0);
});

test('引用符の中の文は、足すコマンドとして読まない', () => {
  const dir = project({});
  assert.equal(runHook('gh pr create --body "run npm i prettier now"', dir).status, 0);
  assert.equal(runHook("echo 'pnpm add -D eslint first'; pnpm add -D oxlint", dir).status, 0);
  assert.equal(runHook('echo "done"; pnpm add -D eslint', dir).status, 2);
  assert.equal(runHook("cat > a.py <<'EOF'\nx = 'pnpm add -D eslint'\nEOF\nls", dir).status, 0);
});

test('eslint の設定を作るコマンドも止める', () => {
  const dir = project({});
  assert.equal(runHook('npm init @eslint/config@latest', dir).status, 2);
  assert.equal(runHook('npx eslint --init', dir).status, 2);
  assert.equal(runHook('pnpm dlx eslint --init', dir).status, 2);
});

test('既に eslint を使うプロジェクトの保守は通す', () => {
  const dir = project({ eslint: '^9.39.5', 'eslint-plugin-react-hooks': '^5.2.0' });
  assert.equal(runHook('pnpm add -D eslint@^10 @eslint/js@^10', dir).status, 0);
});

test('先頭の cd の移動先で判断する', () => {
  const root = project({});
  const sub = path.join(root, 'frontend');
  fs.mkdirSync(sub);
  fs.writeFileSync(path.join(sub, 'package.json'), JSON.stringify({ devDependencies: { prettier: '^3' } }));
  assert.equal(runHook('cd frontend && pnpm add -D prettier@^3.9', root).status, 0);
  assert.equal(runHook('pnpm add -D prettier', root).status, 2);
});

test('シェルの -c や eval で包んだ形は、中身と中の cd で判断する', () => {
  const legacy = project({ eslint: '^9' });
  const fresh = project({});
  assert.equal(runHook("bash -lc 'pnpm add -D eslint'", fresh).status, 2);
  assert.equal(runHook(`sh -c "cd ${legacy} && pnpm add -D eslint@^10"`, fresh).status, 0);
  assert.equal(runHook('eval "npm i prettier"', fresh).status, 2);
  assert.equal(runHook('pnpm "add" -D "eslint"', fresh).status, 2);
});

test('鎖の途中の cd も、足すコマンドの直前のものを使う', () => {
  const legacy = project({ eslint: '^9' });
  const fresh = project({});
  assert.equal(runHook(`mkdir -p x && cd ${fresh} && pnpm add -D prettier`, legacy).status, 2);
  assert.equal(runHook(`cd ${fresh} && ls && cd ${legacy} && pnpm add -D eslint@^10`, fresh).status, 0);
});

test('ox 系や関係のないコマンドは通す', () => {
  const dir = project({});
  assert.equal(runHook('pnpm add -D oxlint oxfmt', dir).status, 0);
  assert.equal(runHook('pnpm install --frozen-lockfile', dir).status, 0);
  assert.equal(runHook('grep -r eslint src', dir).status, 0);
  assert.equal(runHook('git add eslint', dir).status, 0);
});

test('install の後の行にある文字は引数として読まない', () => {
  const dir = project({});
  assert.equal(runHook('cat <<EOF\n- `pnpm install --frozen-lockfile`\n- replace eslint with oxlint\nEOF', dir).status, 0);
  assert.equal(runHook('ls\npnpm add -D eslint', dir).status, 2);
});

test('壊れた入力では何もしない', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
});
