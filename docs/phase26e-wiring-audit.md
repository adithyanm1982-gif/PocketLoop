# Phase 26E-1 wiring audit (read-only)

Scope: inspected code only. Anything not read is marked NOT CHECKED. No source, package.json, tsconfig or .env.example was changed in this phase.

## 1. Datasets inventory

Bundled into `data/datasets/` (wrapper folder flattened). All 5 are `schemaVersion` 2.0.0.

| File | Bytes | Top-level | Contents |
|---|---|---|---|
| data/datasets/pocketloop_cafes_bakeries_v2.json | 193935 | object | venues[9] |
| data/datasets/pocketloop_dineout_dataset_v2.json | 75859 | object | dineoutVenues[14] |
| data/datasets/pocketloop_discounts_rewards_v2.json | 55585 | object | venueDirectory[19], coupons[15], studentBudgetCombos[20], weeklyBudgetTemplates[3] |
| data/datasets/pocketloop_pooling_config_v2.json | 22044 | object | restaurantClusters[3], activePoolTemplates[4] |
| data/datasets/pocketloop_restaurants_v2.json | 208270 | object | venues[10] |
| fixtures/dineout.json | 15453 | object | `_meta` + 5 MCP tool keys; no version key |
| fixtures/food.json | 20712 | object | `_meta` + 12 MCP tool keys; no version key |

First-record keys (keys only) are in the chat report. Whether any API/web code loads `data/datasets/` was NOT CHECKED.

## 2. API wrapper comparison

| Unit | Base URL | Credentials | Admin header | Timeout | 401 handling |
|---|---|---|---|---|---|
| lib/api.ts `apiFetch` | NEXT_PUBLIC_API_URL, default http://localhost:4000 (api.ts:7) | `include` (api.ts:56) | none | 20s, 45s for `/agent/` (api.ts:54) | bounces to /onboard on REAUTH_REQUIRED/AUTH_REQUIRED unless `skipAuthRedirect` |
| lib/admin-pod-api.ts `adminPod` (:6) | via apiFetch | via apiFetch | `x-admin-demo: true` | default | skipAuthRedirect always true |
| lib/shop-api.ts `shopHeaders` (:34) | via apiFetch | via apiFetch | `x-admin-demo` always + `x-shop-staff-token` from sessionStorage when set | default | skipAuthRedirect on every call |
| lib/pod-api.ts | via apiFetch | via apiFetch | none (student endpoints) | default | skipAuthRedirect on reads only; mutations may bounce |
| admin/page.tsx `adminFetch` (:8) | via apiFetch | via apiFetch | `x-admin-demo: true` | default | does NOT skip redirect, so a 401 bounces to /onboard |
| SimulatorDrawer.tsx `adminFetch` (:9) | via apiFetch | via apiFetch | `x-admin-demo: true` | default | skipAuthRedirect true |

Only `apiFetch` calls `fetch`; no other `fetch(` exists in apps/web/src. Error shape is one `ApiClientError` plus `friendlyError`; each vertical adds its own message map (`podErrorMessage`, `shopErrorMessage`, `adminPodErrorMessage`).

Duplication: the `x-admin-demo` header and an `adminFetch` wrapper exist 4 times (admin-pod-api, shop-api, admin/page, SimulatorDrawer) and differ on `skipAuthRedirect`. Each wrapper spreads `headers` after `...init`, so it overwrites any caller headers.

26E-2 consolidation plan:
1. Add `adminFetch` and `ADMIN_DEMO_HEADERS` to lib/api.ts (or lib/admin-fetch.ts). Merge caller headers instead of overwriting. Default `skipAuthRedirect: true`.
2. Replace the local wrappers in admin-pod-api.ts, admin/page.tsx and SimulatorDrawer.tsx. In shop-api.ts keep the staff-token logic but build on `ADMIN_DEMO_HEADERS`.
3. Decide deliberately whether admin/page.tsx should keep its 401 bounce (current behavior) or show an inline access message like the other three.
4. Keep the per-vertical error message maps; do not merge them.

## 3. pool/page.tsx:123 finding

- Call: `apiFetch('/admin/seed/students', { method: 'POST', body: {...} })` inside `DemoJoin` (pool/page.tsx:114), rendered at :353.
- It does NOT send `x-admin-demo`.
- UI gate: `process.env.NODE_ENV === 'production'` returns null (:38 of the excerpt, ~line 132), plus snapshot state/member-count checks. There is no mock-mode check on the client.
- Effect: works in API mock mode (guard passes without header). In non-production non-mock mode with `ALLOW_DEMO_ADMIN=true` the button is visible but the request gets 403 ADMIN_ONLY because the header is missing. In production the button is hidden and the API also returns 403.
- 26E-2 fix: use the shared `adminFetch` for this call (adds the header, no 401 bounce); keep the production hide. Optionally also hide the button on a 403 ADMIN_ONLY.

## 4. SSE consumer check

| Endpoint | Server | Web consumer |
|---|---|---|
| GET /pools/:id/events | pools/routes.ts:56, requireAuth | Yes: lib/usePoolEvents.ts:69 (EventSource, withCredentials, polling fallback) |
| GET /pod-orders/:id/events | pod/routes.ts:82, requireAuth | None found: grep for EventSource and `/events` in apps/web/src matches only usePoolEvents.ts and comments |

How PodOrders.tsx refreshes (polling or otherwise) was NOT CHECKED.

## 5. Backend guard audit

| Route group | Guard | Production | Mock / demo | Header / token | Risks |
|---|---|---|---|---|---|
| Pool admin `/admin/pools*`, `/admin/time/advance`, `/admin/seed/students` (pools/routes.ts:104-116) | requireAuth + adminGuard (pools/admin.ts:24) | always 403 ADMIN_ONLY when NODE_ENV=production | SWIGGY_MODE=mock: any signed-in user passes, no header needed. Non-mock: needs ALLOW_DEMO_ADMIN=true and `x-admin-demo: true` | `x-admin-demo` is a plain constant, not a secret | No rate limit. Guard relies on NODE_ENV=production being set. `advance` moves a process-wide demo clock |
| Pod admin `/admin/pods/*`, `/admin/pod-orders/:id/*`, `/admin/clock/expiry-nudge` (pod/admin-routes.ts:152-175) | requireAuth + adminGuard + rateLimit | same as above | same as above | same | Rate limits are in-process memory only |
| Shop `/shop/*` (pod/shop-routes.ts:333) | shopStaffGuard: requireAuth, then valid `x-shop-staff-token` OR adminGuard | token works in production; unset SHOP_STAFF_TOKEN means 403 | demo path same as adminGuard | token compared with sha256 + timingSafeEqual; unset/empty never matches | Single shared token, not per-user, not tied to a pod or shop (per-pod scoping NOT CHECKED). `GET /shop/orders` (:355) has no rateLimit |
| `x-test-user-id` (auth/middleware.ts:32, auth/config.ts:16) | impersonation header | blocked when NODE_ENV=production | accepted when NODE_ENV is not production AND (test or mock) | none | A mock deploy without NODE_ENV=production lets anyone act as any user id, which also satisfies requireAuth for every admin route. The .env.example Render block shows `NODE_ENV=production` only as a commented line |
| Unguarded mutation: `POST /auth/logout` (auth/routes.ts:47) | none | n/a | n/a | n/a | Only clears the cookie; low risk (cookie is SameSite Lax by default) |

Only `app.post/put/patch/delete(` calls were scanned for missing guards; other registration styles and all GET routes outside the groups above were NOT CHECKED.

## 6. .env.example drift matrix

Referenced in code but missing from .env.example:

| Var | Where | Notes |
|---|---|---|
| FIXTURES_DIR | mcp/mock-gateway.ts:23, pools/restaurant-name.ts:8 | Overrides the fixtures directory (default `fixtures/` relative to the source file). Undocumented |
| SWIGGY_FOOD_URL, SWIGGY_DINEOUT_URL | config.ts:58, :60 | Legacy fallbacks, honored only when the SWIGGY_MCP_* form is blank |
| OAUTH_REDIRECT_URI | config.ts:64 | Legacy fallback, honored only when SWIGGY_REDIRECT_URI is blank |
| NODE_TEST_CONTEXT | config.ts:46 | Internal test-runner flag; no need to document |

Documented in .env.example and referenced in code: ALLOW_DEMO_ADMIN, ALLOW_REAL_BOOKINGS, ALLOW_REAL_ORDERS, COOKIE_SAMESITE, DATABASE_URL, GEMINI_API_KEY, GEMINI_API_MODE, GEMINI_MODEL, LLM_API_KEY, LLM_BASE_URL, LLM_MODEL, NEXT_PUBLIC_API_URL, NODE_ENV, PORT, SESSION_SECRET, SHOP_STAFF_TOKEN, SWIGGY_CLIENT_ID, SWIGGY_INSTAMART_URL, SWIGGY_MCP_DINEOUT_URL, SWIGGY_MCP_FOOD_URL, SWIGGY_MODE, SWIGGY_OAUTH_METADATA_URL, SWIGGY_REDIRECT_URI, SWIGGY_REF_SALT, TOKEN_ENCRYPTION_KEY, WEB_URL. Unused/legacy names in .env.example: none found.

Overlapping pairs:
- SWIGGY_MCP_*_URL vs SWIGGY_*_URL: MCP form wins; legacy form is the fallback; default is https://mcp.swiggy.com/food or /dineout.
- SWIGGY_REDIRECT_URI vs OAUTH_REDIRECT_URI: SWIGGY form wins; default http://localhost:3000/callback. `webOrigin()` falls back to the redirect URI's origin when WEB_URL is unset.
- GEMINI_* vs LLM_*: used together at agent/llm.ts:1183-1194. The .env.example comment says Gemini is preferred over LLM_API_KEY; the precedence code itself was NOT CHECKED beyond those lines.

Exact behavior:
- FIXTURES_DIR: if set, fixtures are read from `file://<dir>/<name>`; otherwise from `../../../../fixtures/<name>`.
- ALLOW_DEMO_ADMIN: only the exact string `true`, only outside production and outside mock mode, and it additionally needs the `x-admin-demo: true` request header (pools/admin.ts:27).
- SHOP_STAFF_TOKEN: empty or unset never matches; valid token grants /shop/* in production.
- COOKIE_SAMESITE: `none` (case-insensitive, trimmed) gives `SameSite=None; Secure`. Otherwise `Lax`, and `Secure` is omitted only in mock mode (auth/session.ts:41-42).
- Env loading (config.ts): shell vars beat apps/api/.env, which beats root .env; blank values never override; loading is skipped under the test runner.
- Secrets: .env.example contains only commented empty placeholders and dummy local values; no long token-like values were found by pattern scan.
- Web: only NEXT_PUBLIC_API_URL is read (api.ts:7).

## 7. Minimal edit checklist for 26E-2

1. Add shared `adminFetch` + `ADMIN_DEMO_HEADERS` (lib/api.ts or lib/admin-fetch.ts); merge headers.
2. Swap in admin-pod-api.ts, shop-api.ts, admin/page.tsx, SimulatorDrawer.tsx.
3. pool/page.tsx:123: use `adminFetch`; keep the production hide.
4. Decide the 401 behavior on admin/page.tsx.
5. .env.example: add commented FIXTURES_DIR; mark SWIGGY_FOOD_URL, SWIGGY_DINEOUT_URL, OAUTH_REDIRECT_URI as legacy (or leave them undocumented).
6. Optional: add a startup warning when SWIGGY_MODE=mock and NODE_ENV is not production on a non-localhost host (x-test-user-id exposure); add rateLimit to the pool admin routes and GET /shop/orders.
7. Deferred a11y: SimulatedRouteMap.tsx uses #F58B55 for the hub dot (:124) and pickup dots (:127) with a white stroke (2.12:1 contrast per the phase brief; not re-measured here). Pick a darker orange, e.g. the existing #FF5200 or a darker token.
8. Optionally wire a web consumer for /pod-orders/:id/events or remove it from scope.
