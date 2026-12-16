# PRD: Lock leverage per pair

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/drag-drop-tpsl-453d` (`ec32448`, live web and API)

A trader asked, via Anthony: make it possible to lock leverage for each pair, the way prop firms do. They had been using 1× and a 100% size slider. On Garuda the ticket had reset to 5×, so a 100% short was about five times equity. They had to close it and reopen.

This is a client-only sizing aid. The order body, the risk engine, and the market caps stay as they are. Nothing is deployed.

## 1. Current ticket

The leverage control is the `N×` button beside "Cross margin" in `OrderTicket` (`packages/web/src/components/OrderTicket.tsx`). It opens a slider from 1× to that market's cap (`m.maxLeverage`, from the rulebook caps in `packages/risk-engine/src/markets.ts`). The chosen number is `useState(5)`, then `Math.min(lev, cap)`. It is not posted with the order.

The size rail calls `sizeForPct`: `pct × equity × ticket leverage ÷ mark`. At 5×, 100% is about five times equity. Reloading, leaving the terminal, or opening another account mounts the ticket again, so the number returns to 5× (still capped). Switching pairs does not reset it, because it is one piece of component state.

The size unit is the pattern to follow. `packages/web/src/lib/sizeUnit.ts` reads `garuda.sizeUnit` on the first render and writes it when the trader changes it. A missing key, junk, or a storage throw keeps the default. The choice is per browser and is not sent to the API.

## 2. Lock

The leverage popover gains one control for the current pair.

- Unlocked: `Lock {leverage}× for {SYMBOL}`. The slider works as it does today.
- Locked: the button shows the leverage and a lock icon, for example `1×` with the lock. The popover says the pair is locked and offers `Unlock {SYMBOL}`. The slider is disabled and its changes are ignored, so the locked number cannot move until the trader unlocks.

Unlocking keeps the number on the slider for this visit and forgets the lock. The next mount of an unlocked pair is 5× again, capped by the market.

While a percentage is on the rail, arriving on a pair, or a change in the effective leverage, recomputes that size once that market's price is loaded. 100% stays 100% of the pair on screen. Mark ticks do not rewrite the field. A typed size (the rail is not set) is left as it is, which is how moving leverage works today.

Pairs with no lock keep today's behaviour. The default stays 5×, capped. Switching between unlocked pairs still shares the in-memory slider. This does not start remembering unlocked values.

## 3. Persistence

`localStorage` key `garuda.leverageLock.<SYMBOL>`. `SYMBOL` is the bare upper-case symbol, with a trailing `PERP` stripped, so `SOL` and `SOL-PERP` are one pair. The value is a positive integer string, such as `1`.

Read it while rendering so a locked pair does not flash 5×. Write it when the trader locks, using the leverage already clamped to the cap. Remove the key when they unlock. Anything else, including a missing key, `0`, or `1.5`, means unlocked. If storage throws, the slider still works for this visit and nothing is saved. The lock is per browser and per pair, not per account, and it is not sent to the API. It does not use `garuda.sizeUnit`.

No server change and no migration.

## 4. Cap

A locked value is never used above that market's cap. The number on the button, the rail, and the size math is `min(locked or session, cap)`, and at least 1×. A stored `10` on a 2× market (DOGE) shows 2× and sizes at 2×. The stored key is left as the trader saved it, still clamped on every read. Locking writes the already clamped value, so a normal lock cannot store a number above the cap the ticket is showing.

Until the market view loads, the ticket's existing fallback cap of 10× still applies.

## 5. Readout

One compact line under the size rail, same note style as the size-unit hint, on the desktop column and in the phone trade sheet (the same `OrderTicket`):

| Size | Line |
| --- | --- |
| Rail at P% | `P% = {P × ticket leverage}× equity`, one decimal. 100% at 1× is `100% = 1.0× equity`. 100% at the default is `100% = 5.0× equity`. |
| Typed size | `≈ {notional ÷ equity}× equity` |
| Empty | `100% = {ticket leverage}× equity`, so the full slider is visible before they drag it |

## 6. Out of scope

- Order placement, the posted body, risk checks, and `leverage_cap_exceeded`.
- The size-unit toggle and its key.
- Chart features, including drag-and-drop take profit and stop loss.
- Defaults for unlocked pairs.
- Deploying, or any live-money flag.

## 7. Acceptance

1. A fresh ticket on SOL shows 5×, no lock icon, and `100% = 5.0× equity` before a size is entered. The slider still runs from 1× to the market cap.
2. Set SOL to 1× and lock it. The button shows `1×` and a lock. The slider does not change the number. `100% = 1.0× equity` after the rail is at 100%.
3. Reload, leave the terminal and come back: SOL is still 1× and locked. `localStorage["garuda.leverageLock.SOL"]` is `1`.
4. Switch to another pair. That pair is unlocked and uses the session default (5× after a reload), capped by its own market. Switch back to SOL: still 1× and locked.
5. Unlock SOL, set 3×, reload: SOL is 5× again. Lock BTC at 2× and SOL stays independent.
6. A stored leverage above the cap displays and sizes at the cap.
7. No order field changes. Desktop and the phone sheet (820px and under) both show the lock and the readout.
