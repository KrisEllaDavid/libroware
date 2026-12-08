# Libroware API

GraphQL API for the Libroware library platform: Node 24, TypeScript, Express,
Apollo Server 5, Prisma and PostgreSQL.

## Run it locally

Requirements: Node 24 and Docker Desktop (for PostgreSQL).

```bash
# 1. A dev database on port 5434 (kept apart from any local PostgreSQL)
docker run -d --name libroware-dev-db --restart unless-stopped \
  -e POSTGRES_USER=libroware -e POSTGRES_PASSWORD=libroware -e POSTGRES_DB=libroware_dev \
  -p 5434:5432 -v libroware-dev-pgdata:/var/lib/postgresql/data postgres:16-alpine

# 2. Configuration
cp .env.example .env          # then set JWT_SECRET (the file says how to generate one)

# 3. Dependencies (also generates the Prisma client), schema, sample data
npm install
npx prisma migrate deploy
npm run seed                  # wipes the database; prints the sample accounts' passwords

# 4. Start with hot reload on http://localhost:4000/graphql
npm run dev
```

The frontend's dev server (`frontend/`, `npm run dev`) proxies `/api/graphql` to this API.

## Scripts

| Command | What it does |
|---|---|
| `npm run dev` | API with hot reload (tsx) |
| `npm run build` / `npm start` | Compile to `dist/`, run the compiled API |
| `npm run typecheck` | Type errors only |
| `npm run seed` | Reset the database to the sample catalogue (refuses when `NODE_ENV=production`) |
| `npm run create-user -- --role=ADMIN --email=...` | Create an account; prints a one-time password unless `--password` is given |
| `npx prisma migrate dev --name <change>` | Create a migration after editing `prisma/schema.prisma` |

In the container, the same account script is `node dist/scripts/create-user.js --role=ADMIN --email=...`.

## Checks

`scripts/smoke-check.mjs` runs the loan cycle and the access rules against a running API. It
creates two member accounts and a book, then deletes them. Development databases only.

```bash
ADMIN_EMAIL=... ADMIN_PASSWORD=... node scripts/smoke-check.mjs
```

## Layout

```
prisma/              schema, migrations (applied with `migrate deploy`), seed
src/
  index.ts           Express + Apollo wiring, rate limits, /health
  config.ts          environment, validated at boot (refuses weak secrets in production)
  auth.ts            session tokens and the httpOnly cookie
  db.ts              Prisma client with the audit-log extension
  graphql/
    schema.ts        GraphQL type definitions
    context.ts       request context and access guards (requireUser, requireStaff, ...)
    scalars.ts       DateTime (ISO-8601)
    resolvers/       one file per domain
  services/          email reminders and their schedule
  scripts/           create-user
scripts/             verification scripts run against a live API
```

## Rules

- Schema changes go through Prisma migrations, never `db push` on a real database.
- Every resolver starts with an access guard from `graphql/context.ts`.
- Error messages are part of the API: the frontend's offline queue matches on some of them.
