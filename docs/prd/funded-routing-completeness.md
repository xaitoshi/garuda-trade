# PRD: Every funded fill executes on Phoenix

Version 1.0 · 2026-12-08 · Owner: Anthony (garuda.markets)

This document is the spec. It sits on `docs/prd/verifiable-funded.md` and `docs/prd/funded-subaccount-mirror.md`. It does not change payout math, Path to Funded rules, the demo, evaluations, or the A-book hedge (`ROUTING_ENABLED`).

Locked product rule: a funded trader's fill is a fill on a live public Phoenix book. The size and price on the Garuda account are the size and price Phoenix returned.

## 1. Goal

When funded routing is `live`, every fill on a funded account, from every path, is a Phoenix order. The default account mode is `FUNDED_LIVE_ACCOUNT_MODE=main`: orders go to the firm cross account (portfolio 0, subaccount 0), which the delegate can already sign. `subaccount` keeps the isolated-child path. A send that fails does not fall back to a simulated fill.

## Main account mode (default)

- No subaccount registration, parent-to-child sync, or collateral transfer. The server never asks for the owner key.
- After approval the row is `awaiting_activation`. Activate in `/admin` turns trading on. Deposit confirmation is not part of this mode.
- Cross market and limit orders use `buildPlaceMarketOrder` / `buildPlaceLimitOrder` with `traderSubaccountIndex: 0` and `positionAuthority` set to the delegate. The instruction signer is `positionAuthority ?? authority`.
- One Phoenix position per market is shared. If another funded account already holds that market, the new order is refused with `market_occupied`, logged, and shown in `/admin`. Positions are not netted.
- Reduce-only closes, breach closes, daily-lock closes, and engine-triggered stops still send.
- `FUNDED_LIVE_ACCOUNT_MODE=subaccount` restores isolated children, manual deposits, and the deposit-confirmed gate.

When the mode is `dry_run`, every one of those paths writes an audit row for the order that live mode would send, then simulates as it does today. Nothing is signed.

When the mode is `disabled`, and for evaluations and the demo, nothing in this spec runs. Those fills stay in the simulator.

## 2. What is wrong today (commit 5c3c7d6)

`routeOrSimulate` in `packages/api/src/service.ts` (1092–1128) is the only path that talks to Phoenix. `placeOrder` calls it (1204). Everything else fills only in the simulator, including on a funded account with mode `live`.

| Path | Where it fills | File:line on 5c3c7d6 |
| --- | --- | --- |
| Trader market, limit, or stop placed now | Phoenix when mode is `live` (stops and brackets are rejected) | `packages/api/src/service.ts:1092` via `placeOrder` at 1204 |
| Resting limit, stop, or TP/SL that triggers on a later price | Simulator only. `refresh` and the worker both land here | `service.ts:912` (`applySnapshot` → `engine.onBook`), called from `refresh` at 902 and `onMarketUpdate` at 1069 |
| TP/SL child order that crosses as soon as it is attached | Simulator only | `service.ts:993` (limit) and `996` (stop), inside `attachTakeProfits` |
| Breach close-out | Simulator `closeAll`, including a haircut fill the book cannot absorb | `service.ts:1042` |
| Archive flatten (365 days after dormancy) | Simulator `closeAll` | `service.ts:1300` |
| Pass | Cancels resting orders. No fill. A pass is flat already | `service.ts:1038` |
| Admin funded flatten | Already a Phoenix reduce when mode is `live`. Dry run logs and does not write an audit row | `packages/router/src/funded-live.ts:877` |
| Reconcile | Compares the size this process sent with the venue. Drift halts that account. No order is sent | `funded-live.ts:839` |
| Sandbox paper place, paper flatten, paper breach | Simulator on purpose. Not a funded account | `packages/api/src/trading/service.ts:504`, `410`, `546` |
| Trading API flatten of a connected account | Calls `placeOrder`, so it already reaches `routeOrSimulate`. Funded accounts are refused with `funded_api_disabled` before that | `trading/service.ts:667` and the 403 at `591` |
| A-book hedge | Copy of a simulated fill. Skipped when funded-live mode is `live` | `packages/worker/src/server.ts:296` |

Mini-app orders on a funded account stay `403`. This spec does not open that door.

Where each path goes after this change:

| Path | Live | Dry run | Code |
| --- | --- | --- | --- |
| Trader market or limit | Phoenix now | Audit, then simulate | `service.ts:1320` `routeOrSimulate` |
| Trader stop | Rests. Phoenix market when the mark crosses | Audit at placement, then simulate. Trigger audits again | `service.ts:1346`, then `executeResting` at `1141` |
| Resting limit, stop, TP/SL on a price update | Phoenix market. Limit price is the cap | Audit, then `onBook` | `applySnapshot` `913`, called from `refresh` and `onMarketUpdate` |
| Bracket attached to a fill | Children rest, then `executeResting` | Audit each child, then simulate | `attachTakeProfits` `983` |
| Breach | Reduce-only market, one escalation, then halt | Audit, then `closeAll` | `evaluateRisk` `1037` → `closeBook` `1246` |
| Archive | Same close, source `archive` | Audit, then `closeAll` | `sweepLifecycle` → `closeBook` |
| Admin flatten | Phoenix reduce, unchanged | Audit row, no `place` | `funded-live.ts:953` |
| Reconcile | Halt. Optional reduce of excess venue size | No-op | `funded-live.ts:878`, cut at `862` |
| Sandbox paper, eval, demo | Unchanged simulator | Unchanged | `fundedPhase` `1105` returns `sim` |

## 3. Design

### 3.1 One gateway

Every fill path in the table above that belongs to a funded account calls one gateway in `ChallengeService`. The gateway reads the mode once:

| Mode | What the gateway does |
| --- | --- |
| `sim` (disabled, evaluation, demo, or no router) | The existing engine call. No audit, no venue. |
| `dry_run` | `recordDryRun` for the order live mode would send, then the existing engine call. |
| `live` | Send to Phoenix. Apply only the returned size and price. Never walk the book for that fill. |

Direct `placeOrder` of a market or a limit still sends immediately, as it does now. The venue response is the fill.

### 3.2 Resting and conditional orders

Phoenix, as this repo builds orders, has `buildPlaceMarketOrder` and `buildPlaceLimitOrder`. It has no stop or trigger builder. See the open question in section 8.

Chosen behavior:

- A stop placed in `live` mode rests in our engine. It is not sent yet, and it is not rejected.
- A bracket (take-profit limit and stop-loss stop) is accepted in `live` mode. The children rest in our engine. They are not simulated fills.
- When a later book update would trigger that order (stop: the mark crosses the trigger; limit: the book crosses the limit), the gateway sends a **market** order. A triggered limit uses the limit price as the market's price cap, so the send cannot rest on Phoenix and cannot fill through the trader's price. A triggered stop uses the existing slippage cap around the mark.
- The account fill is the Phoenix size and price (`fillResting` on the resting order). A partial Phoenix size fills that much. A stop does not rest again after it triggers; the unfilled tail is dropped, matching the engine. A limit keeps the unfilled tail resting when the gate did not trim it.
- The leverage gate still runs before the send. A trim cancels the refused tail. Reduce-only orders are not trimmed.
- An entry trigger that Phoenix rejects is cancelled. No simulated fill.
- A reduce-only trigger (TP, SL, or a reduce-only stop) that Phoenix rejects stays open so the next tick retries with the same idempotency key, and the account is halted. Reduces are still allowed while halted, so the retry can send.

Dry run writes the audit row for that market order, then `onBook` simulates as today. The simulated price can differ from the order we would have sent. That is the same split `placeOrder` already has in dry run.

### 3.3 Breach and archive closes

`closeAll` stays the simulator path. In `live` mode the gateway does not call it.

For each open position:

1. Cancel resting intents locally. They were never on Phoenix.
2. Send a reduce-only market for the full size. Client order id `breach_<challenge>_<symbol>_a` or `archive_<challenge>_<symbol>_a`.
3. Apply only the returned size, marked `forced`.
4. If the position is still open, send one escalation order with id `…_esc` (covers a partial fill and a failed first send). `submit` already retries a transient venue error up to `FUNDED_LIVE_RETRIES` (default 3) inside each send.
5. If the position is still open, halt that account and leave the position. Do not invent a haircut fill.

Dry run audits the `_a` order per position, then `closeAll` runs.

### 3.4 Partial fills

The router records the **filled** size on the subaccount book, not the requested size, when those differ. The devnet sender still reports the requested size and the price cap (it does not read a fill out of the transaction). The gateway applies whatever `size` the venue returns, capped at the size we asked for. Reconcile is the backstop when the chain filled less than that report.

### 3.5 Failure

| Situation | Result |
| --- | --- |
| Trader market or limit, venue rejects | Order rejected. Account unchanged. Same as today. |
| Entry trigger, venue rejects | Resting order cancelled. Account unchanged. |
| Reduce-only trigger, venue rejects | Order stays. Account halted. Next tick retries the same key. |
| Breach or archive close still open after the escalation send | Account halted. Position stays. No simulated close. |
| Transient venue error | Up to 3 tries inside `submit`, same client order id. A `VenueError` with `retryable: false` does not retry. |

### 3.6 Idempotency keys

| Path | Key |
| --- | --- |
| Trader place | The `Idempotency-Key`, or `auto_<challenge>_<seq>` |
| Trigger | `trig_<orderId>_<remaining in millionths>` so a retry of the same unfilled trigger reuses the key, and a later partial uses a new one |
| Breach / archive | `breach_\|archive_<challenge>_<symbol>_a` then `_esc` |
| Admin flatten | `flatten_<challenge>_<symbol>_<ts>` (unchanged) |
| Auto-correct | `correct_<challenge>_<symbol>_<expected millionths>_<actual millionths>` |

The same key and a stored `sent` row returns the first fill and does not send again.

### 3.7 Reconcile auto-correct

`FUNDED_LIVE_AUTO_CORRECT` defaults **off**. Only the exact string `true` turns it on. `1` and `yes` do not.

Off: drift still halts that account only, logs, and writes no order. This stays the default.

On, and only in `live`: for each drifted symbol the router may send one reduce-only market that cuts **excess** venue exposure toward the size this process has recorded.

- Venue larger than our book, same sign: sell or buy the difference, reduce-only.
- Venue on the opposite side: reduce-only flatten toward zero. Do not cross through to our book.
- Venue smaller than our book: do **not** add exposure. Log `would_increase`. The account stays halted.

The corrective order does not rewrite the trader's fills. After a send, the tracked size is put back to the pre-drift expected size so a partial cut cannot forget the trader's position. The halt is not cleared. Anthony resumes the account by hand after the next clean reconcile.

### 3.8 Flags

No default changes.

| Flag | Default | This spec |
| --- | --- | --- |
| `FUNDED_LIVE_ROUTING` | off | unchanged |
| `FUNDED_LIVE_DRY_RUN` | on once routing is on | unchanged |
| `FUNDED_SUBACCOUNT_FUNDING` | off | unchanged |
| `GARUDA_FUNDED_MAINNET` | off | unchanged |
| `ROUTING_ENABLED` | off | unchanged |
| `FUNDED_LIVE_AUTO_CORRECT` | off | new |

### 3.9 Out of scope

- Native Phoenix trigger orders. Not built. Section 8.
- Parsing the real fill out of a devnet transaction. The sender's full-size report stays.
- Sandbox paper accounts.
- Letting the mini app place funded orders.
- Mainnet calls from tests or from this environment.

## 4. Acceptance

- [ ] This file exists.
- [ ] Flag defaults are unchanged. `FUNDED_LIVE_AUTO_CORRECT` is off unless it is exactly `true`.
- [ ] A funded market order in `live` mode still fills at the venue price. An evaluation order and a demo order do not call the venue.
- [ ] A funded stop in `live` mode rests, sends a reduce-only or opening market only when the mark crosses, and the account fill is the venue price and size. A failed entry trigger does not simulate. A failed reduce-only trigger halts the account and does not simulate.
- [ ] A funded bracket is accepted in `live` mode. The take-profit, once the book crosses, is a Phoenix market with the limit as the price cap.
- [ ] A breach and an archive flatten in `live` mode send a reduce-only market. The account does not show a simulator haircut fill. A venue failure leaves the position and halts the account. The escalation key is used when the first send leaves a position.
- [ ] A partial venue size becomes a partial account fill. The router's book stores the filled size.
- [ ] Dry run writes an audit row for a resting trigger, a breach close, an archive close, and an admin flatten, and does not call `place`.
- [ ] Reconcile with the auto-correct flag off does not send. With the flag on it reduces excess venue size and does not add exposure. The other account is not halted.
- [ ] Tests use `MockFundedVenue` or an in-process port. No mainnet URL is called.
- [ ] Funded mini-app orders still return 403.

## 5. Task list

1. Write this PRD.
2. Add `FUNDED_LIVE_AUTO_CORRECT` (default off) and reconcile auto-correct that only reduces excess venue exposure. Remember partial fills at the filled size.
3. Add the gateway helpers: trigger detection, idempotency keys, and close keys.
4. Route resting triggers, TP/SL attachment, breach closes, and archive flattens through the gateway. Keep the simulator for `sim` and, after the audit row, for `dry_run`.
5. Accept live stops and brackets as resting intents. Keep market and limit placement as an immediate Phoenix send.
6. Write dry-run audit rows from admin flatten.
7. Tests listed in section 4, on the mock venue and the API rig.
8. Leave the founder checklist as Anthony-only. Do not flip a flag.

## 6a. Manual deposits and a manual activation (Anthony only)

The process never moves USDC. There is no transfer from subaccount 0 to a child. `FUNDED_SUBACCOUNT_FUNDING` is ignored. If it is set, the process logs one warning and does nothing with it. The Phoenix web app does not move collateral between subaccounts. Anthony funds a child with the Phoenix CLI, as the firm authority:

```
transfer <usd> --from 0 --to <index>
```

`<usd>` is the account size. `<index>` is the subaccount index on `/admin` (1–255). Index 0 is the platform treasury he onboarded in the Phoenix UI. This process never creates index 0.

Phoenix isolated subaccounts stop at index 255, and each one holds one position (`max_positions = 1`). The allocation is one subaccount per funded account, indexes 1 through 255, not one per market. A second open market on that account is rejected (`isolated_one_position`). When the book is flat, the same subaccount can switch markets. That is one manual deposit per trader, and at most 255 funded accounts. A per-market subaccount would multiply the deposits and burn the 255 indexes. The cross-margin parent (index 0) stays the treasury shared by the firm, not a trader. The old `subaccountIndex(challengeId, symbol)` hash is not used for allocation.

| Status | Meaning | Trading |
| --- | --- | --- |
| `awaiting_registration` | Index reserved. Live register has not succeeded. | Off |
| `awaiting_deposit` | Isolated subaccount is registered. Collateral is still short of the account size. | Off |
| `deposit_confirmed` | A reconcile saw collateral at or above the account size, within $1. | Off |
| `funded` | Anthony clicked Activate. `activated_at` and `activated_by` are set. | On |
| `paused` | Anthony clicked Deactivate. Positions stay. | New exposure off. Reduce-only closes still send. |

Reconcile reads each subaccount's collateral from the venue snapshot. Crossing the line sets `deposit_confirmed`. It does not activate the account and it does not write a fill.

Until the status is `funded`, a live order is rejected with `funded_not_activated`. The trader sees "Your funded account is being set up". Nothing is simulated in place of that order. Dry run and disabled mode still simulate, as they do today.

A paused account rejects an increase with `funded_paused` and still accepts a reduce-only close.

`/admin` lists each subaccount with its index, challenge id, required USD, collateral, status, and the Phoenix trader-account address (the PDA of the firm authority, portfolio 0, and that subaccount index). That address is the deposit target. It is returned only on the admin API. It is not written to the log. No trader wallet is logged.

Activate is enabled only for `deposit_confirmed`. Deactivate is enabled only for `funded`. Resume from a pause does not need a new deposit.

## 6b. Approval is always manual

`GARUDA_FUNDED_REVIEW=auto` does not approve a claim. There is no auto-approve path.

Settings live in `review_settings` (memory when there is no database):

| Setting | Default | Effect |
| --- | --- | --- |
| Minimum review hours | 24 | Approve returns `review_period` until `claimedAt` plus this many hours. The button stays disabled and shows a countdown. |
| Review target text | `1–3 business days` | Shown to the trader while the claim is under review. |
| Claims paused | off | New claims return `claims_paused`. A claim already in review can still be decided. |

`/admin` Claims / Approvals shows the queue: trader label truncated to four and four characters, tier, size, pass time, days in review, closed PnL, drawdown used, best-day share, trading days, trade count, and a link to that account's terminal. Reject stores a reason and the trader sees it. After approval the row shows the subaccount status from section 6a.

The trader's claim reads: under review, approved and being set up, funded, or rejected with the reason.

## 6. Founder go-live checklist (Anthony only)

Carried from `docs/prd/funded-subaccount-mirror.md` section 12. Nobody but Anthony turns these on. This environment does not.

1. Onboard the platform wallet at Phoenix (cross account, portfolio 0, subaccount 0) and fund it with USDC. The balance has to cover the sum of live account sizes, plus losses and fees. This repo does not create that account and does not hold the owner key in git.
2. Put SOL on the signer for fees. Set `FUNDED_FIRM_AUTHORITY` to the firm wallet pubkey. Dry run will not start without it. Set `FUNDED_FIRM_SIGNER_KEYPAIR` to a 64-byte JSON array, or to a path of a file that contains that array (a path is anything that does not start with `[`). The value is never logged. If that key is a delegate rather than the authority, `DelegateTrader` has to be set on the parent first so `buildSyncParentToChild` copies it. This process never transfers USDC. `FUNDED_SUBACCOUNT_FUNDING` is ignored.
3. Set a paid mainnet RPC on `FUNDED_LIVE_RPC_URL`. That variable is the trading RPC. If it is unset on mainnet, the process falls back to the public mainnet RPC and logs a loud warning. Public RPC drops transactions.
4. Choose the four caps. The defaults (10k per order, 50k per account, 250k total, 5x) will reject a full-size 25x FX order. Raise them on purpose.
5. Turn on `FUNDED_LIVE_ROUTING=true` and `GARUDA_FUNDED_MAINNET=true` with `FUNDED_LIVE_CLUSTER=mainnet` and `FUNDED_LIVE_API_URL=https://perp-api.phoenix.trade`. Leave `FUNDED_LIVE_DRY_RUN` unset so it stays a dry run. Leave `FUNDED_LIVE_AUTO_CORRECT` unset. Read the `[funded-live] dry_run … sub=` lines, including stops, brackets, and a scripted breach on a devnet account before any mainnet send.
6. Approve a claim yourself from `/admin` after the review hours. In main mode the row shows `awaiting_activation` on the firm cross account. Click Activate. No subaccount deposit is required. In subaccount mode the row shows `awaiting_deposit` until reconcile confirms the manual deposit, then Activate. Trading stays off until that click. Pause later from the same row if you need to stop new orders without closing the position.
7. Set `FUNDED_LIVE_DRY_RUN=false` and restart. Watch the first signatures and per-account drift. A breach, an archive, a stop, and a take-profit must show a Phoenix signature. A simulator fill on a funded account in this mode is a bug.
8. To stop: `POST /admin/funded-live/halt`, or `FUNDED_LIVE_KILL=true` and restart. Flatten only by clicking Flatten. To stop the process from sending at all, unset `FUNDED_LIVE_ROUTING` and restart. Close anything still open on Phoenix with the platform wallet if the process is gone.
9. Auto-correct stays off until Anthony has watched real drift. Turning it on only cuts excess venue size. It does not add exposure and it does not resume a halted account.

## 7. How this was tested

`pnpm test` on this branch. The suite uses `MockFundedVenue` and the in-memory API port. No mainnet host is contacted. `GARUDA_FUNDED_MAINNET` stays unset, and the existing guard still throws on `perp-api.phoenix.trade` and on `FUNDED_LIVE_CLUSTER=mainnet` without that flag.

## 8. Open questions for Anthony

1. **Native Phoenix triggers versus engine-triggered markets.** This build triggers stops and resting limits in our engine, then sends a market (price-capped for limits). That keeps the account fill equal to the submit response, which is the only fill report the sender has. If Phoenix exposes a trigger or stop order we should place natively, the resting order would live on the book and we would need a fill stream before the account could show it. Which one do you want as the long-term path?
2. **Reading the real fill.** `DevnetPhoenixVenue.place` returns the requested size and the price cap, not a fill decoded from the transaction. Partial fills are handled when a venue reports a smaller size (the mock does). Should the devnet sender learn the filled size before mainnet, or is reconcile plus the auto-correct flag enough until then?
3. **Auto-correct adding size.** The flag never sends an order that increases venue exposure. If the venue is short of our book, the account stays halted for a human. Do you want a second flag later that is allowed to add, or is halt-and-wait the rule?
