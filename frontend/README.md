# Frontend

Vite + React SPA for the Gym Training Plan Generator: sign-in and sign-up through Supabase, the plan form, live generation progress, the one-week plan view and saved plans. See the [root README](../README.md) for the whole project.

## Commands

```bash
npm run dev      # dev server, includes the /dev/kitchen-sink view of every UI state
npm run build    # tsc -b, then the Vite build
npm run lint     # oxlint
npm test         # Vitest: *.spec.ts in node, *.spec.tsx under jsdom
npx playwright test   # browser e2e in tests/e2e, starts the model mock, the app and the backend itself
```

The `VITE_*` values (Supabase URL and publishable key, API URL) are read from a git-ignored `.env`; `.env.example` lists the names. The Playwright suite also needs `E2E_USERNAME` and `E2E_PASSWORD` for a throwaway account.

## Layout

- `src/components/` shared components (`Button`, `Card`, `Chip`, `PlanView` and the plan-view parts); design tokens live in `src/index.css`.
- `src/pages/`, `src/profile/`, `src/lib/` pages, the signed-in profile context and helpers.
- `tests/e2e/` Playwright specs; commands and ports are in `context/foundation/test-stack.md`.

The app deploys as a Cloudflare Worker serving static assets, from GitHub Actions on pushes to `main`.
