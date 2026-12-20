#!/usr/bin/env node
// security-reviewer サブエージェントの点検を git push の前提条件にする hook。2モードを1ファイルで持つ。
//   gate PreToolUse(Bash) : 点検していないコード変更を含む git push を exit 2 で止め、点検が要るコミットだけを挙げる
//   mark SubagentStop     : security-reviewer が点検したコミットを patch-id で記録する（起動時点では記録しない）
// 点検を別コンテキストのサブエージェントに限るのは、実装した側の文脈で見ると自分の設計を前提に甘くなるため。
// 記録は `git patch-id --verbatim`（空白も含めた差分のバイト列から決まる値）で持つ。rebase で土台だけ変わったコミットは
// 同じ値のまま通り、中身が1バイトでも変われば値が変わって止まる。点検し直すのは、増えたか変わったコミットの差分だけで済む。
// gate は止めたときに、点検が要るコミットの sha を一覧に足す。mark が印を付けるのは、一覧にあり、しかも依頼文に
// その40字の sha がそのまま書かれているコミットだけ。gate が挙げていないコミットにも、点検役に見せていないコミットにも印は付かない。
// 依頼文を正規表現で読まない（書き方の数だけ穴ができる）。一覧が無ければ何も記録しない。
// 記録は git-common-dir ごとに持つので、同じリポジトリの worktree の間で共有される。
// push 対象は送り先のリモートがまだ持たないコミットで判定する（lib/git-cmd.js の pushRange）。上流未設定の新規ブランチも同じ式で扱える。
// 脱出口: コマンド末尾に `# security-ok`（ユーザーの明示指示がある場合のみ）。
// 既知の限界: 記録は「点検した」事実で、指摘対応の検証ではない。

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { stateDir } = require('./lib/state-dir');
const { matchPush, problemOf, pushRange } = require('./lib/git-cmd');
const { readStdin } = require('./lib/stdin');

const STATE_DIR = stateDir('security-review');
const BYPASS = '# security-ok';
const AGENTS = new Set(['loom:security-reviewer', 'security-reviewer']);
const AGENT = 'loom:security-reviewer';
const MAX_STDIN = 1024 * 1024;
const NON_CODE = /(\.(md|mdx|markdown|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|pdf)|(^|\/)(LICENSE|CHANGELOG|AUTHORS)[^/]*)$/i;

// git の失敗は null で返す。push の判定では、コミットの一覧が読めなければ例外で、差分が読めなければ sha を鍵にして未点検として止める（fail-closed）。
// maxBuffer の既定（1MiB）では大きな push の git log -p が切れて失敗する
function gitOut(dir, args, encoding = 'utf8') {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding, maxBuffer: Infinity });
  return r.status === 0 ? r.stdout : null;
}

// 差分をバイト列で読む。UTF-8 として読むと、UTF-8 でないバイトの違いが同じ置換文字に潰れる。失敗は空の差分にする
function gitBytes(dir, args) {
  return gitOut(dir, args, null) ?? Buffer.alloc(0);
}

function repoRoot(dir) {
  const out = gitOut(dir, ['rev-parse', '--show-toplevel']);
  return out === null ? null : out.trim();
}

// worktree ごとの root ではなく git-common-dir で鍵を作る。同じリポジトリの worktree で記録を共有するため
function markerPath(root) {
  const key = gitOut(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']) ?? root;
  return path.join(STATE_DIR, `${crypto.createHash('sha1').update(key).digest('hex')}.json`);
}

// { patches: { <patch-id>: true }, pending: [<sha>...] }。読めなければ空の記録として扱う
function readState(root) {
  try {
    return JSON.parse(fs.readFileSync(markerPath(root))) ?? {};
  } catch {
    return {};
  }
}

function writeState(root, patches, pending) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(markerPath(root), JSON.stringify({ root, patches, pending }));
}

// コミットの sha から patch-id への Map。差分の無いコミットは入らない
function patchIds(root, diffText) {
  const out = spawnSync('git', ['-C', root, 'patch-id', '--verbatim'], { input: diffText, encoding: 'utf8' }).stdout;
  return new Map(out.split('\n').map((line) => line.split(' ').reverse()));
}

// マージは最初の親との差分で見る。既定の git log はマージの差分を出さず、マージだけで入れた変更を見落とすため
// --no-textconv は diff.<名前>.textconv の変換を切る。変換後の差分で値を取ると、変換で消える行の変更が点検済みのまま通る
const LOG_P = ['log', '-p', '--diff-merges=first-parent', '--no-textconv', '--no-color'];
// 案内する show も同じ形にする。素の show はきれいなマージの差分を出さない
const SHOW = 'show --diff-merges=first-parent --no-textconv';

// push 対象のうちコード変更を含むコミットを [{ sha, pid }] で返す。
// quotePath を切らないと、git は ASCII 以外の名前を "\346..." の形で出し、拡張子で判定できない。
// --no-renames は改名を削除と追加に分ける。改名後の名前だけでは、コードを文書の名前へ移した削除を見落とす。
// patch-id の無いコミットは sha を鍵にして、点検済みの記録に当たらないようにする
function codeCommits(root, range) {
  const names = gitOut(root, ['-c', 'core.quotePath=false', 'log', '--diff-merges=first-parent', '--no-renames', '--name-only', '--format=%x00%H', ...range]);
  const code = names
    .split('\0')
    .map((chunk) => chunk.split('\n'))
    .filter(([, ...files]) => files.some((f) => f && !NON_CODE.test(f)))
    .map(([sha]) => sha);
  const ids = patchIds(root, gitBytes(root, [...LOG_P, ...range]));
  return code.map((sha) => ({ sha, pid: ids.get(sha) ?? sha }));
}

// -C に未展開の変数などが渡され解決できない場合は cwd 側へ倒す
function pushRoot(cwd, dir) {
  if (!dir) return repoRoot(cwd);
  return repoRoot(path.resolve(cwd, dir)) || repoRoot(cwd);
}

function gate(input) {
  const cmd = String(input.tool_input?.command ?? '');
  if (cmd.includes(BYPASS)) return 0;
  const m = matchPush(cmd);
  if (!m) return 0;
  let reason;
  try {
    reason = blockReason(input, m);
  } catch (e) {
    reason = `[Hook] BLOCKED: push の前の点検の記録を読み書きできませんでした（${e.message}）。`;
  }
  if (!reason) return 0;
  console.error(reason);
  return 2;
}

// 止める理由。通すなら null。
function blockReason(input, m) {
  const problem = problemOf(m);
  if (problem) return `[Hook] BLOCKED: ${problem}`;
  const root = pushRoot(input.cwd || process.cwd(), m[1] || m[2] || m[3]);
  if (!root) return null;
  const pushed = pushRange(root, m);
  if (!pushed) return `[Hook] BLOCKED: push の送り先のリモートを決められません（${root}）。git remote add で登録したリモートの名前を送り先にしてください。`;
  const state = readState(root);
  const patches = state.patches ?? {};
  const pending = codeCommits(root, pushed.range).filter((c) => !patches[c.pid]);
  if (pending.length === 0) return null;
  // shortcut: 一覧は印を付けたときだけ減る。amend で消えたコミットの sha は残る（1件41バイト）。大きくなったら git に無い sha を消す
  writeState(root, patches, [...new Set([...(state.pending ?? []), ...pending.map((c) => c.sha)])]);
  return (
    `[Hook] BLOCKED: git push の前に ${AGENT} の点検が未実行です（${root}）。` +
    `Agent ツールで subagent_type="${AGENT}" を起動し、次のコミットの差分だけを点検させてください（点検済みのコミットは差分の中身で照合して除いています）: ` +
    `\`git -C ${root} ${SHOW} ${pending.map((c) => c.sha).join(' ')}\`。` +
    `依頼文の最初の行に \`対象: ${root}\` と書いてください。上の \`git … show\` の行も依頼文にそのまま書いてください。印は、ここに挙げ、依頼文にも40字で書かれた sha のコミットだけに付きます。` +
    `CRITICAL/HIGH を直してから再実行します。` +
    `ユーザーの明示指示がある場合のみ、コマンド末尾に \`${BYPASS}\` を付けて回避できます。`
  );
}

// SubagentStop の入力にプロンプトは無い。transcript 先頭の user 行から依頼文の行を取る。読めなければ例外で何も記録しない。
// 末尾の空白は先に削る（正規表現で読むと、空白の連なりの長さの2乗の時間がかかる）。
function promptText(transcriptPath) {
  const first = JSON.parse(fs.readFileSync(transcriptPath, 'utf8').split('\n', 1)[0]);
  const c = first.message.content;
  return Array.isArray(c) ? c.map((b) => b.text).join('\n') : String(c);
}

// 依頼文の先頭から続く `対象: <絶対パス>` の行。文章からパスを推し量ると、書き方ひとつで別のリポジトリや cwd に印が付き、点検していない push が通る。
const TARGET_LINE = /^\s*対象[:：]\s*(\/.*)$/;

function mark(input) {
  if (!AGENTS.has(input.agent_type)) return 0;
  const text = promptText(input.agent_transcript_path);
  for (const line of text.split('\n')) {
    const m = TARGET_LINE.exec(line.trimEnd());
    if (!m) break;
    // 解決できない 対象 は記録ファイルを持たないので、record は何も記録せずに返る
    record(rootOf(m[1]), text);
  }
  return 0;
}

// 対象の worktree で、一覧にあり依頼文にも書かれた sha のコミットの patch-id を記録し、その sha を一覧から外す。
// まだコミットしていない変更には印を付けない（一覧に入らない）。リポジトリに無い sha は無視される
// shortcut: 記録は消さずに増える（1コミット約60バイト）。大きくなったら古いものを消す
function record(root, text) {
  const state = readState(root);
  const pending = state.pending;
  if (!pending) return;
  const shas = pending.filter((sha) => text.includes(sha));
  if (!shas.length) return;
  const diff = gitBytes(root, [...LOG_P, '--no-walk', '--ignore-missing', ...shas]);
  const patches = { ...state.patches };
  for (const pid of patchIds(root, diff).values()) patches[pid] = true;
  writeState(root, patches, pending.filter((sha) => !shas.includes(sha)));
}

function rootOf(p) {
  return repoRoot(fs.existsSync(p) && !fs.statSync(p).isDirectory() ? path.dirname(p) : p);
}

const MODES = { gate, mark };

function main() {
  const mode = MODES[process.argv[2]];
  if (!mode) {
    console.error('[Hook] security-review-gate: usage: gate|mark');
    process.exit(0);
  }
  readStdin(MAX_STDIN, (raw, truncated) => {
    if (truncated && mode === gate) {
      // 切れた入力は読めない。長いコマンドで門を素通りさせない。記録だけの mode は止めない。
      console.error('[Hook] BLOCKED: 標準入力が上限を超えて切れたため、push 前の点検の確認ができません。');
      process.exit(2);
    }
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    if (!input || typeof input !== 'object') process.exit(0);
    process.exit(mode(input));
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

main();
