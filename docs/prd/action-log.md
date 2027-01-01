# Action log

Every POST, PUT, PATCH and DELETE a person sends to the API leaves one row in `action_log`: time, wallet, route, the id in
the route, whether it worked, and why it was refused. The bot shows it (`/log`, `/log <name>`, the Traders tab and each
trader's page).

- Kept request fields are a fixed list (`KEEP` in `packages/api/src/action-log.ts`). Tokens, signatures, emails, IPs and
  message texts are never stored.
- Beacons, polling and the RPC proxy are skipped (`SKIP`).
- Rows are kept 180 days. Writing happens after the answer is sent, so a failing log cannot fail a request.
- Clicks and page visits are in `journey_events` (visitor-journeys.md), which also carries page errors, freezes of two
  seconds or more, and tabs that died.
