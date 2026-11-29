#!/usr/bin/env node
// npx block-no-verify@1.1.2 の置換（2026-08-02）。
// 旧版は --no-verify を含まないコマンドの8割誤検知（-no-color 等への過剰マッチ）が
// cclens 計測で確認されたため、git commit / git push セグメント内の
// --no-verify トークンのみを照合するローカル実装に置き換えた。
let data = '';
process.stdin.on('data', (c) => (data += c));
process.stdin.on('end', () => {
  let input;
  try {
    input = JSON.parse(data);
  } catch {
    process.exit(0);
  }
  const cmd = (input.tool_input && input.tool_input.command) || '';

  // パイプ・論理演算子・改行でコマンドを分割し、
  // git commit / git push のセグメントに限って --no-verify を単語境界で探す。
  for (const raw of cmd.split(/\|\||&&|[;\n|&]/)) {
    const seg = raw.trim();
    if (!/(^|\s)git\s+(commit|push)(\s|$)/.test(seg)) continue;
    if (/(^|\s)--no-verify(\s|$)/.test(seg)) {
      console.error(
        '[Hook] BLOCKED: git commit/push の --no-verify は禁止です。' +
          'pre-commit/pre-push hook が落ちる場合は原因を直してから再実行してください。'
      );
      process.exit(2);
    }
  }
  process.exit(0);
});
