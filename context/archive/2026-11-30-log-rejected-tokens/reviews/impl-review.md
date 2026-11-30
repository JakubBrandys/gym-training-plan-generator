<!-- IMPL-REVIEW-REPORT -->
# Implementation Review: Log Rejected Tokens

- **Plan**: context/changes/log-rejected-tokens/plan.md
- **Scope**: Full plan (Phases 1–2 of 2)
- **Reviewed phases**: 1, 2
- **Date**: 2026-11-30
- **Verdict**: NEEDS ATTENTION
- **Findings**: 0 critical, 2 warnings, 2 observations

## Verdicts

| Dimension | Verdict |
|-----------|---------|
| Plan Adherence | PASS |
| Scope Discipline | PASS |
| Safety & Quality | WARNING |
| Architecture | PASS |
| Pattern Consistency | PASS |
| Success Criteria | PASS |

## Findings

### F1 — A signed token with a non-string iss or aud claim turns a 401 into a 500

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: backend/src/auth/supabase-jwt.verifier.ts:36-44, 107-108
- **Detail**: `sanitizeForLog` is typed `string | string[] | undefined` but receives `error.payload.iss` and `.aud`, which are arbitrary JSON at runtime. A numeric, null or object claim reaches `.replace` and throws a TypeError inside the `catch` block, so the guard answers 500 instead of 401. Reproduced by the reviewer with `{"iss":123}`, `{"iss":null}` and `{"aud":{"a":1}}` on jose 6.2.12. Exploitability is low (the token must be signed by a key in the project's JWKS, and Supabase issues string claims). Root cause is in this change: the first version took `unknown` and coerced with `String(value)`; narrowing it to silence the `no-base-to-string` lint warning made the types lie about runtime data. No test covers non-string claims.
- **Fix**: Make `sanitizeForLog` accept `unknown`, return `none` for undefined, null and empty, and render other values safely (strings as is, arrays capped then joined, anything else through `typeof` handling or `JSON.stringify`) without tripping `no-base-to-string`. Add a regression test per case that asserts `401`, not `500`, using a raw `SignJWT` for the claim cases.
- **Decision**: FIXED (Fix now, 2026-11-30). `sanitizeForLog` takes `unknown` via a new `renderLoggedValue`; arrays capped at 5 items; three regression tests (numeric iss, null iss, object aud) go red on the old verifier and green on the fix. Uncommitted in the working tree.

### F2 — A non-string kid produces a misleading "header unreadable" log and a second WARN

- **Severity**: ⚠️ WARNING
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: backend/src/auth/supabase-jwt.verifier.ts:111-119
- **Detail**: `formatFields` runs inside the `try` that is meant to guard `decodeProtectedHeader`. With a numeric, array, object or null `kid` in the header (no valid signature needed), the same sanitizer TypeError from F1 is caught as `headerError`. The response stays 401, but the log says `Token header unreadable after JWKSNoMatchingKey: TypeError: …` plus a second WARN line, and the actual `kid` is lost, in exactly the rotated-or-odd-key case the change is meant to diagnose.
- **Fix**: Guard only `decodeProtectedHeader` with the `try`; build the log line outside it, after the F1 fix. Add a test with a non-string `kid` that asserts one WARN containing `JWKSNoMatchingKey` and no `unreadable` text.
- **Decision**: FIXED (Fix now, 2026-11-30). `describeRejection` guards only `decodeProtectedHeader` and builds the line outside the `try`; new test `logs a non-string kid as a single rejection line`. The test goes red on the committed verifier (the F1 bug) but does not isolate this restructuring, because the unreadable-header branch is unreachable from a test. Uncommitted in the working tree.

### F3 — Test coverage gaps for the new logging paths

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Plan Adherence
- **Location**: backend/src/auth/auth.guard.spec.ts; plan.md:127
- **Detail**: plan.md Testing Strategy promises "one case per logged class", but the Phase 1 contract listed only claim failures, signature and no-matching-key. `JOSEAlgNotAllowed` and `JOSENotSupported` have no test. Nothing covers the `decodeProtectedHeader` failure branch, the 100-character cap or the `none` rendering, and the newline test checks only for a single line, not that the control character was replaced. The plan's premise that the header is always parsed before the loud classes is loose (`JOSENotSupported` can come from key import), which the try/catch correctly absorbs.
- **Fix**: Add cases for a disallowed algorithm and for the length cap and replaced-newline rendering; fold the non-string cases from F1 and F2 into the same pass.
- **Decision**: FIXED (Fix now, 2026-11-30). Added tests for `JOSEAlgNotAllowed` (HS256 header), `JOSENotSupported` (unsupported `crit`), the 100-character cap, and the exact newline rendering `kid=forged WARN injected line`; shared `forgeToken` helper. Weakening the cap and the control-character stripping turns the cap and newline tests red; the two new class tests were not break-checked. The unreadable-header branch stays untested because it is unreachable. Uncommitted in the working tree.

### F4 — Sanitizer lets bidi characters through and values can spoof extra key=value fields

- **Severity**: 💡 OBSERVATION
- **Impact**: 🏃 LOW — quick decision; fix is obvious and narrowly scoped
- **Dimension**: Safety & Quality
- **Location**: backend/src/auth/supabase-jwt.verifier.ts:42
- **Detail**: The regex neutralises newlines, ANSI ESC, U+0085, U+2028 and U+2029 (verified), so there is no multi-line or terminal-escape injection. Characters in category Cf, such as U+202E, pass through and can make a log viewer render text reversed, and an attacker-chosen `kid` such as `x alg=ES256 expectedIssuer=fake` can add look-alike fields on the same line. Cosmetic; nothing keys on these fields today.
- **Fix**: Add `\p{Cf}` to the regex. Leave field spoofing as an accepted risk until something parses these lines.
- **Decision**: FIXED (Fix now, 2026-11-30). Regex is now `[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]`; new test `replaces bidirectional format characters in a kid` goes red when `\p{Cf}` is removed. Field spoofing via spaces and `=` is an accepted risk. Uncommitted in the working tree.

## Triage summary

- Fixed: F1, F2, F3, F4 (all four, via Fix now).
- Skipped, accepted or recorded as lessons: none.
- Verification after fixes: guard spec 25/25, unit suite 730/730, e2e 127/127, lint and build clean.
- All fixes are in the working tree (`supabase-jwt.verifier.ts`, `auth.guard.spec.ts`, this report, `change.md`) and not committed.
