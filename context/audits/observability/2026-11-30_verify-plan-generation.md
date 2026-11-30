---
type: observability-audit
date: 2026-11-30 12:27
mode: verify
commit: 8e5941e
branch: main
dirty_tree: false
areas: [plan-generation]
area_source: user
runtime_proof: partial
error_tracker: none in repo (pre-launch; platform log collection assumed)
previous_report: context/audits/observability/2026-11-23_plan-generation.md
findings: { critical: 0, high: 12, medium: 14, low: 6 }
---

# Observability audit, verify — plan generation (2026-11-30)

Re-check of `2026-11-23_plan-generation.md` after the `log-rejected-tokens` change (commits `31cb641`, `fefe572`, `b227cde`, `8e5941e`). The tree was clean.

## 1. TL;DR

- **PL-1 (critical) is fixed.** A token rejected for a wrong issuer, wrong audience, unknown signing key, bad signature, disallowed algorithm or unsupported critical header now writes one WARN before the `401`. A wrong `SUPABASE_URL` or a key rotation no longer signs users out silently.
- **Nothing else changed.** Since the audited commit `f67e9c0`, the only non-context source files touched are `backend/src/auth/supabase-jwt.verifier.ts` and `backend/src/auth/auth.guard.spec.ts`. The other 32 findings stay open.
- **Open counts:** 0 critical, 12 high, 14 medium, 6 low (was 1 / 12 / 14 / 6).
- **Scope is narrower than the audit's fix direction.** The audit proposed logging everything except plain expiry. The change deliberately keeps malformed tokens (`JWTInvalid`, `JWSInvalid`) and expired tokens silent, so scanner noise stays out of the log.
- **A regression in the fix was caught in review.** The version committed in `fefe572` could turn a `401` into a `500` for a signed token with a non-string `iss`, `aud` or `kid`. The implementation review found it and `8e5941e` fixed it. Nothing was pushed or deployed in between.

## 2. Capture model

Unchanged from the previous report, except for one point: `SupabaseJwtVerifier` now logs through Nest `Logger` for token-class rejections (`backend/src/auth/supabase-jwt.verifier.ts:82-84`, line built by `describeRejection` at `:112`). The same assumptions stand (platform log collection, a future error tracker, Fly restart behaviour, Node 24 defaults).

## 3. What reaches the tracker

Static plus one local runtime observation, labelled per row. No tracker exists, so "platform logs" means what a responder gets from stdout.

| Failure shape | Before (`f67e9c0`) | After (`8e5941e`) | Evidence | Verdict |
|---|---|---|---|---|
| Unknown `kid` (key rotation) | `401`, no log | `401` + `WARN Token rejected: JWKSNoMatchingKey expectedIssuer=https://<project-ref>.supabase.co/auth/v1 kid=manual-test-kid alg=ES256` | **Runtime**, local backend on port 3199 (2026-11-30 12:14), plus unit test | good |
| Wrong issuer | `401`, no log | `401` + WARN `JWTClaimValidationFailed claim=iss …tokenIssuer=<iss>` | Unit test only; no runtime run (needs a key in the project's JWKS) | good (static) |
| Wrong audience | `401`, no log | `401` + WARN `JWTClaimValidationFailed claim=aud …tokenAudience=<aud>` | Unit test only | good (static) |
| Bad signature under a known `kid` | `401`, no log | `401` + WARN `JWSSignatureVerificationFailed kid=… alg=…` | Unit test only | good (static) |
| Disallowed algorithm, unsupported critical header | `401`, no log | `401` + WARN `JOSEAlgNotAllowed` / `JOSENotSupported` | Unit tests only | good (static) |
| Expired token | `401`, no log | `401`, no log (by design) | Unit test only | accepted |
| Malformed token (`not-a-jwt`) | `401`, no log | `401`, no log (by design) | **Runtime**: `401`, no new log line | accepted |
| Signed token with non-string `iss`, `aud` or `kid` | `401` | `401` + normal WARN | Unit tests (the version in `fefe572` returned `500` here; fixed in `8e5941e`) | good (static) |
| Post-verification rejection (role, anonymous, missing `sub` or `email`) | `401`, no log | `401`, no log | Code read (`supabase-jwt.verifier.ts:106`, unchanged behaviour) | missed (PL-11) |
| JWKS fetch failure | `503` + WARN | `503` + WARN (unchanged) | Code read (`:89`) and existing unit tests | acceptable |

Not checked at runtime: the issuer and audience cases against the real Supabase JWKS, and whether Fly collects and retains the line.

## 4. Systemic root causes

Status per root cause from the previous report:

1. **RC1, the cause is dropped at each seam.** Still open. No file it cites changed.
2. **RC2, template-string logs and unlogged terminal outcomes.** Still open for plan generation. The new token WARN is also a template string, with no stack or Error object, which is acceptable for a rejection with no underlying error to preserve.
3. **RC3, state changes and rejections are silent.** One of five listed instances is closed: rejected tokens (PL-1). `purgeExpired`, dropped job transitions, `HttpException` responses and `/health` stay silent.
4. **RC4, nothing owns uncaught and background errors on the backend.** Still open.
5. **RC5, the SPA has no boundary and no reporting path.** Still open.

## 5. Findings by area

Not re-audited. This run re-checked the status of every earlier finding in section 7 and did not hunt for new ones. The only new gap met along the way was the non-string-claim regression, which was fixed before the report.

## 6. Recommended fix order

The previous order stands, with item 2 done. Remaining:

1. One terminal job log, cause kept, failure classes split (PG-2 to PG-7, PG-12; part of PL-8).
2. ~~Log rejected tokens (PL-1)~~ — **done**.
3. Log silent state changes (PG-1, PL-2).
4. Global backend boundary (PG-8, PG-10, PG-11, PL-5, PL-6, PL-9).
5. Client boundary and one reporting call (PG-9, PG-13 to PG-19, PL-3, PL-4, PL-10, PL-13).
6. Smaller items (PL-7, PL-11, PL-12, PG-20). PL-11 now also covers the post-verification `401`s in the verifier, which the token change intentionally left out.

## 7. Changes since last audit

| Previous id | Status | Evidence |
|---|---|---|
| PL-1 | **fixed** (narrower than the audit's fix direction) | Before: `supabase-jwt.verifier.ts:41-42` at `f67e9c0` threw `Invalid token` for every class in `TOKEN_ERRORS` with no log. After: `LOGGED_TOKEN_ERRORS` at `:17`, `this.logger.warn(this.describeRejection(…))` at `:83`; expired and malformed tokens stay silent in `SILENT_TOKEN_ERRORS` at `:25`. Runtime line in section 3. The token, email and user id never reach the log (asserted in the unit tests; also a search of the whole runtime log, 0 hits). |
| PL-11 | still open | `auth.guard.ts:46,52` and `plan-generation.controller.ts:84-88` unchanged; the token change did not cover intentional 401, 403 and 429 rejections |
| PG-1 to PG-20 | still open | No file under `backend/src/plan-generation/`, `frontend/src/` or any other cited location changed (`git diff --stat f67e9c0..HEAD` lists only the two auth files) |
| PL-2 to PL-10, PL-12, PL-13 | still open | Same file-level diff; every cited file is unchanged |

Counts after the change: critical 0, high 12, medium 14, low 6.

## 8. Method and limits

- **Method.** I re-read the cited code for PL-1 at the audited and the current commit, ran `git diff --stat f67e9c0..HEAD` to confirm which files changed, and combined it with the unit tests and one runtime observation from the implementation change. No subagents for this run.
- **Runtime proof: partial.** The unknown-`kid` and malformed-token cases were run against a local backend started with the project's own `.env`, so the JWKS fetch hit the real Supabase endpoint. No probe harness exists in the repo, so there is no repeatable suite; the other cases are covered by the 25 unit tests in `auth.guard.spec.ts` and were not run against a live server.
- **Other findings were not re-read line by line.** "Still open" means the cited files are byte-identical in the relevant range, shown by the file-level diff, not that the code was re-read.
- **Not verifiable from the repo.** Whether Fly collects and keeps stdout, whether a tracker or alert rule will exist, and how the new WARN is rendered in production.
- **Volume note.** The WARN is not throttled by decision, so a wrong `SUPABASE_URL` logs once per request until fixed; this matters for alert thresholds once an alert exists.
