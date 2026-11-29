---
name: backend-patterns
description: "Backend architecture patterns, API design, database optimization, and server-side best practices for Node.js, Express, and Next.js API routes. Use when writing or reviewing backend code."
metadata:
  origin: ECC
---

# Backend Development Patterns

Backend architecture patterns and best practices for scalable server-side applications.

## When to Activate

- Designing REST or GraphQL API endpoints
- Implementing repository, service, or controller layers
- Optimizing database queries (N+1, indexing, connection pooling)
- Adding caching (Redis, in-memory, HTTP cache headers)
- Setting up background jobs or async processing
- Structuring error handling and validation for APIs
- Building middleware (auth, logging, rate limiting)

## Index

詳細はすべて `references/backend-patterns-detail.md` にあります。以下のセクション別に参照してください。

- **API Design Patterns** — RESTful URL構造、Repository パターンによるデータアクセス抽象化、Service Layer によるビジネスロジック分離、Middleware パターンによる横断的関心事(認証など)の実装
- **Database Patterns** — 必要カラムのみを SELECT するクエリ最適化、N+1 問題を回避するバッチフェッチ、Supabase RPC を使ったトランザクション
- **Caching Strategies** — Repository を Redis でラップする Cached Repository、Cache-Aside パターンによる TTL 付きキャッシュ
- **Error Handling Patterns** — `ApiError` による HTTP ステータスコード対応、`ZodError` の一括ハンドリング、指数バックオフ付きリトライ
- **Authentication & Authorization** — JWT トークン検証、`requireAuth` ヘルパー、Role-Based Access Control (RBAC) と HOF による認可
- **Rate Limiting** — インメモリレートリミッタ、ウィンドウ内リクエスト数の追跡、429 レスポンスの返却
- **Background Jobs & Queues** — シンプルな `JobQueue<T>` によるジョブ登録・逐次処理・エラーハンドリング
- **Logging & Monitoring** — 構造化ロギング、`requestId` を用いたリクエスト追跡、エラーのスタックトレース記録

詳細はreferences/backend-patterns-detail.mdを参照してください。

**Remember**: Backend patterns enable scalable, maintainable server-side applications. Choose patterns that fit your complexity level.
