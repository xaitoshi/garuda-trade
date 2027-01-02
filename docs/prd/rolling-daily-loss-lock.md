# PRD: Rolling 24-hour daily loss lock

Rules v1.9.0. Requested because a trader who hit the 3% daily floor at 21:07 UTC was unlocked at 00:00 UTC, three hours later. The owner rule: there is no fixed daily reset. A hit locks the account for a full 24 hours from that moment.

## Goal

Replace the 00:00 UTC daily-loss reset with a rolling 24-hour window on evaluation and funded accounts. Keep the 3% floor, the 6% static max drawdown, the 10% closed-profit target, the minimum of 3 UTC trading days, the best-day rule, and every other rule.

## Window

The loss baseline is the balance at the start of the trader's current 24-hour window.

- The window begins at the first trade. Until then the baseline is the starting balance, and the 3% floor is already live.
- The first trade does not move the baseline. Fees and losses from that trade still count against the window that just started.
- If the window ends and the floor was not hit, a new window starts at the previous window's end (`windowStartedAt + 24h`). The baseline becomes the last evaluated balance. Idle gaps roll once: the new window is the 24-hour slot that contains `now`, still aligned to the original window start, so the clock does not jump to the moment of the next tick.
- A payout or a funded level-up still rebases the baseline inside the current window, the same way it did inside a UTC day. "Same window" replaces "same UTC day" for a reversed payout.

Why first trade, and why the baseline stays put: an unused account has nothing to measure, and starting the clock at the first fill matches the trader's own session. Keeping the pre-trade balance means the opening fee is part of the day's loss, which is how the floor already works.

## Lock

- Equity at or below the daily floor locks the account. Max drawdown is still checked first and still wounds the account.
- A hit flattens positions, cancels resting orders, and rejects new opens, including on funded accounts (live funded closes go through the existing daily-lock close). Reduce-only closes stay allowed. The account stays active.
- `dailyLockedUntil` is the hit timestamp plus 24 hours. The lock does not end at 00:00 UTC.
- When `now >= dailyLockedUntil`, the lock lifts and a new window starts at `dailyLockedUntil`. The baseline is the balance at that moment (the last evaluated balance, which is stable while the book is flat).
- The terminal, the desk HUD, and the order ticket show a live countdown to that unlock time. While unlocked, the same surfaces count down to the end of the current window.

## What stays on the UTC calendar

Trading days, the best-day rule, and trade-correction day keys stay UTC dates. Those are pass and payout gates, not the daily-loss window.

## Persistence

- `windowStartedAt`, `dailyLockedAt`, and `dailyLockedUntil` live in the persisted risk state.
- A lock, an unlock, and a window roll are written immediately, because each one appends a risk event. Mark-only ticks stay on the existing volatile write throttle. The countdown is computed from the stored timestamp; it is not written every second.
- `dailyLockedUntil` survives a process restart. A restart inside the 24 hours leaves the account locked.

## Migration

On restore, state that has no `dailyLockedUntil`:

- If `dailyLockedDayKey` is set and a `daily_lock` event timestamp is known, `dailyLockedUntil = hit + 24h` and `dailyLockedAt = hit`.
- If the hit time is unknown, keep the previous behaviour: locked until the next 00:00 UTC after the stored day.
- If the account is not locked and has already traded, keep the current `startOfDayBalance` and set `windowStartedAt` to the last evaluation time. The current baseline then lasts 24 hours from that moment, so a deploy does not forgive a loss already taken today and does not snap the reset back to midnight.
- If the account has never traded, the window stays unstarted.

Migration runs when the account is loaded. The rewritten fields are saved on the next normal persist. Loading again is idempotent once those fields are present.

## Admin

`POST /admin/accounts/:id/lock-on-flat` arms a lock-on-flat for one account. Admin auth only (the same bearer token or allowlisted wallet as the other `/admin` routes). The body carries no clock time.

While armed, the trader can only close or reduce. An order that opens or increases exposure is rejected with `LOCK_ON_FLAT` and a clear message. Closing, reducing, and reduce-only SL/TP still go through. Resting orders that would open or increase are cancelled. Open positions stay open.

The account is flat when every market position is zero. The moment that happens, a 24-hour daily-loss lock starts from that timestamp, and the armed flag clears. If the account is already flat when the endpoint is called, the 24-hour lock starts at that moment.

The check sits in the challenge order path, so it applies to evaluation accounts and to funded accounts in both dry-run and live mode. The funded pause flag is not used: that flag is enforced only inside `FundedLiveGateway.submit`, and dry-run never calls `submit`.

The armed flag is stored in the risk state and survives a restart. The handler does not place orders and does not move funds. This change does not call the endpoint.

## Copy

Rules page, FAQ, landing, terms, verify, terminal HUD and countdown, combat log, sandbox lock errors, and the published rules changelog say the lock lasts 24 hours from the moment of the hit. Rules version becomes 1.9.0. There is no daily-lock email template in this repo; notification copy that describes the reset is updated with the rest.

## Out of scope

Order placement, fund movement, live-money flags, the firm-level funded routing loss halt, and the chat budget clock.

## Tests

- Hit at an arbitrary time, still locked 23h59m later, unlocked at 24h.
- Restart mid-lock keeps the lock.
- Funded account closes positions on a hit.
- Migration: known hit time becomes hit + 24h; unknown hit time keeps the midnight unlock.
- Lock-on-flat: arm without closing, reject an increase, allow a reduce, start the 24h lock when flat, survive a restart, and do the same on funded dry-run and live.
- Existing suite stays green, with UTC-midnight expectations updated to the rolling window.
