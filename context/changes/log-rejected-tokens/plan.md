# Log Rejected Tokens Implementation Plan

## Overview

`SupabaseJwtVerifier` answers `401` for a rejected token without writing anything to the log. A wrong `SUPABASE_URL` or a Supabase key rotation therefore signs every user out with zero log lines (audit finding PL-1, `context/audits/observability/2026-11-23_plan-generation.md`). This plan makes the verifier log one WARN, with the cause and no token content, for the rejection classes that signal configuration or key problems, and keeps expired and malformed tokens silent.

## Current State Analysis

`verify` in `backend/src/auth/supabase-jwt.verifier.ts` calls `jwtVerify` and, on any error listed in `TOKEN_ERRORS`, throws `UnauthorizedException('Invalid token')` with no log. Any other error is logged at WARN as `Token verification unavailable: name: message` and becomes a `503`. The list mixes classes that mean different things: `JWTExpired` is routine, `JWTInvalid` and `JWSInvalid` are malformed input, while `JWTClaimValidationFailed` (issuer, audience), `JWKSNoMatchingKey` (key rotation), `JWSSignatureVerificationFailed`, `JOSEAlgNotAllowed` and `JOSENotSupported` point at configuration, keys or a foreign token.

The guard spec exercises the verifier through `AuthGuard` with a local JWKS and already spies on `Logger.prototype.warn`.

## Desired End State

A token rejected for a configuration or key reason produces exactly one WARN line before the `401`, carrying the jose error name, the failing claim and reason, the expected issuer, and the token's own identifying values (`iss`, `aud`, `kid`, `alg`) where they apply. Expired and malformed tokens still produce no log. No log line ever contains the token, an email or a user id. Verified by the guard spec and by a forged token against a local backend.

### Key Discoveries:

- `backend/src/auth/supabase-jwt.verifier.ts:12-21,40-42` — the silent `TOKEN_ERRORS` branch; `:44-49` is the one existing log, a WARN template string.
- `backend/src/auth/supabase-jwt.verifier.ts:53-62` — post-verification rejections (role, missing `sub` or `email`, anonymous) are also silent; out of scope here.
- `backend/src/auth/auth.guard.spec.ts:283-290` — "does not log ordinary invalid tokens" asserts no WARN for `Bearer not-a-jwt`; with the chosen scope it stays valid.
- `backend/src/auth/auth.guard.spec.ts:100-110` — `warn` spy on `Logger.prototype.warn` is already installed for every test.
- jose 6.2.12: `JWTClaimValidationFailed` carries `claim`, `reason` and `payload`; `payload` is available because signature authentication precedes claim validation, so `iss` and `aud` there are signed values. `JWKSNoMatchingKey` and signature failures carry no claim data; `kid` and `alg` come from the unverified protected header, so they are untrusted input.
- Log convention elsewhere in the backend: Nest `Logger` with a template string.

## What We're NOT Doing

- Rejections after verification (wrong role, anonymous user, missing `sub` or `email`) and a missing or malformed `Authorization` header — PL-11 territory.
- Throttling or counting the line; every rejected request logs once.
- Logging the token, the email or the user id.
- A request id, exception filter or any global backend boundary (audit fix-order item 4).
- Changing the HTTP response: still `401 Invalid token`.
- Choosing or wiring an error-tracking vendor.

## Implementation Approach

Test first. Phase 1 adds guard-spec cases that fail only because no WARN is written. Phase 2 splits the error classes in the verifier into logged and silent groups and adds one private helper that renders a rejection into a single sanitized log line, then turns the tests green. All changes stay inside `backend/src/auth/`.

## Critical Implementation Details

- **Untrusted values in the log line**: `kid` and `alg` come from an unverified header and `iss`/`aud` can be arbitrary strings, so every logged value is stripped of control characters and truncated to a fixed cap before it enters the line; otherwise a crafted token can inject lines into the log. Missing values render as `none`.

## Phase 1: Failing regression tests

### Overview

Pin the new behaviour in `backend/src/auth/auth.guard.spec.ts` before touching the verifier.

### Changes Required:

#### 1. Extend the rejected-token cases

**File**: `backend/src/auth/auth.guard.spec.ts`

**Intent**: Make the existing wrong-issuer, wrong-audience and wrong-signing-key cases also assert the WARN, and add the cases the audit named but the spec never covered.

**Contract**:
- Wrong issuer: one WARN containing `JWTClaimValidationFailed`, `claim=iss`, the expected issuer and the token's own issuer.
- Wrong audience: one WARN containing `JWTClaimValidationFailed`, `claim=aud` and the token's own audience.
- Wrong signing key under the known `kid`: one WARN containing `JWSSignatureVerificationFailed` and the `kid`.
- New case, a token whose `kid` is not in the JWKS: one WARN containing `JWKSNoMatchingKey` and that `kid`.
- New case, a `kid` containing a newline: the logged line contains no newline.
- Every logging case also asserts the joined WARN output contains none of the token string, `EMAIL` or `USER_ID`.
- New case, an expired token: no WARN. The existing "does not log ordinary invalid tokens" case stays unchanged.
- The two 503 cases keep their current assertions.

### Success Criteria:

#### Automated Verification:

- Only the new WARN assertions fail: `cd backend && npx vitest run src/auth/auth.guard.spec.ts`
- Expired, malformed-token and 503 cases still pass in that same run

#### Manual Verification:

- Each red failure in the output names a missing WARN, not a setup or type error

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase. Phase blocks use plain bullets — the corresponding `- [ ]` checkboxes for these items live in the `## Progress` section at the bottom of the plan.

---

## Phase 2: Log rejected tokens

### Overview

Make the verifier write the WARN and turn Phase 1 green.

### Changes Required:

#### 1. Split the error classes and log the loud ones

**File**: `backend/src/auth/supabase-jwt.verifier.ts`

**Intent**: Replace the single `TOKEN_ERRORS` list with two lists, one of errors that are logged before the `401` and one of errors that stay silent, and log a rejection line for the first group. Everything else about `verify` (503 path, post-verification checks, return value) is unchanged.

**Contract**:
- Logged group: `JWTClaimValidationFailed`, `JWKSNoMatchingKey`, `JWSSignatureVerificationFailed`, `JOSEAlgNotAllowed`, `JOSENotSupported`.
- Silent group: `JWTExpired`, `JWTInvalid`, `JWSInvalid`. Still mapped to `UnauthorizedException('Invalid token')`.
- Log line is a single WARN: `Token rejected: <ErrorName> <key=value ...>` with `expectedIssuer` always, `claim` and `reason` plus `tokenIssuer` and `tokenAudience` (from the error's `payload`) for claim failures, and `kid` and `alg` (from `decodeProtectedHeader(token)`) for the other four classes.
- Values pass through one private sanitizing function: control characters replaced, length capped, missing value rendered as `none`. The token itself is never passed to the logger.
- `decodeProtectedHeader` is only called for classes where jose has already parsed the header; if reading it turns out able to throw, the failure is logged, not swallowed.

### Success Criteria:

#### Automated Verification:

- Guard spec passes: `cd backend && npx vitest run src/auth/auth.guard.spec.ts`
- Full unit suite passes: `cd backend && npm run test`
- E2E suite passes: `cd backend && npm run test:e2e`
- Lint passes: `cd backend && npm run lint`
- Build passes: `cd backend && npm run build`

#### Manual Verification:

- A token signed by a throwaway key, sent to a locally running backend, returns `401` and produces exactly one WARN with `JWKSNoMatchingKey` and its `kid`
- An expired token and a garbage token return `401` and produce no WARN
- The WARN line contains no token text, email or user id

**Implementation Note**: After completing this phase and all automated verification passes, pause here for manual confirmation from the human that the manual testing was successful before proceeding to the next phase. Phase blocks use plain bullets — the corresponding `- [ ]` checkboxes for these items live in the `## Progress` section at the bottom of the plan.

---

## Testing Strategy

### Unit Tests:

- All coverage lives in `backend/src/auth/auth.guard.spec.ts`: one case per logged class, one for control-character sanitizing, one for the never-log-token invariant, and the silent classes.

### Integration Tests:

- `backend/test/access-control.e2e-spec.ts` and `backend/test/admin-users.e2e-spec.ts` override the verifier; running them confirms the module wiring still compiles and no response changed.

### Manual Testing Steps:

1. Start the backend with `npm run start:dev` from `backend/`.
2. Mint a JWT with a throwaway key and an unknown `kid` and call an authenticated route with it.
3. Confirm one WARN with `JWKSNoMatchingKey` and the `kid`, and a `401` response.
4. Repeat with an expired token and with `not-a-jwt`; confirm `401` and no WARN.

## Performance Considerations

None. The line is built only on the rejection path, and `decodeProtectedHeader` is a base64 decode.

## Migration Notes

None. No data, API contract or configuration changes.

## References

- Audit: `context/audits/observability/2026-11-23_plan-generation.md` (PL-1, section 6 item 2)
- Verifier: `backend/src/auth/supabase-jwt.verifier.ts`
- Guard spec: `backend/src/auth/auth.guard.spec.ts`

## Progress

> Convention: `- [ ]` pending, `- [x]` done. Append ` — <commit sha>` when a step lands. Do not rename step titles. See `references/progress-format.md`.

### Phase 1: Failing regression tests

#### Automated

- [x] 1.1 Only the new WARN assertions fail: `cd backend && npx vitest run src/auth/auth.guard.spec.ts` — 31cb641
- [x] 1.2 Expired, malformed-token and 503 cases still pass in that same run — 31cb641

#### Manual

- [x] 1.3 Each red failure in the output names a missing WARN, not a setup or type error — 31cb641

### Phase 2: Log rejected tokens

#### Automated

- [x] 2.1 Guard spec passes: `cd backend && npx vitest run src/auth/auth.guard.spec.ts` — fefe572
- [x] 2.2 Full unit suite passes: `cd backend && npm run test` — fefe572
- [x] 2.3 E2E suite passes: `cd backend && npm run test:e2e` — fefe572
- [x] 2.4 Lint passes: `cd backend && npm run lint` — fefe572
- [x] 2.5 Build passes: `cd backend && npm run build` — fefe572

#### Manual

- [x] 2.6 A token signed by a throwaway key, sent to a locally running backend, returns `401` and produces exactly one WARN with `JWKSNoMatchingKey` and its `kid` — fefe572
- [x] 2.7 An expired token and a garbage token return `401` and produce no WARN — fefe572
- [x] 2.8 The WARN line contains no token text, email or user id — fefe572
