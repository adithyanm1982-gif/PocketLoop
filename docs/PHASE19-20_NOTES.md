# Phase 19 notes (P0_1 + P0_2, apps/api only)

- **Budget (P0_1)**: `computeBudget` now = Food `orders` (minus CANCELLED/REFUNDED) + Essentials Pod `pod_orders` in PAID/PICKING/PACKED/HANDED_TO_RIDER/DELIVERED.
  `spentPaise`/`remainingPaise` keep their names; additive: `foodSpentPaise`, `essentialsSpentPaise`, `byCategory`, `overBudget`.
  Default week now follows the injected `now` (was real clock).
- **Pools (P0_2)**: `pools.key = "<gate>|<clusterId>"` (see `pools/cluster.ts`, SIMULATED mapping, unmapped -> `cl_other`).
  New columns (idempotent `ensureColumn`): `members.restaurant_id`, `pools.cluster_id`. Re-pricing in pay / solo / UNFILLED uses the member's own restaurant.
  Snapshot additive: `clusterId`, `poolRestaurants`; `restaurantId/Name` = the caller's own restaurant.
- Tests: `apps/api/src/tests/phase19-p0.test.ts`. Run: `npm run typecheck` and `npm test -w @pocketloop/api` from the repo root.

# Phase 20 notes (P1_1 + admin cluster visibility, apps/api only)

- **Fulfilment labels (additive)**: `pod/model.ts` `FULFILMENT_MODEL` = `SIMULATED_PARTNER_SHOP` (current) vs `SWIGGY_MICRO_DARK_STORE` (proposed, `live: false`).
  Added as `fulfilment` on `/pods`, `/pods/:id/catalog`, student order views/history, shop views/audit/receive responses, admin handoff/deliver, `/admin/pods/metrics`, and the post-join `podOffer`; pods/catalog also carry `fulfilment_model`.
- **New**: `GET /shop/stock/alerts?pod_id=` (shop-staff guard): OUT/LOW SKUs from the same ledger and `LOW_STOCK_MAX` as the catalog, with `suggested_receive_qty`.
- **Admin pools**: `GET /admin/pools` adds `clusterId`, `poolRestaurants`, `restaurantCount`, per-member `restaurantId` (legacy rows fall back to the anchor restaurant).
- Tests: `apps/api/src/tests/phase20-pod.test.ts`; four older exact-shape assertions were widened for the additive fields.
