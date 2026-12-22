# PocketLoop QA checklist (Phase 32B, final release)

Copy-paste checklist for Windows PowerShell. Use Node.js 20 or newer and run every command from the project root (`PocketLoop/`) unless a step says otherwise. Commands, routes and counts match `README.md`.

> **Simulation notice.** The demo runs with `SWIGGY_MODE=mock`. Orders, payments, bookings, pools, riders, routes, shops and stock are simulated. No real money moves and no real Swiggy order is placed.

> **Status.** Phase 32B added documentation only. `npm install`, `tsc --noEmit`, the API tests, the web build and browser QA were **not run** for this phase. Every box below is still open.

## 1. Environment prep

```powershell
Copy-Item .env.example apps/api/.env
Set-Content apps/web/.env.local 'NEXT_PUBLIC_API_URL=http://localhost:4000'
```

`README.md` places the API settings in `apps/api/.env` (not a root `.env`) and the web setting in `apps/web/.env.local`. `.env.example` holds dummy values only; never commit real secrets.

- [ ] `apps/api/.env` exists and still has `SWIGGY_MODE=mock`, `ALLOW_REAL_ORDERS=false`, `ALLOW_REAL_BOOKINGS=false`, `PORT=4000`.
- [ ] `NODE_ENV=production` is set for anything deployed. Without it, mock mode accepts `x-test-user-id` impersonation and demo-admin access can be exposed. The API prints a startup warning in that state. Leave it unset only for local QA.
- [ ] `ALLOW_DEMO_ADMIN` is left unset or `false`. It is for non-production, non-mock use (with the `x-admin-demo: true` header) and is ignored when `NODE_ENV=production`.
- [ ] `SHOP_STAFF_TOKEN` decision recorded. It is optional and protects `/shop/*` in production through the `x-shop-staff-token` header; leaving it unset keeps those production routes blocked.
- [ ] `FIXTURES_DIR` is unset (default `<repo root>/fixtures`) or points to an absolute folder holding `food.json` and `dineout.json`.
- [ ] `DATASETS_DIR` (optional) is unset (default `data/datasets`) or points to the folder with the five v2.0.0 dataset files.
- [ ] Assistant provider is the one you expect:
  1. `NODE_ENV=test`, or no key at all: rule-based responses. No key is required.
  2. `GEMINI_API_KEY` set: Gemini. It takes precedence over `LLM_BASE_URL` and `LLM_MODEL`.
  3. `GEMINI_API_KEY` unset and `LLM_BASE_URL` set: OpenAI-compatible provider using `LLM_API_KEY` and `LLM_MODEL`.
  4. `LLM_API_KEY` by itself (no `LLM_BASE_URL`): Gemini.
- [ ] `SESSION_SECRET` is set for any deployment (see `RENDER_DEPLOY.md`).

## 2. Commands

Required, in this order:

```powershell
npm install
npm run typecheck
npm test -w @pocketloop/api
npm run build -w @pocketloop/web
```

- [ ] `npm install` finishes. No lockfile ships with the package, so versions resolve to the newest in each range.
- [ ] `npm run typecheck` passes for `@pocketloop/shared`, `@pocketloop/api` and `@pocketloop/web`.
- [ ] `npm test -w @pocketloop/api` passes.
- [ ] `npm run build -w @pocketloop/web` passes. There is no root `build` script.

Optional API self-tests. All six scripts exist in `apps/api/package.json`:

```powershell
npm run verify:mcp -w @pocketloop/api
npm run verify:auth -w @pocketloop/api
npm run verify:agent -w @pocketloop/api
npm run verify:pools -w @pocketloop/api
npm run verify:coins -w @pocketloop/api
npm run verify:dineout -w @pocketloop/api
```

- [ ] Each optional script exits with code 0 (`$LASTEXITCODE` is `0`).

Rate-limit watch. Limits are per minute, per user, and held in memory (they reset when the API restarts):

- Admin pod routes (`/admin/pods/*`, `/admin/pod-orders/*`, `/admin/clock/expiry-nudge`): 60 per minute for most, 30 for unpause and expiry-nudge, 20 for seed.
- Shop staff routes (`/shop/*`): between 30 and 240 per minute, including one bucket at 120.

- [ ] No test or self-test fails with `429` / `RATE_LIMITED` (the response carries `retry-after` and `retryAfterSec`). If one does, note the bucket, wait a minute or restart the API, and rerun.

## 3. Live API smoke checks

Start both servers in separate PowerShell windows, from the project root:

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

The API is at `http://localhost:4000`; the web app is at `http://localhost:3000`. Then, in a third window:

```powershell
$api = 'http://localhost:4000'
Invoke-RestMethod "$api/catalog/summary"
Invoke-RestMethod "$api/catalog/venues?fields=summary&limit=6"
try { Invoke-WebRequest "$api/catalog/venues?fields=invalid" -UseBasicParsing } catch { $_.Exception.Response.StatusCode.value__ }
Invoke-RestMethod "$api/catalog/dineout?limit=6"
Invoke-RestMethod "$api/catalog/deals?section=all"
Invoke-RestMethod "$api/catalog/pooling"
```

- [ ] `/catalog/summary` returns 200 with the dataset summary.
- [ ] `/catalog/venues?fields=summary&limit=6` returns 200 with at most 6 venues in summary form.
- [ ] `/catalog/venues?fields=invalid` prints `400` (error `INVALID_QUERY`).
- [ ] `/catalog/dineout?limit=6` returns 200 with at most 6 entries.
- [ ] `/catalog/deals?section=all` returns 200 with coupons, combos, templates and directory sections.
- [ ] `/catalog/pooling` returns 200 with cluster and pool-window data.
- [ ] All five endpoints answer without signing in (they are public, read-only `GET` routes).

## 4. Browser QA matrix

Open `http://localhost:3000` and repeat each row at four widths: **375px**, **430px**, **600px** and **1280px**. Mark each cell pass or fail.

| # | Area | What to check | 375 | 430 | 600 | 1280 |
|---|---|---|---|---|---|---|
| 1 | `SimulatorDrawer` ("Demo simulator") | Focus moves into the drawer on open; Tab and Shift+Tab stay inside; Escape closes it; focus returns to the button that opened it; the drawer lines up with its trigger and nothing is clipped | [ ] | [ ] | [ ] | [ ] |
| 2 | `ToolInspectorDrawer` ("Tool inspector", F8) | Same five checks: focus in, trap, Escape, focus restore, trigger alignment | [ ] | [ ] | [ ] | [ ] |
| 3 | `/admin` signed out | The error shows inline on the page (401, not a blank screen or redirect) with a "Sign in" link that goes to `/onboard` | [ ] | [ ] | [ ] | [ ] |
| 4 | `/pool` | The "Demo: +1 Peer Join" control is visible on an active pool and adds a peer; the "Campus clusters & pool windows" sample block is labelled as sample, not live pools | [ ] | [ ] | [ ] | [ ] |
| 5 | `/drop` `PodOrders` | Orders refresh when the browser window regains focus; the manual "Refresh" button works; while an order action is pending, Refresh is disabled and no background refresh overwrites the action | [ ] | [ ] | [ ] | [ ] |
| 6 | `/drop` `SimulatedRouteMap` | Dots and feeder lines are clearly readable: hub `#1B0D0B`, pickup `#104F3A`, dashed feeder `#9A3412`, route `#BF3B00` | [ ] | [ ] | [ ] | [ ] |
| 7 | `/crew` | "Campus dining spots" sample preview shows, labelled "Sample directory info · Not booking results"; the page still works if the preview is missing | [ ] | [ ] | [ ] | [ ] |
| 8 | `/wallet` | "Sample budget templates" and "Sample campus offers" show; the page still works if they are missing | [ ] | [ ] | [ ] | [ ] |
| 9 | `/crew` and `/wallet` touch targets | Every button, link and tab is at least 44px tall and wide enough to tap | [ ] | [ ] | [ ] | [ ] |
| 10 | All routes | No horizontal scroll, no overlapping text, "Simulated" labelling visible where orders, pools or routes are shown | [ ] | [ ] | [ ] | [ ] |

Row 6: all four colour values appear in `SimulatedRouteMap.tsx`.

## 5. Known deferrals (do not log as new bugs)

- `PodCartSheet` has no focus trap yet.
- Rate limits are in memory only and do not persist across API restarts.
- The `/pod-orders/:id/events` SSE endpoint exists in the API and is covered by an API test, but the web app does not use it; `/drop` refreshes on window focus and on the manual Refresh button instead.
- The `#E53935` border at `apps/web/src/components/shop/AuditPanel.tsx:121` (pod-paused alert) is intentional.

## 6. Sign-off

| Item | Result | Date | Initials |
|---|---|---|---|
| Section 1 environment | | | |
| Section 2 commands | | | |
| Section 3 API smoke checks | | | |
| Section 4 browser matrix | | | |

See also `docs/demo-walkthrough.md` for the judge demo path.
