'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'japanese-output-gate.js');

const user = (text) => ({ type: 'user', message: { content: text } });
const toolResult = () => ({ type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } });
const say = (text) => ({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

function runHook(entries, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jog-'));
  const file = path.join(dir, 't.jsonl');
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n'));
  const r = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify({ transcript_path: file, ...extra }), encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return { status: r.status, out: r.stdout ? JSON.parse(r.stdout) : null };
}

const JA_LONG = 'バックエンドのGo移植を続けています。依存は公開から3日以上たったバージョンにします。テストはすべて通りました。';

test('日本語の応答は通す', () => {
  assert.equal(runHook([user('進めて'), say(JA_LONG)]).out, null);
});

test('英語だけの応答は止める', () => {
  const r = runHook([user('進めて'), say('All three packages pass with full coverage. Next is the API Gateway handler, test first.')]);
  assert.equal(r.out.decision, 'block');
  assert.match(r.out.reason, /日本語/);
});

test('前後が日本語でも、途中の英語のメッセージを1つでも含めば止めて、その文を示す', () => {
  const r = runHook([
    user('進めて'),
    say(JA_LONG),
    toolResult(),
    say('Mismatch on the test side: json/v2 matches names case-sensitively.'),
    toolResult(),
    say(JA_LONG + JA_LONG + JA_LONG),
  ]);
  assert.equal(r.out.decision, 'block');
  assert.match(r.out.reason, /Mismatch on the test side/);
});

test('コード、パス、URLだけの英字は数えない', () => {
  const r = runHook([user('x'), say('`go test -count=1 ./internal/...` と https://example.com/some/long/path を実行します。\n```\nfunc main() { fmt.Println("hello world from a long code block") }\n```')]);
  assert.equal(r.out, null);
});

test('短い英語の断片は止めない', () => {
  assert.equal(runHook([user('x'), say('Tool loaded.')]).out, null);
});

test('直前のユーザー発話より前の英語は見ない', () => {
  assert.equal(runHook([say('This old reply was entirely in English and quite long.'), user('次'), say(JA_LONG)]).out, null);
});

test('書き直しの最中（stop_hook_active）と壊れた入力では何もしない', () => {
  assert.equal(runHook([user('x'), say('All three packages pass with full coverage now.')], { stop_hook_active: true }).out, null);
  const r = spawnSync(process.execPath, [SCRIPT], { input: 'not json', encoding: 'utf8' });
  assert.equal(r.stdout, '');
});

test('英字30字で止め、29字では止めない', () => {
  const thirty = 'abcde '.repeat(6).trim();
  assert.equal(runHook([user('x'), say(thirty)]).out.decision, 'block');
  assert.equal(runHook([user('x'), say(thirty.slice(1))]).out, null);
});

test('英語のメッセージが複数あれば、最初のものを先頭80字で示し、その比率を出す', () => {
  const first = 'First English report ' + 'x'.repeat(100);
  const r = runHook([user('x'), say(first), toolResult(), say('Second English report that also has enough letters.'), toolResult(), say(JA_LONG.repeat(5))]);
  const quoted = r.out.reason.match(/該当箇所「([^」]*)」/)[1];
  assert.equal(quoted, first.slice(0, 80));
  assert.match(r.out.reason, /日本語比率 0%/);
});

test('先頭80字はコードポイントで数え、絵文字を途中で割らない', () => {
  const text = 'English report that is long enough ' + 'x'.repeat(44) + '😀 trailing words here';
  const r = runHook([user('x'), say(text)]);
  const quoted = r.out.reason.match(/該当箇所「([^」]*)」/)[1];
  assert.equal(quoted, Array.from(text).slice(0, 80).join(''));
  assert.ok(quoted.endsWith('😀'));
});

test('最後の応答がまだtranscriptに書かれていなくても、英語なら止める', () => {
  const r = runHook([user('進めて'), say(JA_LONG)], {
    last_assistant_message: 'All three packages pass with full coverage. Next is the API Gateway handler, test first.',
  });
  assert.equal(r.out && r.out.decision, 'block');
});

test('transcriptが読めなくても、パスが渡されなくても、最後の応答が英語なら止める', () => {
  for (const transcript_path of [path.join(os.tmpdir(), 'no-such-transcript.jsonl'), undefined]) {
    const r = runHook([], {
      transcript_path,
      last_assistant_message: 'All three packages pass with full coverage. Next is the API Gateway handler, test first.',
    });
    assert.equal(r.out && r.out.decision, 'block', String(transcript_path));
  }
});
