#!/usr/bin/env node
// git push の前に、まだどのリモートにも無いコミットを gitleaks で検査し、検出があれば exit 2 で止める。
// GitGuardian は PR の全コミットを走査するため、後のコミットで値を消しても検出は残る。push 前に止めるしかない。
// 検査範囲は push で送る ref のうち、送り先のリモートがまだ持たないコミット（lib/git-cmd.js の pushRange）。新規ブランチでも未 push 分だけを見る。
// 脱出口: コマンド末尾に `# gitleaks-ok`（ユーザーの明示指示がある場合のみ）。

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { matchPush, problemOf, pushRange } = require('./lib/git-cmd');
const { readStdin } = require('./lib/stdin');

const BYPASS = '# gitleaks-ok';
const MAX_STDIN = 1024 * 1024;

function expandHome(p) {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

// push の対象のディレクトリ。git の語と動詞の語がコマンドの全体にあれば push とみなす（lib/git-cmd.js）。
// -C があればその値、無ければ cwd。cd や複数の呼び出しは、対象を決められないので throw し、呼び出し側が理由を出して止める。
function targetDir(cmd, cwd) {
  const m = matchPush(cmd);
  if (!m) return null;
  const problem = problemOf(m);
  if (problem) throw new Error(problem);
  const dashC = m[1] || m[2] || m[3];
  return dashC ? path.resolve(cwd, expandHome(dashC)) : cwd;
}

// リポジトリの外の push は通す。ただし -C で明示した対象が解決できないときは、検査できないので止める。
function unresolved(cmd) {
  const m = matchPush(cmd);
  if (!m || !(m[1] || m[2] || m[3])) return 0;
  console.error('[Hook] BLOCKED: -C の対象をリポジトリとして読めません。存在する絶対パスで打ち直してください。');
  return 2;
}

function repoRoot(dir) {
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// gitleaks は検出が無くても報告ファイルを書くので、どの終わり方でも消す。
// 名前を予測できる場所に置くと、先に置かれたものや前回の残りを読み違えるので、毎回新しいディレクトリに置く。
function scan(root, range) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gitleaks-push-gate-'));
  try {
    return runGitleaks(root, path.join(dir, 'report.json'), range);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runGitleaks(root, report, range) {
  const r = spawnSync(
    'gitleaks',
    // 行末の gitleaks:allow は書いた本人が検査を外せるので効かせない。リポジトリの .gitleaks.toml と .gitleaksignore は使う（利用者の決定）。
    ['git', root, `--log-opts=${range.join(' ')}`, '--redact', '--no-banner', '--exit-code', '1', '--ignore-gitleaks-allow',
      '--report-format', 'json', '--report-path', report],
    { encoding: 'utf8' }
  );
  if (r.error) return { error: `gitleaks を起動できません: ${r.error.message}` };
  // 8.30.1 は git のオブジェクトを読めなくても終了コード 0 で終わり、ERR の行だけを出す。検査できていないので止める。
  // 端末でなくても色の制御コードを付けて出すので、外してから見る。
  const log = r.stderr.replace(/\x1b\[[0-9;]*m/g, '');
  if (/\bERR\b/.test(log)) return { error: `gitleaks が git を読めませんでした: ${log.trim().slice(-300)}` };
  // 8.30.1 は検出0件でも [] を書くが、書かない版でも通る push を止めないよう、終了コードで先に判定する。
  if (r.status === 0) return { findings: [] };
  try {
    return { findings: JSON.parse(fs.readFileSync(report)) };
  } catch {
    return { error: `gitleaks が異常終了しました（exit ${r.status}）: ${r.stderr.trim().slice(-300)}` };
  }
}

function gate(input) {
  const cmd = String(input.tool_input?.command ?? '');
  if (!cmd || cmd.includes(BYPASS)) return 0;
  let dir;
  try {
    dir = targetDir(cmd, input.cwd || process.cwd());
  } catch (e) {
    console.error(`[Hook] BLOCKED: ${e.message}`);
    return 2;
  }
  if (!dir) return 0;
  const root = repoRoot(dir);
  if (!root) return unresolved(cmd);

  const pushed = pushRange(root, matchPush(cmd));
  if (pushed === null) {
    console.error(`[Hook] BLOCKED: push で送る ref を git に問い合わせられません（${root}）。remote と認証を確かめてください。送り先は git remote add で登録したリモートの名前で指定してください。-o、-q、--recurse-submodules のように検査用の問い合わせを本物の push に変えうる旗や出力を消す旗は、push に付けられません（使える旗は lib/git-cmd.js の PROBE_FLAGS）。`);
    return 2;
  }
  if (pushed.refs.length === 0) return 0;
  const reason = scanReason(root, pushed.range);
  if (!reason) return 0;
  console.error(reason);
  return 2;
}

// 検査できない、または秘密情報らしい値があるときの止める理由。問題が無ければ null。
function scanReason(root, range) {
  const { findings, error } = scan(root, range);
  if (error) return `[Hook] BLOCKED: push 前の秘密情報検査ができません（${root}）。${error}`;
  if (findings.length === 0) return null;

  const lines = findings
    .slice(0, 20)
    .map((f) => `  - ${f.File}:${f.StartLine} ${f.RuleID} (commit ${String(f.Commit).slice(0, 7)})`);
  return (
    `[Hook] BLOCKED: 未 push のコミットに秘密情報らしい値が ${findings.length} 件あります（${root}）。\n` +
    `${lines.join('\n')}\n` +
    'テストのダミー値も検出対象です。鍵の形（16進の連続、password: "..." など）にせず、実行時に生成するか ' +
    '"not-a-real-key" のような値にしてください。push 前なので、該当コミットを直して（rebase/amend）から再実行できます。' +
    `ユーザーの明示指示がある場合のみ、コマンド末尾に \`${BYPASS}\` を付けて回避できます。`
  );
}

function main() {
  readStdin(MAX_STDIN, (raw, truncated) => {
    if (truncated) {
      // 切れた入力は読めない。長いコマンドで門を素通りさせない。
      console.error('[Hook] BLOCKED: 標準入力が上限を超えて切れたため、push 前の検査ができません。');
      process.exit(2);
    }
    let input;
    try {
      input = JSON.parse(raw);
    } catch {
      process.exit(0);
    }
    process.exit(gate(input));
  });
}

if (require.main === module) main();

module.exports = { targetDir };
