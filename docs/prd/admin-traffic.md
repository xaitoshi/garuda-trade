# Admin Traffic (first-party visit tracking)

Status: built on `cursor/admin-traffic`, not deployed. Migration 026.

## Problem
The site counts no visits. Anthony cannot see traffic, where it comes from, or how many visitors connect a wallet.

## Goals
- Count page views, unique visitors and sessions on garuda.markets, first-party only.
- Show them in a **Traffic** section on /admin (7d / 30d): totals, daily chart, top pages, referrers, UTM sources, device split, visitor to wallet conversion.

## Non-goals
- No cookies, no localStorage ids, no third party, no Vercel analytics, no fingerprinting.
- No per-visitor or per-wallet view in the admin: aggregates only.
- No backfill from server logs (checked separately, read-only).

## Beacon (web)
- Fires on first load and on every in-app route change (React Router location). Skips /admin.
- `navigator.sendBeacon`, falls back to `fetch` with `keepalive`. Body is JSON sent as `text/plain` so there is no CORS preflight.
- Fields: `path` (no query string), `referrer` host only (first view of a session, never our own host), `utm_source/medium/campaign` (entry view only), `device` bucket (mobile <640, tablet <1024, desktop), `session` (random id in sessionStorage, session counting only), `wallet` (only when signed in), `event` (`view`, or `connect` once when a wallet signs in mid-session; not counted as a view).

## API
- `POST /track/pageview` public. Always answers 204 (bad input, bot, rate limit, store error: silently dropped).
- Real IP: `X-Real-IP`, else first `X-Forwarded-For`, else socket. Per-IP limit 60/min (own limiter; the route is exempt from the global 300/min so tracking never eats a user's API budget).
- Bots dropped by UA: empty UA, bot, crawler, spider, slurp, headless, preview, link and chat fetchers, curl/wget/python/etc.
- Every field is length-capped. Dynamic paths collapse (`/terminal/abc` becomes `/terminal/:id`) so top pages stay readable and no account id is stored.
- `visitor_hash = sha256(secret | visitor | ip | user-agent)`. It does not change from day to day, so a returning person is one visitor. Sessions that share a hash or a wallet count as one person. Secret is `GARUDA_TRAFFIC_SECRET` or random per process. Raw IP and UA are never stored or logged. A visitor seen on two days counts twice (that is the privacy trade).
- Table `page_views` (migration 026): ts, event, path, referrer_host, utm_source, utm_medium, utm_campaign, device, session_id, visitor_hash, wallet (nullable). Rows older than 180 days are pruned.
- `GET /admin/traffic?range=7d|30d` behind the normal admin auth. Aggregates only.

## Response
`totals {views, visitors, sessions}`, `daily[]` (SGT days, oldest first, always 7 or 30 entries), `topPages`, `topReferrers` (+ `directSessions`), `topUtmSources`, `devices`, `conversion {anonVisitors, connectedVisitors, ratePct, alreadySignedInSessions}`, `newWallets` (first sign-in inside the range, from existing session data; null when auth is off).

Conversion = of visitors with a session that started signed-out, the share whose session later had a wallet signed in.

## Acceptance
- No raw IP or UA in storage; bots, bad input and floods never create rows and never error.
- /admin/traffic is 401 without admin auth.
- Aggregates match seeded rows (tests). Full api and web tests, typecheck and build pass.
- Admin shows the section, no wallets or emails anywhere in it.

## Rollout
Merge with admin-share-stats, run migration 026, deploy API and web. Optional env: `GARUDA_TRAFFIC_SECRET`. nginx must pass `X-Real-IP`. Visits only count from deploy time.

## Before tracking: estimated history from server logs (migration 027)
Anthony asked (14 Dec 2026) to save the pre-tracking log estimates and show them in the admin dashboard.

- Before first-party tracking went live (about 23:30 SGT, 14 Dec 2026), the only traffic record is the VPS nginx access logs. They are shared across several sites, keep 14 days, and have no host field, so the numbers are rough.
- A snapshot of the raw logs was taken on 14 Dec 2026 at 23:54 SGT and kept privately off git. Daily aggregates were re-computed with the earlier method: SGT days, bot user agents excluded.
  - `app_visitors`: unique IPs per day whose browser called `/api/*` with a garuda.markets referer.
  - `page_loads`: document loads of Garuda-only routes (not `/`) with status 200/304. `page_load_ips`: unique IPs on those loads.
  - 30 Nov is partial (logs start 08:32 SGT). 14 Dec runs up to go-live (23:30:41 SGT).
- Migration 027 creates `traffic_log_estimates (day date PK, app_visitors int, page_loads int, page_load_ips int, source text default 'nginx-log', note text)` and seeds the 15 daily rows. The seed uses `ON CONFLICT (day) DO UPDATE`, and the table uses `IF NOT EXISTS`, so re-running is harmless.
- `GET /admin/traffic` gains `history`: `{ days: [{ day, appVisitors, pageLoads, pageLoadIps, source, note }], from, to, source }`, oldest first. Counts only. If the table is missing or unreadable, `history.days` is `[]` and the rest of the report is unchanged. Same admin auth as before.
- Admin Traffic section: a new block, **Before tracking (estimated from server logs)**, under the live chart. It has a daily bar chart of app visitors, a small table (date, app visitors, page loads, page-load visitors) and a one-line caveat: rough estimates from shared server logs; moving around inside the app is not counted; the 13–14 Dec spike may include scrapers.
- The estimates are kept visually separate from the exact beacon counts (their own block, dim/hatched bars, labelled "estimated"). They are never added into the live totals.
- Non-goals: no change to nginx config or log retention; no raw logs or IPs in the database or repo.
