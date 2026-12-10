const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { decide } = require('../suppression-gate.js');

const edit = (file, before, after) => ({ tool_name: 'Edit', tool_input: { file_path: file, old_string: before, new_string: after } });

test('blocks an Edit that adds a lint disable to a code file', () => {
  assert.ok(decide(edit('/r/a.ts', 'x();', '// oxlint-disable-next-line no-await-in-loop\nx();')));
});

test('blocks each kind of suppression marker', () => {
  for (const m of ['// eslint-disable-line', '// Stryker disable next-line all', '// @ts-expect-error', '/* v8 ignore next */', 'x = 1  # noqa', '#[allow(dead_code)]', '//nolint:errcheck', '@SuppressWarnings("x")']) {
    assert.ok(decide(edit('/r/a.ts', '', m)), m);
  }
});

test('lets an Edit remove a suppression or keep the same count', () => {
  assert.strictEqual(decide(edit('/r/a.ts', '// eslint-disable-line\nx();', 'x();')), null);
  assert.strictEqual(decide(edit('/r/a.ts', '// eslint-disable-line\nx();', '// eslint-disable-line\ny();')), null);
});

test('ignores documents and the hook itself', () => {
  assert.strictEqual(decide(edit('/r/notes.md', '', 'oxlint-disable')), null);
  assert.strictEqual(decide(edit('/r/scripts/hooks/suppression-gate.js', '', 'oxlint-disable')), null);
});

test('a Write is compared with the file it replaces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-'));
  const file = path.join(dir, 'a.ts');
  fs.writeFileSync(file, '// eslint-disable-line\n');
  const w = (content) => ({ tool_name: 'Write', tool_input: { file_path: file, content } });
  assert.strictEqual(decide(w('// eslint-disable-line\nmore();\n')), null);
  assert.ok(decide(w('// eslint-disable-line\n// @ts-ignore\n')));
});

test('git commit is blocked when a staged code line adds a marker', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-git-'));
  const git = (...a) => spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
  git('init', '-q');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'ok();\n');
  fs.writeFileSync(path.join(dir, 'b.md'), 'oxlint-disable\n');
  git('add', '.');
  const commit = { tool_name: 'Bash', tool_input: { command: `git -C ${dir} commit -m x` } };
  assert.strictEqual(decide(commit), null);
  fs.writeFileSync(path.join(dir, 'a.ts'), 'ok();\n// Stryker disable next-line all\n');
  git('add', '.');
  assert.match(decide(commit), /a\.ts: \/\/ Stryker disable/);
  assert.strictEqual(decide({ tool_name: 'Bash', tool_input: { command: 'git status' } }), null);
});
