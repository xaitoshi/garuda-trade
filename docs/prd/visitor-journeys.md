# PRD: visitor journeys

Version 1.0 · 2026-12-28 · Status: built on `privy-card-checkout`, not deployed. Migration 037.

## Goal
See the full path of a visit: pages opened, how far it scrolled, which section it stopped at and for how long, what it clicked, and where it left sign-in or checkout. Shown in the admin bot (`/paths`) and its web dashboard (Paths tab). Extends docs/prd/admin-traffic.md, which counts page views only.

## What is recorded
`page`, `stop` (3 s or more on one section heading), `click` (label of a button or link), `leave` (active seconds, deepest scroll) and `step` (sign-in and checkout, with a short reason when a payment fails). Time counts only while the tab is visible and the person acted in the last 60 s.

## Home page progress (migration 040)
One row in `landing_visits` per page view of `/`: the blocks in the order of the page that person saw (PC or phone), active seconds on each, the deepest one, the block on screen at the last report, whether the tab was gone, the page of ours they went on to, the button they pressed and how often they came back to the tab. The browser sends the full totals again 5 s after opening, then every 15 s if something changed, when the tab is hidden or closed and when another page opens. The row id is made in the browser and a counter grows with each send, so a repeat or a late copy never counts twice.
- Left the site: the tab was hidden or closed, or has been silent for 2.5 minutes. Coming back corrects it. Went on: another page of ours opened from it, or within a minute by a full load.
- All counts are people (see `peopleBySession`). Reached: scrolled at least this far on any visit in the range. Left and went on: on the latest one.
- Blocks are the `main section[id]` of the page. A new or renamed block must be added to `LANDING_BLOCKS` in packages/api/src/landing.ts; a test compares them.

## Privacy
- Anonymous per-tab session id, the same as page views. No cookies, no third party.
- Never stored: wallet, email, IP, user agent, typed text. Labels are cleaned of emails, handles and wallets in the browser and again on the server. Payment errors become fixed reasons.
- Browsers that send Global Privacy Control or Do Not Track are not recorded.
- /admin is never recorded. Rows are deleted after 90 days.
- The dashboard shows single visits, but only a 6-character label for each.

## API
- `POST /track/journey`: public, always 204, 60 requests a minute per IP, 60 events a request.
- `GET /admin/journeys?range=7d|30d`: admin token.
- `GET /admin/landing?range=7d|30d&layout=all|pc|phone`: admin token. `trader=<bot id>` gives one person over 90 days. Wallets leave only as the short hash the bot uses.
