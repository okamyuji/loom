'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const g = require('../cccc-gate.js');

const LIMITS = { cognitive: 15, cyclomatic: 10 };

function fn(name, cognitive, cyclomatic, extra = {}) {
  return { name, kind: 'function', line: 1, cognitive, cyclomatic, ...extra };
}

test('flatten keys nested functions by their ancestors and tolerates missing children', () => {
  const report = {
    files: [
      {
        path: 'x.go',
        functions: [
          fn('F', 0, 1, { children: [{ name: 'a', kind: 'closure', line: 2, cognitive: 3, cyclomatic: 2 }] }),
          fn('G', 4, 5, { line: 9 }),
        ],
      },
    ],
  };
  assert.deepEqual(
    g.flatten(report).map((f) => [f.key, f.name, f.line, f.cognitive, f.cyclomatic]),
    [
      ['F#function', 'F', 1, 0, 1],
      ['F#function/a#closure', 'a', 2, 3, 2],
      ['G#function', 'G', 9, 4, 5],
    ]
  );
});

test('flatten returns an empty list for a report without files', () => {
  assert.deepEqual(g.flatten({ files: [] }), []);
});

test('regressions flags a new function over the cognitive limit', () => {
  const now = g.flatten({ files: [{ functions: [fn('f', 16, 2)] }] });
  const r = g.regressions([], now, LIMITS);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'f');
  assert.deepEqual(r[0].reasons, ['cognitive 16 > 15 (新規)']);
});

test('regressions ignores values equal to the limit', () => {
  const now = g.flatten({ files: [{ functions: [fn('f', 15, 10)] }] });
  assert.deepEqual(g.regressions([], now, LIMITS), []);
});

test('regressions ignores an over-limit function whose score did not increase', () => {
  const before = g.flatten({ files: [{ functions: [fn('f', 20, 12)] }] });
  const now = g.flatten({ files: [{ functions: [fn('f', 20, 11)] }] });
  assert.deepEqual(g.regressions(before, now, LIMITS), []);
});

test('regressions flags an over-limit function whose score increased and shows the HEAD value', () => {
  const before = g.flatten({ files: [{ functions: [fn('f', 18, 4)] }] });
  const now = g.flatten({ files: [{ functions: [fn('f', 19, 4)] }] });
  assert.deepEqual(g.regressions(before, now, LIMITS)[0].reasons, ['cognitive 19 > 15 (HEAD: 18)']);
});

test('regressions ignores an increase that stays within the limit', () => {
  const before = g.flatten({ files: [{ functions: [fn('f', 3, 2)] }] });
  const now = g.flatten({ files: [{ functions: [fn('f', 15, 10)] }] });
  assert.deepEqual(g.regressions(before, now, LIMITS), []);
});

test('regressions reports cyclomatic and cognitive independently', () => {
  const before = g.flatten({ files: [{ functions: [fn('f', 20, 3)] }] });
  const now = g.flatten({ files: [{ functions: [fn('f', 20, 11)] }] });
  assert.deepEqual(g.regressions(before, now, LIMITS)[0].reasons, ['cyclomatic 11 > 10 (HEAD: 3)']);

  const both = g.flatten({ files: [{ functions: [fn('h', 16, 11)] }] });
  assert.deepEqual(g.regressions([], both, LIMITS)[0].reasons, ['cognitive 16 > 15 (新規)', 'cyclomatic 11 > 10 (新規)']);
});

test('regressions compares duplicate keys against the largest HEAD value', () => {
  const before = g.flatten({ files: [{ functions: [fn('<anonymous>', 30, 2), fn('<anonymous>', 1, 1)] }] });
  const now = g.flatten({ files: [{ functions: [fn('<anonymous>', 30, 2), fn('<anonymous>', 20, 1)] }] });
  assert.deepEqual(g.regressions(before, now, LIMITS), []);
});

test('regressions flags a duplicate key only when it exceeds the largest HEAD value of each metric', () => {
  const before = g.flatten({ files: [{ functions: [fn('<anonymous>', 16, 12), fn('<anonymous>', 17, 11)] }] });
  const worse = g.flatten({ files: [{ functions: [fn('<anonymous>', 18, 12)] }] });
  assert.deepEqual(g.regressions(before, worse, LIMITS)[0].reasons, ['cognitive 18 > 15 (HEAD: 17)']);
});

test('readLimits uses 15/10 by default and accepts numeric env overrides', () => {
  assert.deepEqual(g.readLimits({}), { cognitive: 15, cyclomatic: 10 });
  assert.deepEqual(g.readLimits({ CCCC_GATE_COGNITIVE_MAX: '25', CCCC_GATE_CYCLOMATIC_MAX: '0' }), {
    cognitive: 25,
    cyclomatic: 0,
  });
  assert.deepEqual(g.readLimits({ CCCC_GATE_COGNITIVE_MAX: 'x', CCCC_GATE_CYCLOMATIC_MAX: '' }), {
    cognitive: 15,
    cyclomatic: 10,
  });
});

test('formatMessage lists each function with its line and reasons under a header naming the file and limits', () => {
  const regs = [
    { name: 'f', kind: 'function', line: 7, reasons: ['cognitive 16 > 15 (新規)', 'cyclomatic 11 > 10 (新規)'] },
    { name: 'g', kind: 'method', line: 20, reasons: ['cognitive 18 > 15 (HEAD: 17)'] },
  ];
  assert.equal(
    g.formatMessage('/repo/a.py', regs, LIMITS),
    [
      '[Hook] cccc-gate: /repo/a.py に、複雑度の閾値（認知的 15 / 循環的 10）を超えて悪化した関数があります。',
      '  - f (function, line 7): cognitive 16 > 15 (新規), cyclomatic 11 > 10 (新規)',
      '  - g (method, line 20): cognitive 18 > 15 (HEAD: 17)',
      '関数を分割するか分岐を減らしてください。HEAD より悪化していない関数は対象外です。',
    ].join('\n')
  );
});

test('editedFiles returns the Claude Code file_path resolved against cwd', () => {
  assert.deepEqual(g.editedFiles({ cwd: '/repo', tool_input: { file_path: '/abs/a.py' } }), ['/abs/a.py']);
  assert.deepEqual(g.editedFiles({ cwd: '/repo', tool_input: { file_path: 'src/a.py' } }), ['/repo/src/a.py']);
  assert.deepEqual(g.editedFiles({ tool_input: { file_path: 'a.py' } }), [path.resolve('a.py')]);
});

test('editedFiles extracts added, updated and moved-to paths from a Codex apply_patch command', () => {
  const command = [
    '*** Begin Patch',
    '*** Update File: src/a.py',
    '@@',
    '-x = 1',
    '+*** Add File: not-a-header.py',
    '*** Add File: b.py  ',
    '+y = 2',
    '*** Update File: old.py',
    '*** Move to: new.py',
    '*** Delete File: gone.py',
    '*** End Patch',
  ].join('\n');
  assert.deepEqual(g.editedFiles({ cwd: '/repo', tool_name: 'apply_patch', tool_input: { command } }), [
    '/repo/src/a.py',
    '/repo/b.py',
    '/repo/old.py',
    '/repo/new.py',
  ]);
});

test('editedFiles returns nothing when the input names no file', () => {
  assert.deepEqual(g.editedFiles({}), []);
  assert.deepEqual(g.editedFiles({ tool_input: { command: 'ls -la' } }), []);
});

// ---- gate: 実際の cccc と git を使う ----

const HAS_CCCC = spawnSync('cccc', ['--version']).status === 0;
const skip = HAS_CCCC ? false : 'cccc not on PATH';

function nestedIfs(depth) {
  let body = '';
  for (let i = 0; i < depth; i++) body += `${'    '.repeat(i + 1)}if a > ${i}:\n`;
  return `def f(a):\n${body}${'    '.repeat(depth + 1)}return 1\n    return 0\n`;
}

function tmpdir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cccc-gate-'));
}

function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
}

function repoWith(file, content) {
  const dir = tmpdir();
  git(dir, 'init', '-q');
  fs.writeFileSync(path.join(dir, file), content);
  git(dir, 'add', file);
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function input(filePath) {
  return { tool_name: 'Edit', tool_input: { file_path: filePath } };
}

test('gate passes when the input has no file_path or the file is missing', () => {
  assert.deepEqual(g.gate({}, {}), { code: 0 });
  assert.deepEqual(g.gate(input('/nonexistent/x.py'), {}), { code: 0 });
});

test('gate passes when CCCC_GATE is off', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(6));
  assert.equal(g.gate(input(p), { CCCC_GATE: 'off' }).code, 0);
});

test('gate passes an unsupported file type', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'notes.txt');
  fs.writeFileSync(p, 'if if if');
  assert.deepEqual(g.gate(input(p), {}), { code: 0 });
});

test('gate blocks an over-limit function in a file outside git', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(6));
  const r = g.gate(input(p), {});
  assert.equal(r.code, 2);
  assert.match(r.message, /f \(function, line 1\): cognitive 21 > 15 \(新規\)/);
});

test('gate passes when a committed over-limit function is unchanged', { skip }, () => {
  const dir = repoWith('a.py', nestedIfs(6));
  const p = path.join(dir, 'a.py');
  fs.appendFileSync(p, '\nX = 1\n');
  assert.equal(g.gate(input(p), {}).code, 0);
});

test('gate blocks when an edit makes a committed function exceed the limit', { skip }, () => {
  const dir = repoWith('a.py', nestedIfs(5));
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(6));
  const r = g.gate(input(p), {});
  assert.equal(r.code, 2);
  assert.match(r.message, /cognitive 21 > 15 \(HEAD: 15\)/);
});

test('gate passes with a warning when the file has parse errors', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, `${nestedIfs(6)}\ndef broken(:\n`);
  const r = g.gate(input(p), {});
  assert.equal(r.code, 0);
  assert.match(r.message, /^\[Hook\] cccc-gate: .*a\.py に parse error が [1-9]\d* 件あるため判定を省きます。$/);
});

test('gate passes with a warning when the cccc binary cannot run', () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  const bin = path.join(dir, 'no-such-cccc');
  fs.writeFileSync(p, nestedIfs(6));
  assert.deepEqual(g.gate(input(p), { CCCC_GATE_BIN: bin }), {
    code: 0,
    message: `[Hook] cccc-gate: 計測に失敗したため通します: spawnSync ${bin} ENOENT`,
  });
});

test('gate passes with a warning that carries stderr when cccc exits non-zero', () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  const bin = path.join(dir, 'fake-cccc');
  fs.writeFileSync(p, nestedIfs(6));
  fs.writeFileSync(bin, '#!/bin/sh\necho boom >&2\nexit 3\n', { mode: 0o755 });
  assert.deepEqual(g.gate(input(p), { CCCC_GATE_BIN: bin }), {
    code: 0,
    message: `[Hook] cccc-gate: 計測に失敗したため通します: ${bin} exit 3: boom`,
  });
});

test('gate removes its temporary HEAD copy', { skip }, () => {
  const dir = repoWith('a.py', nestedIfs(5));
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(6));
  const scratch = tmpdir();
  const saved = process.env.TMPDIR;
  process.env.TMPDIR = scratch;
  try {
    assert.equal(g.gate(input(p), {}).code, 2);
  } finally {
    if (saved === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = saved;
  }
  assert.deepEqual(fs.readdirSync(scratch), []);
});

// ---- main: hook として stdin から起動する ----

function runHook(filePath) {
  return spawnSync(process.execPath, [path.join(__dirname, '..', 'cccc-gate.js')], {
    input: JSON.stringify(input(filePath)),
    encoding: 'utf8',
  });
}

test('the hook exits 2 and writes the message to stderr on a regression', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(6));
  const r = runHook(p);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /^\[Hook\] cccc-gate: .*cognitive 21 > 15 \(新規\)\n.*対象外です。\n$/s);
});

test('the hook exits 0 silently when nothing regressed', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(2));
  const r = runHook(p);
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
});

for (const [label, stdin] of [['empty', ''], ['not json', 'not json'], ['JSON null', 'null']]) {
  test(`the hook exits 0 silently when stdin is ${label}`, () => {
    const r = spawnSync(process.execPath, [path.join(__dirname, '..', 'cccc-gate.js')], { input: stdin, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  });
}

test('requiring the module does not run the hook', { skip }, () => {
  const dir = tmpdir();
  const p = path.join(dir, 'a.py');
  fs.writeFileSync(p, nestedIfs(6));
  const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(__dirname, '..', 'cccc-gate.js'))})`], {
    input: JSON.stringify(input(p)),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
});

// ---- Codex: apply_patch の入力 ----

function patchInput(cwd, ...files) {
  const body = files.map((f) => `*** Update File: ${f}\n@@\n+x = 1`).join('\n');
  return { tool_name: 'apply_patch', cwd, tool_input: { command: `*** Begin Patch\n${body}\n*** End Patch` } };
}

test('gate checks every file of a Codex patch and reports only the regressing one', { skip }, () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'a.py'), nestedIfs(6));
  fs.writeFileSync(path.join(dir, 'b.py'), nestedIfs(2));
  const r = g.gate(patchInput(dir, 'a.py', 'b.py'), {});
  assert.equal(r.code, 2);
  assert.equal(r.message, g.formatMessage(path.join(dir, 'a.py'), [{ name: 'f', kind: 'function', line: 1, reasons: ['cognitive 21 > 15 (新規)'] }], LIMITS));
});

test('gate joins the messages of several files and keeps the blocking exit code', { skip }, () => {
  const dir = tmpdir();
  fs.writeFileSync(path.join(dir, 'a.py'), `${nestedIfs(6)}\ndef broken(:\n`);
  fs.writeFileSync(path.join(dir, 'b.py'), nestedIfs(6));
  const r = g.gate(patchInput(dir, 'a.py', 'b.py'), {});
  assert.equal(r.code, 2);
  const [first, ...rest] = r.message.split('\n');
  assert.match(first, /a\.py に parse error/);
  assert.match(rest.join('\n'), /b\.py に、複雑度の閾値/);
});
