# Demo script (about 4.5 minutes)

Run locally in mock mode: the admin controls are disabled on a production deploy. Start with a fresh database, and rehearse once because this script has not been run in a browser.

**Say first:** "Everything you see is simulated. No real order, payment, booking or rider."

| Time | Screen | Do | Say |
|---|---|---|---|
| 0:00 | `/` | Show the home screen | Students juggle a tight weekly budget and solo delivery fees |
| 0:25 | `/onboard` | Continue as Student 1 (Demo), verify, pick gate | Mock sign-in and mock campus verification |
| 0:45 | `/wallet` | Set a weekly cap | One cap covers Food and Essentials |
| 1:05 | `/ask` | "vegetarian dinner under 150", then "cheaper" | The assistant suggests; the backend sets prices |
| 1:35 | `/ask` | Add an item, choose Pool with Friends | Pooling is always the student's choice |
| 2:00 | `/admin` | Seed students with auto-pay on | Stand-ins for other hostel students, same restaurant cluster |
| 2:25 | `/pool` | Show members and price; finish any payment step | A simulated drop needs 3 orders |
| 2:50 | `/admin`, `/drop` | Dispatch Rider, show map, then Arrive On-Time | The map is a diagram, not GPS |
| 3:25 | `/drop` | Show the OTP, then Deliver All in `/admin` | Owner-only, single-use pickup code |
| 3:45 | `/pool`, `/crew` | Show coins, pledge to a table, simulate the bill | Coins bring the crew to Dineout; booking is simulated |
| 4:10 | Essentials, `/shop` | Show a pod item and stock alerts | Partner shop is simulated; the micro-dark-store is only a proposal |
| 4:30 | Assistant panel | Toggle the Santa outfit | Close on the budget, pool, coins, Dineout loop |

If the pool does not fill, use the simulated clock in `/admin` to show the solo or cancel fallback.
