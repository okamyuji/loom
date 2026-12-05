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
  assert.deepEqual(pathsIn('Review /a/repo... ok', '/h'), ['/a/repo']);
});

test('reads a path written right after a colon', () => {
  assert.deepEqual(pathsIn('対象:/a/repo と path:/b/repo', '/h'), ['/a/repo', '/b/repo']);
});

test('strips a long run of trailing punctuation in linear time', () => {
  const start = Date.now();
  assert.deepEqual(pathsIn(`/r${'.'.repeat(200000)}x`, '/h').length, 1);
  assert.ok(Date.now() - start < 1000);
});

test('expands ~ to the given home', () => {
  assert.deepEqual(pathsIn('see ~/devs/x and ~', '/h'), ['/h/devs/x']);
  assert.deepEqual(pathsIn('~/', '/'), []);
});

test('keeps at most 50 candidates', () => {
  const text = Array.from({ length: 51 }, (_, i) => `/p${i}`).join(' ');
  const got = pathsIn(text, '/h');
  assert.equal(got.length, 50);
  assert.equal(got[49], '/p49');
});
