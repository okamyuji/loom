'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'deferred-work-gate.js');

function transcript(turns) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dwg-'));
  const file = path.join(dir, 't.jsonl');
  const lines = [];
  for (const [prompt, reply] of turns) {
    lines.push({ type: 'user', message: { content: prompt } });
    lines.push({ type: 'assistant', message: { content: [{ type: 'text', text: reply }] } });
  }
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n'));
  return file;
}

function runHook(input) {
  const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(input), encoding: 'utf8' });
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

function blocked(reply) {
  const r = runHook({ transcript_path: transcript([['q', reply]]) });
  return r.out !== null && r.out.decision === 'block';
}

test('終わりの応答に未計測があれば止め、片づけてから報告するよう伝える', () => {
  const r = runHook({ transcript_path: transcript([['測って', '結論は A です。B との組み合わせは未計測です。']]) });
  assert.equal(r.status, 0);
  assert.equal(r.out.decision, 'block');
  assert.match(r.out.reason, /片づけ/);
  assert.match(r.out.reason, /未計測/);
});

test('未確認・未検証・未測定・未実施も止める', () => {
  for (const word of ['未確認', '未検証', '未測定', '未実施']) {
    assert.equal(blocked(`時間制限は${word}です。`), true, word);
  }
});

test('懸念・見送り・今後の課題・残件を残した終わりの応答は止める', () => {
  for (const s of ['懸念が1つあります。', 'この件は見送りました。', '今後の課題として残します。', '残件は2件です。']) {
    assert.equal(blocked(`実装しました。${s}`), true, s);
  }
});

test('残作業の節に項目があれば、節があっても止める', () => {
  assert.equal(blocked('完了です。\n\n## 残作業\n- 必須 B の計測。'), true);
});

test('残作業の節が「なし」なら通す', () => {
  assert.equal(blocked('完了です。\n\n## 残作業\nなし\n\n## アンカー\n目的 X'), false);
});

test('否定の形（懸念はありません、未確認のものは0件）は通す', () => {
  assert.equal(blocked('懸念はありません。見送りはなしです。'), false);
  assert.equal(blocked('残件はゼロです。'), false);
});

test('「待ち」の行がある途中経過の応答は通す', () => {
  assert.equal(blocked('Task 3 は未確認です。\n\n待ち Task 3 の実装（10:00 JST ごろ）。終わったら確かめます。'), false);
});

test('鉤括弧・コード・バッククォートの中の語は数えない', () => {
  assert.equal(blocked('規則は「懸念」「未確認」を載せないことです。'), false);
  assert.equal(blocked('grep のパターンは `未計測` です。\n```\necho 未確認\n```'), false);
});

test('last_assistant_message があれば、ターン途中の文でなく最後の応答だけを判定する', () => {
  const t = transcript([['q', '途中経過: 残件が3つあります。']]);
  const final = '片づけました。\n\n待ち Task 5 の実装（10:30 JST ごろ）。終わったら次へ進みます。';
  assert.equal(runHook({ transcript_path: t, last_assistant_message: final }).out, null);
  const bad = runHook({ transcript_path: transcript([['q', '全部終わりました。']]), last_assistant_message: '懸念が1つあります。' });
  assert.equal(bad.out.decision, 'block');
});

test('直前のターンだけを見る', () => {
  const t = transcript([['q1', 'これは未計測です。'], ['q2', '全部測りました。']]);
  assert.equal(runHook({ transcript_path: t }).out, null);
});

test('stop_hook_active のときは止めない（無限ループ防止）', () => {
  const t = transcript([['q', 'これは未計測です。']]);
  assert.equal(runHook({ transcript_path: t, stop_hook_active: true }).out, null);
});

test('入力が壊れていても止めない', () => {
  const r = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
});
