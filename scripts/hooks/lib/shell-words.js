'use strict';

// シェルのコマンド文字列を、コマンドごとの語の並びに分ける。gate が正規表現で文字列を読むと、引用符の中の文
// （commit の文や PR の本文）を誤って止め、引用符で包んだ引数を見落とすため。
// 語は引用符とエスケープを解いた text と、解けない展開を含むかの dynamic を持つ。
// zsh / bash の文法すべては扱わない。扱わない形（算術展開、配列、プロセス置換など）は dynamic として返し、判断は gate に任せる。

const path = require('node:path');

const SEP = new Set([';', '&', '|', '\n']);
// 括弧のサブシェルの始まりと終わり。parse はこれをコマンドの代わりに並べる
const OPEN = '(';
const CLOSE = ')';
const BLANK = new Set([' ', '\t']);
const NAME_AT = /[A-Za-z_][A-Za-z0-9_]*/y;
const NAME_ONLY = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SPECIAL_PARAM = '?#@*$!-0123456789';
const ANSI = { n: '\n', t: '\t', r: '\r', '\\': '\\', "'": "'", '"': '"', e: '\x1b', a: '\x07' };
const HEREDOC_DELIM = /^(?:'([^']*)'|"([^"]*)"|([^\s;&|<>()]+))/;

// from の位置から ch を探し、見つかった位置の次を返す。見つからなければ末尾
function after(s, ch, from) {
  const at = s.indexOf(ch, from);
  return at < 0 ? s.length : at + 1;
}

// i は開きの "(" の次。対応する ")" の次の位置を返す。中の引用符と入れ子の括弧を読み飛ばす
function skipSubst(s, i) {
  let depth = 1;
  while (i < s.length && depth > 0) {
    const c = s[i];
    if (c === '\\') i += 2;
    else if (c === "'") i = after(s, "'", i + 1);
    else if (c === '"') i = skipDouble(s, i + 1);
    else {
      depth += c === '(' ? 1 : c === ')' ? -1 : 0;
      i++;
    }
  }
  return i;
}

// i は開きの " の次。閉じの " の次の位置を返す
function skipDouble(s, i) {
  while (i < s.length && s[i] !== '"') {
    if (s[i] === '\\') i += 2;
    else if (s[i] === '$' && s[i + 1] === '(') i = skipSubst(s, i + 2);
    else i++;
  }
  return i + 1;
}

class Lexer {
  constructor(src, env) {
    this.s = String(src);
    this.env = env;
    this.i = 0;
    this.commands = [];
    this.words = [];
    this.w = null;
    this.heredocs = [];
  }

  word() {
    this.w ||= { text: '', dynamic: false, quoted: false };
    return this.w;
  }

  endWord() {
    if (this.w) this.words.push(this.w);
    this.w = null;
  }

  endCommand() {
    this.endWord();
    if (this.words.length) this.commands.push(this.words);
    this.words = [];
  }

  // 展開の値を語へ足す。値が null なら展開できないので dynamic にする
  put(value, next) {
    if (value === null) this.word().dynamic = true;
    else this.word().text += value;
    this.i = next;
  }

  variable(name, next) {
    this.put(this.env[name] === undefined ? null : this.env[name], next);
  }

  // i は $ の位置
  dollar() {
    const { s, i } = this;
    const c = s[i + 1];
    if (c === '(') return this.put(null, skipSubst(s, i + 2));
    if (c === '{') {
      const next = after(s, '}', i + 2);
      const name = s.slice(i + 2, next - 1);
      return NAME_ONLY.test(name) ? this.variable(name, next) : this.put(null, next);
    }
    NAME_AT.lastIndex = i + 1;
    const m = NAME_AT.exec(s);
    if (m) return this.variable(m[0], i + 1 + m[0].length);
    if (c && SPECIAL_PARAM.includes(c)) return this.put(null, i + 2);
    return this.put('$', i + 1);
  }

  backtick() {
    this.put(null, after(this.s, '`', this.i + 1));
  }

  single() {
    const next = after(this.s, "'", this.i + 1);
    this.word().quoted = true;
    this.w.text += this.s.slice(this.i + 1, next - 1);
    this.i = next;
  }

  doubleChar() {
    const { s, i } = this;
    if (s[i] === '\\' && '"\\$`\n'.includes(s[i + 1])) {
      if (s[i + 1] !== '\n') this.w.text += s[i + 1];
      this.i += 2;
    } else if (s[i] === '$') this.dollar();
    else if (s[i] === '`') this.backtick();
    else {
      this.w.text += s[i];
      this.i++;
    }
  }

  double() {
    this.word().quoted = true;
    this.i++;
    while (this.i < this.s.length && this.s[this.i] !== '"') this.doubleChar();
    this.i++;
  }

  ansi() {
    this.word().quoted = true;
    this.i += 2;
    while (this.i < this.s.length && this.s[this.i] !== "'") {
      const esc = this.s[this.i] === '\\';
      const ch = this.s[this.i + (esc ? 1 : 0)] ?? '';
      this.w.text += esc ? ANSI[ch] ?? ch : ch;
      this.i += esc ? 2 : 1;
    }
    this.i++;
  }

  backslash() {
    if (this.s[this.i + 1] !== '\n') this.word().text += this.s[this.i + 1] ?? '';
    this.i += 2;
  }

  comment() {
    const eol = this.s.indexOf('\n', this.i);
    this.i = eol < 0 ? this.s.length : eol;
  }

  heredocStart() {
    this.endWord();
    let j = this.i + 2;
    const strip = this.s[j] === '-';
    if (strip) j++;
    while (BLANK.has(this.s[j])) j++;
    const m = HEREDOC_DELIM.exec(this.s.slice(j));
    if (m) {
      this.heredocs.push({ delim: m[1] ?? m[2] ?? m[3].replace(/\\/g, ''), strip });
      j += m[0].length;
    }
    this.i = j;
  }

  // 改行の後ろにあるヒアドキュメントの本文を、区切りの行まで読み飛ばす
  heredocBodies() {
    this.endCommand();
    this.i++;
    while (this.heredocs.length) {
      const { delim, strip } = this.heredocs.shift();
      let line;
      do {
        const next = after(this.s, '\n', this.i);
        line = this.s.slice(this.i, next).replace(/\n$/, '');
        if (strip) line = line.replace(/^\t+/, '');
        this.i = next;
      } while (line !== delim && this.i < this.s.length);
    }
  }

  // リダイレクトの行き先は引数ではないので、その語ごと読み飛ばす
  redirect() {
    this.endWord();
    const { s } = this;
    this.i++;
    while ('>&|'.includes(s[this.i]) && this.i < s.length) this.i++;
    while (BLANK.has(s[this.i])) this.i++;
    while (this.i < s.length && !BLANK.has(s[this.i]) && !SEP.has(s[this.i]) && !'<>()'.includes(s[this.i])) {
      const c = s[this.i];
      this.i = c === "'" ? after(s, "'", this.i + 1) : c === '"' ? skipDouble(s, this.i + 1) : this.i + 1;
    }
  }

  tilde() {
    this.put(this.env.HOME === undefined ? null : this.env.HOME, this.i + 1);
  }

  plain(c) {
    this.word().text += c;
    this.i++;
  }

  isTilde(c) {
    const n = this.s[this.i + 1];
    return c === '~' && !this.w && (n === undefined || n === '/' || BLANK.has(n) || SEP.has(n) || n === CLOSE);
  }

  step() {
    const c = this.s[this.i];
    const n = this.s[this.i + 1];
    const rule = RULES.find(([when]) => when(this, c, n));
    if (rule) rule[1](this, c);
    else this.plain(c);
  }

  run() {
    while (this.i < this.s.length) this.step();
    this.endCommand();
    return this.commands;
  }
}

const RULES = [
  [(lx, c) => c === '\n' && lx.heredocs.length > 0, (lx) => lx.heredocBodies()],
  [(lx, c) => BLANK.has(c), (lx) => (lx.endWord(), lx.i++)],
  [(lx, c) => SEP.has(c), (lx) => (lx.endCommand(), lx.i++)],
  [(lx, c) => c === OPEN || c === CLOSE, (lx, c) => (lx.endCommand(), lx.commands.push(c), lx.i++)],
  [(lx, c) => c === '#' && !lx.w, (lx) => lx.comment()],
  [(lx, c) => c === '\\', (lx) => lx.backslash()],
  [(lx, c) => c === "'", (lx) => lx.single()],
  [(lx, c) => c === '"', (lx) => lx.double()],
  [(lx, c, n) => c === '$' && n === "'", (lx) => lx.ansi()],
  [(lx, c) => c === '$', (lx) => lx.dollar()],
  [(lx, c) => c === '`', (lx) => lx.backtick()],
  [(lx, c, n) => c === '<' && n === '<' && lx.s[lx.i + 2] !== '<', (lx) => lx.heredocStart()],
  [(lx, c) => c === '<' || c === '>', (lx) => lx.redirect()],
  [(lx, c) => lx.isTilde(c), (lx) => lx.tilde()],
];

function parse(src, env = process.env) {
  return new Lexer(src, env).run();
}

const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
// 次の語を引数に取る前置きのオプション
const ARG_OPTS = { sudo: /^-[ugCDhpRrTt]$/, nice: /^-n$/, xargs: /^-[IiLlnPsEd]$/, timeout: /^-[ks]$/, env: /^-[uSC]$/ };
// 引用されていなければ、後ろに別のコマンドが続く予約語
const KEYWORDS = new Set(['!', '{', 'if', 'then', 'else', 'elif', 'do', 'while', 'until']);
const PREFIXES = new Set(['sudo', 'command', 'builtin', 'exec', 'nohup', 'time', 'nice', 'env', 'timeout', 'xargs', 'noglob']);
const MAX_DEPTH = 8;

function skipAssignments(words, k) {
  while (k < words.length && ASSIGN.test(words[k].text) && !words[k].quoted) k++;
  return k;
}

// 前置きの名前の次から、その前置きのオプションと引数を読み飛ばす
function skipPrefixArgs(name, words, k) {
  while (k < words.length && words[k].text.startsWith('-') && words[k].text !== '-') {
    k += ARG_OPTS[name]?.test(words[k].text) ? 2 : 1;
  }
  if (name === 'env') return skipAssignments(words, k);
  return name === 'timeout' ? k + 1 : k;
}

// 前置き（環境変数の代入、予約語、sudo、env、xargs など）を外した語を返す
function stripPrefixes(words) {
  let k = skipAssignments(words, 0);
  while (k < words.length) {
    const w = words[k];
    const name = path.basename(w.text);
    if (KEYWORDS.has(w.text) && !w.quoted) k = skipAssignments(words, k + 1);
    else if (PREFIXES.has(name)) k = skipAssignments(words, skipPrefixArgs(name, words, k + 1));
    else break;
  }
  return words.slice(k);
}

function shellInner(words, cwd) {
  for (let k = 1; k < words.length && words[k].text.startsWith('-'); k++) {
    if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(words[k].text)) return words[k + 1] ? [words[k + 1].text, cwd] : null;
  }
  return null;
}

function sbxInner(words, k, cwd) {
  if (words[k]?.text !== '-w' || !words[k + 1]) return words[k] ? [words[k].text, cwd] : null;
  return words[k + 2] ? [words[k + 2].text, path.resolve(cwd, words[k + 1].text)] : null;
}

// 包んだコマンドの中身。[中身の文字列, 中身を動かす場所] か null
function inner(words, cwd) {
  const name = path.basename(words[0].text);
  if (SHELLS.has(name)) return shellInner(words, cwd);
  if (name === 'eval') return [words.slice(1).map((x) => x.text).join(' '), cwd];
  if (name === 'sbx') return sbxInner(words, 1, cwd);
  if (name === 'node' && /sbx\.js$/.test(words[1]?.text ?? '')) return sbxInner(words, 2, cwd);
  return null;
}

function nextDir(words, dir, env) {
  const to = words[1];
  if (!to) return env.HOME ?? dir;
  return to.dynamic || to.text === '-' ? dir : path.resolve(dir, to.text);
}

// コマンドを順にたどり、visit(語, そのコマンドが動く場所) を呼ぶ。cd の移動先と、包んだコマンドの中身も追う。
// 括弧のサブシェルを抜けたら、その中の cd の前の場所へ戻す。
function walk(src, cwd, env, visit, depth = 0) {
  let dir = cwd;
  const saved = [];
  for (const raw of parse(src, env)) {
    if (raw === OPEN) saved.push(dir);
    if (raw === CLOSE) dir = saved.pop() ?? dir;
    if (typeof raw === 'string') continue;
    const words = stripPrefixes(raw);
    if (!words.length) continue;
    visit(words, dir);
    if (words[0].text === 'cd') {
      dir = nextDir(words, dir, env);
      continue;
    }
    const sub = depth < MAX_DEPTH ? inner(words, dir) : null;
    if (sub) walk(sub[0], sub[1], env, visit, depth + 1);
  }
}

module.exports = { parse, walk };
