#!/usr/bin/env node
// PreToolUse: bypassPermissions では auto mode の判定役が外れるので、その代わりに残す守り。
//   止める gate の記録（~/.claude/state/）を書き換える操作、素の push --force / -f、reset --hard、clean -f
// review-rounds/ は除く。review-round-budget.js が上限の引き上げをエージェントにそこへ書かせるため。
// 記録はパスとコマンドの文字列で判定する。読むだけなら Read の道具を使えばよいので、Bash の言及は読むだけでも当たる。
'use strict';

const path = require('node:path');
const { walk } = require('./lib/shell-words');
const { readStdin } = require('./lib/stdin');

const MAX_INPUT = 1024 * 1024;
const STATE = /\.claude\/state\/(?!review-rounds\/)/;
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);

const shortFlagHas = (w, ch) => /^-[a-zA-Z]+$/.test(w) && w.includes(ch);

const RULES = {
  push: (args) => args.some((w) => w === '--force' || shortFlagHas(w, 'f'))
    && '素の push --force / -f は止めます。--force-with-lease を使ってください。',
  reset: (args) => args.includes('--hard')
    && 'git reset --hard は止めます。変更を退避するなら git stash を使ってください。',
  clean: (args) => args.some((w) => w === '--force' || shortFlagHas(w, 'f'))
    && 'git clean -f は止めます。消す対象は git clean -n で確かめ、利用者に頼んでください。',
};

// git の語の並びから動詞と引数を取り出す。git でなければ null
function gitCall(words) {
  let k = 0;
  if (words[k]?.text === 'rtk') k++;
  if (path.basename(words[k]?.text ?? '') !== 'git') return null;
  k++;
  while (k < words.length && words[k].text.startsWith('-')) k += GIT_OPTS_WITH_VALUE.has(words[k].text) ? 2 : 1;
  if (k >= words.length) return null;
  return { verb: words[k].text, args: words.slice(k + 1).map((w) => w.text) };
}

function gitProblem(command) {
  let reason = null;
  walk(command, process.env, (words) => {
    const call = gitCall(words);
    const found = call && RULES[call.verb]?.(call.args);
    if (found && !reason) reason = found;
  });
  return reason;
}

function decide(toolName, toolInput) {
  const input = toolInput || {};
  const texts = toolName === 'Bash'
    ? [input.command]
    : ['Edit', 'Write', 'NotebookEdit'].includes(toolName) ? [input.file_path, input.notebook_path] : [];
  const targets = texts.filter((t) => typeof t === 'string');
  if (targets.some((t) => STATE.test(t))) {
    return { action: 'deny', reason: 'gate の記録（~/.claude/state/）は書き換えません。読むときは Read の道具を使ってください。' };
  }
  const git = toolName === 'Bash' ? gitProblem(targets.join('\n')) : null;
  return git ? { action: 'deny', reason: git } : { action: 'allow' };
}

function main() {
  readStdin(MAX_INPUT, (raw) => {
    let input = {};
    // 読めない入力は通す。ほかの gate と同じく、hook の入力の不具合で全操作が止まるのを避ける
    try { input = JSON.parse(raw) ?? {}; } catch { /* 上の理由で通す */ }
    const d = decide(input.tool_name, input.tool_input);
    if (d.action === 'deny') {
      process.stderr.write(`[Hook] BLOCKED: ${d.reason}\n`);
      process.exitCode = 2;
    }
  });
}

if (require.main === module) main();

module.exports = { decide };
