const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'thinking-recall.sh');
const NO_JQ = spawnSync('jq', ['--version']).error ? 'jq が無い環境では jsonl の経路を通せない' : false;

function setup(lines) {
  const h = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'thinking-recall-jq-')));
  const dir = path.join(h, 'logs', 'proj');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'sa.jsonl'), lines.join('\n') + '\n');
  return h;
}

function entry(text) {
  return JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', sessionId: 'sa', message: { content: [{ type: 'thinking', thinking: text }] } });
}

function run(h, env = {}) {
  return spawnSync('bash', [SCRIPT, '-n', '10', '-j', '-p', path.join(h, 'logs')], {
    env: { ...process.env, HOME: h, ...env },
    encoding: 'utf8',
  });
}

test('jsonl の経路は壊れた行だけを飛ばし、後ろの正しい行を読み続ける', { skip: NO_JQ }, () => {
  const h = setup([entry('before'), '{broken', '42', entry('after')]);
  const r = run(h);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /before/);
  assert.match(r.stdout, /after/);
});

test('jsonl の経路は形の違う行（本文が文字列、message が文字列、thinking が数）を飛ばし、ほかの行の結果を出す', () => {
  const odd = [
    JSON.stringify({ type: 'assistant', timestamp: 't', sessionId: 'sa', message: { content: 'plain text' } }),
    JSON.stringify({ type: 'assistant', timestamp: 't', sessionId: 'sa', message: 'text' }),
    JSON.stringify({ type: 'assistant', timestamp: 't', sessionId: 'sa', message: { content: [{ type: 'thinking', thinking: 5 }] } }),
    JSON.stringify({ type: 'assistant', timestamp: 't', sessionId: 'sa', message: { content: ['x', null] } }),
  ];
  for (const order of [[entry('before'), ...odd, entry('after')], [entry('before'), entry('after'), ...odd]]) {
    const r = run(setup(order));
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /before/);
    assert.match(r.stdout, /after/);
  }
});

test('jsonl の経路は jq が失敗したら 0 でない終了コードで終わる', { skip: NO_JQ }, () => {
  const h = setup([entry('x')]);
  const stub = path.join(h, 'stub');
  fs.mkdirSync(stub);
  // 絞り込み側（最初の jq）だけを失敗させる。後段の整形側の失敗では、パイプの終了コードで偶然 0 でなくなる。
  const real = spawnSync('sh', ['-c', 'command -v jq'], { encoding: 'utf8' }).stdout.trim();
  fs.writeFileSync(path.join(stub, 'jq'), `#!/bin/sh\ncase "$1" in -c|-R) echo "jq: stub failure" >&2; exit 5;; esac\nexec ${real} "$@"\n`, { mode: 0o755 });
  const r = run(h, { PATH: `${stub}:${process.env.PATH}` });
  assert.notEqual(r.status, 0, r.stdout);
  assert.match(r.stderr, /stub failure/);
});
