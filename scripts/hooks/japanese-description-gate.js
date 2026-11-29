#!/usr/bin/env node
// PreToolUse hook: ツール呼び出しの説明文（description）が英語だけなら拒否し、日本語で書き直させる。
// 説明文は利用者の画面にそのまま出るが、Stopフックの japanese-output-gate.js は応答本文しか見ないため、ここで止める。
'use strict';
const fs = require('fs');

// 識別子やファイル名の英字は混ざってよいので、日本語の文字が1つでもあれば通す。
function needsJapanese(description) {
  if (typeof description !== 'string') return false;
  const hasLatin = /[A-Za-z]/.test(description);
  const hasJapanese = /[぀-ヿ㐀-鿿]/.test(description);
  return hasLatin && !hasJapanese;
}

function main() {
  let input;
  try { input = JSON.parse(fs.readFileSync(0, 'utf8')); } catch { return; }
  const description = input && input.tool_input && input.tool_input.description;
  if (!needsJapanese(description)) return;
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `説明文「${description}」が英語だけです。利用者の画面に出るので、description を日本語で書き直して同じ呼び出しをやり直してください。`,
    },
  }));
}

if (require.main === module) main();
module.exports = { needsJapanese };
