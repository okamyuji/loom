'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const g = require('../slop-gate.js');

test('parseGitOp detects git commit and ignores push and echo', () => {
  assert.deepEqual(g.parseGitOp('git commit -m "x"'), { dir: null });
  assert.deepEqual(g.parseGitOp('rtk git -C /repo commit -m "x"'), { dir: '/repo' });
  assert.equal(g.parseGitOp('git push origin main'), null);
  assert.equal(g.parseGitOp('echo "git commit"'), null);
  assert.equal(g.parseGitOp('git log --oneline'), null);
});

test('partition splits staged files by tool and drops non-source files', () => {
  const r = g.partition(['a.py', 'b.go', 'c.rb', 'd.rs', 'e.ts', 'f.md', 'g.json', 'h.cpp', 'i.hpp']);
  assert.deepEqual(r.scb, ['a.py', 'd.rs', 'e.ts', 'h.cpp', 'i.hpp']);
  assert.deepEqual(r.lizard, ['b.go', 'c.rb']);
});

test('parseScbReport accepts JSON with verbosity key and rejects anything else', () => {
  const json = JSON.stringify({
    verbosity: 0.1,
    erosion: 0.2,
    total_loc: 100,
    verbosity_flagged_loc: 10,
    total_mass: 50,
    high_cc_mass: 10,
  });
  assert.deepEqual(g.parseScbReport(json), { loc: 100, flagged: 10, totalMass: 50, highMass: 10 });
  assert.equal(g.parseScbReport(''), null);
  assert.equal(g.parseScbReport('Traceback: boom'), null);
  assert.equal(g.parseScbReport('{"files_scanned": 0}'), null);
});

test('parseLizardCsv reads nloc, ccn, name, file from quoted csv rows', () => {
  const csv = [
    '7,2,11,1,7,"a@1-7@/tmp/x/t.rb","/tmp/x/t.rb","a","a x )",1,7',
    '30,12,90,1,30,"big@9-38@/tmp/x/t.go","/tmp/x/t.go","big","big x int",9,38',
  ].join('\n');
  assert.deepEqual(g.parseLizardCsv(csv), [
    { file: '/tmp/x/t.rb', name: 'a', nloc: 7, ccn: 2 },
    { file: '/tmp/x/t.go', name: 'big', nloc: 30, ccn: 12 },
  ]);
});

test('parseLizardDuplicates collects line ranges per file', () => {
  const out = [
    'Duplicates',
    '===================================',
    'Duplicate block:',
    '--------------------------',
    '/tmp/x/d.rb:1 ~ 26',
    '/tmp/x/d.rb:28 ~ 53',
    '^^^^^^^^^^^^^^^^^^^^^^^^^^',
    '',
    'Duplicate block:',
    '--------------------------',
    '/tmp/x/d.go:3 ~ 28',
    '/tmp/x/d.go:15 ~ 28',
    '^^^^^^^^^^^^^^^^^^^^^^^^^^',
    '',
    'Total duplicate rate: 97.84%',
  ].join('\n');
  const m = g.parseLizardDuplicates(out);
  assert.deepEqual(m.get('/tmp/x/d.rb'), [[1, 26], [28, 53]]);
  assert.deepEqual(m.get('/tmp/x/d.go'), [[3, 28], [15, 28]]);
});

test('slocMask marks go code lines and excludes blank, line and block comments', () => {
  const go = ['package main', '', '// c1', 'func a() { // trailing', '\t/* one-line block */', '\t/* multi', '\t   line */ x := 1', '\treturn x', '}'].join('\n');
  assert.deepEqual(g.slocMask(go, '.go'), [true, false, false, true, false, false, true, true, true]);
});

test('slocMask handles ruby # and =begin/=end comments', () => {
  const rb = ['# c', 'def a', '  x = 1 # t', '=begin', 'doc', '=end', '  x', 'end', ''].join('\n');
  assert.deepEqual(g.slocMask(rb, '.rb'), [false, true, true, false, false, false, true, true, false]);
});

test('countFlaggedLines unions overlapping ranges and counts only sloc lines', () => {
  const content = 'a\n// b\n\nc\nd\ne\n';
  assert.equal(g.countFlaggedLines(content, [[1, 4], [3, 5]], '.go'), 3);
  assert.equal(g.countFlaggedLines(content, [], '.go'), 0);
});

test('countSloc excludes blanks and comments', () => {
  assert.equal(g.countSloc('a\n  \n// x\n\tb\n\n', '.go'), 2);
  assert.equal(g.countSloc('', '.go'), 0);
});

test('lizardMetrics computes mass with sqrt(nloc) and flags CC>10 functions', () => {
  const fns = [
    { file: '/t/a.go', name: 'small', nloc: 4, ccn: 2 },
    { file: '/t/a.go', name: 'big', nloc: 16, ccn: 12 },
    { file: '/t/b.rb', name: 'ten', nloc: 9, ccn: 10 },
  ];
  const files = new Map([
    ['/t/a.go', { loc: 40, flagged: 8 }],
    ['/t/b.rb', { loc: 10, flagged: 0 }],
  ]);
  const r = g.lizardMetrics(fns, files);
  assert.equal(r.loc, 50);
  assert.equal(r.flagged, 8);
  assert.equal(r.totalMass, 2 * 2 + 12 * 4 + 10 * 3);
  assert.equal(r.highMass, 48);
  assert.deepEqual(r.highFns, ['big (CC 12, /t/a.go)']);
});

test('combine sums numerators and denominators and guards zero', () => {
  const r = g.combine([
    { loc: 100, flagged: 10, totalMass: 50, highMass: 25 },
    { loc: 100, flagged: 30, totalMass: 50, highMass: 5 },
  ]);
  assert.equal(r.verbosity, 0.2);
  assert.equal(r.erosion, 0.3);
  assert.deepEqual(g.combine([{ loc: 0, flagged: 0, totalMass: 0, highMass: 0 }]), {
    verbosity: 0,
    erosion: 0,
  });
});

test('readLimits defaults to article mean+1sigma and accepts env overrides', () => {
  assert.deepEqual(g.readLimits({}), { verbosityMax: 0.21, erosionMax: 0.48 });
  assert.deepEqual(g.readLimits({ SLOP_GATE_VERBOSITY_MAX: '0.15', SLOP_GATE_EROSION_MAX: '0.31' }), {
    verbosityMax: 0.15,
    erosionMax: 0.31,
  });
  assert.deepEqual(g.readLimits({ SLOP_GATE_VERBOSITY_MAX: 'abc' }), {
    verbosityMax: 0.21,
    erosionMax: 0.48,
  });
});

test('decide blocks only when a metric exceeds its limit', () => {
  const limits = { verbosityMax: 0.21, erosionMax: 0.48 };
  assert.deepEqual(g.decide({ verbosity: 0.21, erosion: 0.48 }, limits), []);
  assert.deepEqual(g.decide({ verbosity: 0.22, erosion: 0.1 }, limits), ['verbosity 0.220 > 0.21']);
  assert.deepEqual(g.decide({ verbosity: 0.1, erosion: 0.5 }, limits), ['erosion 0.500 > 0.48']);
  assert.equal(g.decide({ verbosity: 0.3, erosion: 0.6 }, limits).length, 2);
});

test('gate passes through when command has no commit or carries the bypass marker', () => {
  assert.equal(g.gate({ tool_input: { command: 'ls' } }), 0);
  assert.equal(g.gate({ tool_input: { command: 'git commit -m x # slop-ok' } }), 0);
  assert.equal(g.gate({}), 0);
});

// ---- E2E: 実 git repo と実ツール（uvx）で gate() を通す ----
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const HAS_UVX = fs.existsSync(path.join(os.homedir(), '.local', 'bin', 'uvx')) || spawnSync('uvx', ['--version']).status === 0;

function makeRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-gate-e2e-'));
  spawnSync('git', ['-C', root, 'init', '-q']);
  for (const [name, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true });
    fs.writeFileSync(path.join(root, name), content);
  }
  spawnSync('git', ['-C', root, 'add', '-A']);
  return root;
}

function captureStderr(fn) {
  const orig = console.error;
  const lines = [];
  console.error = (...a) => lines.push(a.join(' '));
  try {
    return { code: fn(), log: lines.join('\n') };
  } finally {
    console.error = orig;
  }
}

test('gate passes without tools when staged files are not source code', () => {
  const root = makeRepo({ 'README.md': '# x\n', 'a.json': '{}\n' });
  const r = captureStderr(() => g.gate({ cwd: root, tool_input: { command: 'git commit -m "docs"' } }));
  assert.equal(r.code, 0);
  assert.equal(r.log, '');
});

test('gate passes clean go, ruby and python code', { skip: !HAS_UVX }, () => {
  const root = makeRepo({
    'src/a.go': 'package main\n\nfunc a(x int) int {\n\tif x > 0 {\n\t\treturn 1\n\t}\n\treturn 2\n}\n',
    'lib/b.rb': 'def b(x)\n  x + 1\nend\n',
    'c.py': 'def c(x):\n    return x + 1\n',
  });
  const r = captureStderr(() => g.gate({ cwd: root, tool_input: { command: 'git commit -m "feat: x"' } }));
  assert.equal(r.code, 0);
  assert.match(r.log, /slop-gate PASS: verbosity 0\.000 .* erosion 0\.000/);
});

test('gate blocks duplicated ruby and a CC>10 go function', { skip: !HAS_UVX }, () => {
  let body = '';
  for (let i = 0; i < 12; i++) body += `  v${i} = x + ${i}\n  puts v${i} * ${i}\n`;
  let branches = '';
  for (let i = 0; i < 12; i++) branches += `\tif x == ${i} {\n\t\treturn ${i}\n\t}\n`;
  const root = makeRepo({
    'lib/d.rb': `def b(x)\n${body}end\n\ndef c(x)\n${body}end\n`,
    'e.go': `package main\n\n// big is a comment that must not dilute verbosity\n/* neither\n   this */\nfunc big(x int) int {\n${branches}\treturn -1\n}\n`,
  });
  const r = captureStderr(() => g.gate({ cwd: root, tool_input: { command: 'git commit -m "feat: slop"' } }));
  assert.equal(r.code, 2);
  assert.match(r.log, /BLOCKED: .*verbosity 0\.\d+ > 0\.21/);
  assert.match(r.log, /erosion 0\.[5-9]\d+ > 0\.48/);
  assert.match(r.log, /CC>10: big \(CC 13, e\.go\)/);
});

test('gate honours env thresholds', { skip: !HAS_UVX }, () => {
  const root = makeRepo({ 'a.py': 'def c(x):\n    return x + 1\n' });
  process.env.SLOP_GATE_VERBOSITY_MAX = '-1';
  try {
    const r = captureStderr(() => g.gate({ cwd: root, tool_input: { command: 'git commit -m "x"' } }));
    assert.equal(r.code, 2);
    assert.match(r.log, /verbosity 0\.000 > -1/);
  } finally {
    delete process.env.SLOP_GATE_VERBOSITY_MAX;
  }
});

test('gate fails open with a warning when the measurement tool breaks', () => {
  const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'slop-gate-fakeuvx-'));
  fs.writeFileSync(path.join(fake, 'uvx'), '#!/bin/sh\necho "Traceback: boom"\nexit 1\n', { mode: 0o755 });
  const root = makeRepo({ 'a.py': 'def c(x):\n    return x + 1\n' });
  const origPath = process.env.PATH;
  process.env.PATH = `${fake}${path.delimiter}${origPath}`;
  try {
    const r = captureStderr(() => g.gate({ cwd: root, tool_input: { command: 'git commit -m "x"' } }));
    assert.equal(r.code, 0);
    assert.match(r.log, /計測に失敗したため通します: scb-check の出力を解釈できません: Traceback: boom/);
  } finally {
    process.env.PATH = origPath;
  }
});
