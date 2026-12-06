#!/usr/bin/env node
// 敵対的レビューのラウンド数に強制上限をかける。
// 経緯: 2026-07-26、「最大3回」の指示に対して13ラウンド回した(zennセッション 8c5b4c82)。
//   文書側の上限(rules/common/review.md, design-document-quality-gate Phase 3)は存在したが、
//   打ち切り時の正規手段が「backlogへ退避」しかなく、feedback_fix_now_no_backlog がそれを禁じていたため
//   到達不能な終了条件(指摘0件)だけが残り、上限が空文になった。想起頼みが破れたので強制層へ昇格。
//
// ラウンドの定義: 「直前のレビュー以降に編集が入った状態で発火したレビュー呼び出し」を1ラウンドとする。
//   編集を挟まない連続呼び出し(N=3の並列パネルなど)は同一ラウンドに数える。
//   ラウンドはセッション×リポジトリごとに数える。サブエージェントを複数リポジトリへ並行に出すと、
//   セッション合計では無関係なリポジトリ同士が上限を食い合うため。
//   依頼文が複数のリポジトリを挙げたときは、挙げたリポジトリそれぞれで1ラウンドを数える。
//
// リポジトリの決め方: hook input の cwd はサブエージェントが別リポジトリで作業していてもセッションの
//   作業ディレクトリのままなので、プロンプト・コマンド・編集先ファイルの絶対パスを優先し、cwd は最後に使う。
//
// 使い方(settings.json):
//   PreToolUse  matcher "Bash|Agent|Task" : node review-round-budget.js check
//   PostToolUse matcher "Edit|Write|MultiEdit" : node review-round-budget.js mark-dirty
//   Bash 経由の編集は mark-dirty に掛からないので、check が git の作業ツリーの指紋の変化でも検知する。
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { stateDir } = require('./lib/state-dir');
const { pathsIn } = require('./lib/prompt-paths');

const MODE = process.argv[2] || 'check';
const DEFAULT_BUDGET = Number(process.env.CLAUDE_REVIEW_ROUND_BUDGET) || 5;
const ROOT_CAUSE_FROM_ROUND = 4;
// 1タスクは3回まで。4回目からは根本原因を書いたときだけ通し、5回で止める。
const TASK_MAX_ROUNDS = 5;
// 計画をタスクごとにレビューすると、既定の5回では1タスク目の往復で尽きる（2026-11-28、18タスクの計画）。
// 1タスクに初回と修正後の再レビューの2回、最終レビューと push 前の確認に3回を見込む。
const ROUNDS_PER_PLAN_TASK = 2;
const PLAN_EXTRA_ROUNDS = 3;
const PLAN_NAME = /(?:docs\/superpowers\/plans\/([\w.-]+)\.md|\.superpowers\/sdd\/([\w.-]+)\/)/;
const STATE_DIR = stateDir('review-rounds');

const REVIEW_WORDS =
  /敵対的レビュー|相互レビュー|レビューして|レビューさせ|adversarial[- ]?review|red[- ]?team|code[- ]?review/i;
const PRIMARY_SOURCE = /一次情報|primary[- ]source/i;
const ROOT_CAUSE = /根本原因|root[- ]cause/i;
// CodeRabbit の指摘が毎回まとめて届いた原因は、依頼文が「要求違反と再現できる不具合」に絞られ、
// 次の観点を誰も見ていなかったことだった（2026-11-15、ferrindex PR #2 の10件のうち9件がこの4種）。
const VIEWPOINTS = [
  ['入力の網羅', /入力の網羅|input coverage/i],
  ['異常な形の入力', /異常な形の入力|pathological input/i],
  ['文書の正確さ', /文書の正確さ|documentation accuracy/i],
  ['試験の識別力', /試験の識別力|test discrimination/i],
  // 11/16 以降に CodeRabbit の指摘が 1000 行あたり約4.5倍になった。増えた分の大半は次の4種だった（2026-12-06）。
  ['中断と並行', /中断と並行|interruption and concurrency/i],
  ['移行の途中状態', /移行の途中状態|partial migration/i],
  ['エラーの伝え方', /エラーの伝え方|error propagation/i],
  ['実行環境の差', /実行環境の差|environment differences/i],
  // 同じ形の不具合が1件ずつ届くと、直した次のラウンドで別の場所から同じ形が見つかり往復が増える（2026-12-06）。
  ['同じ形の洗い出し', /同じ形の洗い出し|same[- ]shape sweep/i],
];
const VIEWPOINT_OPT_OUT = /観点対象外[:：]/;
// 観点はコード向けなので、記事や設計書（.md だけ）のレビューには求めない。
const CODE_REVIEWER = /(code|security|rust|go|python|typescript|java|kotlin|swift|cpp|csharp|php|perl|dart)[-_]?review/i;
const CODE_TARGET =
  /git\s+diff|review-package|\.(rs|js|mjs|cjs|ts|tsx|jsx|py|go|rb|java|kt|kts|swift|c|cc|cpp|h|hpp|cs|dart|lua|php|pl|sh|sql)\b/;
const isCodeReview = (ti, text) =>
  CODE_REVIEWER.test(String(ti.subagent_type || '')) || CODE_TARGET.test(text);

const gitToplevel = (p) => {
  let dir = p;
  while (dir && dir !== path.dirname(dir) && !fs.existsSync(dir)) {
    dir = path.dirname(dir);
  }
  if (!dir) return null;
  try {
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir);
  } catch {
    return null;
  }
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
  });
  return r.status === 0 ? r.stdout.trim() : null;
};

// 候補のパスが属するリポジトリを重複なく返す。1つも無ければ cwd のリポジトリ、それも無ければ [null]。
const resolveRepos = (candidates, cwd) => {
  const repos = [...new Set(candidates.map(gitToplevel).filter(Boolean))];
  if (repos.length) return repos;
  return [cwd ? gitToplevel(cwd) : null];
};

const resolveRepo = (candidates, cwd) => resolveRepos(candidates, cwd)[0];

// Bash 経由の編集(sed、python、cat >)は PostToolUse の mark-dirty に掛からない。
// そのため、git の作業ツリーの指紋が前回のレビュー時と違えば、編集があったとみなす。
// 指紋が取れない(git 外、コミットが無い)ときは null を返し、mark-dirty の判定だけに頼る。
const treeFingerprint = (repo) => {
  if (!repo) return null;
  const git = (args, input) =>
    spawnSync('git', ['-C', repo, ...args], {
      encoding: 'utf8',
      input,
      maxBuffer: 256 * 1024 * 1024,
    });
  const head = git(['rev-parse', 'HEAD']);
  const diff = git(['diff', 'HEAD', '--binary']);
  const untracked = git(['ls-files', '--others', '--exclude-standard', '-z']);
  if (head.status !== 0 || diff.status !== 0 || untracked.status !== 0) return null;
  const files = untracked.stdout.split('\0').filter(Boolean);
  const blobs = files.length ? git(['hash-object', '--stdin-paths'], files.join('\n')).stdout : '';
  return require('crypto')
    .createHash('sha256')
    .update([head.stdout, diff.stdout, files.join('\n'), blobs].join('\0'))
    .digest('hex');
};

let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(data);
  } catch {
    process.exit(0);
  }
  const ctx = {
    sessionId:
      String(input.session_id || 'default').replace(/[^A-Za-z0-9_-]/g, '') || 'default',
    tool: String(input.tool_name || ''),
    ti: input.tool_input || {},
    cwd: input.cwd || process.cwd(),
  };
  if (MODE === 'mark-dirty') markDirty(ctx);
  else check(ctx);
});

function statePathFor(sessionId, repo) {
  const key = repo ? repo.replace(/[^A-Za-z0-9_-]/g, '-') : 'no-repo';
  return path.join(STATE_DIR, `${sessionId}__${key}.json`);
}

const stringOrUndefined = (v) => (typeof v === 'string' ? v : undefined);

function readState(statePath) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath, 'utf8'));
    return {
      round: Number(s.round) || 0,
      dirty: Boolean(s.dirty),
      // 既定値を下限にする。上限を下げる設定変更より前に書かれた状態ファイルが古い上限を持ち越さないように。
      budget: Math.max(Number(s.budget) || 0, DEFAULT_BUDGET),
      grantedBy: s.grantedBy || null,
      autoRaised: Number(s.autoRaised) || 0,
      rootCauseRaised: Number(s.rootCauseRaised) || 0,
      fingerprint: stringOrUndefined(s.fingerprint),
      taskRounds: s.taskRounds && typeof s.taskRounds === 'object' ? s.taskRounds : {},
      lastTask: stringOrUndefined(s.lastTask),
      lastHead: stringOrUndefined(s.lastHead),
    };
  } catch {
    return { round: 0, dirty: true, budget: DEFAULT_BUDGET, grantedBy: null, taskRounds: {} };
  }
}

function writeState(statePath, s) {
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(s, null, 2));
  } catch {
    /* 状態が書けないときは黙って通す。ブロックの巻き添えで作業を止めない */
  }
}

function markDirty({ sessionId, ti, cwd }) {
  const file = ti.file_path || ti.notebook_path || '';
  const statePath = statePathFor(sessionId, resolveRepo(file ? [file] : [], cwd));
  const s = readState(statePath);
  if (!s.dirty) writeState(statePath, { ...s, dirty: true });
  process.exit(0);
}

// レビュー呼び出しなら依頼文を、そうでなければ null を返す。
function reviewText(tool, ti) {
  if (tool === 'Bash') return bashReviewText(String(ti.command || ''));
  if (tool === 'Agent' || tool === 'Task') return agentReviewText(ti);
  return null;
}

function bashReviewText(cmd) {
  return /\bcodex\s+exec\b/.test(cmd) && REVIEW_WORDS.test(cmd) ? cmd : null;
}

function agentReviewText(ti) {
  const prompt = String(ti.prompt || ti.description || '');
  const isReview =
    /review/i.test(String(ti.subagent_type || '')) || REVIEW_WORDS.test(prompt.slice(0, 4000));
  return isReview ? prompt : null;
}

function block(lines) {
  console.error(lines.join('\n'));
  process.exit(2);
}

function check({ sessionId, tool, ti, cwd }) {
  const text = reviewText(tool, ti);
  if (text === null) process.exit(0);
  if (!PRIMARY_SOURCE.test(text)) block(MISSING_PRIMARY_SOURCE);
  const missing = VIEWPOINTS.filter(([, re]) => !re.test(text)).map(([name]) => name);
  if (missing.length && isCodeReview(ti, text) && !VIEWPOINT_OPT_OUT.test(text)) {
    block(missingViewpoints(missing));
  }

  const plans = resolveRepos(pathsIn(text), cwd).map((repo) => planRound(sessionId, repo, text));
  const mandatory = isPrePushReview(ti, text);
  enforceAll(plans, mandatory, text);
  // exit 0 の hook の stderr は Claude に届かないので、知らせる文は additionalContext に載せる
  const notes = [];
  for (const p of plans) {
    if (!p.next) continue;
    writeState(p.statePath, p.next.state);
    if (p.raised) notes.push(p.raised);
    notes.push(lastRoundNote(p.where, p.next.round, p.s.budget, p.next.state, mandatory));
  }
  emitContext(plans.map((p) => [p.where, p.next ? p.next.round : p.s.round, p.s.budget]), notes.filter(Boolean));
  process.exit(0);
}

// 1つのリポジトリについて、このレビューで次のラウンドに進むなら、その回数と書き込む状態を返す。
function planRound(sessionId, repo, text) {
  const statePath = statePathFor(sessionId, repo);
  const s = readState(statePath);
  const where = repo || '(リポジトリ外)';
  const fingerprint = treeFingerprint(repo);
  // 編集を挟んでいない連続呼び出しは同一ラウンド。並列パネルを1ラウンドとして数えるため。
  if (!s.dirty && !treeChangedSince(s, fingerprint)) return { where, s, statePath, next: null };

  const round = s.round + 1;
  const task = taskKey(text);
  const head = headOf(repo);
  const taskRounds = { ...s.taskRounds };
  if (task) taskRounds[task] = taskRoundsBefore(s, task, head) + 1;
  raiseToPlan(s, repo, text);
  const state = {
    ...s,
    round,
    dirty: false,
    fingerprint: fingerprint ?? undefined,
    taskRounds,
    lastTask: task ?? s.lastTask,
    lastHead: head ?? s.lastHead,
  };
  const taskRound = task ? taskRounds[task] : 0;
  return { where, s, statePath, next: { round, task, taskRound, rootCauseRound: task ? taskRound : round, state } };
}

// 依頼文が計画を挙げていれば、全体の上限を計画のタスク数から決める。利用者が許可したより大きな上限は下げない。
function raiseToPlan(s, repo, text) {
  const m = repo && PLAN_NAME.exec(text);
  if (!m) return;
  let plan;
  try {
    plan = fs.readFileSync(path.join(repo, 'docs', 'superpowers', 'plans', `${m[1] || m[2]}.md`), 'utf8');
  } catch {
    return;
  }
  const tasks = (plan.match(/^### Task\b/gm) || []).length;
  const derived = tasks * ROUNDS_PER_PLAN_TASK + PLAN_EXTRA_ROUNDS;
  if (!tasks || derived <= s.budget) return;
  s.budget = derived;
  s.grantedBy = `自動: 計画のタスク数${tasks}から`;
}

function treeChangedSince(s, fingerprint) {
  return fingerprint !== null && s.fingerprint !== undefined && s.fingerprint !== fingerprint;
}

// 計画をタスクごとにレビューする進め方では、新しいタスクの初回レビューも通し番号では4回目以降になる。
// 根本原因を求めるのは同じ対象のレビューが収束しないときなので、依頼文に「Task N」があればタスク内の回数で判定する。
function taskKey(text) {
  const m = /\bTasks?\s+(\d+[a-z]?(?:\s*\+\s*\d+[a-z]?)*)/i.exec(text.slice(0, 4000));
  return m ? m[1].replace(/\s+/g, '') : null;
}

// Task 番号はレビューを頼む側が書くので、番号を変えるだけで数え直しにできてしまう。
// 新しいタスクとして数え直すのは、前のレビュー以降に commit が入った(HEAD が動いた)ときだけにする。
function taskRoundsBefore(s, task, head) {
  const renamedWithoutCommit = s.lastTask && s.lastTask !== task && head && head === s.lastHead;
  return (renamedWithoutCommit ? s.taskRounds[s.lastTask] : s.taskRounds[task]) || 0;
}

function headOf(repo) {
  if (!repo) return null;
  const r = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
}

// 上限は修正とレビューの往復を止めるためのもので、push の前提となる必須の確認まで止めると
// 作業が詰まる（user directive, 2026-11-15）。無限に続かないよう回数を絞る。
const MANDATORY_REVIEWER = /security[-_]?reviewer/i;
const MAX_AUTO_RAISE = 3;
// 種類だけで見ると、修正の往復にも security-reviewer を使えば上限を超えられる。push 前と明示した依頼に限る。
const PUSH_RANGE = /push\s*範囲|push range/i;
const isPrePushReview = (ti, text) =>
  MANDATORY_REVIEWER.test(String(ti.subagent_type || '')) && PUSH_RANGE.test(text);

// どれか1つでも止まるなら、ほかのリポジトリのラウンドも書き込まない。止めた回を消費させないため。
function enforceAll(plans, mandatory, text) {
  for (const p of plans) {
    if (!p.next) continue;
    if (mandatory) autoRaise(p);
    else if (ROOT_CAUSE.test(text)) rootCauseRaise(p);
    // push 前の必須レビューは修正の往復ではないので、収束を問う根本原因の要求を当てない。
    const rootCauseRound = mandatory ? 0 : p.next.rootCauseRound;
    enforceLimits(p, rootCauseRound, text, mandatory);
    if (!mandatory && p.next.task && p.next.taskRound > TASK_MAX_ROUNDS) {
      block(taskOverMessage(p.where, p.next.task));
    }
  }
}

function autoRaise(p) {
  const raised = p.s.autoRaised || 0;
  if (p.next.round <= p.s.budget || raised >= MAX_AUTO_RAISE) return;
  p.s.budget = p.next.round;
  p.next.state = {
    ...p.next.state,
    budget: p.next.round,
    autoRaised: raised + 1,
    grantedBy: '自動: push 前の必須 security-reviewer',
  };
  p.raised = `[Hook] ${p.where} は上限に達していましたが、push 前の必須レビューなので自動で上限を${p.next.round}に上げました（自動の引き上げ ${raised + 1}/${MAX_AUTO_RAISE} 回目）。`;
}

// 上限を超えても、根本原因を書いた依頼なら1つずつ2回まで自動で上げる。その先は利用者が打った許可だけが上げる。
// 上げるのは hook 自身で、エージェントには状態を書かせない（bypass-guard.js が review-rounds/ の書き換えを確かめる）。
// 上げたことは、どの上限にも止められず状態を書いたときだけ知らせる（check の書き込みの後）。
const MAX_ROOT_CAUSE_RAISE = 2;

function rootCauseRaise(p) {
  const raised = p.s.rootCauseRaised || 0;
  if (p.next.round <= p.s.budget || raised >= MAX_ROOT_CAUSE_RAISE) return;
  const grantedBy = `自動: 根本原因 ${raised + 1}/${MAX_ROOT_CAUSE_RAISE}`;
  p.s.budget = p.next.round;
  p.next.state = { ...p.next.state, budget: p.next.round, rootCauseRaised: raised + 1, grantedBy };
  p.raised = `[Hook] ${p.where} は上限に達していましたが、根本原因を書いた依頼なので上限を${p.next.round}に上げました（根本原因の引き上げ ${raised + 1}/${MAX_ROOT_CAUSE_RAISE}）。`;
}

function enforceLimits(p, rootCauseRound, text, mandatory) {
  if (p.next.round > p.s.budget) block(overBudgetMessage(p.where, p.s, p.statePath, mandatory));
  if (rootCauseRound >= ROOT_CAUSE_FROM_ROUND && !ROOT_CAUSE.test(text)) {
    block(rootCauseMessage(p.where, rootCauseRound));
  }
}

// 上限ちょうどのラウンドで、この種類のレビューの引き上げがあと何回あるかを伝える。
// 次の呼び出しが止まるかは、次の依頼の種類（必須か、根本原因を書いたか）で決まるので、ここでは言い切らない。
function nextCallNote(state, mandatory) {
  const [used, max, label] = mandatory
    ? [state.autoRaised || 0, MAX_AUTO_RAISE, 'push 前の必須レビューの自動の引き上げ']
    : [state.rootCauseRaised || 0, MAX_ROOT_CAUSE_RAISE, '根本原因の引き上げ'];
  return used >= max ? `${label}は使い切りました。` : `${label}は残り${max - used}回です。`;
}

function lastRoundNote(where, nextRound, budget, state, mandatory) {
  if (nextRound !== budget) return null;
  return `[Hook] これが ${where} のラウンド${nextRound}／上限${budget}です。${nextCallNote(state, mandatory)}`
    + 'このラウンドの結果は、収束の有無にかかわらずユーザーへの報告で締めてください。';
}

const missingViewpoints = (missing) => [
  '[Hook] BLOCKED: コードのレビュー依頼に必須の観点がありません（ラウンドは消費していません）。',
  ...missing.map((m) => `  ・${m}`),
  '各観点の意味（依頼文にこの語のまま書く）:',
  '  入力の網羅: 対応をうたう入力の種類（言語、構文、形式、OS）ごとに、扱えない形が無いか',
  '  異常な形の入力: 巨大、1行だけ、同名が大量、深い入れ子のときの計算量と時間',
  '  文書の正確さ: README や手順の記述が実装と一致し、固定パスや環境依存が無いか',
  '  試験の識別力: 実装が誤っていても（代替の経路などで）通ってしまう試験が無いか',
  '  中断と並行: await や非同期の待ちの間に、対象の削除、別の要求、利用者の操作、別端末の変更が起きても壊れないか',
  '  移行の途中状態: 旧版のデータ、移行の途中で止まった状態、旧い設定や置き場所が残っていても正しく動くか',
  '  エラーの伝え方: 失敗を握りつぶしたり成功と報告したりせず、部分的な失敗で結果を確定させていないか',
  '  実行環境の差: CPU 数、シェルや言語の版、OS の権限、署名や entitlements、DB の設定の違いで動きが変わらないか',
  '  同じ形の洗い出し: 1件見つけたら同じ形をリポジトリ全体から探し、根本原因ごとに1件の指摘として該当箇所をすべて列挙する',
  'コードのレビューと判定した根拠: レビュー役の種類、git diff、ソースファイルの拡張子のどれか。誤判定なら「観点対象外: <理由>」と書いて呼び直してください。',
];

const MISSING_PRIMARY_SOURCE = [
  '[Hook] BLOCKED: レビュー依頼に一次情報の指示がありません（ラウンドは消費していません）。',
  'レビュアへの依頼文に次の趣旨を入れて呼び直してください:',
  '  「指摘はソースコード（該当ファイル:行）と公式サイト（公式ドキュメント・仕様・リリースノートのURL）を',
  '   一次情報として根拠を示すこと。一次情報で裏付けられない指摘は出さないこと。」',
  '判定は「一次情報」または "primary source" の語の有無で行います。',
];

function overBudgetMessage(where, s, statePath, mandatory) {
  // push 前の必須レビューは根本原因の引き上げを使わないので、その段を案内しない
  const rootCause = mandatory ? [] : [
    `根本原因を書いた依頼による自動の引き上げ（${MAX_ROOT_CAUSE_RAISE}回まで）は、使い切ったか、依頼文に根本原因がありません。`,
    '根本原因がまだなら、根本原因を特定して直し、依頼文に「根本原因: <原因> / 対処: <直した内容>」を書いて呼び直します。',
  ];
  return [
    `[Hook] BLOCKED: ${where} のレビューは${s.round}ラウンド実施済みで、上限${s.budget}回に達しています。`,
    '',
    'ここで打ち切ってユーザーに報告してください。報告に含めるもの:',
    '  1. 各ラウンドの指摘件数の推移',
    '  2. 未対応で残っている指摘を本文に列挙（backlogファイルへの退避ではない）',
    '  3. 収束しない原因の見立て',
    'そのうえで続行の可否を問い、返答を待つこと。',
    '',
    '「指摘が0件になるまで」は終了条件になりません。レビュアには件数上限があり、',
    '修正そのものが新しい指摘対象になるため、0件は構造上到達しません。',
    '',
    ...rootCause,
    'それでも上限を上げるのは、利用者が打った発言で許可したときだけです。報告のあと、続けてよいかを利用者に問い、「あと2ラウンド続けてよい」のように文で答えてもらいます。',
    '許可と数えるのは「ラウンド」か「上限」を含む、利用者が自分で打った発言だけです。選択肢の画面の答えと、入力の提案を受け入れた文は数えません。',
    `その発言を丸ごと grantedBy に写します。Read の道具で ${statePath} を読み、Write の道具で budget と grantedBy だけを変えた JSON を書きます。`,
    'grantedBy は JSON の文字列として書きます。日本語はそのまま書き、改行、タブ、引用符、バックスラッシュは JSON の規則でエスケープします。bypass-guard.js が会話の記録と照らし合わせます。',
    'これ以外の理由で上げることは禁止です。',
  ];
}

function taskOverMessage(where, task) {
  return [
    `[Hook] BLOCKED: ${where} の Task ${task} のレビューは${TASK_MAX_ROUNDS}ラウンド実施済みです（ラウンドは消費していません）。`,
    '根本原因を書いて延ばした回数でも収束していません。このタスクの往復を止め、ユーザーに報告して続行の可否を問います。',
    '報告に含めるもの: 各ラウンドの指摘件数の推移、未対応の指摘の一覧、収束しない原因の見立て。',
  ];
}

function rootCauseMessage(where, nextRound) {
  return [
    `[Hook] BLOCKED: ${where} は3ラウンドで収束していません。ラウンド${nextRound}に入る前に根本原因を解決してください（ラウンドは消費していません）。`,
    '手順:',
    '  1. これまでの各ラウンドの指摘を並べ、同じ系統の指摘が繰り返される理由を特定する',
    '     （仕様の曖昧さ、設計の前提の誤り、レビュー観点の不一致、修正が新しい問題を生む構造など）。',
    '  2. 個々の指摘ではなく、その原因そのものを直す。原因と直し方はソースコードと公式サイトの一次情報で裏付ける。',
    '  3. レビュー依頼文に「根本原因: <特定した原因> / 対処: <直した内容>」を書いて呼び直す。',
    '判定は「根本原因」または "root cause" の語の有無で行います。',
  ];
}

function emitContext(entries, notes = []) {
  const rounds = entries
    .map(([where, round, budget]) => `${where} のレビュー ラウンド${round}／上限${budget}`)
    .join('、');
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        additionalContext:
          `[review-round-budget] ${rounds}。` +
          '指摘への修正も、ソースコードと公式サイトの一次情報で裏付けてから入れること。' +
          '一次情報で裏付けられない指摘は採用せず、却下の根拠を一次情報で示すこと。' +
          notes.map((n) => `\n${n}`).join(''),
      },
    })
  );
}
