#!/usr/bin/env node
// /ponytail-review をコミット/プッシュの前提条件にする hook。3モードを1ファイルで持つ。
//   gate  PreToolUse(Bash)                 : git commit/push を、同セッションで未レビューなら exit 2 で止める
//   mark  PostToolUse(Skill) / UserPromptSubmit : ponytail-review の起動をリポジトリ単位でマーカーに記録する
//   touch PostToolUse(Edit|Write|MultiEdit): リポジトリ内ファイルの編集でマーカーを無効化する（修正後は再レビュー）
// 脱出口: コマンド末尾に `# ponytail-ok`（ユーザーの明示指示がある場合のみ）。
// 既知の限界: Bash 経由の編集 (sed -i / heredoc) は touch を通らない。マーカーは「起動した」事実の記録で、指摘対応の検証ではない。

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { stateDir } = require('./lib/state-dir');
const { matchGit, problemOf } = require('./lib/git-cmd');
const { readStdin } = require('./lib/stdin');

const STATE_DIR = stateDir('ponytail-review');
const BYPASS = '# ponytail-ok';
const MAX_STDIN = 1024 * 1024;

function repoRoot(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  if (r.status !== 0) return null;
  return r.stdout.trim();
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

function writeMarker(root, sessionId) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  fs.writeFileSync(markerPath(root), JSON.stringify({ root, session_id: sessionId, ts: Date.now() }));
}

function clearMarker(root) {
  try {
    fs.unlinkSync(markerPath(root));
  } catch {
    // 既に無ければ何もしない
  }
}

// セグメント先頭の git (rtk 前置可) commit|push を検出。-C <dir> があれば返す。
// 引用符の中の `git commit` も対象（lib/git-cmd.js）。`git log` などは対象外。
function parseGitOp(cmd) {
  const m = matchGit(cmd, 'commit|push');
  if (!m) return null;
  return { op: m[4], dir: m[1] || m[2] || m[3] || null, problem: problemOf(m) };
}

function gate(input) {
  const cmd = String(input.tool_input?.command ?? '');
  if (!cmd || cmd.includes(BYPASS)) return 0;
  const hit = parseGitOp(cmd);
  if (!hit) return 0;
  const reason = blockReason(input, hit);
  if (!reason) return 0;
  console.error(reason);
  return 2;
}

// -C に変数や相対パスが渡され解決できない場合は cwd 側へ倒す。
function repoFor(cwd, dir) {
  const root = repoRoot(dir ? path.resolve(cwd, dir) : cwd);
  return root || (dir ? repoRoot(cwd) : null);
}

// 止める理由。通すなら null。解決できない -C は fail-closed。
function blockReason(input, hit) {
  if (hit.problem) return `[Hook] BLOCKED: ${hit.problem}`;
  const root = repoFor(input.cwd || process.cwd(), hit.dir);
  if (!root) {
    if (!hit.dir) return null;
    return `[Hook] BLOCKED: git ${hit.op} の対象リポジトリを特定できません（-C ${hit.dir}）。-C には展開済みの絶対パスを渡してください。`;
  }

  const marker = readMarker(root);
  if (marker && marker.session_id === input.session_id) return null;

  const target = hit.op === 'push' ? 'git diff @{u}...HEAD の範囲' : 'ステージ済み diff';
  return (
    `[Hook] BLOCKED: git ${hit.op} の前に /ponytail-review が未実行です（${root}）。` +
    `Skill ツールで ponytail:ponytail-review を起動し、${target}をレビューしてから再実行してください。` +
    `編集を行うとレビュー記録は無効化されます（修正後は再レビュー）。` +
    `ユーザーの明示指示がある場合のみ、コマンド末尾に \`${BYPASS}\` を付けて回避できます。`
  );
}

function mark(input) {
  let invoked = false;
  if (input.hook_event_name === 'UserPromptSubmit' || typeof input.prompt === 'string') {
    const first = String(input.prompt ?? '').trim().toLowerCase().split(/\s+/)[0] || '';
    invoked = /^[/@$](?:ponytail:)?ponytail-review$/.test(first);
  } else {
    invoked = /ponytail-review/.test(String(input.tool_input?.skill ?? ''));
  }
  if (!invoked) return 0;
  // セッション cwd がリポジトリ外で別パスの worktree をレビューする運用があるため、スキル引数中の絶対パスも候補にする
  const args = String(input.tool_input?.args ?? '');
  const candidates = [input.cwd || process.cwd(), ...args.split(/\s+/).filter((a) => a.startsWith('/'))];
  for (const c of candidates) {
    const root = repoRoot(c);
    if (root) writeMarker(root, input.session_id);
  }
  return 0;
}

function touch(input) {
  const file = input.tool_input?.file_path || input.tool_response?.filePath;
  if (!file) return 0;
  const root = repoRoot(path.dirname(path.resolve(input.cwd || process.cwd(), file)));
  if (root) clearMarker(root);
  return 0;
}

const MODES = { gate, mark, touch };

function main() {
  const mode = MODES[process.argv[2]];
  if (!mode) {
    console.error('[Hook] ponytail-review-gate: usage: gate|mark|touch');
    process.exit(0);
  }
  readStdin(MAX_STDIN, (raw, truncated) => {
    if (truncated && mode === gate) {
      // 切れた入力は読めない。長いコマンドで門を素通りさせない。記録だけの mode は止めない。
      console.error('[Hook] BLOCKED: 標準入力が上限を超えて切れたため、commit と push の前のレビューの確認ができません。');
      process.exit(2);
    }
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    process.exit(mode(input));
  });
  setTimeout(() => process.exit(0), 3000).unref();
}

main();
