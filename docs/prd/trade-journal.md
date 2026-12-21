# PRD: Trade Journaling V1

Version 1.0 · 2026-12-21 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/trade-journal-v1-406f` off `cursor/chart-themes-a94e` (`7d292dd`)

A trader closes a position and the lesson is gone unless they write it down in the next few seconds. Trade Journaling V1 catches that moment on `/terminal`, keeps a private log of every closed trade, and gives the trader a review surface on their own `/social` profile. Nothing here is public. Nothing here moves money, changes risk rules, or posts without a tap.

## 1. Goal

One line: **every closed trade is ready to tag, and the journal stays private to the wallet that traded it.**

1. On `/terminal`, a closed trade shows up in a **Journal** tab and a short post-close toast so the trader can tag setup and emotion in one click.
2. On `/social`, the trader's own profile has a **Journal** review tab: KPIs, a daily PnL calendar, setup and leak breakdowns, and a filterable feed.
3. Sharing is opt-in. **Share to `/social`** prefills the composer with a verified recap. The journal itself is never rendered on another trader's profile.

## 2. Surfaces

### 2.1 Terminal bottom pane

The bottom pane tab bar is:

`Positions` · `Open orders` · `History` · `Journal` · `Balances`

Combat Log stays the panel beside the pane, as it is today.

Each Journal row shows symbol, side, realized PnL, auto-flag pills (`No SL`, `Revenge`, `Sized up`), setup tag pills, and a thesis/note preview. The row expands inline so the trader can toggle tags, edit the thesis, and save a note. Saves go through `PUT /api/journal/:tradeRef`.

Untagged closed trades appear immediately. The list is the merge of closed trades on the open challenge and any stored journal row for that trade.

### 2.2 Pre-trade thesis

`OrderTicket` has a collapsed `+ Thesis` control. Collapsed, it adds no extra chrome. Expanded, it is a one-line input. The thesis is stored as a pending note for `(challengeId, symbol)` and lands on the journal entry when that position closes.

### 2.3 Post-close quick-tag toast

When a position on `/terminal` goes flat (manual close, reduce-only fill, TP, or SL), a toast appears:

- Headline: `SOL Long +$42.30` (loss uses the same shape with a minus).
- One-click pills: `Breakout`, `Reversal`, `Trend`, `Scalp`, `Revenge`, `Impulse`.
- `+ Note` expands a short note field.
- Auto-dismisses after about 10 seconds unless the pointer is over it or the note field is open.
- Each tap saves immediately.

### 2.4 `/social` Profile Journal tab

The tab is rendered only when the signed-in trader is viewing their own profile. Other profiles never receive journal data. The tab label carries a lock / Private badge.

The review tab contains:

| Block | Content |
| --- | --- |
| KPI strip | Total logged, win rate, avg win / avg loss, profit factor, most costly leak |
| Daily PnL calendar | Month view, green/red intensity cells, click a day to filter the feed |
| Setup and leak breakdown | Per setup tag and per auto-flag: trade count, win rate, net PnL |
| Filter bar | Symbol, setup tag, leak flag, win/loss |
| Journal feed | Cards with inline edit of thesis, tags, and note |
| Share | **Share to `/social`** opens the composer with symbol, side, PnL, and thesis/note |

## 3. Data

Postgres migration `035_trade_journal.sql` (after `034_social_avatars`).

Table `trade_journal_entries`:

- `id`, `wallet`, `challenge_id`, `trade_ref`
- Unique `(challenge_id, trade_ref)` so tagging a closed trade twice updates the same row
- `symbol`, `side`, `entry_price`, `exit_price`, `size`, `realized_pnl`, `opened_at`, `closed_at`
- `thesis`, `setup_tags` (jsonb string array), `mistake_tags` (jsonb string array), `auto_flags` (jsonb string array), `note`
- `created_at`, `updated_at`

`trade_ref` is the fill id that flattened the position.

Pending thesis lives in `trade_journal_pending_thesis`, keyed by `(wallet, challenge_id, symbol)`.

A closed trade is a round trip on one challenge and symbol: from flat to open, through to flat again. Realized PnL is the sum of net PnL on the closing fills (gross realized minus the closed share of fees).

## 4. Auto-flags

Computed on the server from the challenge ledger. Deterministic. Recomputed on every read.

| Flag | Rule |
| --- | --- |
| `no_sl` | No stop-loss was attached during the trade's lifetime (no reduce-only stop, no entry `stopLoss`, close was not a stop fill). |
| `revenge_10m` | The trade opened within 10 minutes of a prior realized loss on the same challenge. |
| `sized_up_after_loss` | The trade's notional was more than 1.5× the prior losing trade's notional, and it opened within 30 minutes of that loss. |

UI labels: `No SL`, `Revenge`, `Sized up`.

## 5. API

Owner-authenticated. Private to the signed-in wallet. Another wallet gets 401 when signed out, and 403/404 when the trade is not theirs.

- `GET /api/journal` — list entries for the caller. Optional filters: `challengeId`, `symbol`, `tag`, `flag`, `result` (`win` / `loss`). Merges closed trades from the caller's challenges so untagged trades appear at once. Response includes `entries`, `byDay`, `byTag`, `byFlag`, `summary`.
- `PUT /api/journal/:tradeRef` — upsert `thesis`, `setup_tags`, `mistake_tags`, `note`. Body includes `challengeId`. Idempotent on `(challenge_id, trade_ref)`.
- `PUT /api/journal/pending-thesis` — store or clear the pending pre-trade thesis for `(challengeId, symbol)`.

## 6. Privacy

- Journal routes never return another wallet's entries.
- `/social` profile Journal tab is client-gated on `viewer.self` and server-gated because `GET /api/journal` only reads the session wallet.
- Share is a composer prefill. The trader still taps Post.

## 7. Stub parity

`pnpm web:stub` serves the same routes from memory. The first journal read for a signed-in wallet seeds realistic closed trades (wins, losses, no-SL, revenge, sized-up) and a few tagged rows so every surface can be previewed without a live book.

## 8. Out of scope

Public journal pages. Auto-posting. Editing closed-trade PnL. Journal on demo-only marketing pages. Changing Path to Funded, payouts, or checkout.

## 9. Acceptance

- Terminal Journal tab lists closed trades and saves tags/notes.
- Closing a position shows the quick-tag toast; a pill save survives reload.
- Own `/social` profile shows the Journal review tab with KPIs, calendar, breakdown, filters, and share prefill. Another profile does not.
- Auto-flags match the three rules. Upsert is idempotent. A second wallet cannot read or write the first wallet's journal.
- `pnpm test`, API and web `tsc --noEmit`, and the production web build pass.
