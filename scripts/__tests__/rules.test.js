const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function files(dir) {
  const abs = path.join(ROOT, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]);
}

const MOVED = [...files('rules'), ...files('skills')].filter((f) => f.endsWith('.md'));
const OLD_PATHS = /~\/\.claude\/(?:scripts\/sbx\.js|ja-style(?![\w-])|scripts\/fetch-pdf\.sh|rules\/common)/;

function oldPathHits(text) {
  return text.split('\n').flatMap((l, i) => (OLD_PATHS.test(l) ? [`${i + 1} ${l.trim()}`] : []));
}

// 起動する agent ではなく、レビューの種類や別 skill の話として名を挙げる箇所
const NOT_A_LAUNCH = [
  ['rules/CLAUDE.md', '（CodeRabbit、security-reviewer、人）'],
  ['skills/review-protocol/SKILL.md', 'code-reviewer、security-reviewer など'],
  ['skills/language-coding-rules/references/typescript/security.md', '**security-reviewer** skill'],
  ['skills/tech-stack-references/references/code-tour/SKILL.md', '| "security review" |'],
  ['skills/tech-stack-references/references/plankton-code-quality/SKILL.md', 'AgentShield, security-reviewer agent'],
];

const NOT_A_SKILL_CALL = [];

function bareReviewerHits(rel, text) {
  return text.split('\n').flatMap((l, i) => {
    const bare = l.replace(/loom:security-reviewer/g, '');
    if (!bare.includes('security-reviewer')) return [];
    if (NOT_A_LAUNCH.some(([f, frag]) => f === rel && l.includes(frag))) return [];
    return [`${rel}:${i + 1}`];
  });
}

// CLI の名前でもある skill は、コマンドの呼び出しと区別できないので対象から外す
const CLI_NAMED = new Set(['sgrep', 'redstep', 'webgrab']);

function bareSkillHits(rel, text, names) {
  const re = new RegExp(`(?<![\\w:/.-])(?:${names.join('|')})(?![\\w/.-])`);
  return text.split('\n').flatMap((l, i) => {
    if (/^(name:|# )/.test(l) || !re.test(l)) return [];
    if (NOT_A_SKILL_CALL.some(([f, frag]) => f === rel && l.includes(frag))) return [];
    return [`${rel}:${i + 1} ${l.trim().slice(0, 80)}`];
  });
}

function triggerNames(text) {
  return text.split('\n')
    .filter((l) => l.startsWith('| `'))
    .map((l) => l.match(/^\| `([^`]+)`/)[1]);
}

test('rules と skills に元の置き場の呼び方が残っていない', () => {
  const found = MOVED.flatMap((f) => oldPathHits(read(f)).map((h) => `${f}:${h}`));
  assert.deepEqual(found, []);
});

test('古い呼び方の判定は行を捕まえる', () => {
  const H = '.claude';
  assert.equal(oldPathHits(`node ~/${H}/scripts/sbx.js x`).length, 1);
  assert.equal(oldPathHits(`~/${H}/ja-style/check.js scan`).length, 1);
  assert.equal(oldPathHits(`~/${H}/scripts/fetch-pdf.sh "u"`).length, 1);
  assert.deepEqual(oldPathHits(`sbx x / ja-style-check scan / ~/${H}/scripts/other.sh`), []);
});

test('auto-skill-triggers の表で skills にある名前は loom: が付く', () => {
  const names = triggerNames(read('rules/auto-skill-triggers.md'));
  const local = new Set(fs.readdirSync(path.join(ROOT, 'skills')));
  assert.ok(names.length > 0);
  assert.deepEqual(names.filter((n) => local.has(n)), []);
  for (const n of names.filter((x) => x.startsWith('loom:'))) assert.ok(local.has(n.slice(5)), n);
  assert.ok(names.some((n) => n.startsWith('loom:')));
});

test('起動する security-reviewer は loom: 付きで書く', () => {
  const found = MOVED.flatMap((f) => bareReviewerHits(f, read(f)));
  assert.deepEqual(found, []);
});

test('skills の全 skill 名は本文で loom: 付きで書く', () => {
  const names = fs.readdirSync(path.join(ROOT, 'skills')).filter((n) => !CLI_NAMED.has(n));
  const found = MOVED.flatMap((f) => bareSkillHits(f, read(f), names));
  assert.deepEqual(found, []);
});

test('skill 名の判定は素の名前を捕まえる', () => {
  const names = ['review-protocol'];
  assert.equal(bareSkillHits('skills/x.md', 'use review-protocol skill', names).length, 1);
  assert.deepEqual(bareSkillHits('skills/x.md', 'use loom:review-protocol skill', names), []);
  assert.deepEqual(bareSkillHits('skills/x.md', 'see skills/review-protocol/SKILL.md', names), []);
});

test('許可した言及は実在するファイルの実在する文だけ', () => {
  for (const [f, frag] of [...NOT_A_LAUNCH, ...NOT_A_SKILL_CALL]) assert.ok(read(f).includes(frag), `${f} ${frag}`);
});

test('security-reviewer の判定は素の名前を捕まえる', () => {
  assert.equal(bareReviewerHits('rules/common/x.md', 'launch the `security-reviewer` subagent').length, 1);
  assert.deepEqual(bareReviewerHits('rules/common/x.md', 'launch the `loom:security-reviewer` subagent'), []);
});

test('CLAUDE.md に @ の取り込み行が無い', () => {
  assert.deepEqual(read('rules/CLAUDE.md').split('\n').filter((l) => l.startsWith('@')), []);
});

test('agents/security-reviewer.md は name と一次情報と再現を持つ', () => {
  const text = read('agents/security-reviewer.md');
  assert.match(text, /^---\nname: security-reviewer\n/);
  assert.match(text, /一次情報/);
  assert.match(text, /再現/);
});

test('agents/security-reviewer.md に「要確認（見込み低）」の区分がある', () => {
  assert.match(read('agents/security-reviewer.md'), /要確認（見込み低）/);
});

test('skills の SKILL.md の frontmatter に ${CLAUDE_PLUGIN_ROOT} を書かない', () => {
  const bad = files('skills')
    .filter((f) => f.endsWith('/SKILL.md'))
    .filter((f) => read(f).split('\n---\n')[0].includes('${CLAUDE_PLUGIN_ROOT}'));
  assert.deepEqual(bad, []);
});

// plugin 内の参照が、存在するファイルを指すこと。対象は次の2つ。
//   markdown のリンクのうち、.md を指す相対リンク
//   `rules/…` で始まる `パス`（docs/ や scripts/ は利用者のリポジトリの場所を指す文書があるので対象にしない）
// http など scheme 付きと、<> * $ {} を含む雛形は対象外。
function brokenRefs(rel, text) {
  const dir = path.dirname(rel);
  const out = [];
  for (const m of text.matchAll(/\]\(([^)\s#]+\.md)(?:#[^)]*)?\)/g)) {
    const t = m[1];
    if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('/') || /[<>*${}]/.test(t)) continue;
    if (!fs.existsSync(path.join(ROOT, dir, t))) out.push(`${rel} -> ${t}`);
  }
  for (const m of text.matchAll(/`(rules\/[\w./-]+\.md)`/g)) {
    if (!fs.existsSync(path.join(ROOT, m[1]))) out.push(`${rel} -> ${m[1]}`);
  }
  return out;
}

test('rules/common と skills の参照先が実在する', () => {
  const bad = [...files('rules/common'), ...files('skills')]
    .filter((f) => f.endsWith('.md'))
    .flatMap((f) => brokenRefs(f, read(f)));
  assert.deepEqual(bad, []);
});

test('brokenRefs は存在しない参照だけを返す', () => {
  assert.deepEqual(brokenRefs('rules/common/x.md', 'see `rules/common/engineering.md` and `rules/common/nope.md`'), ['rules/common/x.md -> rules/common/nope.md']);
  assert.deepEqual(brokenRefs('skills/x/SKILL.md', '[a](../../rules/CLAUDE.md) [b](./gone.md) [c](https://e.test/x.md)'), ['skills/x/SKILL.md -> ./gone.md']);
});

test('skills/statechart/SKILL.md は name と description と stateDiagram-v2 と INV- を持つ', () => {
  const text = read('skills/statechart/SKILL.md');
  assert.match(text, /^---\nname: statechart\n/);
  assert.match(text.split('\n---\n')[0], /\ndescription: \S/);
  assert.match(text, /stateDiagram-v2/);
  assert.match(text, /INV-/);
  // 不変条件は状態の述語でなければ TLC が受けない。プライム（次の状態）を含む例を載せない。
  const exprs = [...text.matchAll(/（INV_\d+ == ([^）]*)）/g)].map((m) => m[1]);
  assert.ok(exprs.length > 0);
  assert.deepEqual(exprs.filter((e) => e.includes("'")), []);
  // 手順が loom-tlc の注釈と壊した仕様の名前、仕様の置き場、図を保存しない約束を保っているか
  for (const word of ['`docs/tla/`', '`_broken_`', '`INV_<n>`', '`\\* loom-inv:`', '`\\* loom-code:`', 'ファイルに書かず']) {
    assert.ok(text.includes(word), `${word} が無い`);
  }
});
