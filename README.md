# Atlas

A production-grade AI chat workspace: React + TypeScript on the front, Node + Express + PostgreSQL behind it, with a provider-agnostic AI layer that streams responses and persists every conversation.

```
Browser ──fetch/SSE──▶ Express ──▶ ChatService ──▶ AIService ──▶ AIProvider ──▶ Anthropic / OpenAI
                          │             │
                          │             └──▶ Prisma ──▶ PostgreSQL
                          └──▶ Storage driver (local disk today, object storage later)
```

---

## Quick start

Requires **Node ≥ 20.11** and a running **PostgreSQL ≥ 13**.

```bash
# 1. Install
npm install

# 2. Configure
cp .env.example .env
#    Set DATABASE_URL and AUTH_SECRET (generate: openssl rand -base64 48)
#    Add ANTHROPIC_API_KEY and/or OPENAI_API_KEY for real completions.

# 3. Create the database, run migrations, seed development data
createdb atlas_chat_dev
npm run db:migrate
npm run db:seed

# 4. Run
npm run dev
```

- Web app: <http://localhost:5173>
- API: <http://localhost:4300>
- Seeded account: `dev@atlas.local` / `atlas-dev-password`

**No account needed.** Guest mode is on by default: open the app and start
typing. After `GUEST_MESSAGE_LIMIT` messages you are invited to create an
account, and the conversation you were in the middle of moves with you. See
[docs/guest-mode.md](docs/guest-mode.md).

**Without a provider key** the app still runs end to end: a clearly-labelled
*Local echo* provider streams a deterministic reply so the whole pipeline —
streaming, cancellation, persistence, usage — can be exercised offline. It is
refused outright when `NODE_ENV=production`.

---

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev` | Runs the API and the web app together |
| `npm run build` | Typechecks and builds both for production |
| `npm start` | Runs the compiled server (which also serves the built SPA) |
| `npm test` | Runs both test suites |
| `npm run typecheck` | TypeScript across both packages |
| `npm run lint` | ESLint across the repo |
| `npm run db:migrate` | Creates and applies a migration (development) |
| `npm run db:deploy` | Applies existing migrations (production) |
| `npm run db:seed` | Seeds development data |
| `npm run db:studio` | Opens Prisma Studio |

Per-package commands are available with `-w @atlas/server` / `-w @atlas/web`.

### Running the tests

Backend tests run against a **real PostgreSQL database**, because their whole
point is to prove that constraints, cascades, transactions and full-text search
behave. Create it once:

```bash
createdb atlas_chat_test
npm run db:test:deploy -w @atlas/server
npm test
```

`.env.test` is committed and holds fixed, non-sensitive values, so the suite runs
with no setup. If your local Postgres uses a role other than `postgres`, put the
override in `.env.test.local` (git-ignored) rather than editing the committed
file:

```bash
echo "DATABASE_URL=postgresql://$USER@localhost:5432/atlas_chat_test" > .env.test.local
```

Env files are layered — `.env.<mode>.local` → `.env.<mode>` → `.env.local` →
`.env` — and a real environment variable wins over all of them.

---

## Layout

```
apps/
  server/
    prisma/          schema, migrations, seed
    src/
      ai/            provider abstraction — the seam vendors plug into
        providers/     anthropic, openai, dev
        services/      ai.service (the seam), model-catalog (server-owned catalogue)
        prompts/       system prompt assembly
        types/         provider-neutral contracts
      config/        environment loading and validation
      lib/           logger, errors, crypto, prisma, http, router
      middleware/    auth, csrf, rate limiting, validation, error handling
      modules/       auth, conversations, messages, chat, models, files, search,
                     settings, usage, projects
      storage/       blob storage driver
    tests/           integration + unit
  web/
    src/
      components/ui/ design system primitives
      features/      auth, chat, conversations, files, settings
      layouts/       application shell
      pages/         routed screens
      lib/           api client, SSE reader, utilities
      stores/        theme, ephemeral UI state
docs/                architecture notes
```

---

## Documentation

| Document | Covers |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | Layering, the AI abstraction, extension points |
| [docs/guest-mode.md](docs/guest-mode.md) | Anonymous chat, the message limit, and conversion |
| [docs/api.md](docs/api.md) | Every endpoint, request and response shape |
| [docs/streaming.md](docs/streaming.md) | The streaming lifecycle and its failure modes |
| [docs/database.md](docs/database.md) | Schema, indexes, migration practices |
| [docs/security.md](docs/security.md) | Threat model and the controls in place |
| [docs/rag.md](docs/rag.md) | Document pipeline and the pgvector upgrade path |

---

## Configuration

Every variable is validated at startup; the process refuses to boot rather than
failing later on a request. See [`.env.example`](.env.example) for the full,
annotated list. The essentials:

| Variable | Required | Notes |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `AUTH_SECRET` | yes | ≥ 32 characters |
| `APP_URL` / `API_URL` | yes | Used for CORS and generated links |
| `ANTHROPIC_API_KEY` | no | Enables the Claude models |
| `OPENAI_API_KEY` | no | Enables the GPT models and embeddings |
| `ENABLE_DEV_PROVIDER` | no | Offline provider; ignored in production |
| `GUEST_MODE_ENABLED` | no | Anonymous chat (default on) |
| `GUEST_MESSAGE_LIMIT` | no | Free messages before an account is required (default 10) |

No secret is ever sent to the browser. `GET /api/models` reports only *whether*
a provider is configured, never the credential.

---

## Deployment

`npm run build` produces `apps/server/dist` and `apps/web/dist`. In production
the server serves the built SPA from its own origin, which keeps session cookies
first-party and removes CORS from the picture entirely.

```bash
npm run build
npm run db:deploy
NODE_ENV=production COOKIE_SECURE=true npm start
```

Behind TLS, set `COOKIE_SECURE=true` so session cookies carry the `Secure`
attribute and HSTS is enabled.
# ai-chat-platform
