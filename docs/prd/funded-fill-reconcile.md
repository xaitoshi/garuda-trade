# PRD: Funded fills match Phoenix, and limits stay pending until they fill

Version 1.0 · 2027-01-01 · Status: spec, then build on `cursor/funded-fill-reconcile-67c0` off `8524da4`.

This sits on `docs/prd/funded-routing-completeness.md`. It does not change payout math, Path to Funded rules, daily-loss (3% soft lock), max drawdown (6%), or the funded-live caps (`FUNDED_LIVE_MAX_ORDER_NOTIONAL_USD` and the rest). Flag defaults stay as they are. This environment does not send a mainnet order.

## 1. Problem

The first funded trader (`ch_c5dd514c`, BTC) showed three bugs on the live path. Routing is still in dry run (`FUNDED_LIVE_DRY_RUN` unset / true). These have to be fixed before `FUNDED_LIVE_DRY_RUN=false`.

1. **Fill accounting.** `DevnetPhoenixVenue.place()` (the mainnet sender built in `packages/worker/src/server.ts`) returns the requested size and the limit / price cap. It does not read the execution. A partial IOC, a zero fill, or a fill away from the cap is booked as a full fill at the cap.
2. **Resting limits.** In live mode a trader limit, including a reduce-only take-profit, is sent to Phoenix immediately as a resting limit and treated as fully filled. Garuda marks the position closed while the Phoenix order is still on the book.
3. **Dry-run log.** Placing a stop-loss writes a `[funded-live] dry_run` line and a `funded_live_orders` row for an immediate reduce-only market. Live mode rests the stop until the mark crosses, then `executeResting` sends the market. Dry run must log the same order, at the same time, with the same type.

Reconcile today compares the size this process recorded from its own sends with Phoenix. It does not compare the Garuda challenge position. A send that booked the requested size can match the router book and still disagree with the trader account, and dry run does not reconcile at all.

## 2. Design

### 2.1 Read the real fill

After the transaction confirms, `place()` reads Phoenix trade history for that signature (`GET /v1/trader/{authority}/trades-history`). Matching rows for the symbol and subaccount give filled size, volume-weighted average price, and fees.

If history has not indexed yet, the sender retries a few times, then falls back to market fills filtered by the same signature, then to the position delta on the trader snapshot. Size comes from the fills when they exist, otherwise from the absolute position change. A confirmed send with no fill and no position change is a zero fill.

The gateway books only that size and price. A market IOC may fill less than requested (`minBaseUnitsToFill = 0`); the unfilled remainder is cancelled on Phoenix and is not booked on Garuda. Trader fees stay on the published Garuda schedule. Phoenix fees are logged when the history row has them. They are firm-side.

A confirmed send never throws back into `submit()`'s retry loop. A retry would place a second order: Phoenix `clientOrderId` on the packet is still 0.

### 2.2 Limits rest on Garuda

Two designs were available:

| Design | What happens | Shared main account |
| --- | --- | --- |
| Rest the limit on Phoenix and reconcile fills | Needs a fill stream or poller, cancel/modify on Phoenix, and occupancy rules for an unfilled order | A resting order is invisible to `market_occupied`, which keys off positions. Two funded accounts could rest on the same market. A fill on one account would move the shared position under the other. |
| Rest the limit on Garuda. When the book crosses, send a price-capped IOC market, same as a triggered stop | Fill is known when the send returns. Cancel and modify stay local because nothing is on Phoenix yet | Occupancy is checked at send time. An unfilled limit does not sit on the shared book. |

**Chosen: rest on Garuda, send IOC when the book crosses.** It is the safer, simpler path for one shared firm account. Stops already work this way. `docs/prd/funded-routing-completeness.md` already sends a triggered take-profit as a price-capped market. This change makes a trader-placed limit do the same.

Live behavior:

- Market: send IOC now. Book the Phoenix size and average price. Zero fill rejects with `venue_no_fill` and leaves the position unchanged.
- Limit or stop: rest on Garuda. Do not send yet.
- When the book crosses a resting limit, or the mark crosses a stop, `executeResting` sends a market. A limit uses the trader's price as the IOC cap.
- Partial IOC on a limit fills that much and leaves the rest working, unless the leverage gate trimmed it. A stop drops the unfilled tail, matching the engine.
- Cancel on Garuda cancels the local rest. There is no Phoenix order to cancel. The same is true of a replace: the old rest is gone before a new one is accepted.
- A successful IOC that fills nothing leaves a resting limit open so the next cross can try again. A reduce-only send that fails still halts the account.

### 2.3 Dry run mirrors live

Dry run writes an audit row only when live mode would call `place()`:

- Market placement: audit the market, then simulate.
- Limit or stop placement: rest. No audit yet.
- Book or mark cross: audit the market live mode would send (`source=trigger`, `type=market`, limit price as the cap when it is a limit), then simulate.
- Bracket children: rest. Audit when they would trigger, not when they are attached.
- Breach, archive, daily lock, admin flatten: unchanged.

The dry-run log line uses that same type and source.

### 2.4 Reconcile Garuda against Phoenix

Read-only. No corrective order unless `FUNDED_LIVE_AUTO_CORRECT=true`, which stays off.

On each reconcile, including dry run when a snapshot client exists:

- Read Phoenix positions (main mode: subaccount 0).
- In live mode, expected size is the sum of Garuda funded challenge positions for that market. The worker supplies those books. If the callback is missing, the router book from accepted sends is the fallback.
- In dry run, expected live size is the router book (nothing was sent). A simulated Garuda position is not treated as live exposure.
- Any difference is logged and written to the account `drift` / `driftDetail` that `/admin` already shows. Live mode still halts that account's new exposure. Dry run records the drift and does not halt.
- Auto-correct stays off and, in main mode, still does not send.

Daily loss and max drawdown stay on the Garuda account. Caps are unchanged.

## 3. Tasks

1. Write this PRD.
2. Aggregate Phoenix fills by signature. Change `DevnetPhoenixVenue.place()` to return that fill. Allow IOC partials.
3. Rest live limits on Garuda and send them through `executeResting`.
4. Make dry-run audit follow the live send points.
5. Reconcile Garuda (live) or the unsent book (dry run) against Phoenix and surface drift in logs and `/admin`.
6. Tests: full fill, partial fill, zero fill, resting limit that later fills, cancel of a resting limit, stop trigger, dry-run parity. Mocks only.

## 4. Acceptance

- [ ] This file exists.
- [ ] Flag defaults and caps are unchanged.
- [ ] A live market books the venue size and average price, including a partial and a zero fill.
- [ ] A live limit rests until the book crosses, then fills at the Phoenix price. Cancel before the cross sends nothing.
- [ ] A live stop still rests and sends only when the mark crosses.
- [ ] Dry run does not audit a stop or a resting limit at placement. It audits the trigger market when live mode would send.
- [ ] Reconcile logs and shows Garuda / Phoenix drift. It does not send.
- [ ] Tests do not call mainnet.

## 5. Out of scope

- Native Phoenix resting limits or trigger orders.
- Changing trader fee rates to Phoenix fees.
- Flipping `FUNDED_LIVE_DRY_RUN` or any other live-money flag.
- Deploy.
