'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'clock-time-gate.js');
const { judge } = require(SCRIPT);

const at = (h, m) => h * 60 + m;

test('待ちの行の時刻が今より何時間も先なら止める', () => {
  assert.match(judge('待ち 修正（20:00 JST ごろ終了の見込み）。終わったら進みます。', at(16, 30)), /20:00/);
});

test('待ちの行の時刻が今より前なら止める', () => {
  assert.match(judge('待ち 修正（9:30 ごろ終了の見込み）。', at(16, 30)), /9:30/);
});

test('今から3時間以内の時刻は通す', () => {
  assert.equal(judge('待ち 修正（17:10 ごろ終了の見込み）。', at(16, 30)), null);
  assert.equal(judge('待ち 修正（19:20 ごろ）。', at(16, 30)), null);
});

test('日付をまたぐ見込みも今からの差で判定する', () => {
  assert.equal(judge('待ち 修正（0:20 ごろ終了）。', at(23, 50)), null);
  assert.match(judge('待ち 修正（23:40 ごろ終了）。', at(0, 20)), /23:40/);
});

test('数分の書き遅れは通す', () => {
  assert.equal(judge('待ち CI（16:25 ごろ終了）。', at(16, 30)), null);
});

test('待ちの行の外にある過去の時刻は止めない', () => {
  assert.equal(judge('13:35 にコミットがそろいました。\n\n待ち 修正（約 20 分後）。', at(16, 30)), null);
});

test('コードの中の時刻は見ない', () => {
  assert.equal(judge('待ち `sleep 09:00` の実行（約 5 分）。', at(16, 30)), null);
});

test('hook は実際の時計で判定し、ずれた時刻の応答を止める', () => {
  const now = new Date(Date.now() + 9 * 3600e3);
  const far = `${(now.getUTCHours() + 6) % 24}:00`;
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ last_assistant_message: `待ち 修正（${far} ごろ終了の見込み）。` }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /date/);
});

test('hook は今に近い時刻の応答を通す', () => {
  const soon = new Date(Date.now() + 9 * 3600e3 + 20 * 60e3);
  const t = `${soon.getUTCHours()}:${String(soon.getUTCMinutes()).padStart(2, '0')}`;
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ last_assistant_message: `待ち 修正（${t} ごろ終了の見込み）。` }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});
