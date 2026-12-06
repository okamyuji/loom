'use strict';

const { spawnSync } = require('child_process');

// Bash のコマンド文字列から git の呼び出しを探す共通部。push や commit を門で止めるために使う。
// シェルの構文は読まない。止める形を数え上げず、許す形を1つに絞る。
//   当たり コマンドの全体に、git の語と動詞の語（push や commit）がある。
//   許す形 コマンドの全体が `git [-C <絶対パス>] push|commit ...` の1つのコマンドだけ（rtk の前置きは可）。
//   形に合わない当たりは、すべて止める（cd、env、GIT_DIR、複数の呼び出し、前置き、大域の旗などの個別の判定は持たない）。
// 引数に、コマンドをつなぐ文字や展開の文字があっても止める。push は括弧も止め、commit は -m "..." の引用符と括弧を許す。
// 誤検知は増える（`git log --grep push` も止まる）。止める側に倒れるので受け入れる。
// 正規表現は入れ子の量指定子を持たず、時間は入力の長さに比例する。

// bin の語。パス付き（/usr/bin/git）、`\git`、引用符・括弧・`{`・`!`・`=` の直後を含む。
const binWord = (bin) => new RegExp(String.raw`(?:^|[\s({!\`'"\\/=;&|])${bin}(?=\s|$)`);

const cache = new Map();

function verbWord(verbs) {
  if (!cache.has(verbs)) cache.set(verbs, new RegExp(String.raw`(?:^|[\s'"(;&|])(${verbs})(?=[\s'");&|\`)}]|$)`));
  return cache.get(verbs);
}

function shape(verbs) {
  const key = `shape:${verbs}`;
  if (!cache.has(key)) {
    cache.set(key, new RegExp(String.raw`^\s*(?:rtk\s+)?git(?:\s+-C\s+(\/[A-Za-z0-9._\/-]+))?\s+(${verbs})(?:\s+(.*))?$`, 's'));
  }
  return cache.get(key);
}

const gitWord = binWord('git');
const BYPASS_MARK = /^#[ \t]*[a-z]+-ok[ \t]*$/;

// 末尾の回避の印を外す。最後の # から後ろだけを ^ つきで調べるので、時間は入力の長さに比例する
function stripBypass(cmd) {
  const i = cmd.lastIndexOf('#');
  return i > 0 && /[ \t]/.test(cmd[i - 1]) && BYPASS_MARK.test(cmd.slice(i)) ? cmd.slice(0, i) : cmd;
}
// 引数に置けない文字。push は括弧も止める。commit は -m "..." の引用符と括弧を許す。
// バックスラッシュは引用符を打ち消して、引用符の値を外す処理をずらすので、どちらの動詞でも止める
const BAD_ARGS = { push: /[;&|$`<>()\n\\]/, commit: /[;&|$`<>\n\\]/ };

const MESSAGE = 'push と commit は `git [-C <絶対パス>] push|commit ...` の1つのコマンドだけで打ってください（cd、env、複数の呼び出し、前置き、変数、コマンドをつなぐ文字は、対象を門が読みません）。commit のメッセージに改行か < > $ ` \\ ; & | のどれかが要るとき（本文や Co-Authored-By）は、Write の道具でファイルに書き、`git commit -F <絶対パス>` で渡してください。';

// 当たりのとき、[0] は全体、[3] は -C の絶対パス（無ければ undefined）、[4] は動詞。
// 形に合わないとき、problem に止める理由を入れる。合うときは null。
function matchGit(raw, verbs) {
  // 各門の回避の印（# security-ok など）はシェルのコメントで動かないので、形の判定から外す。外さないと # を glob として止め、印が使えない
  const cmd = stripBypass(raw);
  if (!gitWord.test(cmd)) return null;
  const verb = verbWord(verbs).exec(cmd);
  if (!verb) return null;
  const m = shape(verbs).exec(cmd);
  const out = m ? [cmd, undefined, undefined, m[1], m[2]] : [cmd, undefined, undefined, undefined, verb[1]];
  out.index = 0;
  out.args = m ? (m[3] ?? '') : '';
  out.problem = m && !hasBadArgs(m[2], m[3] ?? '', cmd) ? null : MESSAGE;
  return out;
}

// 形の \s+ は改行も読むので、改行は全体で調べる（前後の空白だけの改行は除く）。
// zsh と bash は引用符の外の glob の文字（(#q...) の修飾子を含む）を展開するので、引用符の値を外した残りに無いことも見る。
const GLOB_OUTSIDE_QUOTES = /[()*?[\]{}~^#!]/;
function hasBadArgs(verb, args, cmd) {
  const bare = args.replace(/"[^"]*"|'[^']*'/g, '""');
  return (BAD_ARGS[verb]?.test(args) ?? true) || GLOB_OUTSIDE_QUOTES.test(bare) || cmd.trim().includes('\n');
}

// 呼び出しを止める理由。止めなくてよければ null。4つの門が同じ理由を使う。
function problemOf(m) {
  return m.problem;
}

function matchPush(cmd) {
  return matchGit(cmd, 'push');
}

// push で送るローカルの ref を、git 自身に dry-run で聞く。旗の省略形、値を取る旗、push.default や
// mirror の設定、`tag <name>` を自前で読むと、点検のたびに読み漏れが見つかった。
// --no-verify は pre-push hook（E2E など）を問い合わせで二重に走らせないため。問い合わせられないときは null。
// git は後に書いた旗を採るので、利用者の --no-dry-run や --no-porcelain に負けないよう、こちらの旗を最後に置く。
// porcelain で送る ref の行。= は送る物が無いので外す。
// Stryker disable next-line Regex: ref の行のほかにタブを含む行は無い
const REF_LINE = /^[ +\-*!]\t/;

// 次の語を値に取る旗。--recurse-submodules も値を取るが、--dry-run を値にすると git が拒む。
const VALUE_OPTIONS = ['--push-option', '--repo'];

function takesNextWord(w) {
  // Stryker disable next-line Regex: 末尾の o の後に文字が続く短い旗の連結は git が拒むので、$ の有無で結果は変わらない
  if (/^-[A-Za-z]*o$/.test(w)) return true;
  return !w.includes('=') && VALUE_OPTIONS.some((o) => o.startsWith(w));
}

function pushedRefs(root, m) {
  // Stryker disable next-line Regex: ref の名前に引用符は入らないので、途中の引用符はどちらの形でも git に拒まれる
  const words = (m.args.match(/\S+/g) ?? []).map((w) => w.replace(/^(['"])(.*)\1$/, '$2'));
  // hook は push の承認より先に走る。--receive-pack と --exec（省略形も）は手元でコマンドを走らせるので、問い合わせない。
  // -- の後ろに足す --dry-run は refspec と読まれ、git が不正な refspec として拒む（試験で確かめる）。
  if (words.some((w) => /^--(rece|e)/.test(w))) return null;
  // 最後の語が値を取る旗（省略形、短い旗の連結の末尾の o も）なら、後ろに足す --dry-run がその値になり本物の push になる。
  if (words.length > 0 && takesNextWord(words.at(-1))) return null;
  // ext:: の送り先もコマンドを走らせる。git の既定でも使えないが、設定で開けられていても問い合わせでは使わない。
  const r = spawnSync('git', ['-C', root, '-c', 'protocol.ext.allow=never', 'push', ...words, '--dry-run', '--porcelain', '--no-verify'], {
    encoding: 'utf8',
    // hook の制限時間（security-review-gate は 60 秒）より先に切り、null で止める側に倒す。
    timeout: 30000,
    // 端末の中で動くと、git は /dev/tty に直接パスワードを求めて止まる。試験には資格情報を求める remote が無い。
    // Stryker disable next-line ObjectLiteral,StringLiteral
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  });
  if (r.status !== 0) return null;
  // porcelain の行は「旗<TAB>送り元:送り先<TAB>要約」。= は送る物が無い ref。削除は送り元が空で、送るコミットは無い。
  return r.stdout
    .split('\n')
    .filter((line) => REF_LINE.test(line))
    .map((line) => line.split('\t')[1].split(':')[0])
    .filter(Boolean);
}

module.exports = { matchGit, matchPush, binWord, problemOf, pushedRefs };
