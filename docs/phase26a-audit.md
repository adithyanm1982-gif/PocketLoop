# PocketLoop Phase 26A: read-only audit of the Phase 25 ZIP

Method: static scan of the archive plus targeted reads. Nothing installed, built, tested or run. No source file changed. **NOT CHECKED** = unverified.

## 1. Repo tree (root `PocketLoop/`)
- Root: `.env.example .gitignore README.md RENDER_DEPLOY.md package.json render.yaml tsconfig.base.json` (npm workspaces, Node >=20)
- `apps/web/`: `next.config.ts tailwind.config.ts postcss.config.js tsconfig.json package.json next-env.d.ts`, `public/{manifest.json,icons/icon-192.svg,icons/icon-512.svg}`, `src/{app,components,lib}`
- `apps/api/src/`: `config.ts cors.ts index.ts`
  - `agent/`: guard llm orchestration routes search selftest
  - `auth/`: budget config middleware oauth profile routes selftest session
  - `coins/`: cap ledger routes selftest
  - `db/`: client privacy schema seed-demo
  - `dineout/`: crews redemptions routes selftest service
  - `jobs/`: scheduler
  - `mcp/`: gateway index instamart instamart-wire live-gateway mock-gateway parser redact routes selftest token-store types
  - `pod/`: admin-routes assistant coins events expiry metrics model repo routes seed service shop-routes sse stock
  - `pools/`: admin cart clock cluster collect errors events key payment pickup repo restaurant-name routes selftest service snapshot sse state-machine
  - `tests/`: 27 `*.test.ts` + `helpers.ts`
- `packages/shared/src/`: `constants.ts index.ts pod.ts schemas.ts time.ts`
- `docs/`: BROWSER_QA_CHECKLIST, DEMO_SCRIPT, PHASE19-20_NOTES, SLIDE_OUTLINE
- `fixtures/`: `dineout.json food.json`
- `data/datasets/`: **does not exist**

## 2. App Router pages (`apps/web/src/app`)
Root `layout.tsx` and `/`, plus `/admin /ask /assistant /crew /drop /onboard /plan /pool /shop /ui-preview /wallet` (12 `page.tsx` in total). There are no `loading.tsx`, `error.tsx` or `not-found.tsx` files and no nested layouts.

## 3. Fastify endpoints (69 found)
| Module | Endpoints |
|---|---|
| index (1) | GET /health |
| auth (8) | GET /auth/start, GET /callback, POST /auth/logout, GET/PUT/DELETE /me, GET/PUT /budget |
| agent (3) | POST /agent/{search,interpret,execute} |
| mcp (2) | GET /tools/status, GET /tools/logs |
| coins (2) | GET /wallet, POST /wallet/notices/:id/dismiss |
| pools (10) | POST /pools/join, POST /pools/:id/leave, GET /pools/active, GET /pools/:id, GET /pools/:id/events, POST /collect, GET /drops/active, POST /members/:id/{pay,solo,decline} |
| pools admin (7) | GET /admin/pools, POST /admin/pools/:id/{dispatch,arrive,deliver,missing}, POST /admin/time/advance, POST /admin/seed/students |
| pod (11) | GET /pods, GET /pods/instamart/status, GET /pods/:id/catalog, POST+GET /pod-orders, GET /pod-orders/:id, POST /pod-orders/:id/{pay,cancel,attach-pool,standalone}, GET /pod-orders/:id/events |
| pod admin (8) | POST /admin/pods/seed, POST /admin/pod-orders/:id/{handoff,deliver,refund}, POST /admin/pods/:id/{inject-variance,unpause}, POST /admin/clock/expiry-nudge, GET /admin/pods/metrics |
| shop (7) | GET /shop/orders, POST /shop/orders/:id/{scan,packed}, POST /shop/stock/receive, GET /shop/stock/alerts, GET /shop/audits, POST /shop/audit |
| dineout (10) | POST /crews, POST /crews/join, GET /crews, GET /crews/:id, POST /crews/:id/coins, GET /dineout/search, GET /dineout/slots, POST /dineout/book, POST /dineout/bookings/:id/{settle,cancel} |

`/members/:id/pay|solo` and the pool admin POSTs are registered through local helpers, so a plain `app.post('...')` search misses them. Handler bodies were not reviewed.

## 4. Web API client and call sites
**Client:** `src/lib/api.ts`
- `apiFetch` calls `fetch` with `credentials: 'include'`.
- Base URL is `NEXT_PUBLIC_API_URL`, default `http://localhost:4000`.
- Timeouts: 45 s for `/agent/*`, 20 s otherwise.
- Optional `Idempotency-Key`. A 401 with `AUTH_REQUIRED`/`REAUTH_REQUIRED` redirects to `/onboard` unless `skipAuthRedirect`.

**Auth:** `pl_session` cookie, HttpOnly, 7 days, `SameSite=Lax` (`None; Secure` if `COOKIE_SAMESITE=none`); `Secure` is omitted only in mock mode without cross-site. CORS allows one origin with credentials. `next.config.ts` rewrites `/callback` to the API.

**SSE:** `lib/usePoolEvents.ts` opens `EventSource` on `/pools/:id/events`. A web consumer for `/pod-orders/:id/events`: NOT CHECKED.

**Call sites (file:line)**
- lib: `api.ts:56`; `pod-api.ts:52-71`; `shop-api.ts:44-95`; `admin-pod-api.ts:7,44-60`; `usePoolEvents.ts:42,69`
- app: `page.tsx:112-131`; `admin/page.tsx:8,31-54`; `ask/page.tsx:133,169`; `crew/page.tsx:39-276`; `drop/page.tsx:108,236`; `onboard/page.tsx:60-126`; `pool/page.tsx:123,246-256,425`; `wallet/page.tsx:66,127`
- components: `StudentAssistant.tsx:170,293,416,711,718`; `SimulatorDrawer.tsx:8,24-56`; `ToolInspectorDrawer.tsx:100-101`; `MeProvider.tsx:22`; `JoinPoolSheet.tsx:57`; `pod/PodCartSheet.tsx:53`; `drop/DropRouteMap.tsx:15`; `wallet/ExpiryPanel.tsx:16`

## 5. Env var names (no values read out)
- **Client bundle:** `NEXT_PUBLIC_API_URL` is the only `NEXT_PUBLIC_*` found. It is inlined at build time; `next.config.ts` fails a Render build if it is unset.
- **Web build:** `RENDER`
- **API / server:** `ALLOW_DEMO_ADMIN ALLOW_REAL_BOOKINGS ALLOW_REAL_ORDERS COOKIE_SAMESITE DATABASE_URL FIXTURES_DIR GEMINI_API_KEY GEMINI_API_MODE GEMINI_MODEL LLM_API_KEY LLM_BASE_URL LLM_MODEL NODE_ENV NODE_TEST_CONTEXT OAUTH_REDIRECT_URI PORT SESSION_SECRET SHOP_STAFF_TOKEN SWIGGY_CLIENT_ID SWIGGY_DINEOUT_URL SWIGGY_FOOD_URL SWIGGY_INSTAMART_URL SWIGGY_MCP_DINEOUT_URL SWIGGY_MCP_FOOD_URL SWIGGY_MODE SWIGGY_OAUTH_METADATA_URL SWIGGY_REDIRECT_URI SWIGGY_REF_SALT TOKEN_ENCRYPTION_KEY WEB_URL`

**Exposure**
- No secret-named variable is referenced in `apps/web`. A scan for hardcoded secrets was NOT CHECKED.
- Pool admin guard: 403 in production; open to signed-in users in mock mode; otherwise needs `ALLOW_DEMO_ADMIN=true` and `x-admin-demo: true`. The header is client-sent, so it is not a secret. Pod admin guard: NOT CHECKED.
- The shop staff token is kept in `sessionStorage`. Server enforcement: NOT CHECKED.

## 6. Design system, shell, components, stores
**Tokens:** `apps/web/src/components/swiggy-ui/tokens.css` (light only)
- Orange `#FF5200`, hover `#E84700`, salt `#FFF3ED`, soft tint `#FDF5EE`, mid tint `#FAD2BB`, amber `#FFA700`
- Canvas `#FFFFFF`, subtle `#F7F7F8`; text `#1B0D0B`, heading `#282C3F`, muted `#686B78`, subtle `rgba(2,6,12,.60)`
- Border `#E9E9EB`, hairline `rgba(2,6,12,.15)`
- Instamart `#0050FF`, tint `#EEF4FF`, mid `#7BD3FE`; Dineout `#58DBB6`, `#66EDCA`, `#104F3A`; veg `#0F7A55`; danger `#E53935`
- Also spacing 4-32, radii 8/12/16/pill, soft/card/hover shadows, glass, orange ring, spring easing. The printed excerpt was capped at 3,500 characters; later rules NOT CHECKED.

**Tailwind:** `apps/web/tailwind.config.ts` has palettes `swiggy`, `sg`, `loop`, `dineout`, `ink`, `paper`.

**Fonts:** stack is Gilroy, then Plus Jakarta Sans (`swiggy-ui/fonts.ts`, weights 400-800, applied in `layout.tsx`), then system fonts. No Gilroy font files are in the tree.

**Z-index (ad hoc, no tokens):**
- 10: SegmentedModeToggle, home, onboard, AuditPanel, ReceiveStockPanel
- 20: ask, shop
- 30: PodCartBar, SimulatorDrawer
- 40: MobileShell header/nav, GlobalAssistant
- 50: PodCartSheet, JoinPoolSheet, ToolInspectorDrawer, SimulatorDrawer, GlobalAssistant, crew, pool

**Shell:** `components/MobileShell.tsx`
- Tabs: `/ask` "Swiggy", `/pool` "Live Pool", `/drop` "Gate Drop", `/wallet` "Pocket"
- Header links: `/onboard`, `/crew`, `/`
- Not in the shell links found: `/admin /assistant /plan /shop /ui-preview`

**Components**
- root: AssistantPageContext, AttributionBadge, BudgetSplit, ConsentBanner, DishThumbnail, FulfilmentBadge, GlobalAssistant, JoinPoolSheet, MeProvider, MobileShell, Robot3D, RobotLauncher, RobotMascot, SimulatedBadge, SimulatedRouteMap, SimulatorDrawer, StudentAssistant, ToolInspectorDrawer
- admin: AdminPodsTab, PodMetricsPanel, PodSimulatorPanel, adminUi
- drop: DropRouteMap, PodOrders
- pod: AddStepper, EssentialsCatalog, PodCartBar, PodCartSheet, podCart.ts
- shop: AuditPanel, OrderQueue, ReceiveStockPanel, StaffTokenBar, StockAlerts, useShopCatalog
- swiggy-ui: CoinPreviewPill, PoweredByAttribution, ProductCardShell, SegmentedModeToggle, ShimmerSkeleton, SimulatedBadge, StockPulseBadge, SwiggyButton, fonts.ts, motion.css, tokens.css
- wallet: ExpiryPanel, WalletMeters, WeekendOutingCta

**Zustand:** the only store found is the 3D robot store, `apps/web/src/lib/robot-store.ts` (`useRobotStore`). Renderer: `components/Robot3D.tsx` (@react-three/fiber, drei, three).

## 7. Datasets
**0 of 5 v2.0.0 JSON files present.** There is no `data/` directory. The expected filenames are not defined in this task, and no substitute was assumed: `fixtures/*.json` are a different set (contents not read).

## 8. Gaps for 26B-26E
The phase scopes were not supplied, so this split is a **proposal**.

**26B: data foundation**
1. Obtain the 5 v2.0.0 datasets and their schemas; none are present.
2. Decide on a loader, validation (`packages/shared`), and how they relate to `fixtures/` and `FIXTURES_DIR`.

**26C: design system and shell**
3. Make one token source. `tokens.css`, `sg` and legacy `swiggy` overlap; canvas is `#FFFFFF` (tokens), `#F0F0F5` (tailwind) and `#E9EAF0` (body).
4. Dineout colors conflict: mint in tokens/`sg`, maroon/plum in the tailwind `dineout` palette.
5. Define a z-index scale.
6. Decide on Gilroy (supply licensed files or drop it). The `fonts.ts` comment saying it is not wired into the layout is stale.
7. Decide whether unlisted routes need navigation and whether `/ui-preview` ships.

**26D: pages and states**
8. Add `error.tsx`, `loading.tsx`, `not-found.tsx`.
9. Review the 12 pages; their bodies were not audited.
10. Check the two `SimulatedBadge` components (root and swiggy-ui) for duplication.

**26E: API wiring and hardening**
11. `pool/page.tsx:123` calls `/admin/seed/students` without `x-admin-demo`, so it should return 403 outside mock mode. Confirm whether the control is hidden there.
12. Consolidate the three admin fetch wrappers (`admin/page.tsx`, `SimulatorDrawer.tsx`, `admin-pod-api.ts`).
13. Audit pod admin and shop guards.
14. Env naming: check overlapping `SWIGGY_*_URL` / `SWIGGY_MCP_*_URL`, `*_REDIRECT_URI`, `GEMINI_*` / `LLM_*`, and variables missing from `.env.example` (e.g. `SWIGGY_FOOD_URL`, `SWIGGY_DINEOUT_URL`, `OAUTH_REDIRECT_URI`, `FIXTURES_DIR`).
