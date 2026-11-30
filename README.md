# Gym Training Plan Generator

An AI-assisted app that builds an 8-week gym training plan from a short form (experience level, current and desired training frequency, height, weight and goals). The plan is generated from a curated exercise catalog with images, shown week by week, and can be saved, renamed and deleted from the user's account.

**Live app:** https://gym-training-plan-generator.jbrandys-apps.workers.dev

## What it does

- **Access control**: email sign-up and login through Supabase Auth; every API route is gated by a verified JWT; an admin can list users and block a user.
- **Plan generation**: a two-pass AI pipeline streams live progress (pass, week, timer) to the browser over server-sent events, with a polling fallback.
- **Saved plans (CRUD)**: save a reviewed plan, list saved plans, rename, delete. Plans are private to their owner.
- **Review before saving**: the full plan is shown with exercise images, one week at a time.

## Repository layout

| Path | Contents |
| --- | --- |
| `backend/` | NestJS API, Prisma, Vitest unit and e2e specs, evaluation harness. Deployed to Fly.io. |
| `frontend/` | Vite + React SPA, Vitest and Testing Library, Playwright browser e2e. Deployed as a Cloudflare Worker. |
| `context/foundation/` | Product and engineering decisions: `prd.md`, `roadmap.md`, `infrastructure.md`, `tech-stack*.md`, `test-plan.md`, `test-stack.md`, `lessons.md`. |
| `context/changes/`, `context/archive/` | One folder per change (research, plan, reviews), archived when finished. |
| `context/audits/` | Dated audit reports, including the observability audit of plan generation. |
| `.github/workflows/` | Deploy workflows for the backend and the frontend. |

`backend/` and `frontend/` are independent npm projects with no shared workspace: run every `npm` script from inside the package.

## Run it locally

Each package has a git-ignored `.env` and a committed `.env.example` listing the variable names.

```bash
cd backend && npm install && npm run start:dev
cd frontend && npm install && npm run dev
```

## Checks

```bash
cd backend && npm run lint && npm run test && npm run test:e2e && npm run build
cd frontend && npm run lint && npm test && npm run build
cd frontend && npx playwright test
```

The Playwright suite builds and starts a model mock, the app and the backend itself; ports and auth setup are in `context/foundation/test-stack.md`. It needs `E2E_USERNAME` and `E2E_PASSWORD` for a throwaway account in `frontend/.env`.

## Deployment

The backend runs on Fly.io and the frontend on Cloudflare Workers; both deploy from GitHub Actions on pushes to `main`. Setup steps and the platform decision are in `context/foundation/infrastructure.md`.

## How it was built

The project follows the 10xDevs change chain: each change goes through `/10x-new`, research, plan, TDD implementation, implementation review and archive, with its artifacts kept under `context/`. Recurring rules learned along the way are in `context/foundation/lessons.md`. The most recent change, `log-rejected-tokens`, closed the critical finding of the observability audit (`context/audits/observability/`).
