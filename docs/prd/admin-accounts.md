# PRD: Admin accounts table and account detail

Follows docs/prd/admin-active-challenges.md. Requested 2026-12-14 by Anthony: "I want to be able to check their positions and their status" (challenge accounts, on the admin dashboard). Confirmed shape: a table where the whole row is clickable and opens a detail page, with a back link to the table.

## Goal
From /admin, see every live challenge account with its status and risk numbers, and open one to see its open positions and recent trades.

## API (read-only, admin auth: same bearer token / allowlisted wallet as the other /admin routes)
- `GET /admin/accounts` query: `scope` (`live` default | `all`), `stage` (evaluation|funded), `status` (active|passed|wounded), `tier`, `sort`, `dir` (asc|desc), `page` (from 1), `pageSize` (default 25, max 100).
  - Default scope `live` = non-demo, not archived, and (funded OR evaluation+active). Any of stage/status/tier overrides the scope (absent = any).
  - Returns `{ total, page, pageSize, accounts[] }`. No writes, no market refresh (uses the marks the server already holds).
- `GET /admin/accounts/:id` returns the row plus rule metrics, open positions, open orders, recent fills, closed trades. 404 for an unknown id.
- Wallets are shortened (first 4 + last 4). Never returns payouts fields.

## Row
id (short + full), wallet (short), tier, stage, status, lifecycle, `statusLabel` (Active, Passed, Failed, Funded, Dormant, Archived), `openedVia` (paid | claim_code (+ code) | demo | revive | graduation), start balance, equity, PnL %, daily used % and limit USD, max-drawdown used % and limit USD, profit-target progress (closed balance, evaluation only), open position count, created at, last trade at.

## Detail
Status and rule metrics (daily, drawdown, buffer to breach floor, target), account money (balance, realized, unrealized, fees, funding), open positions (market, side, size, entry, mark, unrealized PnL, notional, leverage, leverage cap), open orders, last 20 fills, closed trades (fills that closed exposure). The simulation has no liquidation price: the breach floor (equity) is shown instead.

## Web
- Table section "Accounts" on /admin with filters (scope, stage, status, tier), sortable headers, pagination. Whole row clickable (and keyboard: Enter), opens `/admin/accounts/:id`.
- `/admin/accounts/:id` detail page with "Back to accounts" link to /admin. Token comes from the tab's session storage, same as /admin.

## Tasks
- T1 PRD. T2 API module + routes. T3 API tests incl. auth. T4 Web table. T5 Web detail route. T6 suite, typecheck, build, screenshots. T7 push; no deploy.
