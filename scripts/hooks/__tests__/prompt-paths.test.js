'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pathsIn } = require('../lib/prompt-paths.js');

test('stops a path at full-width brackets, commas and periods', () => {
  assert.deepEqual(pathsIn('対象は /a/repo（ブランチ x）です。', '/h'), ['/a/repo']);
  assert.deepEqual(pathsIn('/a/repo、/b/repo。', '/h'), ['/a/repo', '/b/repo']);
});

test('drops ASCII periods, commas and colons that end a path', () => {
  assert.deepEqual(pathsIn('Review /a/repo. Then /b/repo, and /c/repo: done', '/h'), ['/a/repo', '/b/repo', '/c/repo']);
  assert.deepEqual(pathsIn('see /a/file.js now', '/h'), ['/a/file.js']);
});

test('expands ~ to the given home', () => {
  assert.deepEqual(pathsIn('see ~/devs/x and ~', '/h'), ['/h/devs/x']);
  assert.deepEqual(pathsIn('~/', '/'), []);
});

test('drops ~ paths when home is null', () => {
  assert.deepEqual(pathsIn('see ~/devs/x and /a/repo', null), ['/a/repo']);
});

test('keeps at most 50 candidates', () => {
  const text = Array.from({ length: 51 }, (_, i) => `/p${i}`).join(' ');
  const got = pathsIn(text, '/h');
  assert.equal(got.length, 50);
  assert.equal(got[49], '/p49');
});
