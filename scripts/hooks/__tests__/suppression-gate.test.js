const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { decide, commitOf } = require('../suppression-gate.js');

const edit = (file, before, after) => ({ tool_name: 'Edit', tool_input: { file_path: file, old_string: before, new_string: after } });

function repo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-git-'));
  const git = (...a) => {
    const r = spawnSync('git', ['-C', dir, ...a], { encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  git('init', '-q');
  git('config', 'user.email', 'not-a-real-user@example.invalid');
  git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(dir, 'a.ts'), 'ok();\n');
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { dir, git, write: (f, s) => fs.writeFileSync(path.join(dir, f), s) };
}
const bash = (command) => ({ tool_name: 'Bash', tool_input: { command } });

test('blocks an Edit that adds a lint disable to a code file', () => {
  assert.ok(decide(edit('/r/a.ts', 'x();', '// oxlint-disable-next-line no-await-in-loop\nx();')));
});

test('blocks each kind of suppression marker', () => {
  const markers = [
    '// eslint-disable-line', '// Stryker disable next-line all', '// @ts-expect-error', '/* v8 ignore next */',
    'x = 1  # noqa', '#[allow(dead_code)]', '//nolint:errcheck', '@SuppressWarnings("x")', 'x  # pragma: no cover',
    'x  # pyright: ignore', '# mypy: ignore-errors', '// deno-lint-ignore no-explicit-any', 'x  # nosec',
    '#pragma warning disable 4996', '// phpcs:ignore',
  ];
  for (const m of markers) assert.ok(decide(edit('/r/a.ts', '', m)), m);
});

test('covers C, C++ and Elixir sources', () => {
  for (const f of ['/r/a.c', '/r/a.cpp', '/r/a.h', '/r/a.ex']) assert.ok(decide(edit(f, '', '// NOLINT')), f);
});

test('lets an Edit remove a suppression or keep the same count', () => {
  assert.strictEqual(decide(edit('/r/a.ts', '// eslint-disable-line\nx();', 'x();')), null);
  assert.strictEqual(decide(edit('/r/a.ts', '// eslint-disable-line\nx();', '// eslint-disable-line\ny();')), null);
});

test('a MultiEdit counts every edit', () => {
  const multi = (edits) => ({ tool_name: 'MultiEdit', tool_input: { file_path: '/r/a.ts', edits } });
  assert.ok(decide(multi([{ old_string: 'a', new_string: 'b' }, { old_string: 'c', new_string: '// @ts-ignore\nc' }])));
  assert.strictEqual(decide(multi([{ old_string: '// @ts-ignore\nc', new_string: 'c' }])), null);
});

test('ignores documents and only this hook file itself', () => {
  assert.strictEqual(decide(edit('/r/notes.md', '', 'oxlint-disable')), null);
  assert.strictEqual(decide(edit(path.join(__dirname, '..', 'suppression-gate.js'), '', 'oxlint-disable')), null);
  assert.ok(decide(edit('/other/project/suppression-gate.ts', '', '// @ts-ignore')));
});

test('a Write is compared with the file it replaces', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-'));
  const file = path.join(dir, 'a.ts');
  fs.writeFileSync(file, '// eslint-disable-line\n// @ts-ignore\n');
  const w = (content) => ({ tool_name: 'Write', tool_input: { file_path: file, content } });
  assert.strictEqual(decide(w('// eslint-disable-line\nmore();\n')), null);
  assert.ok(decide(w('// eslint-disable-line\n// @ts-ignore\n// @ts-nocheck\n')));
});

test('git commit is blocked when a staged code line adds a marker, and passes when none does', () => {
  const r = repo();
  r.write('a.ts', 'ok();\nmore();\n');
  r.write('b.md', 'oxlint-disable\n');
  r.git('add', '.');
  const commit = bash(`git -C ${r.dir} commit -m x`);
  assert.strictEqual(decide(commit), null);
  r.write('a.ts', 'ok();\n// Stryker disable next-line all\n');
  r.git('add', '.');
  assert.match(decide(commit), /a\.ts: \/\/ Stryker disable/);
  assert.strictEqual(decide(bash('git status')), null);
});

test('git commit uses the hook cwd when no -C is given', () => {
  const r = repo();
  r.write('a.ts', '// @ts-ignore\n');
  r.git('add', '.');
  assert.match(decide({ ...bash('git commit -m x'), cwd: r.dir }), /a\.ts/);
});

test('commit -a, a pathspec and git add in the same command read the work tree', () => {
  const r = repo();
  r.write('a.ts', '// @ts-ignore\n');
  r.write('new.ts', '// eslint-disable-line\n');
  for (const c of [`git -C ${r.dir} commit -am x`, `git -C ${r.dir} commit -m x a.ts`, `git -C ${r.dir} add -A && git -C ${r.dir} commit -m x`]) {
    assert.ok(decide(bash(c)), c);
  }
  assert.match(decide(bash(`git -C ${r.dir} add -A && git -C ${r.dir} commit -m x`)), /new\.ts/);
});

test('a non-ASCII file name and an added line starting with ++ are still read', () => {
  const r = repo();
  r.write('あ.ts', '// @ts-ignore\n');
  r.write('a.ts', 'ok();\n++ y;\n// @ts-ignore\n');
  r.git('add', '.');
  const reason = decide(bash(`git -C ${r.dir} commit -m x`));
  assert.match(reason, /あ\.ts: /);
  assert.match(reason, /a\.ts: \/\/ @ts-ignore/);
});

test('a staged diff larger than 1 MiB is still read', () => {
  const r = repo();
  r.write('a.ts', `// @ts-ignore\n${'x();\n'.repeat(400000)}`);
  r.git('add', '.');
  assert.match(decide(bash(`git -C ${r.dir} commit -m x`)), /a\.ts/);
});

test('blocks when the diff cannot be read', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-nogit-'));
  assert.match(decide(bash(`git -C ${dir} commit -m x`)), /差分を読めません/);
});

test('git global options before commit are skipped', () => {
  assert.deepStrictEqual(commitOf('git -c k=v --no-pager commit -m x'), { dir: undefined, worktree: false });
  assert.deepStrictEqual(commitOf('/usr/bin/git -C "/a b" commit -a'), { dir: '/a b', worktree: true });
  assert.deepStrictEqual(commitOf('(git commit -m x)'), { dir: undefined, worktree: false });
  assert.strictEqual(commitOf('git log --grep commit'), null);
  assert.strictEqual(commitOf('echo git commit'), null);
});

test('a -C run skips this hook\'s own files whatever the hook cwd is', () => {
  const root = path.join(__dirname, '..', '..', '..');
  const gate = path.join(__dirname, '..', 'suppression-gate.js');
  const command = ['git', '-C', root, 'com' + 'mit', '-m', 'x', 'scripts/hooks/__tests__/suppression-gate.test.js'].join(' ');
  const code = `process.chdir(require('os').tmpdir()); const { decide } = require(${JSON.stringify(gate)}); console.log(JSON.stringify(decide({ tool_name: 'Bash', tool_input: { command: ${JSON.stringify(command)} } })))`;
  const out = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  assert.strictEqual(out.stdout.trim(), 'null', out.stderr);
});
