---
name: frontend-patterns
description: "React and Next.js architecture — state management, performance, routing, UI patterns. Visual direction is frontend-design; throwaway mocks are ui-demo."
metadata:
  origin: ECC
---

# Frontend Development Patterns

Modern frontend patterns for React, Next.js, and performant user interfaces.

## When to Activate

- Building React components (composition, props, rendering)
- Managing state (useState, useReducer, Zustand, Context)
- Implementing data fetching (SWR, React Query, server components)
- Optimizing performance (memoization, virtualization, code splitting)
- Working with forms (validation, controlled inputs, Zod schemas)
- Handling client-side routing and navigation
- Building accessible, responsive UI patterns

## Index

詳細はすべて `references/frontend-patterns-detail.md` にあります。以下のセクション別に参照してください。

- **Component Patterns** — Composition over inheritance, Compound components (Tabs), Render props (DataLoader) パターンの実装例
- **Custom Hooks Patterns** — `useToggle` の状態管理、`useQuery` の非同期データ取得、`useDebounce` の入力デバウンス
- **State Management Patterns** — Context + Reducer による中規模状態管理、Provider と Consumer フックの分離
- **Performance Optimization** — `useMemo` / `useCallback` / `React.memo` によるメモ化、`lazy` + `Suspense` のコード分割、`@tanstack/react-virtual` による長大リスト仮想化
- **Form Handling Patterns** — Controlled form とバリデーション、エラー表示、送信フロー
- **Error Boundary Pattern** — クラスコンポーネントによるエラー境界と回復UI
- **Animation Patterns** — Framer Motion によるリストアニメーション、モーダルの出現/退場
- **Accessibility Patterns** — キーボードナビゲーション(Dropdown)、フォーカス管理(Modal)、ARIA属性の付与

詳細はreferences/frontend-patterns-detail.mdを参照してください。

**Remember**: Modern frontend patterns enable maintainable, performant user interfaces. Choose patterns that fit your project complexity.
