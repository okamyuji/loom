'use strict';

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

// push の旗のうち、次の語を値に取るもの。値を ref と読まないために外す。
const PUSH_VALUE_OPTS = new Set(['-o', '--push-option', '--repo', '--receive-pack', '--exec', '--recurse-submodules']);
// 送る ref を変えない旗。`=` の付く形は名前の部分で照らす。
const PUSH_PLAIN_OPTS = new Set([
  '-u', '--set-upstream', '-f', '--force', '--force-with-lease', '--force-if-includes', '--no-force-if-includes',
  '--no-verify', '--verify', '-n', '--dry-run', '-q', '--quiet', '-v', '--verbose', '--porcelain', '--atomic',
  '--no-atomic', '--follow-tags', '--no-follow-tags', '--thin', '--no-thin', '--progress', '--no-progress',
  '--signed', '--no-signed', '--recurse-submodules', '--push-option', '--repo', '--receive-pack', '--exec',
  '-4', '--ipv4', '-6', '--ipv6',
]);

// push で送るローカルの ref。git log の範囲にそのまま渡せる形で返す。ゲートが HEAD だけを見ると、
// 別のブランチを名指しする push（`git push origin other`）を検査せずに通してしまう。
// git は旗の省略形（`--al`）も受け付けるので、知らない旗や - で始まる ref では全 ref と HEAD を見る。
function pushedRefs(m) {
  // Stryker disable next-line ArrayDeclaration: one word in place of none is read as the remote, which changes nothing
  const words = m.args.match(/\S+/g) ?? [];
  const positional = [];
  const extra = [];
  let all = false;
  let deleting = false;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    if (PUSH_VALUE_OPTS.has(w)) i += 1;
    else if (w === '--mirror') return ['--all'];
    else if (w === '--all' || w === '--branches') all = true;
    else if (w === '--tags') extra.push('--tags');
    else if (w === '-d' || w === '--delete') deleting = true;
    else if (!w.startsWith('-')) positional.push(w);
    else if (!PUSH_PLAIN_OPTS.has(w.split('=')[0])) return ['--all', 'HEAD'];
  }
  if (deleting) return [];
  if (all) return ['--branches', ...extra];
  const specs = positional.slice(1);
  if (specs.length === 0) return ['HEAD', ...extra];
  // `tag <name>` は refs/tags/<name> を送る書き方で、tag は ref ではない。
  const named = specs.flatMap((spec, i) => (spec === 'tag' ? [] : specs[i - 1] === 'tag' ? [`refs/tags/${spec}`] : [spec]));
  const srcs = named.map((spec) => spec.replace(/^\+/, '').split(':')[0]).filter(Boolean);
  // ref の名前は - で始まらない。始まるものは git log の旗として読まれる。
  if (srcs.some((ref) => ref.startsWith('-'))) return ['--all', 'HEAD'];
  return [...srcs, ...extra];
}

module.exports = { matchGit, matchPush, binWord, problemOf, pushedRefs };
