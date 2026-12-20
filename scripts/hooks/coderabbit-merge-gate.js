#!/usr/bin/env node
// gh pr merge の前に、CodeRabbit の指摘がトリアージ済みかを確かめ、未済なら exit 2 で止める。
// CI が緑でも CodeRabbit の指摘を読まずに merge した事故が続いたため（user directive, 2026-10-25）。
// 止める条件:
//   - PR 番号がリテラルでない（ループや変数での自動 merge は確認を飛ばせてしまう）
//   - CodeRabbit の check がまだ終わっていない
//   - CodeRabbit が開いたレビュースレッドに未解決のものがある（直したら返信し、CodeRabbit が確かめて resolve するのを待つ）
// レビュースレッドを自分で resolve するコマンド（resolveReviewThread）も止める。脱出口でも通さない。
// 指摘した側が直ったと確かめるまでスレッドを閉じない（user directive, 2026-12-21）。
//   - レビュー本文だけにある指摘（nitpick / outside diff range）があり、その後に人の
//     「CodeRabbit トリアージ」コメントがない
// CodeRabbit が回数制限でレビューしなかった PR は通す。
// 脱出口: コマンド末尾に `# coderabbit-ok`（ユーザーの明示指示がある場合のみ）。

'use strict';

const { spawnSync } = require('child_process');
const { binWord } = require('./lib/git-cmd');
const { readStdin } = require('./lib/stdin');

const BYPASS = '# coderabbit-ok';
const MAX_STDIN = 1024 * 1024;
const BOT_RE = /coderabbit/i;
const TRIAGE_RE = /CodeRabbit\s*トリアージ/;
const RATE_RE = /rate[\s-]*limit/i;
const BODY_FINDINGS_RE = /(?:Nitpick comments|Outside diff range comments)\s*\((\d+)\)/gi;

// シェルの構文は読まない。止める形を数え上げず、許す形を1つに絞る。
//   当たり コマンドの全体に、gh の語と merge を含む語（大文字小文字を区別しない）がある。単独の gh pr view|list|status の中の、状態を読む項目名（mergeStateStatus など）は数えない。
//   許す形 コマンドの全体が `gh pr merge <番号> [-R owner/repo] [旗]` の1つのコマンドだけ（rtk の前置きは可）。
//   旗は --squash、--merge、--rebase、--delete-branch、-d、--auto、--admin と、引用符で囲んだ値を取る --subject、-t、--body、-b。
//   形に合わない当たりは、すべて止める（cd、GH_REPO、gh api、複数の呼び出し、前置き、変数などの個別の判定は持たない）。
// 誤検知は増える（`gh pr view 5 && echo merge` も止まる）。止める側に倒れるので受け入れる。
const GH = binWord('gh');
const MERGE_ANYWHERE = /merge/i;
// PR の状態を読む項目名は merge の操作ではないので、外してから MERGE_ANYWHERE を見る。
// 語の途中や続きがある形（mergeableX、mergePullRequest）は外さず、当たりのまま残す。
const MERGE_READ_FIELDS = /(?<!\w)merge(?:StateStatus|able|dAt|dBy|Commit)(?!\w)/gi;
// 項目名を外すのは、merge できない単独の gh pr view|list|status だけにする。後ろに別のコマンドがあると、
// m""erge のように引用符で語を割った merge が、項目名を外した後に当たらなくなるため。
// 単一引用符の中は字句どおりなので外して調べ、二重引用符は中で展開が起きるので形ごと認めない。
const PR_READ_ONLY = /^\s*(?:rtk\s+)?gh\s+pr\s+(?:view|list|status)(?:\s[^;&|$`<>()\\\n"]*)?$/;
const isPrReadOnly = (cmd) => PR_READ_ONLY.test(cmd.trim().replace(/'[^']*'/g, "''"));
const FORM_RE =
  /^\s*(?:rtk\s+)?gh\s+pr\s+merge\s+(\d+)((?:\s+(?:-R\s+[\w.-]+\/[\w.-]+|--squash|--merge|--rebase|--delete-branch|-d|--auto|--admin|(?:--subject|-t|--body|-b)\s+(?:"[^"$`\\]*"|'[^']*')))*)\s*$/;
// 題や本文の引用符の中に -R を書いても対象と読まないよう、引用符の値を外してから -R を数える
const REPO_RE = /(?:^|\s)-R\s+([\w.-]+\/[\w.-]+)/g;

// 当たったら、許す形か見る。当たらなければ空の配列。
function parseMergeArgs(cmd) {
  if (!GH.test(cmd) || !MERGE_ANYWHERE.test(isPrReadOnly(cmd) ? cmd.replace(MERGE_READ_FIELDS, '') : cmd)) return [];
  // 形の \s は改行も読むので、改行は全体で調べる（前後の空白だけの改行は除く）。改行の後ろは別のコマンドになる。
  const m = cmd.trim().includes('\n') ? null : FORM_RE.exec(cmd);
  if (!m) return [{ number: null, repo: null, problem: 'form' }];
  const repos = [...m[2].replace(/"[^"]*"|'[^']*'/g, '""').matchAll(REPO_RE)];
  if (repos.length > 1) return [{ number: null, repo: null, problem: 'form' }];
  return [{ number: m[1], repo: repos[0]?.[1] ?? null, problem: null }];
}

// gh が応答しないと、PreToolUse の hook が止まったままになる。時間で打ち切り、止める側に倒す。
// LOOM_GH_TIMEOUT_MS は試験用（既定は30秒）。
const GH_TIMEOUT_MS = Number(process.env.LOOM_GH_TIMEOUT_MS) || 30000;

function gh(args, cwd) {
  const r = spawnSync('gh', args, { encoding: 'utf8', cwd, timeout: GH_TIMEOUT_MS });
  if (r.error || r.signal) {
    return { error: `gh が時間内に終わらないか、シグナルで終わりました（${r.signal ?? r.error.code ?? r.error.message}）。` };
  }
  if (r.status !== 0) return { error: (r.stderr || `exit ${r.status}`).trim().slice(-300) };
  try {
    return { data: JSON.parse(r.stdout) };
  } catch {
    return { error: `gh の出力を JSON として読めません: ${r.stdout.slice(0, 200)}` };
  }
}

const QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){
  reviewThreads(first:100){nodes{isResolved path line comments(first:1){nodes{author{login} body}}}}
  reviews(last:50){nodes{author{login} body submittedAt}}
  comments(last:100){nodes{author{login} body createdAt}}
  commits(last:1){nodes{commit{statusCheckRollup{contexts(first:100){nodes{
    ... on CheckRun{name status conclusion} ... on StatusContext{context state}}}}}}}}}}`;

function evaluate(pr) {
  const problems = [];
  const comments = pr.comments.nodes;
  const botComments = comments.filter((c) => BOT_RE.test(c.author?.login ?? ''));
  const rateLimited = botComments.some((c) => RATE_RE.test(c.body));

  const contexts = pr.commits.nodes[0]?.commit.statusCheckRollup?.contexts.nodes ?? [];
  const pending = contexts.filter((c) => {
    const name = c.name ?? c.context ?? '';
    if (!BOT_RE.test(name)) return false;
    return c.status ? c.status !== 'COMPLETED' : c.state === 'PENDING' || c.state === 'EXPECTED';
  });
  if (pending.length > 0 && !rateLimited) problems.push('CodeRabbit のレビューがまだ終わっていません。終わってから指摘を読んでください。');

  const open = pr.reviewThreads.nodes.filter(
    (t) => !t.isResolved && BOT_RE.test(t.comments.nodes[0]?.author?.login ?? '')
  );
  if (open.length > 0) {
    problems.push(
      `CodeRabbit の未解決スレッドが ${open.length} 件あります。トリアージして、直したもの・見送ったものに返信し、CodeRabbit が resolve するのを待ってください:\n` +
        open.map((t) => `    - ${t.path}:${t.line ?? '?'} ${firstLine(t.comments.nodes[0]?.body)}`).join('\n')
    );
  }

  const botReviews = pr.reviews.nodes.filter((r) => BOT_RE.test(r.author?.login ?? ''));
  const latestWithBodyFindings = botReviews
    .filter((r) => [...r.body.matchAll(BODY_FINDINGS_RE)].some((m) => Number(m[1]) > 0))
    .at(-1);
  if (latestWithBodyFindings) {
    const triaged = comments.some(
      (c) =>
        !BOT_RE.test(c.author?.login ?? '') &&
        TRIAGE_RE.test(c.body) &&
        c.createdAt >= latestWithBodyFindings.submittedAt
    );
    if (!triaged) {
      problems.push(
        'CodeRabbit のレビュー本文に nitpick / outside diff range の指摘があります。各指摘の判断（直した／見送った理由）を「CodeRabbit トリアージ」で始まる PR コメントに書いてください。'
      );
    }
  }
  return problems;
}

function firstLine(body) {
  const text = String(body ?? '')
    .split('\n')
    .map((l) => l.replace(/<[^>]+>/g, '').trim())
    .find((l) => /\*\*[^*]{8,}\*\*/.test(l) && !/Major|Minor|Critical|Trivial|Nitpick/.test(l.replace(/\*\*[^*]+\*\*$/, '')));
  return (text ?? '').replace(/\*\*/g, '').slice(0, 100);
}

function fetchPr(args, cwd) {
  const view = gh(['pr', 'view', args.number, ...(args.repo ? ['-R', args.repo] : []), '--json', 'url'], cwd);
  if (view.error) return { error: `PR #${args.number} を確かめられません: ${view.error}` };
  const [, owner, name] = /github\.com\/([^/]+)\/([^/]+)\/pull\//.exec(view.data.url) ?? [];
  const label = `${owner}/${name}#${args.number}`;
  const res = gh(['api', 'graphql', '-f', `query=${QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${args.number}`], cwd);
  if (res.error) return { error: `CodeRabbit の状態を取得できません（${label}）: ${res.error}` };
  const pr = res.data?.data?.repository?.pullRequest;
  if (!pr) return { error: `PR を取得できませんでした（${label}）。番号と -R を確かめてください。` };
  return { label, pr };
}

// mutation の呼び出しの形だけを当たりにする。語を書いただけの文書の編集は止めない
const RESOLVE_RE = /\bresolveReviewThread\s*\(/i;

function gate(input) {
  const cmd = String(input.tool_input?.command ?? '');
  if (RESOLVE_RE.test(cmd)) {
    console.error('[Hook] BLOCKED: レビュースレッドは自分で resolve しないでください。指摘に返信し、CodeRabbit が resolve するのを待ってください。');
    return 2;
  }
  if (!cmd || cmd.includes(BYPASS)) return 0;
  const merges = parseMergeArgs(cmd);
  if (merges.length === 0) return 0;
  const blocked = unreadableReason(merges) ?? triageReason(merges, input.cwd || process.cwd());
  if (!blocked) return 0;
  console.error(`[Hook] BLOCKED: ${blocked}`);
  return 2;
}

const FORM_MESSAGE = '`gh pr merge <番号> [-R owner/repo] [旗]` の1つのコマンドだけで打ってください（cd、GH_REPO、gh api、複数の呼び出し、前置き、変数は、対象を門が読みません）。';

// gh を呼ぶ前に、許す形に合わない merge をはねる。
function unreadableReason(merges) {
  return merges.some((a) => a.problem) ? FORM_MESSAGE : null;
}

function triageReason(merges, cwd) {
  for (const args of merges) {
    const { label, pr, error } = fetchPr(args, cwd);
    if (error) return error;
    const problems = evaluate(pr);
    if (problems.length > 0) {
      return `${label} の merge の前に、CodeRabbit の指摘をトリアージしてください。\n` + problems.map((p) => `  - ${p}`).join('\n');
    }
  }
  return null;
}

if (require.main === module) {
  readStdin(MAX_STDIN, (raw, truncated) => {
    if (truncated) {
      // 切れた入力は読めない。長いコマンドで門を素通りさせない。
      console.error('[Hook] BLOCKED: 標準入力が上限を超えて切れたため、merge の前の検査ができません。');
      process.exit(2);
    }
    let input = {};
    try {
      input = JSON.parse(raw || '{}');
    } catch {
      process.exit(0);
    }
    try {
      process.exit(gate(input));
    } catch (e) {
      // PreToolUse は exit 2 以外では止まらない。検査できないまま merge を通さない。
      console.error(`[Hook] BLOCKED: merge の前の検査ができません: ${e.message}`);
      process.exit(2);
    }
  });
}

module.exports = { parseMergeArgs, evaluate };
