#!/usr/bin/env node
// security-reviewer サブエージェントの点検を git push の前提条件にする hook。3モードを1ファイルで持つ。
//   gate  PreToolUse(Bash)                 : 未点検のコード変更を含む git push を exit 2 で止める
//   mark  SubagentStop                     : security-reviewer の完了をリポジトリ単位で記録する（起動時点では記録しない）
//   touch PostToolUse(Edit|Write|MultiEdit): リポジトリ内ファイルの編集で記録を消す（修正後は再点検）
// 点検を別コンテキストのサブエージェントに限るのは、実装した側の文脈で見ると自分の設計を前提に甘くなるため。
// push 対象はどのリモートにも無いコミットで判定する。上流未設定の新規ブランチも同じ式で扱える。
// 脱出口: コマンド末尾に `# security-ok`（ユーザーの明示指示がある場合のみ）。
// 既知の限界: マーカーは「完了した」事実の記録で、指摘対応の検証ではない。Bash 経由の編集は touch を通らない。

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { stateDir } = require('./lib/state-dir');
const { matchPush, problemOf, pushedRefs } = require('./lib/git-cmd');
const { readStdin } = require('./lib/stdin');

const STATE_DIR = stateDir('security-review');
const BYPASS = '# security-ok';
const AGENTS = new Set(['loom:security-reviewer', 'security-reviewer']);
const AGENT = 'loom:security-reviewer';
const MAX_STDIN = 1024 * 1024;
const NON_CODE = /(\.(md|mdx|markdown|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|pdf)|(^|\/)(LICENSE|CHANGELOG|AUTHORS)[^/]*)$/i;

function gitOut(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

function repoRoot(dir) {
  const out = gitOut(dir, ['rev-parse', '--show-toplevel']);
  return out === null ? null : out.trim();
}

function markerPath(root) {
  const h = crypto.createHash('sha1').update(root).digest('hex').slice(0, 16);
  return path.join(STATE_DIR, `${h}.json`);
}

function readMarker(root) {
  try {
    return JSON.parse(fs.readFileSync(markerPath(root), 'utf8'));
  } catch {
    return null;
  }
}

// 判定不能（git 失敗）はコード変更ありとみなす（fail-closed）
// quotePath を切らないと、git は ASCII 以外の名前を "\346..." の形で出し、拡張子で判定できない
function pushesCode(root, refs) {
  if (refs === null) return true;
  const out = gitOut(root, ['-c', 'core.quotePath=false', 'log', '--name-only', '--format=', ...refs, '--not', '--remotes']);
  if (out === null) return true;
  return out.split('\n').some((f) => f.trim() && !NON_CODE.test(f.trim()));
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
  const reason = blockReason(input, m);
  if (!reason) return 0;
  console.error(reason);
  return 2;
}

// 止める理由。通すなら null。
function blockReason(input, m) {
  const problem = problemOf(m);
  if (problem) return `[Hook] BLOCKED: ${problem}`;
  const root = pushRoot(input.cwd || process.cwd(), m[1] || m[2] || m[3]);
  if (!root || !pushesCode(root, pushedRefs(root, m))) return null;

  const marker = readMarker(root);
  if (marker && marker.session_id === input.session_id) return null;
  return (
    `[Hook] BLOCKED: git push の前に ${AGENT} の点検が未実行です（${root}）。` +
    `Agent ツールで subagent_type="${AGENT}" を起動し、push 対象の変更を点検させてください。` +
    `依頼文の最初の行に \`対象: ${root}\` と書いてください。点検済みの印は、この行のリポジトリだけに付きます。` +
    `CRITICAL/HIGH を直してから再実行します。編集すると点検記録は無効化されます。` +
    `ユーザーの明示指示がある場合のみ、コマンド末尾に \`${BYPASS}\` を付けて回避できます。`
  );
}

// SubagentStop の入力にプロンプトは無い。transcript の最初の user 行から、依頼文の最初の行だけを取る。
// user 行の前には attachment の行が並ぶことがある。2つ目以降の user 行は道具の結果などで、依頼文ではない。
// 末尾の空白は先に削る（正規表現で読むと、空白の連なりの長さの2乗の時間がかかる）。
function firstPromptLine(transcriptPath) {
  try {
    const lines = fs.readFileSync(transcriptPath, 'utf8').split('\n');
    const prompt = lines.values().map((l) => JSON.parse(l)).find((e) => e.type === 'user');
    const c = prompt.message?.content;
    const text = Array.isArray(c) ? c.map((b) => b.text ?? '').join('\n') : String(c ?? '');
    return text.split('\n', 1)[0].trimEnd();
  } catch {
    return '';
  }
}

// 依頼文の最初の行 `対象: <絶対パス>`。文章からパスを推し量ると、書き方ひとつで別のリポジトリや cwd に印が付き、点検していない push が通る。
const TARGET_LINE = /^\s*対象[:：]\s*(\/.*)$/;

function mark(input) {
  if (!AGENTS.has(input.agent_type)) return 0;
  const m = TARGET_LINE.exec(firstPromptLine(input.agent_transcript_path));
  const root = m ? rootOf(m[1]) : null;
  if (!root) return 0;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(markerPath(root), JSON.stringify({ root, session_id: input.session_id, ts: Date.now() }));
  return 0;
}

function rootOf(p) {
  return repoRoot(fs.existsSync(p) && !fs.statSync(p).isDirectory() ? path.dirname(p) : p);
}

function touch(input) {
  const file = input.tool_input?.file_path || input.tool_response?.filePath;
  if (!file) return 0;
  const root = repoRoot(path.dirname(path.resolve(input.cwd || process.cwd(), file)));
  if (root) fs.rmSync(markerPath(root), { force: true });
  return 0;
}

const MODES = { gate, mark, touch };

function main() {
  const mode = MODES[process.argv[2]];
  if (!mode) {
    console.error('[Hook] security-review-gate: usage: gate|mark|touch');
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
