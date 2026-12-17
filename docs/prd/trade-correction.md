# PRD: trade correction

Version 1.0 · 2026-12-17 · Status: spec, then build on `cursor/stale-book-stop-guard`.

Credits an account for a fill that should not have happened, without rewriting the append-only fill ledger. Nothing in this spec is applied to production from the build. The Pip credit is a command in the report, run by a person after the API that contains this code is the one serving.

## 1. Why a new ledger row

Balance is replayed on load from fills, funding payments, and `balance_adjustments`. Database triggers reject `UPDATE` and `DELETE` on those tables. The API also keeps live accounts in memory and assigns the next ledger sequence from that memory, so a row inserted from outside the process collides with the next save.

The kinds today are `payout_sweep`, `payout_reversal`, and `level_up`. Anything that is not `level_up` is currently counted as a payout sweep. A credit must not be a payout, and it must not move the reference size the way a level-up does.

Day PnL for the best-day rule and consistency is `realized_pnl − fee` per UTC day from fills, minus funding. A correction has to land on the UTC day it belongs to. It must not, by itself, create a trading day (a trading day is a day that opened or closed a position).

## 2. The row

Kind `trade_correction`.

| Field | Meaning |
| --- | --- |
| `amount` | Signed USD. Positive credits the account. |
| `reason` | The sentence stored on the row and written to the combat log. |
| `ref` | Optional order id this correction refers to. |
| `day` | UTC day `YYYY-MM-DD` the PnL belongs to. |
| `ts` | 12:00:00.000 UTC on that day, so a replay that only has `ts` still lands on the day. |
| `id` | `trade_correction:<reference>` when a reference is set. The same reference a second time is rejected. Without a reference the id is unique and the call is not idempotent. |

`starting_balance` does not change. `payoutsSwept()` counts only `payout_sweep` and `payout_reversal`.

Migration `029_trade_correction.sql` adds nullable `reason` and `day` on `balance_adjustments`. `kind` is already free text, so there is no enum change. Old rows stay valid. This is the only schema change on the branch.

## 3. How it is applied

`POST /admin/challenges/:id/corrections` uses the same admin auth as the other `/admin` routes. The handler runs inside the account lock, appends the adjustment, appends a combat-log line whose text is the reason (kind `dawn`, so the existing log renders it), then re-evaluates risk on an active account so last balance, last equity, daily buffer, and the static drawdown buffer match the new equity. A wounded account is not reopened; its stored balance and equity are still updated. The static drawdown floor does not move (it is a fraction of the reference size). Today's start-of-day balance is the midnight snapshot; the credit sits above it, and the next UTC day starts from the corrected balance.

The combat line for Pip is:

`Balance correction: stale-book stop fill 16 Dec, restated at mark +$240.64`

`scripts/trade-correction.ts` prints that request. `--apply` writes through the same service, and only when the API process is stopped: a second process would keep its own cursor and collide. The admin route is the one to use once the new API is up.

Day PnL adds the amount on `day` and does not add `day` to the trading-day set. Best-day and the closed-balance target therefore see the credit. A day that only has a correction is not a trading day.

## 4. Tests

- Replay from the ledger includes the credit in the balance.
- The amount lands on the given UTC day. Trading-day count does not increase when that day had no open or close.
- `payoutsSwept()` is unchanged.
- The same reference a second time is rejected and the balance moves once.
- Drawdown room increases with the credit, and the combat log contains the reason.
- The route requires the admin token.

## 5. Not done here

No production write. The amount, the account, and the day are fixed in the report. The reference is the stop order id for that account's gold short stop filled 2026-12-16 10:55:09 UTC. That id is not in the repo; the report includes the read that finds it.
