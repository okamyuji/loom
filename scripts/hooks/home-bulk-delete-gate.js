#!/usr/bin/env node
// git のリポジトリの外（ホーム、~/devs のように複数のリポジトリを抱える場所）で起動したセッションでは、Bash を読み取り専用にする。
// サンドボックスは起動した場所の下への書き込みを許すので、そうした場所では配下のリポジトリをまとめて消せてしまう。
// 危ない形の列挙は書き方を変えるたびに抜けるので、許す形の定義だけで判定し、当たらないものはすべて止める。
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { WRAPPED, SBX_HEAD } = require('./sbx-unwrap-run.js');

// 引数を変数名として読む zsh の組み込み（printf -v、test -v と [ -v など）は入れない。添字を評価し、単一引用符の中の $( ) まで動かすため。
// git は入れない。読み取りでもリポジトリの設定（core.fsmonitor など）がコマンドを動かし、外側はホーム全体に書けるため。
const ALLOWED = new Set(['cd', 'ls', 'pwd', 'cat', 'head', 'tail', 'wc', 'echo', 'stat', 'du', 'df', 'which', 'diff', 'date', 'true', 'false', ':']);
const SEPARATORS = ';&|()\n';
const DOLLAR = /\$(?:[A-Za-z_][A-Za-z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}|(?=[ \t"]|$))/y;
// 先の文字に改行を含めないのは、改行が区切りで、後ろのコマンドは次の区切りとして判定されるため。
const REDIRECT = />+(&?)[ \t]*([^ \t;&|()<>\n]*)/y;
const FD = /^(\d+|-)$/;
const SBX_CMD = 'sbx';

function real(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

// ホームとその上にある .git はリポジトリと見なさない。ホームを丸ごと git 管理にしていても、ホームは守る対象だから。
function insideRepo(cwd) {
  const home = real(os.homedir());
  let dir = real(cwd);
  for (;;) {
    const atOrAboveHome = dir === home || home.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
    if (!atOrAboveHome && fs.existsSync(path.join(dir, '.git'))) return true;
    const parent = path.dirname(dir);
    if (parent === dir) return false;
    dir = parent;
  }
}

// cd しても判定が変わらないよう、cwd より起動した場所を先に使う。
function launchRoot(env, input) {
  if (env.CLAUDE_PROJECT_DIR) return env.CLAUDE_PROJECT_DIR;
  return (input && input.cwd) || null;
}

function deny(reason, word) {
  const e = new Error(`${reason}: ${word}`);
  e.reason = reason;
  throw e;
}

function add(st, s) {
  st.word = (st.word ?? '') + s;
}

function endWord(st) {
  if (st.word !== null) st.words.push(st.word);
  st.word = null;
}

function endSegment(st) {
  endWord(st);
  st.segments.push(st.words);
  st.words = [];
}

function isControl(c) {
  const n = c.charCodeAt(0);
  return n < 0x20 || n === 0x7f;
}

function openQuote(mode) {
  return (st) => {
    add(st, st.cmd[st.i]);
    st.mode = mode;
    st.i++;
  };
}

function escape(st) {
  const next = st.cmd[st.i + 1];
  if (next === undefined || next === '\n') deny('行の継続', '\\');
  add(st, '\\' + next);
  st.i += 2;
}

function dollar(st) {
  DOLLAR.lastIndex = st.i;
  const m = DOLLAR.exec(st.cmd);
  if (!m) deny('$ の展開', st.cmd.slice(st.i, st.i + 2));
  add(st, m[0]);
  st.i = DOLLAR.lastIndex;
}

function lessThan(st) {
  if (st.cmd[st.i + 1] === '<') deny('ヒアドキュメント', '<<');
  endWord(st);
  st.i++;
}

function redirect(st) {
  endWord(st);
  REDIRECT.lastIndex = st.i;
  const m = REDIRECT.exec(st.cmd);
  const target = m[2];
  if (target !== '/dev/null' && !(m[1] && FD.test(target))) deny('書き込み先のあるリダイレクト', m[0]);
  st.i = REDIRECT.lastIndex;
}

const PLAIN = {
  "'": openQuote('single'),
  '"': openQuote('double'),
  '\\': escape,
  $: dollar,
  '`': () => deny('バッククォート', '`'),
  '#': () => deny('コメント', '#'),
  '>': redirect,
  '<': lessThan,
};

function plain(st) {
  const c = st.cmd[st.i];
  const f = PLAIN[c];
  if (f) return f(st);
  if (SEPARATORS.includes(c)) endSegment(st);
  else if (c === ' ' || c === '\t') endWord(st);
  else if (isControl(c)) deny('制御文字', JSON.stringify(c));
  else add(st, c);
  st.i++;
}

function single(st) {
  const c = st.cmd[st.i];
  add(st, c);
  if (c === "'") st.mode = 'plain';
  st.i++;
}

function double(st) {
  const c = st.cmd[st.i];
  if (c === '$') return dollar(st);
  if (c === '`') deny('バッククォート', '`');
  if (c === '\\') return escapeInDouble(st);
  if (c !== '\t' && c !== '\n' && isControl(c)) deny('制御文字', JSON.stringify(c));
  add(st, c);
  if (c === '"') st.mode = 'plain';
  st.i++;
}

function escapeInDouble(st) {
  add(st, st.cmd.slice(st.i, st.i + 2));
  st.i += 2;
}

const MODES = { plain, single, double };

function lex(cmd) {
  const st = { cmd, i: 0, mode: 'plain', word: null, words: [], segments: [] };
  while (st.i < cmd.length) MODES[st.mode](st);
  if (st.mode !== 'plain') deny('閉じていない引用符', st.word);
  endSegment(st);
  return st.segments;
}

// 書き込みは sbx.js が sandbox-exec で絞るので、渡すコマンドの中身は見ない。見るのは sbx.js を正しい形で呼んでいるかだけ。
// 書き方を1つに絞るのは、settings.json の sandbox.excludedCommands の一致と揃えるため。
// Claude Code は引用符の中でも $( ) とバッククォートを見ると excludedCommands に当てず、sbx.js が入れ子で失敗する。
// 形は judge が生の文字列で確かめる。ここでは中身の $( ) とバッククォートだけを見る。
function checkSbx(words) {
  if (/\$\(|`/.test(words.at(-1))) deny('sbxに渡すコマンドの$( )とバッククォート', words.at(-1));
}

// 新しい場所への git init と git clone だけは通す。読むリポジトリの設定がまだ無いので、設定がコマンドを動かす経路が無い。
// オプションは -b だけにする。--template や -c は外からフックや設定を持ち込める。ext:: などの転送はコマンドを動かすので、URL は https に絞る。
// git@ を入れないのは、サンドボックスの中の ssh が名前を引けず鍵も読めないため。
const CLONE_URL = /^https:\/\/[A-Za-z0-9.-]+\/[A-Za-z0-9._/-]+$/;
// グロブや {a,b} はシェルが既にあるリポジトリへ展開しうるので、場所の字を絞る。
const LITERAL_PATH = /^(~\/|\/)[A-Za-z0-9._/@+-]+$/;

function exists(p) {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

// 行き先は ~/devs の下に限る。ホームで起動するとサンドボックスはホーム全体への書き込みを許すので、
// ~/.config のように中身が読み込まれる場所へ他人のリポジトリを置けてしまう。親の実パスで比べ、.. や symlink で外へ出る形も止める。
// 親が無いと実パスを引けず symlink の先を見落とすので、親が既にあることも求める。
// lstat で見るのは、行き先の無い symlink を「無い」と読むと git がリンクの先に作るため。
function newPlace(word) {
  if (!LITERAL_PATH.test(word)) return false;
  const p = word.startsWith('~/') ? path.join(os.homedir(), word.slice(2)) : word;
  const parent = path.dirname(p);
  const devs = real(path.join(os.homedir(), 'devs'));
  if (!exists(parent)) return false;
  const realParent = real(parent);
  // 既存のリポジトリの中や .claude のような . で始まる場所に置くと、次のセッションが skill や hook として読み込む。
  // ~/devs の外は相対パスが .. で始まるので、同じ . の判定で止まる。
  const rel = path.relative(devs, path.join(realParent, path.basename(p)));
  if (rel.split(path.sep).some((s) => s.startsWith('.')) || insideRepo(realParent)) return false;
  return !exists(p);
}

function isNewRepoGit(words) {
  const [, sub, ...rest] = words;
  if (sub === 'init') {
    const args = rest[0] === '-b' ? rest.slice(2) : rest;
    return args.length === 1 && newPlace(args[0]);
  }
  return sub === 'clone' && rest.length === 2 && CLONE_URL.test(rest[0]) && newPlace(rest[1]);
}

function checkSegment(words) {
  if (words[0] === 'node' || words[0] === 'sbx') return checkSbx(words);
  if (words[0] === 'git' && isNewRepoGit(words)) return;
  if (!ALLOWED.has(words[0])) deny('許可していないコマンド', words[0]);
}

// sbx.js は excludedCommands で外側のサンドボックスから外れる。行全体が一致しないと外れず、入れ子で失敗するだけなので、
// 単独の呼び出しに限って、失敗の理由を先に示す。
function judge(cmd) {
  if (typeof cmd !== 'string') deny('入力を読めない', typeof cmd);
  const segments = lex(cmd).filter((w) => w.length > 0);
  for (const words of segments) checkSegment(words);
  if (!segments.some((w) => w[0] === 'node' || w[0] === 'sbx')) return;
  if (segments.length > 1) deny('sbxは単独で呼ぶ', cmd);
  // 語に分けると末尾の ; や & やリダイレクトが消えるので、仲介がほどく生の文字列にも同じ形を求める。
  if (!WRAPPED.test(cmd)) deny('sbxの許可していない形', cmd);
}

// リポジトリで起動したセッションは外側のサンドボックスが書き込みをそのリポジトリに絞っている。
// そこで sbx.js -w を許すと、外側から外れて別のリポジトリへ書けてしまう。外れるのは行の先頭が一致したときだけ。
const SBX_AT_START = new RegExp(String.raw`^\s*${SBX_HEAD}(\s|$)`);

function judgeInRepo(cmd) {
  if (SBX_AT_START.test(cmd)) deny('リポジトリで起動したセッションではsbxを使わない', cmd);
}

function message(root, reason) {
  return [
    `[Hook] BLOCKED: このセッションはgitのリポジトリの外（${root}）で起動したので、Bashは読み取り専用です（${reason}）。`,
    `そのまま通るコマンド: ${[...ALLOWED].join(' ')}。出力先は/dev/nullと&数字だけです。`,
    '~/devs の下のまだ無い場所を作る git init [-b <名前>] <~/devs/… か絶対パス> と git clone <https://…> <~/devs/… か絶対パス> もそのまま通ります（親が既にあり、既存のリポジトリの外で、. で始まる名前を含まない場所）。ほかの git は sbx を通します。',
    "ほかのコマンドは、コマンド全体を単一引用符で包み、次の形で打ち直してください。パイプ、; 、2>&1 も引用符の中に入れます。",
    `  読むだけ: ${SBX_CMD} '<cmd>'`,
    `  リポジトリに書く: ${SBX_CMD} -w <リポジトリの中のディレクトリ> '<cmd>'`,
    '書けるのは -w のリポジトリ、settings.json の allowWrite（キャッシュとツールの置き場）、$TMPDIR だけです。ホームのほかの場所はEditとWriteの道具で書きます。',
    "引用符の中に ' 、$( ) 、バッククォートは書けません。要るときはWriteの道具でスクリプトをファイルに書き、'zsh <ファイル>' を渡してください。-w の場所は ~/... か絶対パスで、変数やグロブを使わずに書きます。",
    'remote は https:// で付けます（サンドボックスの中の ssh は github.com の名前を引けず、鍵も読めません）。.git/config は Bash から書けないので、Edit の道具で直します。',
  ].join('\n');
}

function messageInRepo(root, reason) {
  return `[Hook] BLOCKED: このセッションはリポジトリ（${root}）で起動しました（${reason}）。sbxを付けずに、そのままBashで打ってください。`;
}

function parse(raw) {
  try {
    return { ok: true, input: JSON.parse(raw) };
  } catch {
    return { ok: false, input: null };
  }
}

// 判定の途中の想定していない例外も、止める理由と同じ道で終了コード2にする。
function decide(env, raw) {
  let dir = '';
  try {
    const { ok, input } = parse(raw);
    const root = launchRoot(env, input);
    if (root === null) return null;
    dir = real(root);
    if (insideRepo(dir)) {
      try {
        judgeInRepo(input?.tool_input?.command);
      } catch (e) {
        return messageInRepo(dir, e.message);
      }
      return null;
    }
    if (!ok) deny('入力を読めない', 'stdin');
    const cmd = input.tool_input.command;
    if (cmd === undefined || cmd === '') return null;
    judge(cmd);
    return null;
  } catch (e) {
    return message(dir, e.message);
  }
}

function finish(msg) {
  if (msg === null) return;
  console.error(msg);
  process.exitCode = 2;
}

function main() {
  let data = '';
  process.stdin.on('data', (c) => (data += c));
  process.stdin.on('end', () => finish(decide(process.env, data)));
  // 読み取りの失敗を落ちるままにすると終了コード 1 で通るので、読めない入力として判定する。
  process.stdin.on('error', () => finish(decide(process.env, '')));
}

if (require.main === module) main();

module.exports = { judge, decide };
