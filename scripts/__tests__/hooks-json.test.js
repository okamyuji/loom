const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const hooksFile = path.join(root, 'hooks', 'hooks.json');
const R = '${CLAUDE_PLUGIN_ROOT}';
const UNWRAP = 'scripts/hooks/sbx-unwrap-run.js';
const h = (name) => `scripts/hooks/${name}`;

// settings.json から移した項目。event、matcher、実行方法、スクリプト、引数、任意の timeout / async / statusMessage を持つ。
// unwrap は sbx-unwrap-run.js 経由で呼ぶ項目。runner が無い項目はスクリプトを直接実行する。
const EXPECTED = [
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', script: h('home-bulk-delete-gate.js') },
  { event: 'PreToolUse', matcher: 'Bash|Agent|Task', runner: 'node', script: h('review-round-budget.js'), args: 'check' },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', script: h('block-plain-vite.js') },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', script: h('block-eslint-prettier.js') },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('block-no-verify-precise.js') },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('ponytail-review-gate.js'), args: 'gate', timeout: 10 },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('security-review-gate.js'), args: 'gate', timeout: 10 },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('loom-main-tree-gate.js'), timeout: 10 },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('slop-gate.js'), timeout: 120 },
  { event: 'PreToolUse', matcher: 'Bash|Agent|Task|Monitor', runner: 'node', script: h('japanese-description-gate.js') },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('gitleaks-push-gate.js'), timeout: 120, statusMessage: 'push前の秘密情報検査' },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('coderabbit-merge-gate.js'), timeout: 60 },
  { event: 'PreToolUse', matcher: 'Bash', runner: 'node', unwrap: true, script: h('pbt-push-gate.js'), timeout: 30 },
  { event: 'PreToolUse', matcher: 'Skill', runner: 'node', script: h('tla-plan-gate.js'), timeout: 30 },
  { event: 'PostCompact', runner: 'bash', script: h('post-compact-distill.sh'), timeout: 10, statusMessage: '知識を蒸留中...' },
  { event: 'SessionStart', runner: 'node', script: 'ja-style/check.js', args: 'session-start', timeout: 5 },
  { event: 'UserPromptSubmit', runner: 'bash', script: h('respond-before-acting.sh'), timeout: 5 },
  { event: 'UserPromptSubmit', runner: 'node', script: h('ponytail-review-gate.js'), args: 'mark', timeout: 10 },
  { event: 'PreCompact', runner: 'bash', script: h('pre-compact-preserve.sh'), timeout: 5, statusMessage: '重要コンテキストを確認中...' },
  { event: 'PostToolUse', matcher: 'Edit|Write|MultiEdit', runner: 'node', script: h('review-round-budget.js'), args: 'mark-dirty' },
  { event: 'PostToolUse', matcher: 'Edit|Write|MultiEdit', runner: 'node', script: 'ja-style/check.js', args: 'post', timeout: 10 },
  { event: 'PostToolUse', matcher: 'Skill', runner: 'node', script: h('ponytail-review-gate.js'), args: 'mark', timeout: 10 },
  { event: 'PostToolUse', matcher: 'Edit|Write|MultiEdit', runner: 'node', script: h('ponytail-review-gate.js'), args: 'touch', timeout: 10 },
  { event: 'PostToolUse', matcher: 'Edit|Write|MultiEdit', runner: 'node', script: h('security-review-gate.js'), args: 'touch', timeout: 10 },
  { event: 'PostToolUse', matcher: 'Edit|Write|MultiEdit', runner: 'node', script: h('cccc-gate.js'), timeout: 30 },
  { event: 'PostToolUse', matcher: 'Agent|Task', runner: 'node', script: h('agent-launch-notice.js'), timeout: 5 },
  { event: 'Stop', runner: 'sh', script: h('wip-exit-check.sh') },
  { event: 'Stop', matcher: '*', script: 'scripts/thinking-ingest.sh', timeout: 30, statusMessage: 'Ingesting thinking summaries', async: true },
  { event: 'Stop', matcher: '*', runner: 'node', script: 'ja-style/check.js', args: 'stop', timeout: 30, statusMessage: 'ja-style: 日本語文書の再検査' },
  { event: 'Stop', runner: 'node', script: h('japanese-output-gate.js'), timeout: 10 },
  { event: 'Stop', runner: 'node', script: h('deferred-work-gate.js'), timeout: 10 },
  { event: 'Stop', runner: 'node', script: h('review-verdict-stop-gate.js'), timeout: 10 },
  { event: 'Stop', runner: 'node', script: h('clock-time-gate.js'), timeout: 10 },
  { event: 'SubagentStop', runner: 'node', script: h('security-review-gate.js'), args: 'mark', timeout: 10 },
];

const commandOf = ({ runner, unwrap, script, args }) => {
  const target = unwrap
    ? `node "${R}/${UNWRAP}" "${R}/${script}"`
    : `${runner ? `${runner} ` : ''}"${R}/${script}"`;
  return args ? `${target} ${args}` : target;
};

const expectedHook = (e) => {
  const hook = { type: 'command', command: commandOf(e) };
  for (const k of ['timeout', 'statusMessage', 'async']) if (e[k] !== undefined) hook[k] = e[k];
  return { event: e.event, matcher: e.matcher, hook };
};

const load = () => JSON.parse(fs.readFileSync(hooksFile, 'utf8'));

const flatten = (config) =>
  Object.entries(config.hooks).flatMap(([event, groups]) =>
    groups.flatMap((g) => g.hooks.map((hook) => ({ event, matcher: g.matcher, hook }))),
  );

test('hooks.json wraps the event map in a top-level hooks key', () => {
  assert.deepStrictEqual(Object.keys(load()), ['hooks']);
});

test('hooks.json holds exactly the hooks moved from settings.json, in order', () => {
  assert.deepStrictEqual(flatten(load()), EXPECTED.map(expectedHook));
});

test('every script under CLAUDE_PLUGIN_ROOT exists in the repository', () => {
  const refs = flatten(load()).flatMap(({ hook }) =>
    [...hook.command.matchAll(/\$\{CLAUDE_PLUGIN_ROOT\}\/([^"\s]+)/g)].map((m) => m[1]),
  );
  assert.ok(refs.length >= EXPECTED.length);
  for (const rel of refs) assert.ok(fs.existsSync(path.join(root, rel)), `${rel} is missing`);
});

test('a directly executed script is executable', () => {
  for (const e of EXPECTED.filter((x) => !x.runner)) {
    assert.notStrictEqual(fs.statSync(path.join(root, e.script)).mode & 0o111, 0, `${e.script} is not executable`);
  }
});

test('no command names the home .claude directory', () => {
  for (const { hook } of flatten(load())) {
    assert.ok(!/~\/\.claude|\$HOME\/\.claude|\/Users\//.test(hook.command), hook.command);
  }
});
