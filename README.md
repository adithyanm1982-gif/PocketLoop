# PocketLoop

A campus food and essentials companion built for Swiggy Food for Thought 2.0: one weekly budget, pooled hostel-gate delivery, and coins that lead back to Dineout.

> **Simulation notice.** The demo runs with `SWIGGY_MODE=mock`. Orders, payments, bookings, pools, riders, routes, shops and stock are simulated. No real money moves and no real Swiggy order is placed. This is a competition prototype.

## Features

- **Combined weekly budget:** Food orders plus campus pod Essentials, excluding cancelled and refunded ones, with a split view and over-budget alert.
- **Restaurant-cluster pooling:** pools are keyed by gate and restaurant cluster, each member is priced against their own restaurant, and a pool needs 3 orders within 15 minutes. The cluster mapping is simulated.
- **Food to Coins to Dineout:** pooling earns coins that can be pledged to a crew table.
- **Essentials pods:** `SIMULATED_PARTNER_SHOP` is what the demo does. `SWIGGY_MICRO_DARK_STORE` is a proposal (`live: false`). Includes a shop console, stock alerts and audit history.
- **Simulated route map** on `/drop`, drawn in SVG with no GPS or map tiles.
- **3D robot assistant** with a Santa outfit toggle (on by default), reduced-motion still poses and an SVG fallback.
- **AI guardrails:** sensitive prompts get a safe fallback, the backend decides prices, budget and pool state, and a rule-based assistant works without any LLM key.

## Project map

| Path | Purpose |
|---|---|
| `apps/web` | Next.js 15 web app (React 19, Tailwind, React Three Fiber, Drei, Zustand) |
| `apps/api` | Fastify 5 API, Zod, MCP SDK; SQLite locally and PostgreSQL on Render |
| `packages/shared` | Shared schemas, constants and helpers |
| `data/datasets/` | Read-only catalog datasets, schema version `2.0.0` |
| `fixtures/` | Mock food and Dineout API responses used by the demo |

## Quick start (Windows PowerShell)

Use Node.js 20 or newer. From the project root:

```powershell
npm install
Copy-Item .env.example apps/api/.env
Set-Content apps/web/.env.local 'NEXT_PUBLIC_API_URL=http://localhost:4000'
```

Start the API and web app in separate PowerShell terminals, both from the project root:

```powershell
npm run dev:api
```

```powershell
npm run dev:web
```

The API is at `http://localhost:4000`; the web app is at `http://localhost:3000`.

Verified project commands:

| Task | Command |
|---|---|
| Install dependencies | `npm install` |
| Develop API | `npm run dev:api` |
| Develop web | `npm run dev:web` |
| Typecheck workspaces | `npm run typecheck` |
| API tests | `npm test -w @pocketloop/api` |
| Build web | `npm run build -w @pocketloop/web` |

The build script is provided by the web workspace; there is no root `build` script.

## Environment notes

See `.env.example` for variable names and comments. Copy it to `apps/api/.env` for local API settings; set the web app's `NEXT_PUBLIC_API_URL` in `apps/web/.env.local`.

- **Production safety:** set `NODE_ENV=production` in production. Without it, mock mode accepts `x-test-user-id` impersonation and demo-admin access can be exposed. `ALLOW_DEMO_ADMIN` is for non-production, non-mock use and is ignored in production.
- **Shop staff:** optional `SHOP_STAFF_TOKEN` protects `/shop/*` with `x-shop-staff-token`; leaving it unset keeps those production routes blocked.
- **Mock data:** `FIXTURES_DIR` optionally overrides the default `<repo root>/fixtures` folder. `DATASETS_DIR` optionally overrides the default `data/datasets` folder for the v2.0.0 read-only catalog.
- **Assistant provider:** with `NODE_ENV=test` or no key, the assistant uses rule-based responses. `GEMINI_API_KEY` selects Gemini and takes precedence over `LLM_BASE_URL`/`LLM_MODEL`. If Gemini is unset and `LLM_BASE_URL` is set, the OpenAI-compatible provider uses `LLM_API_KEY` and `LLM_MODEL`. `LLM_API_KEY` by itself selects Gemini. No key is required for the rule-based fallback.

## Read-only catalog API

These public `GET` endpoints browse the v2.0.0 datasets. Invalid query values return `400 INVALID_QUERY`.

| Endpoint | Query parameters |
|---|---|
| `/catalog/summary` | None |
| `/catalog/venues` | `type` (`restaurant`, `cafe`, `all`); `q`; `limit` (1–100); `fields` (`full`, `summary`) |
| `/catalog/dineout` | `q`; `limit` (1–100) |
| `/catalog/deals` | `section` (`coupons`, `combos`, `templates`, `directory`, `all`); `maxPrice` (0–100000) |
| `/catalog/pooling` | `cluster` |

`q` searches the applicable name, area, cuisine, highlight or Dineout fields; venue and Dineout limits default to 50. The 19 food-venue IDs in the v2.0.0 restaurant and cafe/bakery datasets have no overlap with the six fixture restaurant IDs or 36 fixture food menu-item IDs. Catalog browsing is display-only: these IDs are not passed into cart, pool or order mutations.

## Known limitations and verification

- Rate limits are held in memory and do not persist across API restarts.
- The `PodCartSheet` focus trap is deferred.
- Phase 32A did not run local `tsc --noEmit`, tests, build, or browser QA. Run these checks locally before release; dependency installation was not performed for this phase.

## Deploy and demo material

See [RENDER_DEPLOY.md](RENDER_DEPLOY.md). Always set `SESSION_SECRET` in production (the blueprint generates it): in mock mode the API otherwise falls back to a public development secret. Mock sign-in is open to anyone, so treat a deployment as a public sandbox.

No lockfile ships with the source package, so `npm install` resolves the newest versions within each range. Generate and commit `package-lock.json` for repeatable builds.

[Demo script](docs/DEMO_SCRIPT.md) · [Slide outline](docs/SLIDE_OUTLINE.md) · [Browser QA](docs/BROWSER_QA_CHECKLIST.md)
