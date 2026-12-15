# Swiggy PocketLoop

Campus food pooling that earns coins for weekend Dineout. Payments, coins, delivery and bookings are simulated in mock mode.

## Setup

Needs Node 20 or newer (`node --version`).

```bash
npm install
cp .env.example .env            # optional in mock mode; the API reads BOTH apps/api/.env and the root .env
npm run typecheck
npm test
npm run seed:demo
npm run dev:api                 # terminal 1, http://localhost:4000
npm run dev:web                 # terminal 2, http://localhost:3000
```

## Configuration

Copy `.env.example` to `.env` at the repo root (or to `apps/api/.env`; `apps/api/.env.example` is the same file) and put `NEXT_PUBLIC_API_URL` in `apps/web/.env.local` (web). Mock mode needs no edits.

The API loads **both** `apps/api/.env` and the root `.env` at startup, before anything reads `process.env`. Precedence: variables already exported in your shell, then `apps/api/.env`, then the root `.env`. Blank `KEY=` lines are ignored. `.env` files are skipped under the test runner.

| Variable | Notes |
|---|---|
| `SWIGGY_MODE` | `mock` (default, everything simulated), `staging` or `live` |
| `ALLOW_REAL_ORDERS`, `ALLOW_REAL_BOOKINGS` | Keep both `false`. While false, `place_food_order` and `book_table` are blocked in every mode |
| `ALLOW_DEMO_ADMIN` | `false` by default. Lets `/admin` work outside mock mode with header `x-admin-demo: true`; always blocked when `NODE_ENV=production` |
| `TOKEN_ENCRYPTION_KEY` | 64 hex chars (`openssl rand -hex 32`). Optional in mock mode, required in staging/live |
| `SESSION_SECRET`, `SWIGGY_REF_SALT` | Required outside mock mode |
| `DATABASE_URL` | `sqlite:./pocketloop.db` (relative to `apps/api`) or a Postgres URL |
| `WEB_URL` | Web origin for CORS and OAuth redirects (default `http://localhost:3000`) |
| `NEXT_PUBLIC_API_URL` | Web build setting, default `http://localhost:4000` |
| `GEMINI_API_KEY`, `GEMINI_MODEL` | Optional. Enables Gemini Flash-Lite (default `gemini-2.5-flash-lite`) for the Ask agent; blank means rule-based. Google AI Studio keys (`AIzaSy...`, sent as `x-goog-api-key` to `generativelanguage.googleapis.com`) and Vertex AI Express / Google Cloud keys (`AQ....`, sent as `?key=` to `aiplatform.googleapis.com`) are routed automatically by prefix. The payload is the same zero-PII JSON either way. `LLM_API_KEY` is still accepted as an alias |
| `SWIGGY_MCP_FOOD_URL`, `SWIGGY_MCP_DINEOUT_URL` | staging/live MCP endpoints (defaults `https://mcp.swiggy.com/food` and `/dineout`). The older `SWIGGY_FOOD_URL` / `SWIGGY_DINEOUT_URL` names still work |
| `SWIGGY_CLIENT_ID`, `SWIGGY_REDIRECT_URI` | staging/live OAuth. Blank client id means dynamic client registration; `OAUTH_REDIRECT_URI` still works |
| `PORT` | API port (default `4000`) |

## Checking what is live (Tool Inspector, `F8`)

`GET /tools/status` and the pills at the top of the F8 drawer show:

- **AI Engine**: `Gemini Flash-Lite (Active)` when the last Ask search was answered by Gemini, `Rule-Based (Fallback)` when it fell back. After a failed call the pill shows a sanitized reason such as `HTTP 403: PERMISSION_DENIED`. API keys are stripped from every message. `(Ready)` means Gemini is configured but no search has run yet.
- **Swiggy MCP**: `Mock Fixtures` in mock mode, `Live MCP (staging|live)` otherwise (green once `tools/list` has been received from Swiggy).

## Checks

```bash
npm run typecheck
npm test                              # all API tests (same as npm test -w @pocketloop/api)
npm run build -w @pocketloop/web
for m in mcp auth agent pools coins dineout; do npm run verify:$m -w @pocketloop/api; done
```

## 3-minute demo

Run `npm run seed:demo`, then start (or restart) the API so the simulated clock is reset.

1. `/onboard`: choose **Student 1** (Main Gate, Rs 1,000 weekly budget).
2. `/ask`: search "masala dosa", pick a **Gate 1 Tiffins** option, choose a fallback and join.
3. `/admin`: seed **2** students at Main Gate, `rst_gate1_tiffins`, auto-pay ticked. Then press **+15 min**.
4. `/pool`: pay within 3 minutes. The pool locks.
5. `/admin`: **Dispatch Rider**, then **Arrive Late (+20m)**.
6. `/drop`: collect with your 6-digit code. Back on `/admin`, press **Deliver All** to close the pool.
7. `/wallet`: 10 coins (5 for a 3-order pool, 5 late bonus).
8. `/crew`: the crew (invite `WKND26`) already exists. Pledge your 10 coins; the simulated crew mate has pledged 40.
9. Search Dineout for **19 Dec 2026**, open The Terrace Kitchen, pick a slot and confirm.
10. Settle the bill at Rs 1,200.

### Unfilled pool (about 1 minute)

Run `npm run seed:demo` and restart the API, then:

1. `/onboard`: **Student 1**. `/ask`: pick a **Gate 1 Tiffins** option, choose fallback **SOLO** (or **CANCEL**) and join.
2. `/admin`: seed **1** student at Main Gate, `rst_gate1_tiffins`, auto-pay **unticked**. Press **+15 min**.
3. `/pool`: only 2 joined, so the pool is **UNFILLED**. With SOLO you are offered a solo order to confirm (simulated); with CANCEL you are cancelled and nothing is charged.

## Demo data

`student_1` (verified, consented, Main Gate, Rs 1,000 weekly budget), `sim_peer_1`, `sim_peer_2` and `sim_crew_mate` (the `sim_` accounts and the crew name are labelled Simulated). The two peers are spare verified accounts; step 3 creates its own students. Re-running the seed resets these accounts, admin-seeded students, their pools and the demo crew. It refuses to run outside mock mode.

Slot data is fixed to fixture dates: use 19 Dec 2026. 25 Dec shows the empty-slots state.
