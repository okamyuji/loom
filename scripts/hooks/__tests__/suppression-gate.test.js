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

test('git global options and command prefixes before commit are skipped', () => {
  const plain = { dir: undefined, tracked: false, paths: [], untracked: [] };
  assert.deepStrictEqual(commitOf('git -c k=v --no-pager commit -m x'), plain);
  assert.deepStrictEqual(commitOf('FOO=1 env -i git commit -m x'), { unreadable: true });
  assert.deepStrictEqual(commitOf('sudo git commit -m x'), { unreadable: true });
  assert.deepStrictEqual(commitOf('git --git-dir=/x/.git commit -m x'), { unreadable: true });
  assert.deepStrictEqual(commitOf('/usr/bin/git -C "/a b" commit -a'), { dir: '/a b', tracked: true, paths: [], untracked: [] });
  assert.deepStrictEqual(commitOf('git -C ~/x commit -m x'), { dir: path.join(os.homedir(), 'x'), tracked: false, paths: [], untracked: [] });
  assert.deepStrictEqual(commitOf('(git commit -m x)'), plain);
  assert.deepStrictEqual(commitOf('git add a.ts && git add -u && git commit -m x'), { dir: undefined, tracked: true, paths: [], untracked: [{ paths: ['a.ts'], force: false }] });
  assert.strictEqual(commitOf('git log --grep commit'), null);
  assert.strictEqual(commitOf('echo git commit'), null);
});

test('file names with spaces or quotes are still read', () => {
  const r = repo();
  r.write('sp ace.js', '// eslint-disable-next-line\n');
  r.write('q"uote.js', '// eslint-disable\n');
  r.git('add', '.');
  const reason = decide(bash(`git -C ${r.dir} commit -m x`));
  assert.match(reason, /sp ace\.js: /);
  assert.match(reason, /q"uote\.js: /);
});

test('commit -a does not read untracked files, and git add reads only the files it names', () => {
  const r = repo();
  r.write('stray.ts', '// @ts-ignore\n');
  assert.strictEqual(decide(bash(`git -C ${r.dir} commit -am x`)), null);
  r.write('b.ts', 'ok();\n');
  assert.strictEqual(decide(bash(`git -C ${r.dir} add b.ts && git -C ${r.dir} commit -m x`)), null);
  assert.match(decide(bash(`git -C ${r.dir} add stray.ts && git -C ${r.dir} commit -m x`)), /stray\.ts/);
});

test('flake8 and ruff noqa, Kotlin file suppress, Rust expect and stylelint are caught', () => {
  for (const [f, m] of [['/r/a.py', '# flake8: noqa'], ['/r/a.py', '# ruff: noqa'], ['/r/a.kt', '@file:Suppress("x")'], ['/r/a.rs', '#[expect(dead_code)]'], ['/r/a.pyi', 'x  # type: ignore'], ['/r/a.css', '/* stylelint-disable */']]) {
    assert.ok(decide(edit(f, '', m)), `${f} ${m}`);
  }
});

test('a -C run skips this hook\'s own files whatever the hook cwd is', () => {
  const root = path.join(__dirname, '..', '..', '..');
  const gate = path.join(__dirname, '..', 'suppression-gate.js');
  const command = ['git', '-C', root, 'com' + 'mit', '-m', 'x', 'scripts/hooks/__tests__/suppression-gate.test.js'].join(' ');
  const code = `process.chdir(require('os').tmpdir()); const { decide } = require(${JSON.stringify(gate)}); console.log(JSON.stringify(decide({ tool_name: 'Bash', tool_input: { command: ${JSON.stringify(command)} } })))`;
  const out = spawnSync(process.execPath, ['-e', code], { encoding: 'utf8' });
  assert.strictEqual(out.stdout.trim(), 'null', out.stderr);
});

test('moving a file that already holds a suppression is not blocked, but adding one while moving is', () => {
  const r = repo();
  r.write('old.ts', `// @ts-ignore\n${'line();\n'.repeat(20)}`);
  r.git('add', '.');
  r.git('commit', '-q', '-m', 'old');
  r.git('mv', 'old.ts', 'moved.ts');
  assert.strictEqual(decide(bash(`git -C ${r.dir} commit -m x`)), null);
  r.write('moved.ts', `// @ts-ignore\n${'line();\n'.repeat(20)}// eslint-disable-line\n`);
  r.git('add', '.');
  assert.match(decide(bash(`git -C ${r.dir} commit -m x`)), /moved\.ts: \/\/ eslint-disable-line/);
});

test('a mode-only change adds no lines', () => {
  const r = repo();
  r.git('update-index', '--chmod=+x', 'a.ts');
  assert.strictEqual(decide(bash(`git -C ${r.dir} commit -m x`)), null);
});

test('a commit run from a subdirectory still reads every tracked file', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, 'pkg', 'sub'), { recursive: true });
  r.write('top.ts', '// eslint-disable\n');
  r.write('pkg/sub/a.ts', '// eslint-disable-next-line\n');
  r.git('add', '-A');
  const sub = path.join(r.dir, 'pkg', 'sub');
  for (const input of [{ ...bash('git commit -m x'), cwd: sub }, bash(`git -C ${sub} commit -m x`)]) {
    const reason = decide(input);
    assert.match(reason, /top\.ts: /);
    assert.match(reason, /pkg\/sub\/a\.ts: /);
  }
});

test('a git add in a subdirectory reads the untracked files relative to it', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, 'pkg'));
  r.write('pkg/n.ts', '// @ts-ignore\n');
  const pkg = path.join(r.dir, 'pkg');
  assert.match(decide(bash(`git -C ${pkg} add n.ts && git -C ${pkg} commit -m x`)), /n\.ts/);
});

test('commands that only look like a commit are stopped as unreadable', () => {
  const r = repo();
  for (const c of ['FOO="a b" git commit -m x', 'env -u X git commit -m x', "bash -c 'git commit -m x'"]) {
    assert.match(decide({ ...bash(c), cwd: r.dir }), /読めません/, c);
  }
  for (const c of ['git log --grep commit', 'grep -n "git commit" notes.txt', 'echo git commit', 'time grep -r "git commit" .', 'bash scripts/x.sh "git commit"']) assert.strictEqual(decide({ ...bash(c), cwd: r.dir }), null, c);
});

test('git add -f reads an ignored file it takes in', () => {
  const r = repo();
  r.write('.gitignore', 'ig.ts\n');
  r.write('ig.ts', '// eslint-disable\n');
  assert.match(decide(bash(`git -C ${r.dir} add -f ig.ts && git -C ${r.dir} commit -m x`)), /ig\.ts/);
});

test('a commit rewritten by rtk is still read', () => {
  const r = repo();
  r.write('a.ts', '// @ts-ignore\n');
  r.git('add', '-A');
  for (const c of [`rtk git -C ${r.dir} commit -m x`, `rtk proxy git -C ${r.dir} commit -m x`]) assert.match(decide(bash(c)), /a\.ts: /, c);
});

test('GIT_DIR in front of git commit is stopped as unreadable', () => {
  const r = repo();
  assert.match(decide({ ...bash(`GIT_DIR=${r.dir}/.git git commit -m x`), cwd: r.dir }), /読めません/);
});

test('a relative -C is resolved from the hook cwd', () => {
  const r = repo();
  fs.mkdirSync(path.join(r.dir, 'sub'));
  r.write('sub/a.ts', '// @ts-ignore\n');
  r.git('add', '-A');
  assert.match(decide({ ...bash('git -C sub commit -m x'), cwd: r.dir }), /sub\/a\.ts/);
});

test('re-indenting an existing suppression is not blocked', () => {
  const r = repo();
  r.write('a.ts', 'ok();\n// eslint-disable-next-line no-x\nx();\n');
  r.git('add', '-A');
  r.git('commit', '-q', '-m', 'base');
  r.write('a.ts', 'ok();\n    // eslint-disable-next-line no-x\nx();\n');
  r.git('add', '-A');
  assert.strictEqual(decide(bash(`git -C ${r.dir} commit -m x`)), null);
});

test('many changed files are read with a fixed number of git runs', () => {
  const r = repo();
  for (let i = 0; i < 1500; i += 1) r.write(`f${i}.ts`, `ok${i}();\n`);
  r.write('f1499.ts', '// @ts-ignore\n');
  r.git('add', '-A');
  const started = Date.now();
  assert.match(decide(bash(`git -C ${r.dir} commit -m x`)), /f1499\.ts/);
  assert.ok(Date.now() - started < 5000, `${Date.now() - started} ms`);
});

test('options that take a value are not read as a pathspec', () => {
  const r = repo();
  r.write('a.ts', '// eslint-disable-next-line\n');
  const run = (opts) => decide(bash(['git', '-C', r.dir, 'com' + 'mit', ...opts, '-m', 'x'].join(' ')));
  assert.strictEqual(run([]), null);
  for (const opts of [['--trailer', '"T: x"'], ['--cleanup', 'strip'], ['--reuse-message', 'HEAD']]) assert.strictEqual(run(opts), null, opts.join(' '));
});

test('--pathspec-from-file reads the work tree', () => {
  const r = repo();
  r.write('a.ts', '// eslint-disable-next-line\n');
  r.write('list.txt', 'a.ts\n');
  const run = (opts) => decide(bash(['git', '-C', r.dir, 'com' + 'mit', ...opts, '-m', 'x'].join(' ')));
  for (const opts of [['--pathspec-from-file=list.txt'], ['--pathspec-from-file', 'list.txt'], ['--pathspec-from=list.txt'], ['--inc', 'a.ts']]) {
    assert.match(run(opts), /a\.ts: /, opts.join(' '));
  }
  assert.strictEqual(run(['--no-verify']), null);
});

const cm = (dir, ...opts) => bash(['git', '-C', dir, 'com' + 'mit', ...opts].join(' '));

test('commit -p and --patch read the work tree', () => {
  const r = repo();
  r.write('a.ts', '// @ts-ignore\n');
  for (const opts of [['-p'], ['--patch'], ['--patc'], ['-pm', 'x']]) assert.match(decide(cm(r.dir, ...opts, '-m', 'x')), /a\.ts: /, opts.join(' '));
});

test('a scan past its time budget blocks the commit', () => {
  const r = repo();
  assert.match(decide(cm(r.dir, '-m', 'x'), { budgetMs: 0 }), /読めません/);
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-slowgit-'));
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nsleep 5\n', { mode: 0o755 });
  const saved = process.env.PATH;
  process.env.PATH = `${bin}${path.delimiter}${saved}`;
  try {
    const started = Date.now();
    assert.match(decide(cm(r.dir, '-m', 'x'), { budgetMs: 300 }), /読めません/);
    assert.ok(Date.now() - started < 3000);
  } finally {
    process.env.PATH = saved;
  }
});

test('parentheses inside a quoted message do not narrow the commit to its words', () => {
  const r = repo();
  r.write('a.ts', '// @ts-ignore\n');
  r.write('b.ts', 'x\n');
  r.git('add', 'a.ts');
  for (const m of ['"fix: read paths (CodeRabbit)"', '"update b.ts (typo)"', "'a b (c)'"])
    assert.match(decide(cm(r.dir, '-m', m)), /a\.ts: /, m);
});

test('NOLINTNEXTLINE and NOLINTBEGIN are caught in C++', () => {
  for (const m of ['// NOLINTNEXTLINE(bugprone-x)', '// NOLINTBEGIN', '// NOLINT']) assert.ok(decide(edit('/r/a.cpp', '', m)), m);
});

test('a second marker on the same line counts', () => {
  assert.ok(decide(edit('/r/a.ts', '/* eslint-disable no-alert */', '/* eslint-disable no-alert */ // @ts-ignore')));
  const r = repo();
  r.write('a.ts', '/* eslint-disable no-alert */\n');
  r.git('add', '-A');
  r.git('com' + 'mit', '-q', '-m', 'base');
  r.write('a.ts', '/* eslint-disable no-alert */ // @ts-ignore\n');
  r.git('add', '-A');
  assert.match(decide(cm(r.dir, '-m', 'x')), /a\.ts: /);
});

test('an Edit of part of a word is judged on the whole file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-'));
  const file = path.join(dir, 'a.ts');
  fs.writeFileSync(file, '// eslint-enable\nx();\n');
  assert.ok(decide(edit(file, 'enable', 'disable')));
  assert.strictEqual(decide(edit(file, 'x();', 'y();')), null);
  const all = { tool_name: 'Edit', tool_input: { file_path: file, old_string: 'x', new_string: '// @ts-ignore\nx', replace_all: true } };
  assert.ok(decide(all));
});

test('a commit with a pathspec reads only those paths', () => {
  const r = repo();
  r.write('b.ts', 'ok();\n');
  r.git('add', '-A');
  r.git('com' + 'mit', '-q', '-m', 'base');
  r.write('a.ts', '// @ts-ignore\n');
  r.write('b.ts', 'more();\n');
  assert.strictEqual(decide(cm(r.dir, '-m', 'x', 'b.ts')), null);
  r.write('b.ts', '// eslint-disable\n');
  assert.match(decide(cm(r.dir, '-m', 'x', '--', 'b.ts')), /b\.ts: /);
});

test('a pathspec reaches git as written, magic forms and paths from a subdirectory included', () => {
  const r = repo();
  r.write('b.ts', 'ok();\n');
  fs.mkdirSync(path.join(r.dir, 'sub'));
  r.write('sub/c.ts', 'ok();\n');
  r.git('add', '-A');
  r.git('com' + 'mit', '-q', '-m', 'base');
  r.write('b.ts', '// eslint-disable\n');
  assert.match(decide(cm(r.dir, '-m', 'x', '--', "':(top)b.ts'")), /b\.ts: /);
  assert.match(decide(cm(path.join(r.dir, 'sub'), '-m', 'x', '--', '../b.ts')), /b\.ts: /);
  assert.strictEqual(decide(cm(path.join(r.dir, 'sub'), '-m', 'x', '--', 'c.ts')), null);
});

test('a code file marked -diff is still read as text', () => {
  const r = repo();
  r.write('.gitattributes', '*.ts -diff\n');
  r.write('code.ts', '// @ts-ignore\n');
  r.git('add', '-A');
  assert.match(decide(cm(r.dir, '-m', 'x')), /code\.ts: /);
});

test('an initial commit -a reads the work tree against the empty tree', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'supp-init-'));
  spawnSync('git', ['-C', dir, 'init', '-q']);
  fs.writeFileSync(path.join(dir, 'a.ts'), 'ok();\n');
  spawnSync('git', ['-C', dir, 'add', '-A']);
  assert.strictEqual(decide(cm(dir, '-m', 'x')), null);
  fs.writeFileSync(path.join(dir, 'a.ts'), '// @ts-ignore\n');
  assert.match(decide(cm(dir, '-am', 'x')), /a\.ts: /);
});

test('swapping one kind of marker for another is a new suppression', () => {
  assert.ok(decide(edit('/r/a.ts', '// eslint-disable-next-line', '// @ts-ignore')));
  const r = repo();
  r.write('a.ts', '// eslint-disable-next-line\nx();\n');
  r.git('add', '-A');
  r.git('com' + 'mit', '-q', '-m', 'base');
  r.write('a.ts', '// @ts-ignore\nx();\n');
  r.git('add', '-A');
  assert.match(decide(cm(r.dir, '-m', 'x')), /a\.ts: \/\/ @ts-ignore/);
});
