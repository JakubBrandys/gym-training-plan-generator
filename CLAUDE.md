## Repository Guidelines

Everything below this line is project-specific and owned by this repo, not the 10x-cli tool — it survives lesson syncs, which only touch content inside the block below.

Gym Training Plan Generator: an AI-assisted 8-week training-plan app with a NestJS API (`backend/`) and a Vite + React SPA (`frontend/`), talking over HTTP.

### Hard rules

- Two independent npm projects live here, `backend/` and `frontend/` — no workspace, no shared root scripts. Always `cd` into the target package before running `npm run <script>`. The root `package.json` is an unrelated placeholder stub; its `test` script only prints an error and exits 1.
- Never modify `context/foundation/prd.md`, `shape-notes.md`, `tech-stack*.md` or `context/changes/bootstrap-verification/` — they are the bootstrap chain's metadata trail. The rest of `context/` (`changes/`, `archive/`, `roadmap.md`, `test-plan.md`, `lessons.md`) is managed by the 10x skills and may be edited when a skill or the user asks.
- The course-chain content below this section is managed by the 10x-cli tool and gets replaced on lesson sync — don't add project rules inside the `BEGIN/END @przeprogramowani/10x-cli` marker block.

### Project Structure & Module Organization

- `backend/` — NestJS API. Source in `src/` (`app.module.ts` + controller/service/module triplets), unit specs beside source as `*.spec.ts`, e2e specs in `test/`.
- `frontend/` — Vite + React SPA. Source in `src/`, static assets in `public/`.
- `context/foundation/` — product decisions: `@context/foundation/prd.md`, `@context/foundation/tech-stack.md` (backend), `@context/foundation/tech-stack-frontend.md` (frontend).

### Build, Test, and Development Commands

From `backend/`: `npm run start:dev` (watch mode), `npm run build`, `npm run lint` (oxlint, type-aware), `npm run test` / `npm run test:e2e` (Vitest).
From `frontend/`: `npm run dev`, `npm run build` (`tsc -b` then Vite build), `npm run lint` (oxlint), `npm test` (Vitest).

### Coding Style & Naming Conventions

Both packages use oxlint as the sole linter (no ESLint). `backend/` runs TypeScript in strict mode (`@backend/tsconfig.json`) and enforces `no-floating-promises: error` (`@backend/.oxlintrc.json`) — every Promise must be awaited or explicitly discarded; it formats with Prettier, single quotes and trailing commas (`@backend/.prettierrc`). `frontend/` does **not** enable `strict` in `@frontend/tsconfig.app.json` (only `noUnusedLocals`/`noUnusedParameters`/etc.) and enforces `react/rules-of-hooks` (`@frontend/.oxlintrc.json`); no Prettier is configured there.

### Testing Guidelines

`backend/` uses Vitest; run a single file with `npx vitest run <path>` from `backend/`. `frontend/` uses Vitest 4 with Testing Library (`*.spec.ts` run in the node environment, `*.spec.tsx` under jsdom, per `@frontend/vite.config.ts`); before writing a test, read the cookbook in `@context/foundation/test-plan.md` (§6). Browser e2e (Playwright) lives in `frontend/tests/e2e/`: run `cd frontend && npx playwright test` (it builds and starts a model mock, the app on 4173 and the backend on 3100 itself; ports and auth setup are in `@context/foundation/test-stack.md`).

### Security & Configuration Tips

Each package has a git-ignored `.env` and a committed `.env.example` listing the variable names. Both `.gitignore` files exclude `.env` — put secrets only there, never commit them, and do not read `.env*` files. The browser e2e suite reads `E2E_USERNAME` and `E2E_PASSWORD` (a throwaway account) from `frontend/.env`; `playwright/.auth/` and `test-results/` are git-ignored too.

### UI contract

- Design tokens (colour, radius, widths) live in `@frontend/src/index.css`: `:root` plus the `prefers-color-scheme: dark` override. Views reference roles (`--accent`, `--on-accent`, `--text-muted`, `--surface`, `--radius`, `--content-width`, `--narrow-width`), never colour values or fixed widths.
- Shared components live in `@frontend/src/components/` (`Button`, `ButtonLink`, each with `primary` / `secondary` / `danger` variants, `danger` for destructive actions; `Card` for a `--surface` container; `Chip` for a small pill; `PlanSummary`, `WeekSwitcher` and `WeekPager` for the plan view; `DeletePlanControl` for the inline delete confirmation, `RenamePlanForm` for the inline title editor and `SavedPlanListItem` for a saved-plan list item). Check this directory before creating a component and extend it instead of styling a second `<button>`, link-button or bordered box in a view.
- Signed-in pages render inside `AppShell` (`AppHeader`, the page's own `<main>` through the Outlet, `AppFooter`); sign-in and sign-up render inside `AuthLayout`. Pages keep their own `<main>` and `<h1>`; do not add a "Back to home" link, and add a nav entry in `@frontend/src/components/nav-active.ts`, which also decides the active link. Read the signed-in user's email and role through `useProfile()` from `@frontend/src/profile/` instead of calling `/me` again.
- A training plan is shown by `PlanView` (`@frontend/src/components/PlanView.tsx`): a summary card, a `WeekSwitcher`, one week of session cards with compact rows, and a `WeekPager`. The week lives in the URL hash (`#week-N`) through `@frontend/src/lib/week-hash.ts` (invalid hashes show week 1, switching replaces the history entry), summary numbers come from `@frontend/src/lib/plan-stats.ts`, and `PlanView` needs a router. Keep the week heading an `h2` named `Week N`; the saved page passes its details through the `details` prop, and the generation page passes none because the job view does not expose the form.
- No literal colours (hex, `rgb()`, `hsl()`, `oklch()`) in views, components or `frontend/src/dev/`; add or adjust a token in `index.css` instead. `@frontend/src/ui-contract.spec.ts` fails `npm test` on a literal; its allowlist of known literals is empty and should stay empty.
- Every state of a view (loading, ready, error, pending, disabled; empty when the view has a list) belongs in the dev-only kitchen sink at `/dev/kitchen-sink` (`@frontend/src/dev/KitchenSinkPage.tsx`, present only under `npm run dev`), which also shows the shell header and footer in every state and the plan view in its states (live hash, saved and generation page variants, edge-length content, no images, a failing image). After a visual change, screenshot it at desktop and 375 px in light and dark.

<!-- BEGIN @przeprogramowani/10x-cli -->

## 10xDevs AI Toolkit - Module 3, Lesson 5 (Debugging)

Turn a failure into a fix the agent can defend: evidence first, then a failing test, then the fix.

```
signal (monitoring | log | flaky E2E | stack trace) -> gather evidence -> reproduce -> failing test -> fix -> verify
```

### Task Router - Where to start

| Skill | Use it when |
| --- | --- |
| `/10x-frame` | The report arrives as "bug + proposed fix". Check that the observed symptom and the stated cause actually match before anyone fixes anything. |
| `/10x-new` -> `/10x-research` -> `/10x-plan` -> `/10x-implement` | The fix is more than a one-liner. Research collects the evidence; the plan starts with the failing regression test. |
| `/10x-tdd` | Writing the regression test that reproduces the bug before the fix. |
| `/10x-e2e` | The bug only shows up in the running app. Reproduce it in the browser and keep that test. |
| `/10x-observability-audit` | Errors are missing, noisy or impossible to diagnose in production. It audits the critical flows for code that hides failures and writes a dated report under `context/audits/observability/`. Use `--verify <report>` to re-check an earlier report after fixes. |

### Hard rules

- **Evidence before a hypothesis.** Use what the error tracker, the logs, a reproduction and the code each show. Never guess a cause from the stack trace alone.
- **The bug becomes a failing test first.** The fix is done when that test goes from red to green and stays in the suite.
- **Never hide the evidence.** No empty `catch`, no ignored promise rejections, no failures turned into redirects or `200`s, no dropped error causes. If the fix needs a `catch`, it logs or reports the error with its cause.
- **Fix the cause, not the test.** Don't edit an assertion to match the new behaviour unless the requirement itself changed.

### Lesson boundaries

- `/10x-observability-audit` reads code and writes a report. It never changes the audited code. Fixing what it finds goes through the change chain.
- Choosing a monitoring vendor is `/10x-infra-research`, not this lesson.

<!-- END @przeprogramowani/10x-cli -->
