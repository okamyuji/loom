'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const SCRIPT = path.join(__dirname, '..', 'agent-launch-notice.js');

function runHook(stdin) {
  return spawnSync(process.execPath, [SCRIPT], { input: stdin, encoding: 'utf8' });
}

test('prints a systemMessage naming the agent, the expected duration and that silence is not a hang', () => {
  const result = runHook(
    JSON.stringify({
      tool_name: 'Agent',
      tool_input: { description: 'Review jev-pr-triage (3/3)', subagent_type: 'general-purpose', prompt: 'x' },
    }),
  );
  assert.equal(result.status, 0);
  assert.equal(result.stderr, '');
  const output = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(output), ['systemMessage']);
  assert.match(output.systemMessage, /Review jev-pr-triage \(3\/3\)/);
  assert.match(output.systemMessage, /中央値6分/);
  assert.match(output.systemMessage, /9割が12分以内/);
  assert.match(output.systemMessage, /最長20分/);
  assert.match(output.systemMessage, /停止ではありません/);
  assert.match(output.systemMessage, /\/tasks/);
});

test('falls back to the agent type when the launch has no description', () => {
  const result = runHook(JSON.stringify({ tool_name: 'Agent', tool_input: { subagent_type: 'code-reviewer' } }));
  assert.equal(result.status, 0);
  assert.match(JSON.parse(result.stdout).systemMessage, /サブエージェント起動 code-reviewer。/);
});

test('still prints the notice when tool_input is missing', () => {
  const result = runHook(JSON.stringify({ tool_name: 'Agent' }));
  assert.equal(result.status, 0);
  assert.match(JSON.parse(result.stdout).systemMessage, /サブエージェント起動。目安は/);
});

test('exits 0 with no output on malformed stdin so a launch is never broken by this hook', () => {
  for (const stdin of ['', 'not json', '[1,2', 'null', '42', '"text"', '[]']) {
    const result = runHook(stdin);
    assert.equal(result.status, 0, `status for ${JSON.stringify(stdin)}`);
    assert.equal(result.stdout, '', `stdout for ${JSON.stringify(stdin)}`);
  }
});
