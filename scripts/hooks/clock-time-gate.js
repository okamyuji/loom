#!/usr/bin/env node
// Stop hook: 待ちの行に書いた終了の目安の時刻が実際の時計と大きくずれているとき、または地の文に UTC の時刻があるときに止める。
// 時計を見ずに時刻を見積もる癖が、memory（feedback-time-from-clock）の後も 2026-11-22 に再発したため、フックで強制する。
// 過去の出来事の時刻は待ちの行の外に書くので、待ちの行だけを見る。
'use strict';
const fs = require('fs');

const WAITING_LINE = /^待ち\s.*$/gm;
const CLOCK = /(?<![\d:])(\d{1,2}):(\d{2})(?![\d:])/g;
const DAY = 24 * 60;
// 書いてから表示されるまでの遅れは許し、それより前は時計を見ていない証拠とみなす。
const PAST_SLACK = 10;
// 待ちの目安としては長すぎる。これより先は見積もりのずれとみなす。
const FUTURE_LIMIT = 3 * 60;

const ISO_UTC = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|\+00:?00)/;
// 「19:00 (UTC+9)」のようにずれを添えた書き方は JST などの表記なので除く。ずれが0の「UTC+00:00」は UTC として扱う。
const UTC_LABEL = String.raw`UTC(?:[+-]0{1,2}(?::?00)?(?![\d:])|(?![+-]))`;
const LABELED_UTC = new RegExp(String.raw`\d{1,2}:\d{2} ?\(?${UTC_LABEL}\)?|${UTC_LABEL} \d{1,2}:\d{2}`);

// インラインのコードは、開きと同じ数のバッククォートで、同じ行の中で閉じる（CommonMark の code span と違い、行はまたがない）。
function stripCode(text) {
  return text.replace(/```[\s\S]*?```/g, ' ').replace(/(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, ' ');
}

// 利用者に見せる時刻は JST で書く規則（rules/CLAUDE.md）を強制する。コードの中の値は引用として扱う。
function findUtc(text) {
  const t = stripCode(text);
  const m = t.match(ISO_UTC) || t.match(LABELED_UTC);
  return m ? m[0] : null;
}

function judge(text, nowMinutes) {
  const t = stripCode(text);
  for (const line of t.match(WAITING_LINE) || []) {
    for (const m of line.matchAll(CLOCK)) {
      const h = Number(m[1]);
      const min = Number(m[2]);
      if (h > 23 || min > 59) continue;
      // 今からの差を -12時間〜+12時間に揃え、日付をまたぐ見込みも扱う。
      const diff = ((h * 60 + min - nowMinutes + DAY + DAY / 2) % DAY) - DAY / 2;
      if (diff < -PAST_SLACK || diff > FUTURE_LIMIT) return m[0];
    }
  }
  return null;
}

function nowJstMinutes() {
  const d = new Date(Date.now() + 9 * 3600e3);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  if (input.stop_hook_active) return;
  if (typeof input.last_assistant_message !== 'string') return;
  // 2回目の停止は stop_hook_active で素通りするので、両方の指摘を1回目にまとめて出す。
  const reasons = [];
  const utc = findUtc(input.last_assistant_message);
  if (utc) {
    reasons.push(`応答の地の文に UTC の時刻「${utc}」があります。利用者に見せる時刻は JST（UTC+9）に直して書いてください。` +
      'ログやデータの値をそのまま引用するとき、利用者が UTC を求めたときは、値をバッククォートで囲んでください。');
  }
  const now = nowJstMinutes();
  const found = judge(input.last_assistant_message, now);
  if (found) {
    const hh = Math.floor(now / 60);
    const mm = String(now % 60).padStart(2, '0');
    reasons.push(`待ちの行の時刻「${found}」が、今の時刻 ${hh}:${mm}（JST）と合いません。` +
      '時刻を書く前に `TZ=Asia/Tokyo date +%H:%M` で今の時刻を確かめ、所要時間を足して書き直してください。' +
      '所要時間しか分からないときは「約N分後」と書いてください。');
  }
  if (reasons.length === 0) return;
  process.stdout.write(JSON.stringify({ decision: 'block', reason: reasons.join('\n') }));
}

if (require.main === module) main();

module.exports = { judge, findUtc };
