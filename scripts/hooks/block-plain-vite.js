#!/usr/bin/env node
// Reactプロジェクトの新規作成で素のviteを使うのをブロックし、vp CLI（viteplus.dev）へ誘導する。
// 対象は「新規作成コマンド」のみ。既存viteプロジェクトの保守（vite build / vite dev 等）はブロックしない。
// 経緯: feedback_use_viteplus.md の指示が想起頼みで再発したため強制層へ昇格（2026-07-05）。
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
  const createPlainVite =
    /\b(?:npm|pnpm|yarn|bun)\s+(?:create|init)\s+(?:-[^\s]+\s+)*vite(?![\w-])/.test(cmd) ||
    /\b(?:npx|pnpm\s+dlx|bunx)\s+create-vite(?![\w-])/.test(cmd);
  if (createPlainVite && !/vite-?plus/i.test(cmd)) {
    console.error(
      '[Hook] BLOCKED: Reactプロジェクトの新規作成には素のviteではなくvp CLI（Vite+, viteplus.dev）を使ってください。例: vp create <app-name>'
    );
    process.exit(2);
  }
  process.exit(0);
});
