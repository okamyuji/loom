#!/usr/bin/env node
/**
 * ja-style: AI生成日本語のNG表現を書き込み直後に検査し、文ごとの書き直しを求める。
 *
 *   node check.js post   PostToolUse(Edit|Write|MultiEdit)。挿入テキストのみ検査。
 *   node check.js stop   Stop。セッション中に触れた日本語文書を再検査（git 管理下は HEAD からの変更行のみ）。error 残存で継続要求。
 *   node check.js session-start  SessionStart。開始時刻を記録（Stop の git 走査で当セッションの変更だけを拾うため）。
 *   node check.js add    ルール追加。--id --pattern --good (複数可) [--message --severity --scenes]
 *   node check.js set-severity  既存ルールの重大度を変更。--id --severity error|warn
 *   node check.js stats  検出カウント上位を表示
 *   node check.js scan <file...>  手動検査（開発・確認用）
 *
 * 無効化: JA_STYLE_DISABLE=1 / シーン: JA_STYLE_SCENE=business|novel|off（既定 business）
 * プロジェクト単位: .ja-style.json { "scene": "...", "disabled": ["id"], "rules": [...], "exclude": ["file"] }
 *   対象ファイルの所属ディレクトリから上位へ探し、無ければ <cwd>/.ja-style.json を使う。
 */

'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BASE_DIR = __dirname;
const LOOM_ROOT = path.resolve(BASE_DIR, '..');
const RULES_FILE = path.join(BASE_DIR, 'rules.json');
// 追加ルールと状態はプラグインの更新で消えないよう、プラグインの外に置く。
const DATA_DIR = process.env.LOOM_JA_STYLE_DIR || path.join(os.homedir(), '.local', 'share', 'loom', 'ja-style');
const STATE_DIR = DATA_DIR;
const LOCAL_RULES_FILE = path.join(DATA_DIR, 'rules.local.json');
const COUNTS_FILE = path.join(STATE_DIR, 'counts.jsonl');

const MAX_STDIN = 1024 * 1024;
const MAX_FILE_BYTES = 1024 * 1024;
const MIN_JA_CHARS_RULES = 8;
const MIN_JA_CHARS_AGGREGATE = 60;
const MAX_FINDINGS_IN_REASON = 5;
const MAX_STOP_BLOCKS = 2;
const CONSECUTIVE_ENDING_LIMIT = 3;

const DOC_EXT = /\.(md|mdx|markdown|txt|rst|adoc|tex)$/i;
const EXCLUDED_PATH = /(^|\/)(node_modules|\.git|vendor|dist|build|\.claude)(\/|$)|\/\.claude\//;
const JA_CHAR = /[぀-ヿ㐀-䶿一-鿿]/;

// ---------- 入出力ユーティリティ ----------

function readStdin() {
  return new Promise(resolve => {
    let raw = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', c => { if (raw.length < MAX_STDIN) raw += c.substring(0, MAX_STDIN - raw.length); });
    process.stdin.on('end', () => resolve(raw));
    process.stdin.on('error', () => resolve(raw));
  });
}

function parseJson(raw) {
  try { return raw && raw.trim() ? JSON.parse(raw) : {}; } catch { return null; }
}

function safeMkdir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* ignore */ }
}

function sanitizeId(value) {
  return String(value || 'nosession').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
}

// ---------- ルール読み込み ----------

function readConfigFile(p) {
  try {
    if (!fs.existsSync(p)) return null;
    const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
    return cfg && typeof cfg === 'object' ? cfg : {};
  } catch { return null; }
}

function loadProjectConfig(cwd) {
  return readConfigFile(path.join(cwd || process.cwd(), '.ja-style.json')) || {};
}

// セッションの cwd がリポジトリ外（例: ~/devs から zenn/ の文書を編集）でも、その文書のリポジトリにある exclude / scene を効かせるため、
// 対象ファイルの所属ディレクトリから上位へ .ja-style.json を探す。見つからなければ従来どおり cwd の設定へ戻る。
function loadProjectConfigForFile(filePath, cwd) {
  let dir = path.dirname(path.resolve(cwd || process.cwd(), String(filePath || '')));
  for (;;) {
    const cfg = readConfigFile(path.join(dir, '.ja-style.json'));
    if (cfg) return cfg;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return loadProjectConfig(cwd);
}

function resolveScene(projectCfg) {
  const env = String(process.env.JA_STYLE_SCENE || '').trim().toLowerCase();
  if (env) return env;
  if (projectCfg.scene) return String(projectCfg.scene).toLowerCase();
  return 'business';
}

function compileRule(r) {
  if (!r || !r.id || !r.pattern) return null;
  let re;
  try { re = new RegExp(r.pattern, r.flags || 'g'); } catch { return null; }
  return {
    id: String(r.id),
    re,
    severity: r.severity === 'error' ? 'error' : 'warn',
    message: String(r.message || ''),
    good: Array.isArray(r.good) ? r.good.map(String) : [],
    scenes: Array.isArray(r.scenes) && r.scenes.length ? r.scenes.map(s => String(s).toLowerCase()) : ['*'],
    scope: r.scope === 'heading' ? 'heading' : r.scope === 'body' ? 'body' : 'text',
  };
}

const EMPTY_LOCAL = () => ({ rules: [], severity: {} });

// 無いファイルは空の上書き、壊れたファイルは null。書き込み側は null のとき上書きしない。
function readLocal(file) {
  if (!fs.existsSync(file)) return EMPTY_LOCAL();
  try {
    const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!cfg || typeof cfg !== 'object') return null;
    return { rules: Array.isArray(cfg.rules) ? cfg.rules.filter(r => r && typeof r === 'object') : [], severity: cfg.severity && typeof cfg.severity === 'object' && !Array.isArray(cfg.severity) ? cfg.severity : {} };
  } catch { return null; }
}

function readBase(file) {
  const rules = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(rules)) throw new Error('rules file is not an array');
  return rules;
}

function writeJson(file, value) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
    return true;
  } catch (e) { console.error(`cannot write: ${file} (${e.message})`); return false; }
}

function loadRules(projectCfg, files = { base: RULES_FILE, local: LOCAL_RULES_FILE }) {
  let base = [];
  try { base = readBase(files.base); } catch { base = []; }
  const local = readLocal(files.local) || EMPTY_LOCAL();
  const extra = Array.isArray(projectCfg.rules) ? projectCfg.rules : [];
  const disabled = new Set((Array.isArray(projectCfg.disabled) ? projectCfg.disabled : []).map(String));
  const scene = resolveScene(projectCfg);
  return [...base, ...local.rules, ...extra]
    .map(compileRule)
    .filter(Boolean)
    .map(r => (local.severity[r.id] === 'error' || local.severity[r.id] === 'warn' ? { ...r, severity: local.severity[r.id] } : r))
    .filter(r => !disabled.has(r.id))
    .filter(r => r.scenes.includes('*') || r.scenes.includes(scene));
}

// ---------- テキスト前処理 ----------

/**
 * 検査対象外の領域を空白化して行構造を保つ。
 * 対象外: frontmatter, fenced code, inline code, HTML comment, 引用行, URL, 表の行, ::: ディレクティブ行
 */
function maskText(text) {
  let t = String(text);
  t = t.replace(/^---\n[\s\S]*?\n---\n/, m => m.replace(/[^\n]/g, ' '));
  t = t.replace(/```[\s\S]*?```/g, m => m.replace(/[^\n]/g, ' '));
  t = t.replace(/~~~[\s\S]*?~~~/g, m => m.replace(/[^\n]/g, ' '));
  t = t.replace(/<!--[\s\S]*?-->/g, m => m.replace(/[^\n]/g, ' '));
  t = t.replace(/`[^`\n]*`/g, m => ' '.repeat(m.length));
  t = t.replace(/https?:\/\/[^\s)>\]]+/g, m => ' '.repeat(m.length));
  t = t.replace(/^[ \t]*>.*$/gm, m => ' '.repeat(m.length));
  t = t.replace(/^[ \t]*\|.*\|[ \t]*$/gm, m => ' '.repeat(m.length));
  // Zenn の :::details タイトル は構文上の空白なので対象外
  t = t.replace(/^:::.*$/gm, m => ' '.repeat(m.length));
  return t;
}

function countJa(text) {
  let n = 0;
  for (const ch of text) if (JA_CHAR.test(ch)) n++;
  return n;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text[i] === '\n') line++;
  return line;
}

function sentenceAround(text, index) {
  const start = Math.max(text.lastIndexOf('。', index - 1), text.lastIndexOf('\n', index - 1)) + 1;
  let end = text.indexOf('。', index);
  const nl = text.indexOf('\n', index);
  if (end === -1 || (nl !== -1 && nl < end)) end = nl === -1 ? text.length : nl;
  else end += 1;
  return text.slice(start, end).trim().replace(/\s+/g, ' ');
}

// ---------- 検査 ----------

function applyRules(masked, rules) {
  const findings = [];
  const headingLines = new Set();
  masked.split('\n').forEach((l, i) => { if (/^\s*#{1,6}\s/.test(l)) headingLines.add(i + 1); });
  for (const r of rules) {
    r.re.lastIndex = 0;
    let m;
    let guard = 0;
    while ((m = r.re.exec(masked)) !== null && guard++ < 200) {
      if (m[0].length === 0) { r.re.lastIndex++; continue; }
      const line = lineOf(masked, m.index);
      const isHeading = headingLines.has(line);
      if (r.scope === 'heading' && !isHeading) continue;
      if (r.scope === 'body' && isHeading) continue;
      findings.push({ id: r.id, severity: r.severity, line, excerpt: sentenceAround(masked, m.index), matched: m[0], message: r.message, good: r.good });
    }
  }
  return findings;
}

const ENDING_RE = /(ます|です|ました|でした|ません|ましょう|ください|でしょう)。/;
const PLAIN_ENDING_RE = /(である|であった|だ|ではない|ではなかった|だった)。$/;

function aggregateChecks(masked) {
  const findings = [];
  const sentences = [];
  masked.split('\n').forEach((line, i) => {
    if (/^\s*#{1,6}\s/.test(line) || /^\s*[-*+]\s|^\s*\d+\.\s/.test(line)) return;
    for (const s of line.split(/(?<=。)/)) {
      const t = s.trim();
      if (t.endsWith('。') && countJa(t) >= 4) sentences.push({ text: t, line: i + 1 });
    }
  });

  // A1: 同じ文末が3文以上連続
  let run = [];
  const flush = () => {
    if (run.length >= CONSECUTIVE_ENDING_LIMIT) {
      const s = run[0];
      findings.push({ id: 'agg-same-ending', severity: 'warn', line: s.line, excerpt: `${s.ending}。 が${run.length}文連続`, matched: s.ending, message: '同じ文末が続いて単調です。', good: ['文末を「〜ます」「〜です」「〜ません」「体言＋です」「〜てください」などで交互にする', '2文を接続助詞（〜ので、〜が）で1文にまとめる、または倒置や補足で語尾を変える'] });
    }
    run = [];
  };
  for (const s of sentences) {
    const m = s.text.match(ENDING_RE);
    const ending = m ? m[1] : null;
    if (ending && run.length && run[run.length - 1].ending === ending && s.line - run[run.length - 1].line <= 2) run.push({ ...s, ending });
    else { flush(); if (ending) run.push({ ...s, ending }); }
  }
  flush();

  // A2: です・ます調と常体の混在
  const polite = sentences.filter(s => ENDING_RE.test(s.text)).length;
  const plain = sentences.filter(s => PLAIN_ENDING_RE.test(s.text));
  if (polite >= 3 && plain.length >= 1) {
    findings.push({ id: 'agg-mixed-style', severity: 'warn', line: plain[0].line, excerpt: plain[0].text.slice(0, 40), matched: '常体', message: `です・ます調の文書に常体の文が${plain.length}文混在しています。`, good: ['文末を「〜です」「〜ます」に統一する'] });
  } else if (sentences.length >= 5 && polite === 0 && plain.length >= 3) {
    findings.push({ id: 'agg-plain-style', severity: 'warn', line: plain[0].line, excerpt: plain[0].text.slice(0, 40), matched: '常体', message: '文書全体が常体です。長文成果物はです・ます調で書きます。', good: ['文末を「〜です」「〜ます」に統一する'] });
  }
  return findings;
}

function checkText(text, rules, scene = 'business') {
  const masked = maskText(text);
  const ja = countJa(masked);
  if (ja < MIN_JA_CHARS_RULES) return [];
  const findings = applyRules(masked, rules);
  if (ja >= MIN_JA_CHARS_AGGREGATE && scene === 'business') findings.push(...aggregateChecks(masked));
  findings.sort((a, b) => (a.severity === b.severity ? a.line - b.line : a.severity === 'error' ? -1 : 1));
  return findings;
}

// ---------- 出力整形 ----------

function formatFindings(findings, header) {
  const shown = findings.slice(0, MAX_FINDINGS_IN_REASON);
  const lines = [header, '検出箇所を含む文を丸ごと書き直してください。NG語だけを別の語へ差し替える置換は禁止です。'];
  for (const f of shown) {
    const good = f.good.length ? ` → 書き方: ${f.good.slice(0, 2).join(' / ')}` : '';
    const ex = f.excerpt.length > 60 ? `${f.excerpt.slice(0, 60)}…` : f.excerpt;
    lines.push(`- [${f.severity}] ${f.id} L${f.line}「${ex}」${f.message ? ` ${f.message}` : ''}${good}`);
  }
  if (findings.length > shown.length) lines.push(`（他 ${findings.length - shown.length} 件）`);
  return lines.join('\n');
}

function recordCounts(findings, filePath) {
  try {
    safeMkdir(STATE_DIR);
    const day = new Date().toISOString().slice(0, 10);
    const rows = findings.map(f => JSON.stringify({ d: day, id: f.id, f: filePath || '' })).join('\n');
    if (rows) fs.appendFileSync(COUNTS_FILE, `${rows}\n`, 'utf8');
  } catch { /* ignore */ }
}

// ---------- セッション状態 ----------

function sessionFile(sessionId) {
  return path.join(STATE_DIR, `session-${sanitizeId(sessionId)}.jsonl`);
}

function appendSession(sessionId, entry) {
  try { safeMkdir(STATE_DIR); fs.appendFileSync(sessionFile(sessionId), `${JSON.stringify(entry)}\n`, 'utf8'); } catch { /* ignore */ }
}

function readSession(sessionId) {
  try {
    return fs.readFileSync(sessionFile(sessionId), 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  } catch { return []; }
}

// ---------- モード: post ----------

function extractInserted(toolInput) {
  const out = [];
  if (!toolInput || typeof toolInput !== 'object') return out;
  const fp = String(toolInput.file_path || '');
  if (typeof toolInput.content === 'string') out.push({ filePath: fp, text: toolInput.content });
  if (typeof toolInput.new_string === 'string') out.push({ filePath: fp, text: toolInput.new_string });
  if (Array.isArray(toolInput.edits)) for (const e of toolInput.edits) if (e && typeof e.new_string === 'string') out.push({ filePath: String(e.file_path || fp), text: e.new_string });
  return out;
}

// loom に移した文書は、移す前に ~/.claude の下で対象外だった。同じ扱いを保つ。
const MOVED_DOC = /^(rules|user-agents)\/|^skills\/(?!statechart\/)/;
function isMovedDoc(fp) {
  const rel = path.relative(LOOM_ROOT, path.resolve(fp)).replace(/\\/g, '/');
  return !rel.startsWith('..') && MOVED_DOC.test(rel);
}

function isTargetPath(fp, projectCfg) {
  if (!fp) return false;
  const norm = fp.replace(/\\/g, '/');
  // Claude Code の作業ツリーは <repo>/.claude/worktrees/<名前>/ に置かれるので、その根から下だけを除外の判定に使う
  const inTree = norm.replace(/^.*\/\.claude\/worktrees\/[^/]+\//, '');
  if (!DOC_EXT.test(norm) || EXCLUDED_PATH.test(inTree) || isMovedDoc(fp)) return false;
  // .ja-style.json の exclude: 固定書式のログなど文体検査の対象外にしたい文書を、ベース名か末尾パスの一致で除く
  const excludes = Array.isArray(projectCfg && projectCfg.exclude) ? projectCfg.exclude.map(String) : [];
  return !excludes.some(x => norm === x || norm.endsWith('/' + x.replace(/^\.?\//, '')));
}

function runPost(input) {
  if (resolveScene(loadProjectConfig(input.cwd)) === 'off') return {};
  const targets = [];
  const all = [];
  for (const t of extractInserted(input.tool_input)) {
    const cfg = loadProjectConfigForFile(t.filePath, input.cwd);
    const scene = resolveScene(cfg);
    if (scene === 'off' || !isTargetPath(t.filePath, cfg)) continue;
    targets.push(t);
    all.push(...checkText(t.text, loadRules(cfg), scene).map(x => ({ ...x, filePath: t.filePath })));
    appendSession(input.session_id, { t: 'file', p: path.resolve(t.filePath) });
  }
  if (!targets.length || !all.length) return {};
  recordCounts(all, targets[0].filePath);
  const errors = all.filter(f => f.severity === 'error');
  const header = `[ja-style] ${path.basename(targets[0].filePath)} の日本語に ${all.length} 件（error ${errors.length}）:`;
  const text = formatFindings(all, header);
  if (errors.length) return { decision: 'block', reason: text };
  return { hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext: text } };
}

// ---------- モード: stop ----------

function gitModifiedDocs(cwd) {
  try {
    const out = execFileSync('git', ['-C', cwd, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    return out.split('\n').filter(Boolean).map(l => l.slice(3).trim().replace(/^"|"$/g, '')).filter(p => DOC_EXT.test(p)).map(p => path.resolve(cwd, p));
  } catch { return []; }
}

// 既存の文まで書き直させると、依頼と無関係な差分が他人のリポジトリに混ざる。null は絞れない（git 外・未追跡・HEAD なし）ので全文を検査する。
// shortcut: HEAD との差分なので、セッション前からの未コミット行も検査に入る。困ったらセッション開始時の内容との差分に替える。
function changedLines(fp) {
  const opts = { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] };
  const dir = path.dirname(fp);
  try {
    execFileSync('git', ['-C', dir, 'ls-files', '--error-unmatch', '--', fp], opts);
    const out = execFileSync('git', ['-C', dir, 'diff', '-U0', 'HEAD', '--', fp], opts);
    const lines = new Set();
    for (const m of out.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      for (let i = 0; i < count; i++) lines.add(start + i);
    }
    return lines;
  } catch { return null; }
}

function stopErrorsForFile(fp, cwd) {
  const cfg = loadProjectConfigForFile(fp, cwd);
  const fileScene = resolveScene(cfg);
  if (fileScene === 'off' || !isTargetPath(fp, cfg)) return [];
  let text;
  try {
    const stat = fs.statSync(fp);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) return [];
    text = fs.readFileSync(fp, 'utf8');
  } catch { return []; }
  const lines = changedLines(fp);
  return checkText(text, loadRules(cfg), fileScene)
    .filter(f => f.severity === 'error' && (!lines || lines.has(f.line)))
    .map(f => ({ ...f, filePath: fp }));
}

function runStop(input) {
  if (input.stop_hook_active) return {};
  const cwd = input.cwd || process.cwd();
  const projectCfg = loadProjectConfig(cwd);
  const scene = resolveScene(projectCfg);
  if (scene === 'off') return {};
  const entries = readSession(input.session_id);
  const blocks = entries.filter(e => e.t === 'block').length;
  if (blocks >= MAX_STOP_BLOCKS) return {};
  const startEntry = entries.find(e => e.t === 'start');
  const startTs = startEntry ? Number(startEntry.ts) : null;
  // git 側の候補は当セッション開始後に更新されたものだけ。開始時刻が無ければユーザーの既存下書きを巻き込まないよう見送る。
  const gitFiles = startTs ? gitModifiedDocs(cwd).filter(p => { try { return fs.statSync(p).mtimeMs >= startTs; } catch { return false; } }) : [];
  const files = new Set([...entries.filter(e => e.t === 'file').map(e => e.p), ...gitFiles]);
  if (!files.size) return {};
  const errors = [...files].flatMap(fp => stopErrorsForFile(fp, cwd));
  if (!errors.length) return {};
  appendSession(input.session_id, { t: 'block' });
  const header = `[ja-style] セッション終了前の再検査で error が ${errors.length} 件残っています（${[...new Set(errors.map(e => path.basename(e.filePath)))].join(', ')}）:`;
  return { decision: 'block', reason: formatFindings(errors, header) };
}

// ---------- モード: add / stats / scan ----------

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const v = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[++i] : 'true';
      if (out[k] === undefined) out[k] = v; else out[k] = [].concat(out[k], v);
    } else out._.push(a);
  }
  return out;
}

function runAdd(args, files = { base: RULES_FILE, local: LOCAL_RULES_FILE }) {
  const id = String(args.id || '').trim();
  const pattern = String(args.pattern || '');
  const good = [].concat(args.good || []).filter(v => v && v !== 'true');
  if (!id || !pattern || !good.length) { console.error('usage: check.js add --id <id> --pattern <regex> --good <良い書き方> [--good ...] [--message <説明>] [--severity error|warn] [--scenes business,novel] [--scope heading|body]'); return 1; }
  try { new RegExp(pattern, 'g'); } catch (e) { console.error(`invalid pattern: ${e.message}`); return 1; }
  const base = readBase(files.base);
  const local = readLocal(files.local);
  if (!local) { console.error(`cannot parse: ${files.local}`); return 1; }
  if ([...base, ...local.rules].some(r => r.id === id)) { console.error(`rule exists: ${id}`); return 1; }
  const rule = { id, pattern, severity: args.severity === 'error' ? 'error' : 'warn', message: String(args.message || ''), good, scenes: args.scenes ? String(args.scenes).split(',').map(s => s.trim()).filter(Boolean) : ['*'] };
  if (args.scope === 'heading' || args.scope === 'body') rule.scope = args.scope;
  local.rules.push(rule);
  if (!writeJson(files.local, local)) return 1;
  console.log(`added ${id} (${base.length + local.rules.length} rules)`);
  return 0;
}

function runSetSeverity(args, files = { base: RULES_FILE, local: LOCAL_RULES_FILE }) {
  const id = String(args.id || '').trim();
  const severity = args.severity;
  if (!id || (severity !== 'error' && severity !== 'warn')) { console.error('usage: check.js set-severity --id <id> --severity error|warn'); return 1; }
  const base = readBase(files.base);
  const local = readLocal(files.local);
  if (!local) { console.error(`cannot parse: ${files.local}`); return 1; }
  const localRule = local.rules.find(r => r.id === id);
  const baseRule = base.find(r => r.id === id);
  if (!localRule && !baseRule) { console.error(`rule not found: ${id}`); return 1; }
  const current = localRule ? localRule.severity : (local.severity[id] || baseRule.severity);
  if (current === severity) { console.log(`${id} is already ${severity}`); return 0; }
  if (localRule) localRule.severity = severity; else local.severity[id] = severity;
  if (!writeJson(files.local, local)) return 1;
  console.log(`${id}: ${severity}`);
  return 0;
}

function runStats(args) {
  const days = Number(args.days || 30);
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
  let rows = [];
  try { rows = fs.readFileSync(COUNTS_FILE, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(r => r && r.d >= since); } catch { /* none */ }
  const counts = {};
  for (const r of rows) counts[r.id] = (counts[r.id] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, Number(args.top || 20));
  console.log(`ja-style detections (last ${days} days, ${rows.length} total)`);
  for (const [id, n] of top) console.log(`${String(n).padStart(5)}  ${id}`);
  return 0;
}

function runScan(args) {
  let total = 0;
  for (const fp of args._) {
    const cfg = loadProjectConfigForFile(fp, process.cwd());
    const scene = resolveScene(cfg);
    if (scene === 'off' || !isTargetPath(path.resolve(fp), cfg)) { console.log(`${fp}: excluded`); continue; }
    let text;
    try { text = fs.readFileSync(fp, 'utf8'); } catch { console.error(`cannot read: ${fp}`); continue; }
    const f = checkText(text, loadRules(cfg), scene);
    total += f.length;
    if (f.length) console.log(formatFindings(f, `${fp}: ${f.length} 件`));
  }
  return total ? 1 : 0;
}

// ---------- エントリ ----------

async function main() {
  const [mode, ...rest] = process.argv.slice(2);
  const cli = { add: runAdd, 'set-severity': runSetSeverity, stats: runStats, scan: runScan };
  if (Object.hasOwn(cli, mode)) process.exit(cli[mode](parseArgs(rest)));
  if (!['post', 'stop', 'session-start'].includes(mode)) {
    console.error('usage: ja-style-check scan <file>... | add | set-severity | stats  (post / stop / session-start は hook 用で stdin の JSON を読む)');
    process.exit(2);
  }

  const raw = await readStdin();
  if (process.env.JA_STYLE_DISABLE === '1') process.exit(0);
  const input = parseJson(raw);
  if (!input) process.exit(0);
  let result = {};
  try {
    if (mode === 'post') result = runPost(input);
    else if (mode === 'stop') result = runStop(input);
    else if (mode === 'session-start') appendSession(input.session_id, { t: 'start', ts: Date.now() });
  } catch (e) {
    process.stderr.write(`[ja-style] internal error: ${e && e.message}\n`);
    process.exit(0);
  }
  if (result && Object.keys(result).length) process.stdout.write(JSON.stringify(result));
  process.exit(0);
}

module.exports = { checkText, maskText, loadRules, loadProjectConfigForFile, appendSession, extractInserted, isTargetPath, runPost, runStop, runAdd, runSetSeverity, runScan, parseArgs };

if (require.main === module) main();
