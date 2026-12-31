# PRD: Trading journal v2

Version 0.1 · 2026-12-31 · Owner: Anthony (garuda.markets) · Status: research and spec only. Do not build from this document until Anthony says so.

Garuda Markets is an onchain crypto prop firm. Evaluation accounts are simulated in the Garuda terminal. Funded accounts route to Phoenix. The journal's job is to help a trader see, after the fact, which of their own habits move them toward a pass or a breach.

Research behind this spec: `docs/research/hljournal-study.md`. Prior unmerged work: branch `cursor/trade-journal-v1-406f` and its `docs/prd/trade-journal.md`. Rules: `docs/trading-rules.md` (rulebook v1.8).

Nothing here moves money, changes a risk rule, posts to Social, or writes a row on a market tick.

## 1. Goal

One line: **every closed round trip is rebuilt from the ledger the rules already use, and the trader can see which habits threaten the daily lock, the drawdown floor, or the pass.**

1. The terminal shows the closed trade while the lesson is still fresh: tag it, note it, see the flags the ledger already supports.
2. The trader's own review shows the metrics that decide a Garuda challenge: closed progress to the 10% target, the 3% daily-loss buffer, the 6% static drawdown buffer, trading days, and best-day concentration.
3. The journal stays private to the wallet that traded. A review row stores the trader's words. Prices, size, and PnL stay on the fill ledger.

## 2. Who it is for

A trader on an evaluation, a demo, or a funded account, looking at their own history. Funded traders keep the same daily lock and the same static drawdown. The 10% target, the 3-day minimum, and the best-day pass gate apply to evaluation. The best-day rule also gates a funded payout, over the current payout cycle.

Pixel Knight has no best-day rule. The journal still shows best-day concentration for that tier, and it labels the pass gate as off.

## 3. Rules the metrics have to serve

These are the live numbers. The journal reports them. It does not enforce them.

| Rule | Number | What the journal should make visible |
| --- | --- | --- |
| Profit target | 10% of starting balance, closed balance only, and the book must be flat | Closed progress, and how much of that progress came from which trades |
| Daily loss | 3% of start-of-day balance. Equity, including floating PnL. Soft lock: flatten, cancel, pause until 00:00 UTC. The account stays alive | How close each day came to the floor, which trades spent the buffer, and what the trader did after a lock |
| Max drawdown | 6% static from starting balance (funded: from the current level's size). Hard breach | Distance from the floor over the account's life, and the trades that consumed it |
| Trading days | At least 3 UTC days with a position opened or closed | Days so far, and whether a day was a real session or a single open-and-close |
| Best day | Best UTC day's realized profit at most 50% of the sum of profitable days. Soft gate. Off for Pixel Knight | Best-day share, and the day that is holding the pass |

Daily loss and max drawdown are equity rules. A journal built only from closed trades will miss a day that touched the floor on an open position and then recovered, or a lock that flattened the book. Those events are already in `risk_events` (`warning`, `daily_lock`, `breach`, `day_reset`). The journal reads them. It does not sample equity on every tick.

## 4. Metrics that help a trader pass

Each metric below is computed from data Garuda already stores, plus the trader's own review. A metric that needs a note says so, and the UI shows how many trades have that note.

### 4.1 Challenge scoreboard

Shown for the selected account, using the same functions as Path to Funded (`dailyLedger`, `bestDayCheck`, `fundedProgress`).

- Closed balance versus the 10% target.
- Flat or not.
- Trading days, as `n / 3`.
- Best-day share, the best day's date, and whether the 50% gate is on for this tier.
- Daily buffer remaining, and drawdown buffer remaining, from the risk snapshot the terminal already shows.
- Count of daily locks, 50% warnings, and 80% warnings on this account.

This block is the reason the journal exists on a prop account. Win rate alone does not say whether the trader can pass.

### 4.2 Daily-loss behavior

- For each UTC day: realized day PnL (same definition as Path to Funded), worst equity distance to the daily floor if a warning or lock was recorded, and whether the day locked.
- Trades opened after the daily buffer was already half used. The warning event gives the time. A trade whose open is after that event is marked `after_daily_warning`.
- Trades closed by the lock flatten (`forced` on the fill, or a close at the `daily_lock` timestamp). Those closes are the rule acting, and they are labeled as such so they are not read as the trader's exit.
- Next-day behavior after a lock: trade count and net PnL on the following UTC day. A lock is a pause. The journal shows whether the next day repeated the same pattern.

### 4.3 Drawdown behavior

- Drawdown buffer remaining, and the lowest equity the risk events recorded.
- The trades whose realized loss was the largest share of the 6% budget. On a $10,000 Knight the budget is $600. A single −$250 trade is a large share of the account, and the journal says so in dollars and as a percent of the budget.
- Losing streak length, from consecutive losing round trips.

### 4.4 Revenge trading and size-up

Keep the branch rules, and show the result as a comparison, not only a pill.

- `revenge_10m`: opened within 10 minutes of a realized loss on the same challenge.
- `sized_up_after_loss`: notional more than 1.5× the prior losing trade, opened within 30 minutes.
- For each flag: trade count, win rate, net PnL, versus the trader's other trades. The useful sentence is "revenge trades lost $X across N trades," which the branch already aims at with "most costly leak."

### 4.5 Overtrading

- Round trips per UTC trading day.
- Net PnL of the first trade of the day versus the trades after it.
- Days with a lock, split by how many trades were already closed before the lock.

There is no house limit on trade count. The metric is descriptive. A day with many small losers that ends near the daily floor is the pattern to show.

### 4.6 Holding time

Duration from the opening fill to the flattening fill, in the same buckets a trader can scan: under 1 minute, 1–5, 5–15, 15–60, 1–4 hours, 4–24 hours, over 1 day. For each bucket: trades, win rate, net PnL, average duration of winners versus losers.

Holding a loser longer than a winner is visible here without a new data series.

### 4.7 R-multiples

R uses a stop that was actually on the order: the entry `stopLoss`, or a reduce-only stop placed during the trade. Risk dollars are `|entry − stop| × peak size`. R is net trade PnL divided by that risk.

- No stored stop: R is null. The journal does not invent a stop, and it does not score the trade as 0R. Social cards already follow this rule per closing fill.
- Show average R, the distribution, and R by symbol and by session, only over trades that have a stop.
- `no_sl` stays the flag for a trade that never had a stop. On a prop account that flag matters because the daily floor is checked on equity, including the open loss.

### 4.8 Best-day concentration

Reuse `bestDayCheck`. Show the share, the cap (50%, or off), and how much additional profit on other days would bring the share back under the cap. This is the same soft gate the pass panel already shows. The journal adds which trades made that best day.

### 4.9 Session and time of day

Garuda's daily reset is 00:00 UTC, so the session clock is UTC.

- Hour of the open, UTC.
- Session buckets: 00–06, 06–12, 12–20, 20–24 UTC. These match a simple Asia / London / New York / late split. They are labels for grouping, not a claim about exchange sessions.
- Weekday.
- For each bucket: trades, win rate, net PnL.

The question is whether the trader's losses cluster in one window, including the hours just before the daily reset.

### 4.10 Per-market edge

For each symbol: trades, win rate, net PnL, average win, average loss, profit factor. A trader who is flat overall and deeply negative on one market can see that without exporting fills.

### 4.11 Execution quality, later

MAE and MFE, as a percent of entry, from candles the API already knows how to fetch. Compute them when the trader opens that trade's review. Cache the four numbers so the next open does not refetch. Do not compute them on the market-data tick, and do not store candles.

Winner capture (how much of the favorable excursion the exit kept) and loser MAE versus the planned stop are the two reads worth showing. They wait until the scoreboard and the behavior flags are in place.

### 4.12 What not to lead with

Expectancy, profit factor, and win rate stay on the review, because traders already know them. They are not the headline on a challenge account. The headline is buffer, best day, and the flags.

## 5. Terminal integration

Two surfaces, same as the unmerged branch, brought onto the current terminal.

### 5.1 After the close

When a symbol on the open account goes flat, a toast names the trade: symbol, side, net PnL. One tap adds a setup tag. A note is optional. The toast does not block the next order.

If the account is inside the daily warning, or the trade was closed by a daily lock, the toast says that in one line. The line is information. It does not disable trading. After a lock the account is already paused by the risk engine until 00:00 UTC.

### 5.2 Journal tab

The terminal bottom pane lists closed round trips for the open account: symbol, side, net PnL, duration, flags, tags. The row expands for thesis, tags, and note.

Open positions stay on the Positions tab. The journal lists a trip when it closes.

### 5.3 Before the trade

The order ticket keeps an optional one-line thesis. The thesis is stored against the account and symbol and lands on the trip when that position closes. Saving the thesis must not happen as a side effect of reading the journal.

### 5.4 Review

The trader's own profile keeps a private review: scoreboard, calendar, flag and setup breakdowns, session and market breakdowns, and the trade list. Another trader's profile does not receive journal data.

Share stays a composer prefill the trader chooses to post. The journal itself is not public.

### 5.5 Nudges

Nudges are sentences on the toast or the scoreboard. They do not place, cancel, or reject orders.

| When | Nudge |
| --- | --- |
| Daily buffer at or past the 50% warning | "Daily buffer is half used. A loss from here spends the rest of today's 3%." |
| A new trip matches `revenge_10m` | "This open came within 10 minutes of a loss." |
| Best-day share is over 50% and the gate is on | "The best day is over half of profitable days. The pass waits until that share is back to 50%." |
| Trading days are under 3 and the closed target is already met | "The target is met on the closed balance. The pass still needs 3 trading days, and a flat book." |

Copy stays plain. The risk engine remains the only thing that locks or breaches an account.

## 6. Data model

### 6.1 Derive the trade. Store the review.

A round trip is a pure function of one challenge's fills, orders, funding, and risk events. The API already loads that ledger to serve the terminal. The journal rebuilds trips on read, the way the unmerged branch does.

Do not add a trades table. Do not copy entry, exit, size, or PnL onto the review row. A copied snapshot drifts from the ledger, and the ledger is the record the rules use.

Do not write on a market tick. Fills are already appended when they happen. Funding is already compacted to the hour. Marks already persist on the throttled challenge-row save (`VOLATILE_SAVE_MS`, 5 seconds). The journal adds none of those writes.

### 6.2 One review table

Next migration number on current `main` is **039**. The unmerged branch used `035_trade_journal.sql`, which collides with `035_wallet_profile_email.sql`. Do not reuse 035.

Proposed table `journal_reviews`:

| Column | Role |
| --- | --- |
| `challenge_id`, `trade_ref` | Primary key. `trade_ref` is the fill id that flattened or flipped the trip |
| `wallet` | Owner, for the private list |
| `thesis`, `note` | Trader text |
| `setup_tags`, `mistake_tags` | JSON string arrays |
| `emotion` | Optional short label |
| `updated_at` | Last edit |

Unique `(challenge_id, trade_ref)` keeps a second save as an update.

Pending thesis, before the trip exists: one row in the same table with `trade_ref` = `pending:<SYMBOL>`, or a column on that pending key. A second table is unnecessary. When the trip closes, the close path copies the pending thesis onto the real `trade_ref` and deletes the pending key. A journal read does not write.

MAE/MFE cache, when that phase lands: four nullable numbers and a computed-at timestamp on the review row, written only when a review is opened and the cache is empty. A trip with no review row can keep the cache in process memory for the life of the API process. A cache miss recomputes from candles.

### 6.3 Trade PnL

Net PnL of a round trip:

- Sum of `realized_pnl` on the fills in the trip.
- Minus the full `fee` of every fill in the trip, including the opening fill.
- Plus funding payments for that symbol whose time falls inside the trip, using closed hourly rows and the open hour still held in challenge state.

This matches the account balance more closely than the unmerged branch, which subtracts only the closed share of the fee and ignores funding. Day totals on the journal calendar use the Path to Funded day ledger, so the calendar and the pass panel agree. A trade correction stays on the day ledger. It does not invent a round trip.

### 6.4 Flags

Flags are computed on read and are not stored.

- `no_sl`, `revenge_10m`, `sized_up_after_loss`: the branch definitions.
- `after_daily_warning`: the trip opened after a daily-buffer warning on that UTC day.
- `closed_by_lock`: the flattening fill is the forced close from a daily lock.
- `overtrade_day`: the trip is on a UTC day whose round-trip count is above the trader's own median day, and the day finished red. The threshold is the trader's history, not a house cap.

### 6.5 Identity and privacy

Journal routes require the signed-in wallet. A trip is visible only when the challenge wallet matches. Demo accounts are included, because a demo uses the same rules. The review labels the tier.

## 7. Phased tasks

Each phase is a later build. This document does not start them.

### Phase 0 — Land the journal on current main

- Start from current `main`. Carry forward round-trip reconstruction, the private API, the terminal tab, the toast, and the private review.
- Add migration `039` for `journal_reviews` only. Update the migrate test list.
- Fix trip PnL: full fees and funding.
- Apply a pending thesis on the close path. Journal reads do not write.
- Recompute flags on read. Do not store them.
- Check the toast and the tab on the current Trade desk, including a phone-width window.

### Phase 1 — Prop scoreboard and behavior

- Challenge scoreboard from Path to Funded and the risk snapshot.
- Daily-lock and warning context on the day and on the trade.
- Holding time, session, weekday, per-market breakdown.
- Round-trip R where a stop was stored.
- Overtrading read, as defined above.
- Nudges in section 5.5.

### Phase 2 — Review depth

- Emotion on the review.
- MAE/MFE on demand, cached, from the existing candle fetch.
- Optional POI: a price and a label on a trade, shown as percent distance from entry. Garuda's own table and UI. No hljournal code.

### Phase 3 — Only if traders use the review

- A few saved comparisons (for example MAE versus R, or session versus net PnL). A general chart builder is out of scope unless Phase 1 and Phase 2 are in use.

## 8. Out of scope

- Building any of this in the research change that adds this document.
- Copying, translating, or vendoring hljournal. The repository is `UNLICENSED`. Ideas may be reimplemented. Code, schema, and UI may not be copied.
- A public journal, a leaderboard of journal stats, or an automatic Social post.
- Changing the 10% target, the 3% daily lock, the 6% drawdown, the 3-day minimum, or the best-day rule.
- Blocking or resizing an order because of a journal flag.
- An AI coach.
- Hyperliquid wallet import. Garuda journals Garuda accounts.
- Per-tick equity, mark, or MAE rows.
- Rewriting Social or Farcaster cards. Those cards stay per closing fill until a separate change says otherwise.
- Sandbox backtest journals. The sandbox already has its own stats.

## 9. Acceptance for a later build

- A closed round trip appears with net PnL that includes every fee in the trip and the funding inside it.
- The calendar day total matches the Path to Funded day PnL for that account and day.
- The scoreboard matches the pass panel: closed target, flat, trading days, best-day share.
- A daily lock is visible on that day, and the forced close is labeled.
- R is null when the trip had no stored stop.
- A second wallet cannot read or write the review.
- No new row is written because a mark moved.
- The migration id is unused on `main` at the time of the build. As of this writing that id is `039`.
