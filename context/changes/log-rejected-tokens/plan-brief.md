# Log Rejected Tokens — Plan Brief

> Full plan: `context/changes/log-rejected-tokens/plan.md`
> Audit: `context/audits/observability/2026-11-23_plan-generation.md` (PL-1)

## What & Why

When `SupabaseJwtVerifier` rejects a token for a wrong issuer, a wrong audience or an unknown signing key, it answers `401` and logs nothing. A wrong `SUPABASE_URL` or a key rotation would sign every user out without a single log line. This change makes those rejections visible without leaking the token.

## Starting Point

`backend/src/auth/supabase-jwt.verifier.ts` maps every jose error in one list to `UnauthorizedException('Invalid token')`. Only a JWKS fetch failure logs (WARN, then `503`). The guard spec already spies on `Logger.prototype.warn`.

## Desired End State

A token rejected for a configuration or key reason produces one WARN before the `401`, with the error name, failing claim, expected issuer and the token's own `iss`, `aud`, `kid` and `alg` as relevant. Expired and malformed tokens stay silent. The token, email and user id never appear in a log line.

## Key Decisions Made

| Decision | Choice | Why (1 sentence) | Source |
| --- | --- | --- | --- |
| Which rejections log | Claim failures, no matching key, bad signature, disallowed or unsupported algorithm | Catches config and rotation problems without scanner noise; the existing "no log for ordinary invalid tokens" test stays valid | Plan |
| Expired and malformed tokens | Silent | Routine events that would drown the signal | Plan |
| Throttling | None | Expiry is excluded, so the line fires only when something is actually wrong; avoids in-memory state | Plan |
| Logged context | Error name, claim and reason, expected issuer, token `iss`/`aud` for claim failures, `kid`/`alg` otherwise | Lets a responder tell a wrong config from a foreign project or a rotated key | Plan |
| Untrusted values | Control characters stripped, length capped | `kid` and `alg` come from an unverified header and could inject log lines | Plan |
| Level and shape | WARN, one template-string line | Matches the existing backend logging convention | Audit |

## Scope

**In scope:** the rejected-token WARN in the verifier; the guard-spec cases that pin it.

**Out of scope:** post-verification rejections (role, anonymous, missing claims), missing `Authorization` header, throttling, user id in logs, global exception filter and request ids, any monitoring vendor.

## Architecture / Approach

Everything stays in `backend/src/auth/`. The verifier splits its error classes into a logged group and a silent group, and one private helper renders a rejection into a sanitized `key=value` line. Tests come first so the change starts red.

## Phases at a Glance

| Phase | What it delivers | Key risk |
| --- | --- | --- |
| 1. Failing regression tests | Guard-spec cases for each logged class, sanitizing and the never-log-token invariant | Tests must fail for the missing WARN, not for setup errors |
| 2. Log rejected tokens | Verifier change that turns them green, plus lint, build and e2e | `decodeProtectedHeader` throwing on an unexpected header shape |

**Prerequisites:** none.
**Estimated effort:** ~1 session across 2 phases.

## Open Risks & Assumptions

- Assumes `JWTClaimValidationFailed.payload` is populated in jose 6.2.12 for the claim checks used here; Phase 1 tests confirm it.
- A flood of malformed tokens from a buggy client stays invisible by design.

## Success Criteria (Summary)

- A wrong-issuer, wrong-audience, wrong-key or unknown-`kid` token leaves one diagnosable WARN and still returns `401`.
- Expired and garbage tokens leave no log, and no WARN ever contains the token, email or user id.
