# PRD: One Phoenix subaccount per funded account

Version 1.0 · 2026-12-02 · Owner: Anthony (garuda.markets)

This document is the spec. The code that follows it is the funded-live router (`packages/router/src/funded-live.ts`), the Phoenix sender (`packages/router/src/devnet-venue.ts`), migration `016_funded_subaccounts.sql`, and the `/admin` and `/verify` copy.

It does not change payout math, Path to Funded rules, or `ROUTING_ENABLED` (the A-book copy in `docs/phoenix-routing.md`).

## 1. What Phoenix actually supports

Sources, read 2026-12-02:

- [Phoenix accounts](https://docs.phoenix.trade/phoenix/collateral-and-accounts/accounts)
- [Rise SDK accounts](https://docs.phoenix.trade/sdk/accounts)
- `@ellipsis-labs/rise` 0.7.4 (the version already in this repo): `PlaceIsolatedMarketOrderRequest` has no `traderSubaccountIndex`. `ClientPlaceOrderInput` does. The client builders are `buildRegisterTrader`, `buildSyncParentToChild`, `buildTransferCollateral`, `buildPlaceMarketOrder`, and `buildPlaceLimitOrder`.

A trader account is a PDA of `(authority, portfolio_index, subaccount_index)`. In the SDK those indexes are `traderPdaIndex` and `traderSubaccountIndex`.

| Key | What it is | What Garuda can use |
| --- | --- | --- |
| `portfolio_index` / `traderPdaIndex` | Separate collateral and risk. This is the real isolation boundary for many positions. | **0 only.** With exchange gating on, a non-zero PDA index cannot be activated. Docs say multiple portfolios are future work. |
| `subaccount_index = 0` | Cross margin. Up to 128 positions, one shared collateral pool. Created by trader onboarding. | The **platform treasury**. USDC sits here. It is not a funded trader. |
| `subaccount_index > 0` | Isolated. `max_positions = 1`. Collateral is moved from the parent cross account with `TransferCollateral` (`1 USDC = 1_000_000` native units). Losses stay in the child. | **One per funded Garuda account.** |

`placeIsolatedMarketOrder` (what the devnet sender used before this PRD) does not take a subaccount index. The server picks a child and, by default, sweeps collateral back to the parent. That cannot be "this trader's subaccount." Orders in this spec are built with `buildPlaceMarketOrder` / `buildPlaceLimitOrder` and an explicit `traderSubaccountIndex`. They do not append `TransferCollateralChildToParent`, so the account size stays on the child.

Each child has its own `position_authority`. `buildSyncParentToChild` copies the parent's authority and fees onto the child. A position authority can trade. It cannot withdraw to a wallet. `DelegateTrader` is per account and is signed by the authority.

## 2. Goal

On mainnet, each funded Garuda account mirrors onto one Phoenix isolated subaccount under the platform authority (`traderPdaIndex = 0`, `traderSubaccountIndex >= 1`). The Phoenix fill is the account's fill. A send failure rejects the order. Drift halts only that account.

Evaluations, the demo, and every account while funded routing is off stay simulated.

## 3. Safe defaults

All four must be exactly the string `true` (after trim, case-insensitive) to leave the safe state. `1` and `yes` do not count for the three new flags. `FUNDED_LIVE_ROUTING` keeps its existing `true` / `1` check.

| Flag | Default | Effect when unset |
| --- | --- | --- |
| `FUNDED_LIVE_ROUTING` | off | No routing. Simulated fills. |
| `FUNDED_LIVE_DRY_RUN` | on, until `false` or `0` | Audit row plus a built order in the log. Nothing is signed or sent. |
| `FUNDED_SUBACCOUNT_FUNDING` | ignored | The process never moves USDC. A set flag logs one warning and does nothing. Anthony funds each subaccount by hand. |
| `GARUDA_FUNDED_MAINNET` | off | Mainnet RPC, `FUNDED_LIVE_CLUSTER=mainnet`, and `perp-api.phoenix.trade` throw before a client exists. |
| `FUNDED_LIVE_KILL` | off | When `true`, new exposure is halted and `/admin` resume is refused until the process is restarted without the flag. |

Dry run on mainnet is allowed once `GARUDA_FUNDED_MAINNET=true`. It may build the Phoenix instructions (a read of market metadata) and logs the order per subaccount. It does not sign and does not send. The signing client is constructed only when routing is on, dry run is off, and a signer and API URL exist.

## 4. Subaccount lifecycle

On `/admin` Approve (`reviewClaim`):

1. Open the funded account exactly as today (same size, same rules).
2. Allocate the next free `subaccount_index` in `1…255` under `traderPdaIndex = 0`. Phoenix isolated accounts stop at 255, and the address seed is one byte. Index 0 is the treasury and is never allocated. One subaccount per funded account, one open market. When 255 is full, allocation fails with a clear error. Not a hash of the symbol.
3. Insert the row (migration 016).
4. If the mode is `live` and a venue exists, register the child (`buildRegisterTrader` isolated + `buildSyncParentToChild`) when it is not already on chain.
5. If the mode is `live`, register the child (`buildRegisterTrader` isolated + `buildSyncParentToChild`) when it is not already on chain. Status becomes `awaiting_deposit`. The process does not call `fundSubaccount`.
6. Collateral is whatever Anthony sends. Reconcile sets `deposit_confirmed` when collateral is at least the account size, within $1. Trading stays off until he clicks Activate, which sets `funded` plus `activated_at` and `activated_by`. See `docs/prd/funded-routing-completeness.md` section 6a.

A venue error does not roll back the funded account. The row keeps the error string. Fund retries the register and the transfer. No second signer is ever attached: if Phoenix asks for a key this process does not hold, the send is refused.

The parent cross account is not created here. It has to exist already, or register fails and the row stays `awaiting_registration`. USDC is not transferred by this process.

## 5. Orders

Funded accounts only. Evaluations never enter this path.

| Mode | Market, limit, close (reduce-only) | Stop, bracket TP/SL |
| --- | --- | --- |
| disabled | Simulated, as today | Simulated |
| dry_run | Simulated, and the order that would be sent is built and logged with the subaccount index | Simulated |
| live | Sent to that account's subaccount. The venue price and size are the fill. Failure rejects. No simulated fallback. | Rejected (`live_routing_stop_unsupported`, `live_routing_bracket_unsupported`) |

Close is a reduce-only market or limit on the same subaccount. The terminal already sends those through `placeOrder`.

**One open market.** An isolated subaccount holds one position. A second symbol, while another symbol is open, is rejected with `isolated_one_position`. The same symbol can be increased, reduced, or flipped. After the book is flat, another symbol may use the same subaccount.

**Caps, increases only. Reduces still send.** Over the cap rejects. Nothing is clipped.

| Env | Default | Reject reason |
| --- | --- | --- |
| `FUNDED_LIVE_MAX_ORDER_NOTIONAL_USD` | 10_000 | `order_notional_limit` |
| `FUNDED_LIVE_MAX_ACCOUNT_NOTIONAL_USD` | 50_000 | `account_notional_limit` |
| `FUNDED_LIVE_MAX_GLOBAL_NOTIONAL_USD` | 250_000 | `global_notional_limit` |
| `FUNDED_LIVE_MAX_LEVERAGE` | 5 | `leverage_limit` |

Leverage is post-trade notional divided by the funded size, or by venue collateral when that balance is lower. The sim book still enforces the published rulebook leverage. This cap is stricter on purpose. A 25x FX order is rejected live until the founder raises the env value.

Daily loss caps are unchanged (`FUNDED_LIVE_MAX_ACCOUNT_LOSS_USD` 1_500, `FUNDED_LIVE_MAX_GLOBAL_LOSS_USD` 5_000).

Idempotency and the three retries for a transient venue error are unchanged.

## 6. Halt, flatten, drift

| Control | What it does |
| --- | --- |
| `FUNDED_LIVE_KILL=true` | Halts every funded account's new exposure. Resume from `/admin` throws. Reduces still send. |
| `POST /admin/funded-live/halt` and `/resume` | The same global halt, persisted. Resume works only when the env kill is off. |
| `POST /admin/funded-live/accounts/:id/halt` and `/resume` | That account only. |
| `POST /admin/funded-live/flatten` | Reduce-only orders that flatten each subaccount. **Only when an admin clicks.** Halt does not flatten. Dry run logs the orders and sends nothing. |
| Reconcile | Compares each subaccount's Phoenix position to the size this process sent. Drift sets that account's halt and is logged. It does not write a fill and does not halt the other accounts. |

`POST /admin/funded-live/reconcile` runs it now. While the mode is `live`, the server also runs it on `FUNDED_LIVE_RECONCILE_MS` (default 60s).

## 7. Admin and verify

`/admin` lists every funded subaccount: index, status, required USD, collateral, the Phoenix deposit address, open positions, last reconcile, drift, error. Activate (only when `deposit_confirmed`), Deactivate (only when `funded`), Halt, and Resume are per row. There is no Fund button. Global halt, resume, and flatten sit above the table. Copy does not say orders are live while the mode is dry run or disabled. The deposit address is admin-only. It is not logged.

`/verify` adds one sentence:

- Mode `live` or `live:halted`: "Each funded account's trades execute on that trader's own Phoenix subaccount under the platform authority."
- Anything else: "Rolling out. Funded trades are still simulated. …" The page does not claim mainnet execution that is not on.

No wallet and no email in the funded-live log or the new table.

## 8. Data

Migration `016_funded_subaccounts.sql` (not pg-only; runs on pg-mem and Postgres):

- `funded_subaccounts`: `challenge_id` PK, `subaccount_index`, `trader_pda_index` (0), `status`, `onchain`, `account_size_usd`, `collateral_usd`, `halted`, `drift`, `drift_detail`, `error`, `last_reconcile_at`, timestamps. Unique `(trader_pda_index, subaccount_index)`.
- `funded_subaccount_positions`: `(challenge_id, symbol)` PK, signed size, price.

`funded_live_orders` is unchanged. `ROUTING_*` tables are unchanged.

## 9. What this VM and this repo must not do

- No real order and no USDC transfer from this environment. Tests use `MockFundedVenue`. The signing client is not constructed in tests.
- No keypair in git. The signer stays in `FUNDED_FIRM_SIGNER_KEYPAIR` and is removed from `process.env` after read.
- No change to `quotePayout`, the sweep, or the pass rules.
- No change to `ROUTING_ENABLED` or the A-book router. A live funded fill still skips the A-book hook so it is not sent twice.

## 10. Acceptance

- [ ] This file exists.
- [ ] Defaults: routing off, dry run on once routing is on, funding off, mainnet off. `GARUDA_FUNDED_MAINNET` unset still throws on `perp-api.phoenix.trade` and on `FUNDED_LIVE_CLUSTER=mainnet`.
- [ ] Approve allocates one subaccount per funded account. Two accounts get two indexes. Two symbols on one account share the index, and the second symbol is rejected while the first is open.
- [ ] Live orders hit that index. Dry run, including a mainnet config, calls preview or logs the order and does not call `place` or `fund`.
- [ ] Order, account, total, and leverage caps reject. The kill switch and a per-account halt block increases and still allow reduces. Flatten sends only when called.
- [ ] Drift on one subaccount halts that account and leaves the other account able to add.
- [ ] `/verify` says "Rolling out" unless the mode is live.
- [ ] Payout quote still resets equity to the account size.

## 11. Deploy (VPS, pm2 `garuda-api`)

The host is the one in `scripts/ops/deploy-vps.sh`: code in `/opt/garuda`, secrets in `/opt/garuda/.env` and `/opt/garuda/.keys` (the deploy script does not overwrite them), pm2 app `garuda-api` on `127.0.0.1:4500`, nginx in front.

1. Land this branch on the production checkout. Do not put a signer, a treasury key, or `GARUDA_FUNDED_MAINNET` in the repo.
2. Deploy with `scripts/ops/deploy-vps.sh`, or on the VPS: update `/opt/garuda`, `corepack pnpm@10.34.6 install --frozen-lockfile`, `pm2 restart garuda-api`.
3. Migrations run when the API boots. `016_funded_subaccounts` creates the two tables. Confirm with `curl -fsS 127.0.0.1:4500/health`.
4. Leave the flags at the defaults in section 3. `GET /admin/funded-live` should show routing disabled or dry run, `fundingEnabled: false`, `mainnet: false`, `killSwitch: false`.
5. Approving a graduation now reserves a row. It does not move USDC and does not send an order.

## 12. What the founder has to do before mainnet sends

1. Onboard the platform wallet at Phoenix (cross account, portfolio 0, subaccount 0) and fund it with USDC. The balance has to cover the sum of live account sizes, plus losses and fees. This repo does not create that account and does not hold the owner key in git.
2. Put SOL on the signer for fees. Set `FUNDED_FIRM_AUTHORITY` to the platform pubkey. Set `FUNDED_FIRM_SIGNER_KEYPAIR` to a 64-byte JSON array. If that key is a delegate rather than the authority, `DelegateTrader` has to be set on the parent first so `buildSyncParentToChild` copies it. A register the delegate cannot sign is refused, and the row stays `awaiting_registration`. Anthony funds the subaccount himself.
3. Set a paid mainnet RPC on `FUNDED_LIVE_RPC_URL`. Public RPC drops transactions.
4. Choose the four caps. The defaults (10k per order, 50k per account, 250k total, 5x) will reject a full-size 25x FX order. Raise them on purpose.
5. Turn on `FUNDED_LIVE_ROUTING=true` and `GARUDA_FUNDED_MAINNET=true` with `FUNDED_LIVE_CLUSTER=mainnet` and `FUNDED_LIVE_API_URL=https://perp-api.phoenix.trade`. Leave `FUNDED_LIVE_DRY_RUN` unset so it stays a dry run. Read the `[funded-live] dry_run … sub=` lines.
6. Do not set `FUNDED_SUBACCOUNT_FUNDING`. It is ignored. Fund each subaccount yourself at the deposit address on `/admin`, wait until the status is `deposit_confirmed`, then click Activate. See `docs/prd/funded-routing-completeness.md` section 6a.
7. Set `FUNDED_LIVE_DRY_RUN=false` and restart. Watch the first signatures and per-account drift.
8. To stop: `POST /admin/funded-live/halt`, or `FUNDED_LIVE_KILL=true` and restart. Flatten only by clicking Flatten. To stop the process from sending at all, unset `FUNDED_LIVE_ROUTING` and restart. Close anything still open on Phoenix with the platform wallet if the process is gone.

## 13. Task breakdown

1. Write this PRD.
2. Migration 016 and the store (memory + Postgres).
3. Router: assign, per-subaccount routing, caps, leverage, one-position limit, kill switch, per-account drift, flatten, dry-run build without send, mainnet guard.
4. Phoenix sender: register, fund, and place on `traderSubaccountIndex`, with a preview mode that does not sign.
5. Approve hook, admin routes, `/admin` table, `/verify` sentence.
6. Mock-venue tests listed in section 10.
