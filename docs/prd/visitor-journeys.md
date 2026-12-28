# PRD: visitor journeys

Version 1.0 · 2026-12-28 · Status: built on `privy-card-checkout`, not deployed. Migration 037.

## Goal
See the full path of a visit: pages opened, how far it scrolled, which section it stopped at and for how long, what it clicked, and where it left sign-in or checkout. Shown in the admin bot (`/paths`) and its web dashboard (Paths tab). Extends docs/prd/admin-traffic.md, which counts page views only.

## What is recorded
`page`, `stop` (3 s or more on one section heading), `click` (label of a button or link), `leave` (active seconds, deepest scroll) and `step` (sign-in and checkout, with a short reason when a payment fails). Time counts only while the tab is visible and the person acted in the last 60 s.

## Privacy
- Anonymous per-tab session id, the same as page views. No cookies, no third party.
- Never stored: wallet, email, IP, user agent, typed text. Labels are cleaned of emails, handles and wallets in the browser and again on the server. Payment errors become fixed reasons.
- Browsers that send Global Privacy Control or Do Not Track are not recorded.
- /admin is never recorded. Rows are deleted after 90 days.
- The dashboard shows single visits, but only a 6-character label for each.

## API
- `POST /track/journey`: public, always 204, 60 requests a minute per IP, 60 events a request.
- `GET /admin/journeys?range=7d|30d`: admin token.
