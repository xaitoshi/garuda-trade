# PRD: Trader funnel stat board

Status: building on `cursor/trader-funnel-stat-board-f2ec`. No new migration.

Requested 2026-12-31 by Anthony: "Use these designs to get inspired on the design of our stat board. I want to see similar view for all the traders who come through as website traffic, wallet connect, demo accounts and eventually free + paid accounts."

Design reference: the attached dash-matrix clip (dark cards, LED/VFD dashes, mint primary, amber drop-off, huge tabular figures). Garuda type: Geist Pixel Circle for hero figures, Inter for labels. No decorative underlines.

## Goal

Add an admin-only trader funnel board to `/admin` as an extension of the existing Share stats card. Leave Share stats, Traffic and the summary tiles in place. Every number is a real aggregate. Counts only: no emails, no wallet addresses, no `payouts.enabled`. A stage with no source is labelled untracked, never filled with invented figures.

## Funnel stages

| Stage | What it counts | Real data source | Tracked today? |
| --- | --- | --- | --- |
| Traffic | Unique visitors in the selected SGT range, plus stored server-log estimates for days before first-party tracking | `page_views` via the first-party beacon (`POST /track/pageview`, migration 026). Same person key as `/admin/traffic` (`peopleBySession`). Days before the first `page_views` day use `traffic_log_estimates.app_visitors` (migration 027). A day that already has `page_views` is never also counted from the estimates. | Yes. Estimates cover about 30 Nov–14 Dec 2026. |
| Wallet connect | Distinct wallets that connected in the range | Union of wallets whose last sign-in falls in the range (`sessions` / `walletActivity`), wallets recorded on a `page_views` row, and wallets that opened a demo, free or paid account in the range. The page-view beacon alone under-counted traders who were already signed in or whose connect was never beaconed. | Yes. No new event table. |
| Demo accounts | Demo challenges created in the range | `challenges` where `tier = 'demo'` (`ChallengeStore.summaries()`, `createdAt`). | Yes. |
| Free accounts | Used free Squire claim-code redemptions in the range | `claim_redemptions` with `status` used (default) on codes with `kind = 'free_squire'`. Discount-code uses are not free accounts. | Yes, when claim codes are configured. Otherwise untracked (`null`). |
| Paid accounts | Accounts opened by fulfilled checkout in the range | `payment_orders` with `status = 'fulfilled'` and `kind = 'challenge'`. Count is `quantity` (default 1), so a multi-account order counts each account. Tiers: Pixel Knight, Squire, Knight, Paladin, Ascended. Revive orders are revenue, not new paid accounts. | Yes, when checkout is configured. Otherwise untracked (`null`). |

Units differ: traffic is visitors; wallet connect is wallets; demo, free and paid are accounts. A wallet with a demo, free or paid account in the range is counted as connected, so wallet connect is at least the number of those account wallets. Step conversion is still shown, with the unit on each stage so the mix is explicit.

Date range: `7d` / `30d` / `90d`, SGT days, same window rule as traffic (`today` and the `days-1` before it).

Device toggle: All / Desktop / Phone. `page_views.device` already stores `mobile` / `tablet` / `desktop`. Phone = `mobile`. Tablet stays in All only. Demo, free and paid have no device column: when a device filter is on, an account counts only if its wallet appeared on a `page_views` row of that device in the range. Accounts with no matching visit are left out of the filtered count and the board says so. All includes every account.

## Gaps

- Wallet connect **is** tracked. No lean event table and no migration 039.
- Device on later stages is inferred from visits, not stored on the account.
- Pre-tracking days add the stored daily `app_visitors` estimates. Those daily uniques are summed, not de-duplicated across days. Desktop and Phone exclude estimates because the logs have no device split. Visits by source stays first-party only: the logs have no referrer. Visit activity uses stored `page_loads` and `app_visitors` on estimate days, drawn as hollow dots.
- `page_views` rows older than 180 days are pruned, so 90d is inside retention.
- If traffic, auth, claim codes or checkout is not configured on this process, that stage is `tracked: false` and `count: null` (shown as untracked), not zero.
- Zero is a real zero when the source is configured and the range is empty.

## Net revenue and the $100K goal

Goal: **$100,000 net revenue**, 1 Dec 2026 00:00 SGT through 31 Mar 2027 23:59:59 SGT.

Net revenue = sum of `amountUsd` on `payment_orders` with `status = 'fulfilled'` (challenge and revive; `amountUsd` is already net of discount codes and points) minus `amountUsd` on orders with `status = 'refunded'`. Pending, expired, and unpaid quotes are excluded. Payouts are not subtracted and are not shown. `payouts.enabled` is never read or returned.

The goal panel compares cumulative net revenue in that window to $100K and to a straight-line pace. An amber "short" pill appears when cumulative net is behind the pace for today (or behind the full goal after the window ends). A growth slider is a labelled projection only; it does not change stored revenue.

## API

`GET /admin/funnel?range=7d|30d|90d&device=all|desktop|phone`

Same admin preHandler as the rest of `/admin` (401 without a token). Response is aggregates only.

```
{
  generatedAt, tz, range, days, device,
  stages: [{ id, label, unit, count, tracked, ofFirstPct, note }],
  steps: [{ from, to, dropPct, keptPct }],
  finishPct, dropOff: { stage, label, dropPct } | null,
  daily: [{ date, visitors, connected, demo, free, paid, revenueUsd }],
  revenue: { goalUsd, windowFrom, windowTo, netUsd, paceUsd, shortUsd, daily[], monthly[] },
  sources: [{ host, sessions, sharePct }],
  directSessions,
  activity: [{ date, views, visitors }],
  notes: string[]
}
```

Reads: `traffic.store.since`, `summaries()`, claim store list, order store list, `walletActivity()`. In-memory cache, 30 seconds, keyed by range and device. No per-tick writes. No new table.

Privacy test: the JSON must not contain a wallet, an email, or the string `payouts`.

## Panels

1. **Trader funnel** (hero). Vertical dash columns Traffic → Wallet connect → Demo → Free → Paid. Stage counts, share of first stage, step drop %. Hero is overall finish % (paid / traffic) when both are tracked, otherwise the last tracked stage. Amber pill for the largest step drop-off. Range selector and device toggle animate the dashes.
2. **Daily new accounts**. Dash area of demo + free + paid per SGT day. 7d/30d/90d follows the board range. Drag across days to sum that span; stats under the chart update.
3. **Revenue vs $100K**. Cumulative net revenue in the goal window, goal line, pace, short pill, growth slider projection.
4. **Visit activity**. Heatmap of dash clusters from daily page views (last 12 weeks, or the selected range if shorter). Streak / Longest / Busiest from real daily view counts.
5. **Visits by source**. Concentric dashed donut from session referrer host (direct when none). Hover a legend row to highlight that slice.

The Share stats card stays first. The funnel board sits directly after it, then the existing Traffic panel and summary tiles stay as they are. `GET /admin/traffic` stays.

## UI rules

- Same language as the Share stats card: black tiles, hairline white borders, Geist Pixel Circle figures, round white/grey dots.
- Charts are grids of discrete dots, not solid fills. Active dots are white (`#f4f4f5`), secondary mid grey, inactive dim grey. No mint, green or amber.
- Drop-off dots are hollow white outlines so they stay distinct in greyscale.
- Pills and toggles are greyscale.
- Hover highlights one segment and dims the rest.
- No underline decoration on words.
- Desktop and mobile: the funnel section has no horizontal overflow.

## Tasks

1. Write this PRD.
2. Add `buildAdminFunnel` and `GET /admin/funnel` with cache and privacy checks.
3. Add lean `listAll` reads on claim codes and orders (no new writes).
4. Build the dash-matrix board and mount it after Share stats, before Traffic.
5. Tests, typecheck, web build.
6. Local demo with clearly fake seed data; screenshots at 1440×900 and 390×844; short interaction video.

## Out of scope

Vercel analytics, live-money flags, env, DNS, Railway, deploy, unrelated pages, emails, wallets, payouts.
