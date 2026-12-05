'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'clock-time-gate.js');
const { judge, findUtc } = require(SCRIPT);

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

test('地の文の ISO 形式の UTC 時刻を見つける', () => {
  assert.equal(findUtc('CI は 2026-12-05T01:23:45Z に落ちました。'), '2026-12-05T01:23:45Z');
  assert.equal(findUtc('起動は 2026-12-05 01:23Z です。'), '2026-12-05 01:23Z');
  assert.equal(findUtc('ログは 2026-12-05T01:23:45.123Z の行です。'), '2026-12-05T01:23:45.123Z');
});

test('地の文の「UTC」付きの時刻を見つける', () => {
  assert.equal(findUtc('cron は 10:00 UTC に動きます。'), '10:00 UTC');
  assert.equal(findUtc('cron は UTC 10:00 に動きます。'), 'UTC 10:00');
  assert.equal(findUtc('cron は 10:00(UTC) に動きます。'), '10:00(UTC)');
  assert.equal(findUtc('枠は 9:05 UTC に戻ります。'), '9:05 UTC');
  assert.equal(findUtc('枠は UTC 9:05 に戻ります。'), 'UTC 9:05');
});

test('JST の時刻と、時刻を伴わない UTC の語は止めない', () => {
  assert.equal(findUtc('10:23 JST に終わりました。2026-12-05T10:23+09:00 の記録です。'), null);
  assert.equal(findUtc('ログの時刻は UTC で残ります。'), null);
});

test('UTC+9 のようにずれを添えた JST の時刻は止めない', () => {
  assert.equal(findUtc('終了は 19:00 (UTC+9) です。'), null);
  assert.equal(findUtc('終了は 19:00 UTC+9 です。'), null);
  assert.equal(findUtc('枠は UTC-5 10:00 の地域です。'), null);
  assert.equal(findUtc('会議は 10:00 UTC-5 です。'), null);
});

test('ずれが0の UTC 表記は UTC として見つける', () => {
  assert.equal(findUtc('時刻は12:34 UTC+00:00です。'), '12:34 UTC+00:00');
  assert.equal(findUtc('時刻は12:34 UTC+0000です。'), '12:34 UTC+0000');
  assert.equal(findUtc('時刻は12:34 (UTC+0)です。'), '12:34 (UTC+0)');
  assert.equal(findUtc('時刻は12:34 UTC-00:00です。'), '12:34 UTC-00:00');
  assert.equal(findUtc('時刻は UTC+00:00 12:34 です。'), 'UTC+00:00 12:34');
});

test('ずれが0でない UTC 表記は 0 で始まっても止めない', () => {
  assert.equal(findUtc('終了は 19:00 UTC+09:00 です。'), null);
  assert.equal(findUtc('終了は 19:00 UTC+0900 です。'), null);
  assert.equal(findUtc('終了は 19:00 UTC+05:30 です。'), null);
});

test('+00:00 で書いた ISO 形式の UTC 時刻も見つける', () => {
  assert.equal(findUtc('CI は 2026-12-05T01:23:45+00:00 に落ちました。'), '2026-12-05T01:23:45+00:00');
  assert.equal(findUtc('CI は 2026-12-05T01:23:45+0000 に落ちました。'), '2026-12-05T01:23:45+0000');
});

test('コードの中の UTC 時刻は引用として見ない', () => {
  assert.equal(findUtc('値は `2026-12-05T01:23:45Z` です。'), null);
  assert.equal(findUtc('```\nts=2026-12-05T01:23:45Z\n10:00 UTC\n```\n終わりました。'), null);
});

test('複数のバッククォートで囲んだ値も引用として見ない', () => {
  assert.equal(findUtc('値は ``2026-12-05T01:23:45Z`` です。'), null);
  assert.equal(findUtc('値は `` `x` 10:00 UTC `` です。'), null);
  assert.equal(findUtc('値は ``a`` と 10:00 UTC です。'), '10:00 UTC');
  assert.equal(findUtc('値は `a` と 10:00 UTC と `b` です。'), '10:00 UTC');
});

test('バッククォートの数が合わない区切りは引用にしない', () => {
  assert.equal(findUtc('`` 10:00 UTC `a` です。'), '10:00 UTC');
  assert.equal(findUtc('`a``b 10:00 UTC` です。'), null);
  assert.equal(findUtc('`a\n10:00 UTC `'), '10:00 UTC');
  assert.equal(findUtc('x ``` 10:00 UTC ` です。'), '10:00 UTC');
});

test('ずれが0でも時と分を区切った 0:30 などのずれは止めない', () => {
  assert.equal(findUtc('枠は 10:00 UTC+00:30 です。'), null);
  assert.equal(findUtc('枠は 10:00 UTC+0:30 です。'), null);
});

test('hook は UTC 時刻と待ちの時刻のずれを1回の停止でまとめて指摘する', () => {
  const now = new Date(Date.now() + 9 * 3600e3);
  const far = `${(now.getUTCHours() + 6) % 24}:00`;
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ last_assistant_message: `CI は 2026-12-05T01:23:45Z に落ちました。\n\n待ち 修正（${far} ごろ終了の見込み）。` }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /2026-12-05T01:23:45Z/);
  assert.ok(out.reason.includes(`「${far}」`));
  assert.match(out.reason, /date/);
});

test('hook は地の文の UTC 時刻を JST に直すよう止める', () => {
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ last_assistant_message: 'CI は 2026-12-05T01:23:45Z に落ちました。' }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  const out = JSON.parse(r.stdout);
  assert.equal(out.decision, 'block');
  assert.match(out.reason, /2026-12-05T01:23:45Z/);
  assert.match(out.reason, /JST/);
});

test('hook は2回目の停止（stop_hook_active）では UTC 時刻でも止めない', () => {
  const r = spawnSync(process.execPath, [SCRIPT], {
    input: JSON.stringify({ stop_hook_active: true, last_assistant_message: '2026-12-05T01:23:45Z' }),
    encoding: 'utf8',
  });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});
