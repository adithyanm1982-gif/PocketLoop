# PocketLoop demo walkthrough (5 minutes)

A judge-facing path through PocketLoop, the campus food and essentials companion built for Swiggy Food for Thought 2.0. The app uses Swiggy light-orange branding.

> **Say this first.** PocketLoop is a simulated campus prototype running with `SWIGGY_MODE=mock`. Orders, payments, bookings, pools, riders, routes, shops and stock are simulated. No real money moves and no real Swiggy order is placed. Nothing on screen is a live metric.

## Before you start

- API running at `http://localhost:4000` and web app at `http://localhost:3000` (see `README.md`, Quick start).
- Use a phone-width window (375px or 430px) so the mobile layout shows.
- Optional: `npm run seed:demo` loads the demo seed data.
- No assistant key is needed; the rule-based assistant works without one.

## The path

| Time | Route | Show | Say |
|---|---|---|---|
| 0:00 | `/onboard` | The "Student Rewards" onboarding screen; sign in and use "One-tap mock verify"; set the hostel gate | Sign-in and verification are mock. The gate chosen here is where pooled orders get dropped. |
| 0:30 | `/` | The home greeting, the weekly budget view and the "Campus picks" catalog strip | One weekly budget covers Food orders plus campus pod Essentials. Campus picks are sample catalog entries, shown for browsing only. |
| 1:00 | `/ask` and `StudentAssistant` | Type a craving or tap a suggestion chip; open the robot assistant | The backend decides prices, budget and pool state, not the AI. Sensitive prompts get a safe fallback. It runs without any LLM key. |
| 1:50 | `/pool` and `JoinPoolSheet` | Open the join sheet for a chosen option and join; on `/pool` show the countdown and tap "Demo: +1 Peer Join" | Pools are keyed by gate and restaurant cluster. A pool needs 3 orders within 15 minutes, and each member is priced against their own restaurant. The cluster mapping is simulated. |
| 2:40 | `/drop` | The "Gate Drop" screen: `PodOrders` for Essentials, the `SimulatedRouteMap`, and the gate pickup OTP ticket | The map is drawn in SVG with no GPS or map tiles. The pickup OTP is owner-only and single-use. Essentials orders refresh when you return to the window or press Refresh. |
| 3:30 | `/crew` | The crew, "Your coin pledge", "Weekend Dineout" and the "Campus dining spots" sample list | Pooling earns coins, and coins can be pledged to a crew table: Food to Coins to Dineout. The dining spots are sample directory info, not booking results. |
| 4:00 | `/wallet` | The budget meters and split, then "Sample budget templates" and "Sample campus offers" | Cancelled and refunded orders are excluded from the budget, and there is an over-budget alert. Templates and offers are samples. |
| 4:30 | `/shop` and `/admin` | `/shop`: order queue, receive stock, audit and stock alerts. `/admin`: "Admin Delivery & Clock Simulator" with Pools and Pods tabs | These are the simulated operations side. `SIMULATED_PARTNER_SHOP` is what the demo does; `SWIGGY_MICRO_DARK_STORE` is a proposal (`live: false`). The admin screen moves the simulated clock and seeds simulated students. |

Close at 5:00 by repeating that everything shown is simulated.

## Catalog data boundary (v2.0.0, display-only)

Keep this distinction clear if a judge asks where the venues come from:

| Source | Contents | Used for |
|---|---|---|
| `data/datasets/` (schema version `2.0.0`) | 19 catalog venues (10 restaurants, 9 cafes and bakeries) with 324 menu items, plus Dineout, deals and pooling-config samples | Read-only browsing through `/catalog/summary`, `/catalog/venues`, `/catalog/dineout`, `/catalog/deals`, `/catalog/pooling` |
| `fixtures/` (`food.json`, `dineout.json`) | 6 fixture restaurant IDs and 36 fixture food menu-item IDs | The mock food and Dineout responses that the cart, pool and order flows run on |

- The two sets of IDs have **0 overlap**.
- Catalog IDs are **never sent** to cart, pool or order mutations. The catalog strips on `/`, `/ask`, `/pool`, `/crew` and `/wallet` are previews only.
- If the catalog is unavailable, those previews stay hidden and the rest of each screen works as before.

## Do not claim

- Real orders, payments, bookings, riders, GPS tracking or stock.
- Any live usage, savings or delivery-time numbers.
- That `SWIGGY_MICRO_DARK_STORE` is running; it is a proposal.
- That a deployment is private: mock sign-in is open to anyone, so a deployed copy is a public sandbox.

## If something goes wrong

- A page shows an error after sign-out: sign in again at `/onboard`.
- An action returns "rate limited": wait a minute or restart the API; limits are held in memory.
- The assistant gives short, rule-based answers: that is the expected behaviour without a key.

See `docs/qa-checklist.md` for the pre-demo verification steps.
