# hljournal study

Research date: 2026-12-31. Studied commit `ae5ca3bbd8472dc534925a067dd6a75009ab5098` of [bahmgit/hljournal](https://github.com/bahmgit/hljournal) (created 2026-12-31, one commit on `main` at clone time). Announcement thread: [confinedape, 2026-12-31](https://x.com/confinedape/status/2138672752785764392). Garuda comparison uses `main` at `3926b16` and the unmerged branch `cursor/trade-journal-v1-406f` at `eadb13e`.

This note is research. It does not change Garuda code. The product proposal is `docs/prd/trading-journal-v2.md`.

## 1. What hljournal is

hljournal is a local-first Hyperliquid trading journal: a Rust CLI (`hljournal`) and a native egui desktop app (`hljournal-gui`) that share one SQLite file per wallet and network. Exchange access is read-only. The trader supplies a public address. Notes stay on disk. The README sample is 138 trades reconstructed from 3,697 fills on the public vault Cold Process in December 2026.

The thread claims automatic collection and reconstruction, a custom normalized POI, execution and behavioral analytics, Visual Lab, and modular workspaces. The code supports the first four in a specific, narrower sense than the thread wording. Behavioral analytics in the code are review fields the trader fills in (emotion, market condition, mistakes), plus session and holding-time buckets. The app does not detect revenge trading or overtrading on its own.

Workspace crates:

| Crate | Role |
| --- | --- |
| `hljournal` | Config, Hyperliquid Info reads, SQLite, trade derivation, read model, analytics |
| `hljournal-gui` | Desktop UI over the same read model; writes reviews through the store |

Pinned Rust 1.95, edition 2024. CI is macOS. `unsafe_code` is forbidden.

## 2. Architecture and data flow

From `docs/architecture.md` and the source:

1. `hl.rs` reads the Hyperliquid Info endpoint. `sync.rs` walks time windows, deduplicates events, and records cursors. A stalled page records a gap. Funding sync overlaps 30 days. The documented fill-history cap is 10,000 fills; hitting it is a warning, not proof of truncation.
2. `store.rs` keeps raw payloads (`raw_events`, with a payload hash), normalized fills, funding, ledger entries, portfolio snapshots, derived trades, and user review data. A bundle export includes all of them.
3. `derive.rs` groups fills into trades, splits flips, attaches funding, and reconciles against the live position snapshot. Manual trades survive a rebuild.
4. `read_model.rs` joins each trade with its annotation, tags, mistakes, POIs, exits, and MAE/MFE, then computes the metric table, the R analysis, the calendar, and the context breakdowns.
5. `analytics.rs` is a five-line wrapper. The metrics live in the read model.

Sync is a pull. There is no websocket journal. Opening the desktop app starts a sync. `doctor` reports counts, coverage, gaps, excluded fills, reconciled trades, and missing baselines. A successful sync does not prove the history is complete.

Accounting limits the authors document: missing opening history is marked; a first reduction can recover the prior average entry from realized P&L, while a scale-in uses the observed price as a proxy; spot inventory is separate from perps; fill fees are counted once; unsupported markets (including HIP-4 outcomes) stay in the audit data and are excluded from trade analytics.

## 3. How fills become trades

A trade is a round trip on one market: flat, then open, through adds and trims, until flat again or a flip. A flip closes the old trade and opens the next one on the same fill. The opening remainder of a flip gets its own stable id.

Perp derivation (`derive_perps`):

- Fills are grouped by market and sorted by time, then id.
- If the first fill's `start_position` is nonzero, the trade is marked `baseline_missing_position`. A reduction reveals the prior average through closed P&L. A scale-in uses the fill price as the entry proxy.
- Same-sign fill: add to the open trade (scale in).
- Opposite-sign fill: close `min(position, fill size)`. Fees on a partial close are prorated. Closed P&L comes from the fill.
- Position returns to zero: the trade closes.
- Fill crosses through zero: close the old trade, open a new one for the remainder, and assign the opening share of the fee to the new trade.
- After the fills, the live clearinghouse position is compared with the derived size. A mismatch writes a synthetic exit (`position_reconciled_live`) and, if a live position remains, a snapshot-only open trade.
- Funding payments whose time falls inside `[open, close]` on that market are added to the trade. Net P&L is gross + funding − fees.

Stable trade id: a hash of wallet, market, id-schema version (3), and an open anchor (the opening fill's unique key). Reviews are keyed by that id, so a rebuild keeps notes. Derivation version in this commit is 5.

Spot is a separate path (shared inventory across quote pairs, balance adjustments, dust). Garuda has no spot, so that path is background only.

Completeness is stored on the trade (`complete`, `baseline_missing_position`, and the reconciled cases). Incomplete trades still affect totals. The UI is told to check Status before reading analytics.

What Garuda already has that makes this easier: every fill stores `position_after`, `closed_size`, `closed_direction`, `realized_pnl`, and `fee`. The ledger is append-only. Garuda does not need Hyperliquid's `start_position` recovery, because the account starts flat when the challenge is created and every fill is ours.

## 4. Normalized POI

A POI (point of interest) is a trader-authored level attached to one trade:

| Field | Meaning |
| --- | --- |
| `poi_type` | Vocabulary term (the trader's own setup language) |
| `timeframe` | Vocabulary term |
| `source` | `manual`, `chart`, `derived`, or `imported` |
| `time_ms` | Optional timestamp |
| `price` | The level, stored as the raw price |
| `note` | Free text |
| `confidence`, `effectiveness` | Optional scores in `[0, 1]` |

"Normalized" is not a stored column. The raw price is stored. Visual Lab computes **POI Distance %** as `(poi.price − trade.entry_px) / trade.entry_px × 100`, and **POI seconds from entry**. That is what lets a BTC level and a SOL level be compared: distance from the entry, not the absolute price. Vocabulary terms and aliases keep "OB", "order block", and "Order Block" from splitting one setup into three groups.

The editor stores the POI. Filters can require a POI type, timeframe, or source. Context stats group trades by POI type. There is no automatic POI detection from candles in this commit; `derived` is an allowed source label.

## 5. Analytics and metrics

`read_model.rs` emits one metric table. Categories and every named metric:

### Performance

Total trades, closed trades, open trades, net PnL, gross PnL, gross profit, gross loss, win rate, profit factor, expectancy (average net PnL per trade), median net PnL, net PnL standard deviation, average win, average loss, best trade, worst trade, max consecutive wins, max consecutive losses, average duration.

### Execution

Average duration, fees, funding, trades with MAE, trades with MFE, average and median MAE for winners and for losers, average and median MFE for winners and for losers, winner efficiency (MFE/MAE), loser efficiency (MFE/MAE), winner capture (net PnL percent / MFE percent), loser capture (absolute net PnL percent / MAE percent).

MAE and MFE come from Hyperliquid `candleSnapshot` over the trade window, with a small buffer that depends on duration, and with the candle interval coarsened when the window would exceed 5,000 candles. Long: MAE price is the window low, MFE price is the window high. Short: the reverse. Percents are versus entry and floored at zero. The metric source string records the interval and a cache key. An empty candle response stores a null metric and a status the UI can show. These are price excursions, not dollar excursions, and they use candle highs and lows, so a wick inside the entry or exit candle can widen the excursion.

### Risk

Average and median risk % (from the review field, not from the fill), average stop distance (from entry and the reviewed stop), average planned R, average actual R, total actual R, max drawdown, max drawdown in R, average position size (entry notional), largest position, fees as a percent of absolute net PnL.

Planned R, for a long, is `(take profit − entry) / (entry − stop)` when the stop is below entry. Actual R is `(exit − entry) / (entry − stop)`, or a manual override. A trade with no reviewed stop has no R. Max drawdown is the worst peak-to-trough of cumulative closed-trade net PnL, ordered by entry time. It is not an equity curve and it ignores floating P&L.

R distribution buckets: catastrophic loss (< −3R), large loss, moderate loss, stop-like loss (−1.5R to −0.5R), small loss, breakeven, small win, target hit (1R to 2R), large win, exceptional win (> 3R). R is also grouped by symbol, duration bucket, and session.

### Coverage

Share of trades with annotations, exits, scale-outs, actual R, thesis, risk %, stop, take profit, emotional state, market condition, planned exit reason, actual exit reason, tags, mistakes, POIs, MAE, MFE, plus a count of incomplete derived trades. Coverage is a first-class output: a metric that depends on a review field is shown with how many trades actually have that field.

### Context breakdowns

Each group reports occurrences, trades, winners, win rate, net PnL, average net PnL, profit factor, average actual R, and total actual R. Dimensions: session, weekday, duration bucket, market condition, emotional state, planned exit reason, actual exit reason, review status, tag, mistake type, POI type.

Sessions are fixed UTC hour ranges: Asia 00–06, London 06–12, New York 12–20, Evening 20–24. Duration buckets: scalp under 1 minute, quick 1–5, short 5–15, medium 15–60, long 1–4 hours, extended 4–24 hours, swing over 1 day.

### Calendar

UTC day of the close (open time if the trade is still open and the toggle is on): trade count, winners, win rate, net, gross, fees, funding, total actual R, best trade, worst trade. The desktop calendar colors the day by net PnL and lists the day's trades.

### What the code does not compute

No revenge-trade detector, no size-up-after-loss detector, no overtrading counter, no daily-loss or max-drawdown rule proximity, no best-day concentration, no "opened without a stop" flag from the exchange order. Those need the trader's review, or they are absent. The thread's "behavioral analytics" are the emotion, mistake, and session breakdowns once the trader has labeled trades.

## 6. Visual Lab

Visual Lab is a chart builder over the filtered journal, not a fixed dashboard. Datasets: trades, context groups, POI rows, trades joined to POIs, trades joined to tags, trades joined to mistakes, trades joined to exits.

Chart types: line, scatter, bar, histogram, heatmap. Aggregations: sum, mean, median, count. Time buckets: none, hour, day, week. A chart can group by a category, size points by a numeric field, cap points, bin a histogram, and show correlation and a regression line.

Trade numeric fields include trade number, entry and exit time, net PnL, cumulative PnL, gross PnL, fees, funding, planned R, actual R, MAE %, MFE %, duration, size, and counts of tags, mistakes, exits, and POIs. Category fields include symbol, market kind, source, direction, status, session, weekday, duration bucket, review status, market condition, emotional state, exit reason, MAE/MFE status, and whether the trade has tags, mistakes, exits, POIs, or a scale-out.

Related-row fields (for the join datasets) include POI price, POI distance %, POI seconds from entry, POI confidence and effectiveness, mistake severity, and exit time, price, size, fee, PnL, seconds from entry, sequence, and exit size as a percent of entry.

The default chart is cumulative net PnL by trade number. Presets can be saved. The selected dataset can be exported as CSV. The README screenshot's equity curve shows two sharp drops, which is the kind of path a cumulative chart makes obvious and a win-rate number hides.

## 7. Workspaces, tagging, notes, setups

The desktop shell is a dock. Panels: Dashboard, Trade Management, Editor, Calendar, Analytics, Visual Lab, Vocabulary, Cashflows, plus a Status strip. Presets: Default and Analytics focus. Layout, theme, and which panels are open persist in SQLite `frontend_state`.

Review on a trade:

- Review status: `open`, `needs_review`, `complete`.
- Thesis, notes, emotional state, market condition, planned exit reason.
- Risk %, stop, take profit, liquidation price, planned R, actual-R override.
- Tags (name and optional color).
- Mistakes: type, description, lesson, severity.
- POIs, as above.
- Per-exit reason, including on synced exit components. Synced fills themselves are immutable.
- Manual trades, for history the sync cannot see.

Vocabulary kinds: market condition, emotional state, mistake type, POI type, POI timeframe, exit reason. Terms have a label, category, description, sort order, active flag, and aliases. System terms are locked. This is the mechanism that keeps setup names stable enough to group.

Filters on the trade list: symbol, side, status, source, session, POI type, POI timeframe, and advanced filters including POI source.

## 8. UI

Dark egui desktop. The dashboard screenshot is a trade table (symbol, source, entry time, duration, side, entry, exit, size, PnL, fees) beside the month calendar, with a summary strip: 138 trades, 1 open, 137 closed, net 6381.98, win rate 97.8%, average R 46.25. That average R is whatever the sample's reviewed stops produced; it is not a claim about the vault. The calendar shows day net, trade count, and win rate. Visual Lab is a left control column and a plot. The trade list filters by the review dimensions.

This UI does not fit inside the Garuda terminal. The ideas that transfer are the trade table, the calendar, the coverage of review fields, and a small set of comparisons. A dockable desktop workspace does not.

## 9. License

Checked on 2026-12-31 against the cloned tree and the GitHub repository metadata.

| Check | Result |
| --- | --- |
| `LICENSE`, `COPYING`, or `NOTICE` in the repository | Absent |
| GitHub `license` field | `null` |
| `[workspace.package] license` in `Cargo.toml` | `"UNLICENSED"` |
| README claim | Describes the project; it does not grant a license |
| Thread claim | "open sourcing" and "Free and open source" |

**Verdict: Garuda may study hljournal and take inspiration from the ideas. Garuda may not copy, vendor, translate, or adapt its source, schema SQL, UI layout, screenshots, or documentation text.**

"Open source" in the thread is the author's description. It is not a license grant. Under default copyright, a public repository with no license and an explicit `UNLICENSED` package field reserves all rights. Reading the code to understand the design is fine. Shipping any of that code, or a close translation of `derive.rs`, `schema.sql`, or the Visual Lab, is not, unless the author later adds a license that permits it.

Ideas that are free to reimplement in Garuda's own code, because they are methods rather than copied expression: reconstruct a round trip from flat to flat and split a flip; key a review to a stable trade id; store a POI as a price and compare it as a percent distance from entry; compute MAE/MFE from candles already available to the terminal; show coverage next to any metric that depends on a note; group results by session, holding time, and market.

If the author later publishes a license, re-read it before any reuse. Until then the rule is inspiration only.

## 10. Garuda branch `cursor/trade-journal-v1-406f`

One commit, `eadb13e`, 2026-12-21, "Add a private trade journal for closed trades." Base is `7d292dd` (`cursor/chart-themes-a94e`), which is behind current `main`. The branch PRD is `docs/prd/trade-journal.md` on that branch. Nothing from it is on `main`.

### What it already does

- Reconstructs closed round trips from the challenge fill ledger (`closedTradesOf`). A trade starts when a symbol leaves flat and ends when it is flat or flips. `tradeRef` is the fill that flattened or flipped the position. Entry and exit are volume-weighted. Size is the peak absolute position. Realized PnL is the sum of closing-fill net PnL (gross realized minus the closed share of the fee).
- Auto-flags, recomputed on read: `no_sl` (no reduce-only stop and no entry `stopLoss` during the trade), `revenge_10m` (opened within 10 minutes of a prior realized loss on the same challenge), `sized_up_after_loss` (notional more than 1.5× the prior losing trade, opened within 30 minutes).
- Private API: `GET /api/journal`, `PUT /api/journal/:tradeRef`, `PUT /api/journal/pending-thesis`. Another wallet cannot read or write.
- Terminal: Journal tab, post-close toast with setup pills, optional pre-trade thesis on the order ticket.
- Own `/social` profile: KPI strip (count, win rate, average win and loss, profit factor, most costly leak), daily PnL calendar, setup and flag breakdowns, filters, share-to-composer prefill.
- Tests for flags, auth, and idempotent upsert. Stub server seeds sample trades.

### Migration conflict

The branch adds `packages/db/migrations/035_trade_journal.sql`. Current `main` already has:

- `035_wallet_profile_email.sql`
- `036_compact_funding.sql`
- `037_journey_events.sql`
- `038_action_log.sql`

`035_trade_journal` cannot land. The next free number on `main` is **039**. The migrate test's expected id list also has to be updated when a migration is added. The branch's own migrate test still expects `035_trade_journal` and does not know about 035–038 on `main`.

The branch is also stale against `main`: terminal layout, chart, social, and the migrate list have moved since `7d292dd`. A later build should start from current `main` and carry the journal behavior forward, rather than merging the old branch as-is.

### What the branch is missing

- Trade PnL omits the opening fee and does not attach funding. Day PnL on the journal calendar will not match the Path to Funded day ledger, which uses fill realized PnL minus the full fee, minus funding, plus trade corrections.
- The journal row copies entry, exit, size, and PnL into `trade_journal_entries`. Those facts already live on the fill ledger. A copied snapshot can drift from a later ledger replay. Auto-flags are stored on the row even though the list recomputes them.
- `GET /api/journal` writes: a pending thesis is persisted, and the pending row is cleared, during a read.
- A second table, `trade_journal_pending_thesis`, exists only to hold a note until the position closes.
- No holding time, session, per-market edge, R-multiple on the round trip, MAE/MFE, overtrading, daily-buffer or drawdown-buffer context, best-day share, or trading-day count.
- No link from a trade to the `daily_lock`, warning, or breach events already stored in `risk_events`.
- `no_sl` looks at orders in a time window. It does not record the stop price, so it cannot produce an R.
- Revenge and size-up look only at the single prior losing trade, and only on the same challenge. They ignore a loss on another symbol a few minutes earlier only in the sense that the prior trade is whichever loss closed last; they do not measure trades-per-day or size versus the trader's own median.
- Demo accounts are included (the list walks every challenge the wallet owns). Social cards exclude demo. The branch does not say which rule it wants.
- No MAE/MFE, and no use of the candle endpoint the terminal already calls.
- The branch UI was written against an older terminal. It has not been checked against the current Trade desk.

### What on `main` the journal can already lean on

- `fills` is append-only and already has everything needed to rebuild a round trip. Positions are the live `SimAccount` map, restored from fills. Orders keep `stop_loss`, `take_profit`, `trigger_price`, and reduce-only stops.
- `funding_payments` is compacted to one row per challenge, symbol, UTC hour, and position size (`036_compact_funding`). The open hour lives in challenge state (`pendingFunding`) and is flushed when the hour closes. `allFunding()` is the right input for trade funding. A journal must not add a per-tick funding or equity row. That mistake is what `036` had to undo.
- Challenge `state` jsonb holds the risk monitor snapshot, marks, and the open funding hour. `PgChallengeStore.save` writes new ledger rows immediately and rewrites per-tick fields at most every `VOLATILE_SAVE_MS` (5 seconds) when nothing durable changed.
- `risk_events` already records `day_reset`, `warning` (50% and 80% of the daily or drawdown buffer), `daily_lock`, `breach`, and `pass`.
- Path to Funded already computes trading days and the best-day share from the same fills (`dailyLedger`, `bestDayCheck`). Day PnL there is realized PnL minus fee, minus funding, plus trade corrections. A trading day is a UTC day with a position opened or closed.
- Social and Farcaster cards treat each closing fill as a "closed trade" and compute R only when that fill has a stored stop. The journal's unit should stay the round trip, and it can reuse the same "R is null when there is no stop" rule, applied to the whole trip.
- Candles are already fetched for the terminal and for sandbox backtests (`packages/api/src/trading/candles.ts`). MAE/MFE can be computed when a trader opens a review, from that fetch, and cached. They do not need a new time series in Postgres.
- Funded routing mirrors positions to Phoenix. The trader-facing ledger remains the simulated challenge fills. The journal should read that ledger, which is what the risk rules already score.

## 11. Feature table

| Feature | hljournal | Branch `trade-journal-v1` | Proposal (v2) |
| --- | --- | --- | --- |
| Source of trades | Hyperliquid fills, pulled into local SQLite | Garuda fills, rebuilt on read | Same as the branch: rebuild on read from `fills`. No trade table |
| Round trip, flip split | Yes, with completeness flags | Yes | Yes, and keep the branch's flip rule |
| Stable id for notes | Hash of wallet, market, open anchor | Flattening fill id | Flattening fill id. Fills are append-only, so the id stays put |
| Fees | Counted once on the trade | Closing share of the fee only | Full fees of every fill in the trip |
| Funding | Attached by time window | Not attached | Attach compacted funding, plus the open hour from state |
| Review notes and tags | Thesis, notes, emotion, mistakes, tags, vocabulary | Thesis, note, setup tags, mistake tags | Keep the branch fields. Add emotion as an optional tag set. No vocabulary engine in v1 of this plan |
| Pre-trade thesis | Manual, on the trade | Pending row, applied on close | Keep the behavior. Apply it on the close path, and do not write during GET |
| Post-close prompt | None (desktop, after sync) | Toast with setup pills | Keep the toast. Add one rule-aware line when the day is close to the daily floor |
| Auto flags | None | No SL, revenge 10m, sized up after loss | Keep those three. Add overtrading and "opened while daily buffer was thin" from existing risk state |
| R-multiple | From the reviewed stop | Not on the journal (cards do it per closing fill) | Round-trip R from the stop stored on the entry or the reduce-only stop. Null when there is no stop |
| MAE / MFE | Candles, cached on the trade | Absent | Compute on review open from existing candles. Cache the result. No per-tick write |
| POI | Manual levels; Visual Lab shows distance % from entry | Absent | Later phase, optional. Store price; show distance from entry. Do not copy the hljournal schema |
| Calendar | Yes | Yes | Yes, using the same day PnL as Path to Funded |
| Session and holding time | Fixed UTC sessions and duration buckets | Absent | Yes |
| Per-market edge | R by symbol | Filter by symbol | Win rate, expectancy, and net PnL by symbol |
| Prop-rule metrics | Absent | Absent | Daily buffer, drawdown buffer, best-day share, trading days, distance to the 10% closed target |
| Visual Lab | Full chart builder | Absent | Out of the first phases. A few fixed comparisons are enough |
| Workspaces | Dockable desktop panels | Terminal tab and profile tab | Same two surfaces as the branch |
| Storage | Local SQLite, raw events plus derived trades | Two Postgres tables, facts copied onto the journal row | One review table. Facts stay on the ledger |
| License to reuse code | None (`UNLICENSED`) | Garuda's own code, unmerged | Reimplement ideas. Do not copy hljournal |

## 12. What is genuinely good in hljournal

The reconstruction is careful. Flip splits, fee proration, funding windows, missing-baseline marks, and a stable id so a rebuild does not orphan notes are the parts worth learning from. Garuda's ledger is cleaner than a Hyperliquid pull, so the same shape is cheaper for us: `position_after` is already on every fill, and the account starts flat.

The normalized POI is a small idea with a real payoff. Store the level, compare the percent distance from entry, and setups on different markets become one sample.

Coverage sits next to the metrics. A win rate over unlabeled trades is honest; an "average emotion" over three labeled trades is labeled as thin.

MAE/MFE and capture ratios answer a question win rate cannot: whether winners were given room and whether losers were held past the planned stop. Garuda can compute the excursion from candles it already fetches.

The gaps matter as much as the strengths. hljournal does not know a prop rule, does not see Garuda's daily lock, and does not flag the behaviors that fail challenges. Its risk numbers depend on the trader typing a stop after the fact. Garuda already stores the stop on the order. And the repository grants no license, so the implementation stays ours.
