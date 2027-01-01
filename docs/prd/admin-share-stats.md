# PRD: Admin share stats card

Follows docs/prd/admin-accounts.md and docs/prd/admin-wallet-directory.md. Requested 2026-12-14 by Anthony: "add total simulated trading volume on challenge accounts, total trades and user stats to the admin dashboard. I want it to be a nice layout so I can screenshot and share it on X."

## Goal
A "Share stats" card at the top of /admin that shows Garuda's real traffic and trading numbers in the dotted-ASCII brand style, sized for X (16:9 or 1:1), with a Download PNG button. Every number comes from the database. Nothing is estimated, padded or faked. A number we cannot compute is shown as "n/a", never as 0.

## Scope
- In: one admin-only read endpoint, one card, a PNG export.
- Out: no migration, no new tables, no writes, no live-money flags, no third-party analytics, no traffic or page-view counting (the site does not track visits).
- The card never contains a wallet, an email, a payout number, `payouts.enabled`, or an admin control. The API response itself carries no wallet or email either.

## Data sources (no migration)
All-time, from the live ledger tables, grouped by the owning account in `challenges`:
- `fills` (append-only, one row per execution, `notional` = size x price in USD) joined to `challenges` on `challenge_id`.
- `orders` (`status = 'filled'`) joined the same way.
- `challenges` rows (via the store's summaries): tier, stage, status, lifecycle, created time.
- `sessions` (sign-ins), through the existing wallet activity read.
- Squire sales (`sale_slots` status sold, via the sale service) and Squire claim code redemptions (`claim_redemptions`, via the claim code service).

## Account slices
Every account falls in exactly one slice, so slices add up:
- **paid**: tier is not demo and stage is evaluation (a bought or claimed challenge).
- **demo**: tier is demo.
- **funded**: tier is not demo and stage is funded.
- **challenge** = paid + demo. This is "simulated volume on challenge accounts". Funded accounts are never added into it.
Archived, wounded and passed accounts all count: these are all-time totals.

## Metric definitions
Volume and trades (per slice: paid, demo, challenge, funded):
- **volumeUsd**: sum of `fills.notional` over every fill of the slice's accounts, all-time. Includes forced liquidation and breach close-out fills (they are executions). Rounded to cents.
- **fills**: count of `fills` rows.
- **ordersFilled**: count of `orders` rows with status `filled`. (Partially filled, open, cancelled and rejected orders are not counted. A partly filled order still has fills.)
- **positionsOpened**: count of fills that opened a position from flat: the position before the fill, `positionAfter - (side buy ? size : -size)`, is zero (within 1e-9). Adding to a position, reducing, closing and a flip through zero do not count as opens.
- Funded slice: appears in the response always, but the card only shows it when funded fills exist, and labels it "Funded accounts (ledger fills)". These are the funded account's own simulated ledger. It does not mean live venue fills.
- **topMarkets**: the top 5 symbols by challenge volume (paid + demo), each with volumeUsd and share of challenge volume. Funded excluded.
- **daily**: the last 30 SGT calendar days, oldest first (always 30 entries, zero days included, since zero volume is a true fact): `date` (YYYY-MM-DD in Asia/Singapore), `volumeUsd` and `fills` for the challenge slice. A day is SGT midnight to midnight (UTC+8, no DST).

Users:
- **wallets.total**: distinct wallets with at least one sign-in session row ("connected"). A wallet that only appears through an account or a referral code but never signed in is not counted here. (The /admin Wallets directory is wider: it also lists those.)
- **wallets.new24h / new7d**: wallets whose first ever sign-in is within the last 24 hours / 7 days (rolling, from the request time).
- **wallets.active24h / active7d**: wallets with a sign-in within the last 24 hours / 7 days. This counts sign-ins, not page views, and a wallet whose session stayed open without a new sign-in is not counted. It is a floor.
- **wallets** is null when auth is not configured.
- **accounts.total**: all challenge accounts, demo and funded included. **accounts.demo**: tier demo (total) and **demoActive**. 
- **accounts.paid**: `total` (rows), `active` (status active, not archived), `passed`, `failed` (status wounded). Same rules as /admin/overview `challenges`. `total` can exceed active + passed + failed by archived rows.
- **accounts.funded**: `total` and `active` (status active, not archived).
- **squires.sold**: Squire sale slots sold, null when the sale is not configured. **squires.claimed**: redemptions of free Squire claim codes (status used), null when claim codes are not configured. Discount-code purchases are in sold.

`generatedAt` (ms epoch) and `tz: "Asia/Singapore"` are in the response. The card prints the time in SGT.

## API
`GET /admin/stats` (admin Bearer only, 401 otherwise, same hook as the rest of /admin). No params. Response:
```
{ generatedAt, tz, volume: {paid, demo, challenge, funded}, wallets, accounts, squires, topMarkets, daily }
```
where each slice is `{ volumeUsd, fills, ordersFilled, positionsOpened }`.
Store seam: `ChallengeStore.tradeRollup({ sinceMs, tzOffsetMs })` returns grouped counts (never rows per fill). The in-memory store and the Postgres store (one grouped SQL per output, no per-fill load) must return the same numbers; a test runs the same trades through both.

## UI
- "Share stats" card at the top of /admin (after sign-in), above the existing sections.
- The card is drawn on a canvas by hand (the Called it card does the same): the PNG is exactly what is on screen, no cross-origin canvas problems, no new dependency. Fonts: Geist Pixel Circle for big numbers, Inter for labels (the site fonts). Assets: /logo-white.svg (Garuda mark) and the garuda.markets wordmark in text.
- Look: black, a faint dot grid, hairline outlined tiles, big pixel-font numbers, a dotted bar chart for daily volume, dotted bars for top markets. A footer reads "Simulated trading on challenge accounts. As of 14 Dec 2026, 10:20 PM SGT".
- Two sizes: 16:9 (1600 x 900) and 1:1 (1200 x 1200), a toggle, drawn at 2x. Chart range toggle: 7 days or 30 days.
- "Download PNG" saves garuda-stats-<date>-<ratio>.png. A "Refresh" button reloads the numbers.
- Card content: hero volume (challenge) with paid and demo split, trades (fills, orders filled, positions opened), wallets (total, new 24h, new 7d, active 24h), accounts (total, active challenges, passed, failed, funded, demo), Squires sold and claimed, top markets, daily volume chart. Funded volume line only if it exists. A tile whose value is null shows "n/a".

## Tests
- API: auth required; volume splits (paid, demo, funded) from real service trades; funded never in challenge; orders filled vs fills; positions opened excludes adds and closes; top markets order and share; daily buckets in SGT incl. a trade just either side of SGT midnight, always 30 days; wallets new/active windows; account counts agree with /admin/overview; squires sold and claimed; response has no wallet or email strings; in-memory and Postgres stores agree.
- Web: formatting helpers (compact USD, counts, n/a, SGT stamp) and the layout input builder.

## Caveats to tell Anthony
- Volume is simulated (paper) notional, not onchain volume.
- Visitor traffic is not in the card: the site does not count visits.
- Active wallets are sign-ins, a floor.
