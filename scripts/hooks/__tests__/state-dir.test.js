'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const MODULE = path.join(__dirname, '..', 'lib', 'state-dir.js');

function withEnv(value, fn) {
  const saved = process.env.CLAUDE_PLUGIN_DATA;
  if (value === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
  else process.env.CLAUDE_PLUGIN_DATA = value;
  try {
    return fn(require(MODULE).stateDir);
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = saved;
  }
}

test('CLAUDE_PLUGIN_DATA があるときはその下の名前を返す', () => {
  assert.equal(withEnv('/x', (s) => s('ponytail-review')), path.join('/x', 'ponytail-review'));
});

test('CLAUDE_PLUGIN_DATA が無いときは ~/.claude/state の下の名前を返す', () => {
  assert.equal(
    withEnv(undefined, (s) => s('ponytail-review')),
    path.join(os.homedir(), '.claude', 'state', 'ponytail-review')
  );
});

test('CLAUDE_PLUGIN_DATA が空文字なら無いものとして扱う', () => {
  assert.equal(
    withEnv('', (s) => s('review-rounds')),
    path.join(os.homedir(), '.claude', 'state', 'review-rounds')
  );
});

test('呼ぶたびに環境変数を読み直す', () => {
  const { stateDir } = require(MODULE);
  const saved = process.env.CLAUDE_PLUGIN_DATA;
  try {
    process.env.CLAUDE_PLUGIN_DATA = '/a';
    assert.equal(stateDir('n'), path.join('/a', 'n'));
    process.env.CLAUDE_PLUGIN_DATA = '/b';
    assert.equal(stateDir('n'), path.join('/b', 'n'));
  } finally {
    if (saved === undefined) delete process.env.CLAUDE_PLUGIN_DATA;
    else process.env.CLAUDE_PLUGIN_DATA = saved;
  }
});
