---
type: observability-audit
date: 2026-11-23 17:11
mode: audit
commit: f67e9c0
branch: main
dirty_tree: true
areas: [plan-generation]
area_source: user
runtime_proof: not-run
error_tracker: none in repo (pre-launch; platform log collection assumed)
previous_report: null
findings: { critical: 1, high: 12, medium: 14, low: 6 }
---

# Observability audit — plan generation (2026-11-23)

The tree was dirty at audit time. The only changes were the M3L5 lesson sync (`CLAUDE.md`, `.claude/` skill files); no audited source file had uncommitted edits.

## 1. TL;DR

The app is pre-launch, so this is a code-only audit of what the code hands to a monitoring pipeline once one exists. Five code mechanisms explain all 33 findings:

1. **The cause is dropped at every seam.** A provider timeout, a bad API key, a Prisma error and a programming bug all collapse into a code (`unavailable`, `internal`, `failed`) before anything is logged (`plan-model.client.ts:111-126`, `plan-pipeline.service.ts:222-224`, 17 frontend `catch {}` blocks).
2. **Logs are template strings, and the common failure outcomes are never logged as a job-level error.** No `Logger` call passes an Error or a stack. A job that dies from a provider outage or exhausted invalid output leaves only per-attempt WARN lines (`plan-pipeline.service.ts:170-183`).
3. **State changes and rejections are silent.** The stale-job purge, dropped job transitions, every `HttpException`, failed token verification and a failing `/health` leave no log line.
4. **Nothing owns uncaught or background errors on the backend.** No exception filter, no process handlers, no shutdown hooks, a `void` background promise and unguarded SSE timers.
5. **The SPA has no boundary and no way to report.** No `errorElement`, no error boundary, no global listeners; stream and API failures are folded into one union member with status and cause discarded.

Most important consequence: when the model provider has an outage, the user sees a failure message, `GET /plan-generations/:jobId` returns `200` with `status: failed`, and the responder gets only WARN lines per attempt with `causeName` and `statusCode` — and for retried 429/5xx the status is lost as well (`AI_RetryError`).

## 2. Capture model

Failure path, code to human:

- **Runtime.** NestJS long-running server on Fly (`backend/Dockerfile:3,22` Node 24, `fly.toml:14-26` health check `/health` every 15 s, a note that in-memory jobs and SSE streams are lost on restart). React SPA on Cloudflare Workers. Supabase auth and Postgres through Prisma. OpenAI-compatible model client through the Vercel AI SDK.
- **Error tracker.** None in the repo. No SDK import anywhere.
- **Capture boundaries.** None of our own. `backend/src/main.ts:5` is a bare `NestFactory.create(AppModule)`. `backend/src/app.module.ts:13-25` registers no `APP_FILTER`. No `process.on('unhandledRejection' | 'uncaughtException')` and no `enableShutdownHooks` (grep: 0 hits in `backend/src`). Frontend: `frontend/src/router/router.tsx:25-51` has no `errorElement`, `frontend/src/main.tsx:8-14` has no boundary or `window` listener.
- **What runs outside any boundary.**
  - The background pipeline, started as `void this.pipeline.run(job.id, form)` after the `202` (`plan-generation.controller.ts:91`).
  - The SSE heartbeat and window timers (`plan-generation.controller.ts:193-199`).
  - Stream bodies after headers are written (`plan-generation.controller.ts:123-126`).
  - The client watcher `void watchPlanGeneration(...)` (`PlanGenerationPage.tsx:154`).
- **Default error handling.** Nest's `BaseExceptionFilter` logs non-`HttpException` errors with the stack through `logger.error(exception)` and no request context, and logs `HttpException` responses, 4xx or 5xx, not at all (`@nestjs/core/exceptions/base-exception-filter.js:16-56`, read by the plumbing auditor).
- **Logging.** Nest `Logger` writes to stdout, `fly logs` in production. 13 non-spec calls: 3 error, 7 warn, 3 info. All pass template strings; none passes an Error object or a stack. There is no `console.*` use.
- **Scrubbing and sampling.** None.
- **Deploy identity.** No version, commit, environment or request id in code. `NODE_ENV=production` is set in `Dockerfile:24` and read nowhere. `/health` runs `SELECT 1` only (`health.controller.ts:15-24`).

**Assumptions (outside the repo, not findings):**

- Fly collects stdout and stderr and keeps them long enough to search. Unconfirmed.
- Some error tracker or log-based alerting will exist in production. The user confirmed there is no monitoring on production yet; the audit assumes one will be added.
- Fly restarts a crashed machine (`on-fail` default per Fly docs). Unconfirmed; `fly.toml` has no restart block.
- Node 24 default `--unhandled-rejections=throw` (Node docs, not run).
- Cloudflare Workers log settings for the frontend (`wrangler.jsonc` has no observability block; the dashboard setting is unknown).
- Supabase and OpenAI provider-side logs and alerts.
- Prisma default logging (`prisma.service.ts:10-13` passes no `log` option).

## 3. What reaches the tracker

No tracker exists, so this is the **static-only** version: what a responder would get from stdout today. Runtime probes were not run.

| Failure shape | Response | Platform logs | Verdict |
|---|---|---|---|
| Provider 5xx or 429, after the SDK's one retry | `GET` job `200` with `status: failed`, code `provider_unavailable` | WARN per attempt with `causeName=AI_RetryError`, `statusCode=none` | poor |
| Provider auth or model-id error (config) | same as above | WARN per attempt with `statusCode=401/404`, no message | poor |
| Job timeout or abort during a model call | `provider_unavailable` | WARN with `causeName=TimeoutError` or `AbortError` | poor |
| Model returns invalid output on every attempt | `invalid_output` | WARN per attempt, "validation rejected the plan with N issues", no issues | poor |
| Unexpected pipeline error (Prisma, bug) | `internal` | ERROR `name: message`, no stack, no cause | poor |
| Job running past 12 min | `internal` on the next request that touches the store | none | missed |
| Process restart or deploy during a job | client gets 404, shows "could not be found or has expired" | none about the lost jobs | missed |
| Bad token (claims, issuer, no matching key) | `401` | none | missed |
| JWKS fetch failure | `503` | WARN `name: message` | acceptable |
| `/health` database failure | `503` | none, cause dropped | missed |
| Uncaught exception in a handler | `500` | ERROR with stack, no route, user or job id | acceptable |
| `HttpException` (400, 404, 409, 429, 5xx) | the exception body | none | missed |
| Render crash in the SPA | React Router default page shows message and stack to the user | browser console only | missed |
| SSE stream failure on the client | folded into `failed`, retried, then polling | nothing leaves the browser | missed |

## 4. Systemic root causes

**RC1 — The cause is dropped at each seam.** `PlanModelClient.generate` maps every error that is not `NoObjectGeneratedError` to `unavailable` and keeps only `error.name` and an optional `statusCode` (`plan-model.client.ts:111-126`). The pipeline then maps `unavailable` to `provider_unavailable` (`plan-pipeline.service.ts:181-183`) and any other error to `internal` with `name: message` (`:222-224`). None of the 33 `throw new` sites in the backend passes a `cause`. The store and the saved-plans service log `error.name` only (`plan-job.store.ts:51-53`, `saved-plans.service.ts:95-97`). On the client, 17 `catch {}` blocks fold network, timeout, 5xx and parse failures into one result (`plan-generation-stream.ts:76-77`, `plan-generation.ts:137,160`). It exists because each layer wanted a small, user-safe error vocabulary; nothing kept the original beside it. Explains PG-2, PG-3, PG-4, PG-5, PG-9, PG-17, PG-19, PL-3, PL-7, PL-8.

**RC2 — Logs are template strings, and terminal outcomes are not logged at job level.** Every `Logger` call passes a string, so Nest never extracts a stack (`console-logger.service.js:384-426`). `failJob` logs an error only for the empty-catalog case and the unexpected case (`plan-pipeline.service.ts:214-226`); a job that ends in `provider_unavailable` or `invalid_output` has only per-attempt WARN lines (`:170-183`), and the validator's issue list is sent to the model but never logged (`:170-173`). Explains PG-5, PG-6, PG-7, PG-12, PL-8.

**RC3 — State changes and rejections are silent.**

- `purgeExpired` fails a stale running job with no log (`plan-job.store.ts:204-216`).
- `append` and `finish` return without a trace when the job is no longer running (`:102-104`, `:176`).
- `HttpException` responses are never logged by Nest's default filter.
- Rejected tokens return `401` with no log (`supabase-jwt.verifier.ts:40-42`).
- `/health` drops the database error (`health.controller.ts:18-22`).

Each was a reasonable local choice (do not log expected client conditions) that also removes the only sign of a server-side problem. Explains PG-1, PG-6, PG-8, PL-1, PL-2, PL-11.

**RC4 — Nothing owns uncaught and background errors on the backend.** There is no global exception filter, process handler or shutdown hook (`main.ts:4-14`, `app.module.ts:13-25`). The pipeline's only safety net is the `try` inside `run` (`plan-pipeline.service.ts:62-94`); the controller's `void` call has no `.catch` (`plan-generation.controller.ts:91`) and the SSE timers have no `try` (`:193-199`). A restart drops all in-memory jobs without a log about them. Explains PG-8, PG-10, PG-11, PL-5, PL-6.

**RC5 — The SPA has no boundary and no reporting path.** The router has no `errorElement` (`router.tsx:25-51`); `main.tsx:8-14` installs nothing; `apiFetch` drops the `getSession()` error and does not normalise failures (`api.ts:4-13`). Failure modes of the stream collapse to `failed`, `error` or `closed` (`plan-generation-stream.ts:53,62,76-77`). Even if a tracker existed, no client code would call it. Explains PG-9, PG-13 to PG-19, PL-3, PL-4, PL-10, PL-13.

## 5. Findings by area

Severity assumes the monitoring pipeline is on in production. Locations are `file:line`. `PG-1` was rated `critical` by the area auditor and is rated `high` here; see section 8.

### Plan generation

| # | Location | Category | Severity | What happens in production | Fix direction |
|---|---|---|---|---|---|
| PG-1 | `plan-job.store.ts:204-216`, `:176`, `:102-104` | swallowed, missing-throw | high | A running job older than 12 min is failed as `internal` with no log (no job id, stage, owner). If the pipeline finishes afterwards, `finish` and `append` return silently, so the real outcome is discarded. User sees a generic failure; responder sees nothing about the job. Fires only when a pipeline outlives its 10 min abort signal, so it is rare but undiagnosable. | Log at error on purge with job id, owner, stage, age. Log dropped transitions. Record the reason on the job. |
| PG-2 | `plan-model.client.ts:111-126` | flattened-response, identity-lost | high | Every non-`NoObjectGeneratedError` becomes `unavailable`: timeouts, aborts, bad key, wrong model id, bugs. Only name and status survive; provider message is lost. User is told the provider is down. | Keep the original as `cause`. Split `unavailable` into transient, timeout and config/auth. Log the message, truncated. |
| PG-3 | `plan-model.client.ts:15,124`, `plan-pipeline.service.ts:178-180` | identity-lost | high | After the SDK's single retry fails, it throws `AI_RetryError` (not an `APICallError`), so the WARN line reads `statusCode=none causeName=AI_RetryError` for exactly the retried 429 and 5xx cases. Real status is in `lastError`. | Unwrap `RetryError.lastError` before reading status and name. |
| PG-4 | `plan-pipeline.service.ts:139-186`, `plan-model.client.ts:96-98` | flattened-response | high | A timeout or abort of the job signal (`:64`) surfaces as `provider_unavailable`. Later stream errors in `streamErrors` are dropped; only the first is thrown. User blamed on the provider; responder sees `causeName=TimeoutError` at WARN. Whether a single attempt or the whole job reaches the 10 min signal was not run. | Classify timeout and abort separately. Log every collected stream error. |
| PG-5 | `plan-pipeline.service.ts:222-224` | identity-lost | high | Any unexpected error (Prisma from `findAll`, a bug) is logged as `failed unexpectedly: name: message` with no stack and no cause, then bucketed as `internal`. Location of the bug is lost. | Pass the error or `error.stack` to `Logger.error`. |
| PG-6 | `plan-pipeline.service.ts:178-183`, `:214-219`, `plan-generation.controller.ts:202-218` | logged-not-captured, flattened-response | high | A job that ends in `provider_unavailable` or `invalid_output` gets no terminal log, only per-attempt WARN. `GET` returns `200` with `status: failed`. Alerts on error level or on 5xx see nothing for the most common production failures. | Log every terminal failure once at error level: job id, user id, stage, attempts, code, cause. |
| PG-7 | `plan-pipeline.service.ts:170-173`, `:136` | missing-context | high | The validator's issues (unknown slug, frequency rule, repeated slug, rep length) go to the model in the retry prompt but only a count is logged. At the final `invalid_output`, no issues or attempt count are recorded. Responder cannot tell hallucinated slugs from miscounted sessions. | Log the first few issue paths and codes (capped) per rejection and at final failure. Never log the form. |
| PG-8 | `main.ts:5`, `plan-job.store.ts:62-80` | coverage-gap, missing-context | high | A deploy, restart or crash drops every in-flight job. Nothing logs the count of interrupted jobs. The client's stream ends, retries, gets 404, and shows "could not be found or has expired" (`PlanGenerationPage.tsx:13,175-178`). Cannot be correlated with a deploy. | Enable shutdown hooks. Log running-job count on shutdown. |
| PG-9 | `plan-generation-stream.ts:53,62,76-77` | flattened-response, swallowed | high | A non-OK status (including `429 too_many_streams`), a clean close, a network error, the 30 s silence abort and an oversized frame all return `{kind:'failed'}`; the bare `catch` discards cause and status. A broken stream looks like a slow job. | Return status and cause in the outcome. Hand the outcome kind, attempt count and job id to a reporter. |
| PG-10 | `plan-generation.controller.ts:91`, `plan-pipeline.service.ts:92-94` | coverage-gap | medium | Latent. `void this.pipeline.run` has no `.catch`; `run` catches everything today, but `failJob` and `store.fail` are unguarded. A future throw becomes an unhandled rejection, which exits the process on Node 24 and loses every job. | Attach a `.catch` that logs job id and error. |
| PG-11 | `plan-generation.controller.ts:193-199` | coverage-gap | low | Latent. Heartbeat and window timer callbacks have no `try`. A throw from `response.write` there is an uncaught exception. | Wrap timer bodies and close on error with a log. |
| PG-12 | `plan-generation.controller.ts:133-135,145,153,165`, `plan-pipeline.service.ts:159,179` | missing-context | medium | Logs carry job id only. The owner is never logged, so a failing job cannot be traced to a user. Model name is missing from attempt logs. No request id links the POST, the SSE and the GET. | Add user id, model and a request id. |
| PG-13 | `plan-progress.ts:122-123`, `plan-generation-stream.ts:69`, `sse.ts:66,81` | swallowed | medium | Malformed JSON, a wrong payload shape or an oversized frame is dropped silently. A server-client contract break shows up as a stuck progress bar. | Count and report dropped frames with job id and reason. |
| PG-14 | `PlanGenerationPage.tsx:154` | coverage-gap | medium | `void watchPlanGeneration(...)` has no `.catch`. If it or `onAuthFailure` throws, the page stays in the progress panel indefinitely, with no error state and no report. | Attach `.catch` that sets an error state and reports. |
| PG-15 | `plan-generation-watch.ts:41-42`, `:44-52` | flattened-response, missing-throw | medium | An unknown server error code becomes `internal`; a `completed` snapshot whose plan fails `isPlanResult` becomes a generic error. Contract drift is never reported. | Report the unknown code or invalid plan with job id. |
| PG-16 | `plan-generation-watch.ts:186-192`, `:113-115,148-150` | flattened-response | medium | A reconnect that delivers any event resets the failure counter, so one-event-per-attempt connections never fall back to polling. The only exit is the 12 min `timed-out`, which is unreported and misaligned with the server's 10 min timeout and 12 min purge. | Report reconnect count and the `timed-out` exit. Align limits. |
| PG-17 | `NewPlanPage.tsx:60-63`, `plan-generation.ts:133,156,160-161`, `zod-validation.pipe.ts:27-33` | flattened-response | medium | A `400` with per-field issues becomes `kind:'error'` and a generic message. A 500 and a client-server validation mismatch look the same. | Return status and issue paths; show field errors on 400. |
| PG-18 | `api.ts:4-6`, `auth-failure.ts:12-14` | identity-lost | medium | The `getSession()` error is discarded and the request goes out without `Authorization`. The server answers `401`, and `handleAuthFailure` signs the user out. A transient session-read error looks like an expired login. | Surface the session error. Do not treat it as an auth failure. |
| PG-19 | `plan-generation.ts:133,137-138,156,160-161` | identity-lost | low | Network failure, non-OK status and JSON parse error are all `{kind:'error'}`; a proxy 503, a CORS failure and a parse failure look alike. | Keep status and error name. |
| PG-20 | `plan-generation.controller.ts:145,153`, `plan-pipeline.service.ts:205-206` | noise, swallowed | low | Stale-tab `not-found` and `too-many-streams` are logged at WARN. The `entry?.name ?? exercise.slug` fallback is silent; probably unreachable, but it would hide a catalog mismatch. | Log expected conditions at log or debug. Log the fallback. |

### Platform / plumbing

These cut across areas. Some sit in sign-in and saved-plans code; they are listed because the plumbing auditor found them as shared mechanisms, not because those flows were audited.

| # | Location | Category | Severity | What happens in production | Fix direction |
|---|---|---|---|---|---|
| PL-1 | `supabase-jwt.verifier.ts:12-21,40-42` | swallowed | critical | Token-class failures return `401` with no log. `TOKEN_ERRORS` includes `JWTClaimValidationFailed` (wrong issuer or audience) and `JWKSNoMatchingKey` (key rotation). A wrong `SUPABASE_URL` or a key rotation makes every sign-in fail and the SPA sign the user out, with zero log lines. | Warn with the jose error name and issuer for everything except plain expiry. Never log the token. |
| PL-2 | `health.controller.ts:18-22` | swallowed | high | A database outage returns `503` with no log and the cause dropped. Fly's check is the only signal, and `/health` does not check JWKS or the model provider. | Log the error before throwing 503. |
| PL-3 | 17 frontend `catch {}` sites: `lib/saved-plans.ts:76,94,131,149,175`, `lib/plan-generation.ts:137,160`, `lib/admin-users.ts:58,81`, `lib/plan-generation-stream.ts:76`, `lib/plan-progress.ts:122`, `profile/ProfileProvider.tsx:23,39`, `pages/NewPlanPage.tsx:66`, `pages/PlanGenerationPage.tsx:111`, `pages/SignInPage.tsx:53`, `pages/SignUpPage.tsx:39`; plus `api.ts:3-14` | swallowed, flattened-response | high | Every API and auth failure becomes a UI string. Cause and status are dropped; `apiFetch` does no `ok` check and no error normalisation. Nothing leaves the browser. | One normalised error type that keeps status and cause, plus one reporting call in `api.ts`. |
| PL-4 | `router.tsx:25-51`, `main.tsx:8-14` | coverage-gap | high | A render crash shows React Router's default error page with the message and stack to the user (`react-router/dist/production/lib/hooks.js:624-632`, read by the plumbing auditor, not re-checked). No boundary, no `window.onerror`, no `unhandledrejection`. | Add a root `errorElement` and global listeners. Do not render stacks in production. |
| PL-5 | `main.ts:4-14` | coverage-gap | medium | No process handlers. A crash prints raw stderr. `SIGTERM` skips `PrismaService.onModuleDestroy` and cuts open SSE streams. | `enableShutdownHooks()` and a structured handler for uncaught errors that logs before exit. |
| PL-6 | `app.module.ts:13-25` | missing-context | medium | No `APP_FILTER`. The default 500 log has no route, method or user, and `HttpException` responses are not logged at all. | Global filter that logs method, path, user id and a request id, then delegates to the default reply. |
| PL-7 | `admin-users.service.ts:53-62` | flattened-response | medium | `blockedAt` is stamped before the Supabase ban call. On failure the log keeps only `error.message` and the response is a bodiless `502`. The user is marked blocked without being banned, with no signal. | Log name, status and code; keep `cause`; return a body. |
| PL-8 | `plan-job.store.ts:48-54`, `saved-plans.service.ts:93-98` | missing-context | medium | Logs keep `error.name` only: no message, Prisma code or stack. A failed listener means a subscriber misses an event. | Log name, message, `code` and stack. |
| PL-9 | all `Logger` calls, `Dockerfile:24` | identity-lost | medium | No request id, release or commit, environment tag. A log line cannot be tied to a deploy, request or user. | Request-id middleware, version from a build arg, a tag on every line. |
| PL-10 | `frontend/src/lib/supabase.ts:3-6` | config | medium | A missing `VITE_` env throws at import, which yields a blank page with no message and no boundary. | Validate env and render a visible configuration error. |
| PL-11 | `plan-generation.controller.ts:84-88`, `auth.guard.ts:46,52` | coverage-gap | low | Intentional 401, 403 and 429 rejections are silent. Blocked-user hits and abuse are invisible. | Warn or count 403 and 429 with user id. |
| PL-12 | `@nestjs/core` default filter (`base-exception-filter.js:54-56`) | noise | low | Malformed JSON bodies produce 400 responses but ERROR logs with stacks. | Handle body-parser errors at lower level. |
| PL-13 | `frontend/src/auth/AuthProvider.tsx:31` | swallowed | low | A `signOut` error is discarded, so a stuck session is invisible. | Check the returned error. |

## 6. Recommended fix order

1. **One terminal job log, cause kept, failure classes split** (closes PG-2, PG-3, PG-4, PG-5, PG-6, PG-7, PG-12; part of PL-8). Keep `cause` on `PlanModelError`, unwrap `RetryError`, split `unavailable` into transient, timeout and config/auth, and log every terminal failure once at error level with job id, user id, stage, attempts, code and cause. Constraint: log user id only, never the form, which holds body measurements, and never email.
2. **Log rejected tokens** (PL-1). One WARN with the jose error name and issuer for non-expiry failures. Constraint: never the token; consider a rate limit on the line so an expired-token storm is not noise (PL-11).
3. **Log silent state changes** (PG-1, PL-2). Purge and dropped transitions at error, `/health` failure before the 503.
4. **Global backend boundary** (PG-8, PG-10, PG-11, PL-5, PL-6, PL-9). An `APP_FILTER` that adds route, method, user id and request id, `enableShutdownHooks`, a process-level handler that logs then exits, a `.catch` on the `void` call, guarded SSE timers, a version tag. Closes RC4 and gives RC2 its request context.
5. **Client boundary and one reporting call** (PG-9, PG-13 to PG-19, PL-3, PL-4, PL-10, PL-13). A normalised error type in `api.ts`, a root `errorElement`, `unhandledrejection` and `error` listeners, and one function every `catch` calls. Where it sends events is a vendor choice, so it belongs to `/10x-infra-research`. Constraint: do not render stacks to users; do not send form content.
6. **Smaller items** (PL-7, PL-11, PL-12, PG-20). Admin ban ordering and log, noise levels.

## 7. Changes since last audit

First audit, none.

## 8. Method and limits

- **Agents run.** Two read-only auditors, one for plan generation and one for the cross-cutting code. Two more, for saved plans and sign-in and access, were launched and then stopped when the user narrowed the audit to one flow. Findings PL-1, PL-7, PL-11 and PL-13 touch sign-in and admin code only because the plumbing auditor met them; those flows were not audited and a gap there may be missing from this report.
- **Spot-checked by hand.** Read the cited lines for PG-2, PG-4, PG-5, PG-6, PG-7, PG-9, PG-10, PG-14, PG-18, PL-1, PL-2, PL-3 (counted 17 binding-less `catch` blocks in non-spec frontend source), PL-7 and the `PG-1` purge path in `plan-job.store.ts`. All held. Two findings were taken from the auditors' reading of dependency source and not re-checked: the `AI_RetryError` behaviour behind PG-3 and the default error page in React Router behind PL-4. The `getSession`-to-sign-out chain in PG-18 was checked in `api.ts` and `auth-failure.ts`.
- **Severity changes.** PG-1 went from `critical` to `high`: it fires only when a pipeline outlives its 10 min abort signal, so a realistic production failure is rare, and the user still gets a failure state. PL-1 stays `critical` because a configuration or key-rotation failure would sign out every user with no log.
- **Not verified.** PG-4 depends on whether a single attempt or the whole job reaches the 10 min signal; the pipeline was not run. Fly restart behaviour on a failing health check, the Node 24 unhandled-rejection default and Prisma's default logging are from documentation, not from a run.
- **Runtime proof.** Not run. The app was not booted and no probe harness exists.
- **Repo-wide sweep** (non-spec, generated Prisma excluded): 27 `catch` blocks (10 backend, 17 frontend), 0 with an empty body, 19 without a binding (2 backend, 17 frontend), 0 `.catch(...)` forms, 0 `console.*`, 13 `Logger` calls (3 error, 7 warn, 3 info), 33 `throw new` in the backend with none passing `cause`.
- **Other.** `backend/src/__probe__/` is an empty directory that nothing references. Git does not track empty directories, so it is local residue.
