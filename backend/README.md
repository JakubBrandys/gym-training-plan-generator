# Backend

NestJS API for the Gym Training Plan Generator: Supabase-authenticated routes, the AI plan-generation pipeline with a live progress stream, saved plans and admin user management. See the [root README](../README.md) for the whole project.

## Project setup

```bash
$ npm install
```

## Compile and run the project

```bash
# development
$ npm run start

# watch mode
$ npm run start:dev

# production mode
$ npm run start:prod
```

## Run tests

```bash
# unit tests
$ npm run test

# e2e tests
$ npm run test:e2e

# test coverage
$ npm run test:cov
```

## Deployment

The backend runs on Fly.io as `gym-training-plan-generator-api` and deploys from GitHub Actions on pushes to `main`. Platform setup is described in `context/foundation/infrastructure.md`.

### Database role and row-level security

Every table has row-level security enabled with no policies, which closes it to the Supabase Data API. The backend therefore relies on a role that owns the tables or bypasses RLS: `DATABASE_URL` and `DIRECT_URL` must both connect as the `postgres.<project-ref>` user (the role that runs migrations) or a role with `BYPASSRLS`. Any other role sees no rows and every insert fails.

To check the Fly app's username without printing the password:

```bash
$ fly ssh console -C "sh -c 'echo \$DATABASE_URL | cut -d: -f2'"
```

It should print `//postgres.<project-ref>`.

Prisma cannot express RLS, so every new table needs `ALTER TABLE "<Table>" ENABLE ROW LEVEL SECURITY;` appended to its migration by hand.

### Secrets and auth settings

Fly secrets for `gym-training-plan-generator-api` (the backend refuses to start without `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`, `PLAN_DRAFT_MODEL` or `PLAN_REVIEW_MODEL`, so set them before deploying code that needs them):

| Secret | Value |
| --- | --- |
| `DATABASE_URL` | Supabase transaction pooler (port 6543), `postgres.<project-ref>` user |
| `DIRECT_URL` | Supabase session pooler (port 5432), same user — used by migrations |
| `SUPABASE_URL` | `https://<project-ref>.supabase.co` — issuer and JWKS source for token verification |
| `SUPABASE_SECRET_KEY` | Server-only Supabase Admin API key (the project's secret key) used to ban blocked users. Never expose it to the frontend; set it before deploying |
| `FRONTEND_URL` | Comma-separated CORS origins, no spaces or trailing slashes — the production Worker URL |
| `OPENAI_API_KEY` | OpenAI API key used by the plan generation pipeline |
| `PLAN_DRAFT_MODEL` | OpenAI model id for the draft pass, for example `gpt-6-luna` |
| `PLAN_REVIEW_MODEL` | OpenAI model id for the review pass; set it to a stronger model to upgrade review quality |
| `PLAN_DAILY_LIMIT` | Optional. Plan generations allowed per user per rolling 24 hours, default `5` |

Locally these live in `backend/.env` (see `.env.example`), with `FRONTEND_URL=http://localhost:5173`. The e2e spec boots the full app, so `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `OPENAI_API_KEY`, `PLAN_DRAFT_MODEL` and `PLAN_REVIEW_MODEL` must be set to run `npm run test:e2e`. The frontend's `VITE_*` values are baked in at build time from GitHub Actions secrets, not from Fly or Cloudflare.

Supabase Auth settings (dashboard → Authentication):

- **Email provider**: "Confirm email" is off for v1, so sign-up returns a session immediately. Turn it on (with custom SMTP) before opening sign-up to others.
- **URL Configuration**: Site URL is the production Worker URL; Redirect URLs include `http://localhost:5173/**`.

### First admin

No code designates an admin, so the first one is set by hand in the database:

1. Sign in to the app once so a `Profile` row exists for you.
2. In the Supabase dashboard open Authentication → Users and copy your user id. It equals `Profile.id`.
3. In the Supabase SQL editor run:

```sql
UPDATE "Profile" SET "role" = 'ADMIN' WHERE "id" = '<user-uuid>';
```

Never match by email. Sign-up emails are unverified while "Confirm email" is off, so anyone can register an address that is not theirs; the user id is the only identifier that proves who you are.

The change takes effect on your next request with no re-login, because the role is read from the database on every request rather than from the token. There is one shared database, so this changes production.

### Unblocking a user

Blocking is one-way in the app: `POST /admin/users/:id/block` sets `Profile.blockedAt` and bans the user in Supabase Auth. Unblocking is manual and has two parts, both required:

1. In the Supabase SQL editor clear the block marker:

```sql
UPDATE "Profile" SET "blockedAt" = NULL WHERE "id" = '<user-uuid>';
```

2. Lift the Supabase ban, either in the dashboard (Authentication → Users → the user → Unban) or with the Admin API:

```ts
await supabase.auth.admin.updateUserById('<user-uuid>', { ban_duration: 'none' });
```

The SQL alone does not restore sign-in: while the Supabase ban stands, the user cannot obtain a new session.

### Plan generation progress stream

`GET /plan-generations/:jobId/events` streams live progress for a generation job as Server-Sent Events. It authenticates with the `Authorization: Bearer` header like every other route, so clients read it with a `fetch` stream; the native `EventSource` cannot send that header.

Each event is a frame of the form:

```
id: 3
event: week
data: {"id":3,"type":"week",...}
```

Event types are `stage`, `week`, `validating`, `retrying`, `completed` and `failed`. `completed` and `failed` are terminal: the server closes the stream right after sending one.

- **Replay**: send `Last-Event-ID` with the last `id` received and the stream resumes with the events after it. Without it, the stream starts from the first event.
- **Heartbeat**: a `: heartbeat` comment line is sent about every 12 seconds to keep the connection open through proxies.
- **Window**: a stream lasts about 4 minutes. It then ends with an `event: reconnect` frame and closes, and the client reconnects with `Last-Event-ID`.
- **Errors**: an unknown job, or a job that belongs to another user, returns `404`.
- **Polling fallback**: when the stream cannot be re-established, the client polls `GET /plan-generations/:jobId`, which returns `status`, `stage`, `week`, `plan` and `error`.

Jobs and their events are held in memory, so a backend restart loses them; a client then gets `404` for a job it was watching.

## Observability

The backend logs through the Nest `Logger` to stdout, which Fly collects. A token the verifier rejects for a wrong issuer or audience, an unknown signing key, a bad signature, a disallowed algorithm or an unsupported critical header writes one `WARN Token rejected: <ErrorName> …` line before the `401`. Expired and malformed tokens stay silent on purpose, and the token, email and user id are never logged. The open gaps are listed in `context/audits/observability/`.

## Exercise catalog

The curated exercise catalog (the `Exercise` table) is loaded from `prisma/seed-data/exercises.json` with `npm run prisma:seed`. Images live in `frontend/public/exercises/`. See [`prisma/seed-data/README.md`](prisma/seed-data/README.md) for provenance, how to add an exercise and how to run the seed.
