#!/usr/bin/env node
// PreToolUse: bypassPermissions では auto mode の判定役が外れるので、その代わりに残す守り。
//   止める   gate の記録の置き場に触れる操作、素の push --force / -f と + で始まる refspec と --mirror、reset --hard、clean -f
//   確かめる review-rounds/ の書き換え。上限の引き上げを利用者が打った発言で許したときは、エージェントがここへ書く。
//            grantedBy が、ラウンドか上限に触れたその発言の丸ごとの写しのときだけ通す。「自動」の引き上げは review-round-budget.js 自身が書くので、エージェントには許さない。
// 置き場は lib/state-dir.js と同じ2つ（plugin の CLAUDE_PLUGIN_DATA と従来の ~/.claude/state）。
// パスとコマンドの文字列で判定するので、Bash で言及するだけでも当たる。読むときは Read、Grep、Glob の道具を使う。
// 文字列で見るので、途中の段の glob、波括弧、引用符で割った名前のような、わざと判定を避ける書き方は捕まえない。
'use strict';

const path = require('node:path');
const { walk } = require('./lib/shell-words');
const { readStdin } = require('./lib/stdin');
const { typedUserTexts } = require('./lib/user-words');

const MAX_INPUT = 1024 * 1024;
const SEP = String.raw`\s'"\`;&|()<>`;
// [1] 置き場より下の部分（無ければ空）
const STORE = new RegExp(String.raw`\.claude\/(?:state|plugins\/data\/loom-[^\/${SEP}]+)((?:\/[^${SEP}]*)?)(?=$|[${SEP}])`, 'g');
const RAISE = /^\/review-rounds\//;
// glob で置き場を指す形（rm -rf ~/.claude/state*）。[1] は plugins/data/ の下か、[2] は glob を含む語
const STORE_GLOB = new RegExp(String.raw`\.claude\/((?:plugins\/data\/)?)([^\/${SEP}]*[*?[][^\/${SEP}]*)`, 'g');
// 値は JSON か JS の文字列。複数行とエスケープした引用符を含みうるので、バックスラッシュの対ごと読む
const GRANTED = /grantedBy["']?\s*[:=]\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/;
const ESCAPED = { n: '\n', t: '\t', r: '\r' };
const AUTO = /^自動/;
const ABOUT_BUDGET = /ラウンド|上限/;
const GIT_OPTS_WITH_VALUE = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace']);
const RTK_PASSTHROUGH = new Set(['proxy', 'bypass']);

const STORE_REASON = 'gate の記録の置き場（~/.claude/plugins/data/loom-*/ と ~/.claude/state/）には触れません。'
  + 'Bash で言及するだけでも止まります。読むときは Read、Grep、Glob の道具を、commit の文は git commit -F <ファイル> を使ってください。';
const GRANT_REASON = 'review-rounds/ を書き換えるのは、利用者が打った発言で上限の引き上げを許したときだけです。'
  + 'grantedBy には、「ラウンド」か「上限」を含む利用者の発言を丸ごと写してください。選択肢の画面の答えと、入力の提案を受け入れた文は数えません。'
  + '読むときは Read、Grep、Glob の道具を使ってください。';

const shortFlagHas = (w, ch) => /^-[a-zA-Z]+$/.test(w) && w.includes(ch);

const RULES = {
  // refspec の先頭の + は、その ref だけを強制で上書きする
  push: (args) => args.some((w) => w === '--force' || w === '--mirror' || shortFlagHas(w, 'f') || w.startsWith('+'))
    && '素の push --force / -f、+ で始まる refspec、--mirror は止めます。--force-with-lease を使ってください。',
  reset: (args) => args.includes('--hard')
    && 'git reset --hard は止めます。変更を退避するなら git stash を使ってください。',
  clean: (args) => args.some((w) => w === '--force' || shortFlagHas(w, 'f'))
    && 'git clean -f は止めます。消す対象は git clean -n で確かめ、利用者に頼んでください。',
};

// rtk、rtk proxy、rtk bypass の前置きを外した位置
function afterRtk(words) {
  if (words[0]?.text !== 'rtk') return 0;
  return RTK_PASSTHROUGH.has(words[1]?.text) ? 2 : 1;
}

// git の語の並びから動詞と引数を取り出す。git でなければ null
function gitCall(words) {
  let k = afterRtk(words);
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

// glob の語のうち、展開すると置き場になりうるもの。glob の前の文字が置き場の名前の頭と合うかで決める。
// loom- で始まる語は STORE がそのまま捕まえる
function globReachesStore([, underData, word]) {
  const head = word.split(/[*?[]/)[0];
  const names = underData ? ['loom-'] : ['state', 'plugins'];
  return names.some((n) => n.startsWith(head));
}

// 文字列に現れる置き場ごとに、review-rounds/ の下の書き換えなら true を返す。glob で指す置き場は false
function storeHits(text) {
  const globs = [...text.matchAll(STORE_GLOB)].filter(globReachesStore).map(() => false);
  return [...text.matchAll(STORE)].map((m) => RAISE.test(m[1])).concat(globs);
}

// 許可と数えるのは、ラウンドか上限に触れた発言を丸ごと写したときだけ。発言の一部（「ok」「はい」）を切り出させない。
function grantProblem(text, transcriptPath) {
  const raw = GRANTED.exec(String(text))?.[2] ?? '';
  const granted = raw.replace(/\\(.)/g, (_, c) => ESCAPED[c] ?? c).trim();
  if (AUTO.test(granted) || !ABOUT_BUDGET.test(granted)) return GRANT_REASON;
  const typed = typedUserTexts(transcriptPath).some((t) => t.trim() === granted);
  return typed ? null : GRANT_REASON;
}

// 道具ごとに、置き場を探す文字列と、grantedBy を探す文字列を返す
function textsOf(toolName, input) {
  if (toolName === 'Bash') return { paths: [input.command], body: input.command };
  if (toolName === 'Edit') return { paths: [input.file_path], body: input.new_string };
  if (toolName === 'Write') return { paths: [input.file_path], body: input.content };
  if (toolName === 'NotebookEdit') return { paths: [input.notebook_path], body: input.new_source };
  return { paths: [] };
}

function decide(toolName, toolInput, { transcriptPath } = {}) {
  const { paths, body } = textsOf(toolName, toolInput || {});
  const hits = paths.filter((t) => typeof t === 'string').flatMap(storeHits);
  if (hits.some((raise) => !raise)) return { action: 'deny', reason: STORE_REASON };
  const grant = hits.length ? grantProblem(body, transcriptPath) : null;
  if (grant) return { action: 'deny', reason: grant };
  const git = toolName === 'Bash' && typeof body === 'string' ? gitProblem(body) : null;
  return git ? { action: 'deny', reason: git } : { action: 'allow' };
}

function main() {
  readStdin(MAX_INPUT, (raw) => {
    let input = {};
    // 読めない入力は通す。ほかの gate と同じく、hook の入力の不具合で全操作が止まるのを避ける
    try { input = JSON.parse(raw) ?? {}; } catch { /* 上の理由で通す */ }
    const d = decide(input.tool_name, input.tool_input, { transcriptPath: input.transcript_path });
    if (d.action === 'deny') {
      process.stderr.write(`[Hook] BLOCKED: ${d.reason}\n`);
      process.exitCode = 2;
    }
  });
}

if (require.main === module) main();

module.exports = { decide };
