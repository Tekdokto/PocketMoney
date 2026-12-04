# PocketMoney API

TypeScript on Node.js (Fastify) with PostgreSQL.

- `npm run typecheck` — type-check sources and tests.
- `npm test` — run the tests against an in-memory PostgreSQL (PGlite).
- `npm run build && npm start` — run the server. Migrations in `migrations/` apply at start-up.

The server reads `DATABASE_URL`, `COGNITO_USER_POOL_ID`, `COGNITO_CLIENT_ID`, `EMAIL_FROM`, `APP_BASE_URL` and `PORT`.

Every route under `/accounts/:accountId` must declare `config.access`: `'member'` or a role action from `src/roles.ts`.
The role is read from the database on each request.
