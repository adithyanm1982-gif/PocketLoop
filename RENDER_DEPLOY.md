# PocketLoop on Render (demo mode)

Three resources from `render.yaml`: `pocketloop-db` (Postgres), `pocketloop-api` (Fastify), `pocketloop-web` (Next.js). Demo = `SWIGGY_MODE=mock`, `ALLOW_REAL_ORDERS=false`, campus pod catalog only.

## Deploy
1. Push the repo to GitHub/GitLab (include `package-lock.json` from your machine for repeatable installs).
2. Render > New > Blueprint > select repo > apply. It will prompt for the `sync: false` vars; you can skip them now.
3. Note the two URLs Render assigns (`https://pocketloop-api.onrender.com`, `https://pocketloop-web.onrender.com`; yours may differ).
4. On **pocketloop-api** set `WEB_URL` = web URL (no trailing slash) and `SWIGGY_REDIRECT_URI` = `<api url>/callback`. Leave `SWIGGY_INSTAMART_URL` empty.
5. On **pocketloop-web** set `NEXT_PUBLIC_API_URL` = api URL. It is baked in at build, so trigger **Manual Deploy > Clear build cache & deploy**. (The build fails on Render if it is unset.)
6. To enable Gemini, set `GEMINI_API_KEY` in the **pocketloop-api** Environment in the Render dashboard; never put the key in Git. For a Google AI Studio key, set `GEMINI_API_MODE=developer-api`; the Blueprint selects this mode and `gemini-3.5-flash-lite`. Use `vertex-express` only for a Vertex AI Express key.
7. Redeploy the API, wait for `/health` to go green, open the web URL and sign in.

## Smoke test
```
curl -s https://<api>/health                  # {"ok":true,"mode":"mock","db":"pg"}
curl -s https://<api>/pods                    # seeded campus pods
curl -s https://<api>/pods/instamart/status   # enabled:false, allowRealOrders:false, reason:MOCK_MODE
curl -si -H "Origin: https://<web>" https://<api>/health | grep -i access-control   # allow-origin + credentials
```

## Cookies / CORS
Web and API are on different sites, so the session cookie must be `SameSite=None; Secure` and the OAuth redirect must land on the API origin so the API sets the cookie. Production defaults to this cookie policy; `COOKIE_SAMESITE=none` is set explicitly in the Blueprint. Browsers that block third-party cookies (Safari, Chrome incognito) can still break sign-in; the durable fix is a custom domain with both services under one parent (`app.` / `api.`), where you can set `COOKIE_SAMESITE=lax`. CORS allows exactly one origin: `WEB_URL`.

## Demo vs live
- **Demo (default):** keep this as a separate Render Blueprint deployment with its own API, web app and Postgres database. The API's `SWIGGY_MODE=mock` setting enables the Student 1/2/3 demo sign-in buttons on `/onboard`; all Swiggy data and money-moving actions stay simulated. Mock sign-in accepts any name, so treat the deploy as a public sandbox.
- **AI status:** `GET /tools/status` reports the active provider without exposing credentials. With Gemini configured it should show `llmProvider: "gemini"`; after a chatbot request, `lastLlmStatus: "live"` means Gemini answered, while `"fallback"` means the rule-based response was used.
- **Live MCP:** set `SWIGGY_MODE=staging|live`, a real 64-hex `TOKEN_ENCRYPTION_KEY` (`openssl rand -hex 32`), `SWIGGY_CLIENT_ID`, and a redirect URI registered with Swiggy. Instamart stays read-only even then; `ALLOW_REAL_ORDERS` stays `false`.
- **Keep them separate:** do not change the live API to mock mode just to show demo sign-in. Deploy the Blueprint separately for the sandbox, then point its web app's `NEXT_PUBLIC_API_URL` at that sandbox API.
- **Admin panel:** disabled on Render by design (`NODE_ENV=production` blocks it; `ALLOW_DEMO_ADMIN` is ignored).
- **Shop staff (`/shop`):** optional. Set `SHOP_STAFF_TOKEN` on the API, then enter the same value in the staff-token bar on `/shop` (sent as `x-shop-staff-token`). Unset = `/shop/*` stays 403 in production.

## Free-plan caveats
The API sleeps after ~15 min idle (first request takes ~30-60 s; open `/health` before a demo). The free Postgres expires after a limited period; use a paid plan for anything lasting. Pending OAuth state is in memory, which is fine for a single instance.
