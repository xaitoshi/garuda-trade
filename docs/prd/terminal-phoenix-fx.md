# PRD: Phoenix FX markets in the terminal

Version 1.0 · 2026-12-14 · Owner: Anthony (garuda.markets) · Status: built on `cursor/terminal-phoenix-fx` (base caabd76, points release), not deployed

## 1. Goal

Anthony: "phoenix already has fx markets, can you add them to the terminal".

Phoenix lists three FX perps. Show them in the /terminal market picker as their own "FX" group, with live prices that read like FX prices, for evaluation (paper) trading under the same risk rules, and routed to the matching Phoenix market for funded accounts. Live routing stays off.

## 2. Research (Phoenix public API, read 2026-12-14)

Source: `GET https://perp-api.phoenix.trade/exchange/markets` (116 markets), plus the orderbook, stats and candles reads through the Rise SDK the repo already uses. Read-only, no keys.

| Symbol | Name (Phoenix) | Phoenix max leverage | Garuda cap | Base lot | Price decimals seen | Phoenix taker / maker fee | Status |
| --- | --- | --- | --- | --- | --- | --- | --- |
| EURUSD | Euro, USD per EUR | 100x | 25x | 0.1 | 5 | 0.0035% / 0.0005% | active |
| GBPUSD | Pound Sterling, USD per GBP | 100x | 25x | 0.1 | 5 | 0.0035% / 0.0005% | active |
| USDJPY | Yen, JPY per USD | 100x | 25x | 0.001 | 3 | 0.0035% / 0.0005% | active |

- These are the only FX markets Phoenix lists. Every other symbol in the list is crypto, an equity/ETF, or a commodity (GOLD, SILVER, WTIOIL, COPPER). There is no AUD, CAD, CHF, CNH or DXY market, so none are added.
- Market addresses (public, from the list): EURUSD `4Wt8wEQ1Th77qQfSjzq81xMTZcqwDpefompfhg7rZHpg`, GBPUSD `BbMQ8eAQGjCjVxd4kUP9CMgmoHx2FNhcXYFanAS5hpkJ`, USDJPY `BYg7gMEExVWeDYsqEKxnFUftWEXqKnVDZkYN3XwzhNTb`. The code never needs them: the Rise SDK resolves the symbol.
- Hours: Phoenix FX carries `commodityMetadata` with `status`, `isAfterHours` and `isReopen`, and `marketStatus`. There is no `calendar` object for FX (gold has one). The weekend close was not observable on a Monday, so closed behaviour is handled from those flags and not from a hard-coded schedule.
- Price feed: Phoenix orderbook, mark, funding and candles (`/v1/candles/{symbol}`), the same feeds as every other market. CoinGecko is never used for FX.
- Size units: book size is in base units and the book carries about $5k of notional at the top level for all three (size × price), so the engine's `size × price` notional is right for USDJPY too (PnL = size × price change, USD-settled).

## 3. How the terminal works today (what already covers FX)

- `@garuda/risk-engine` whitelists EURUSD, GBPUSD and USDJPY (class `fx`, 25x). `GET /rules` returns them, so the terminal already receives them.
- `GET /markets/:symbol` and `/markets/:symbol/candles` serve any whitelisted symbol from Phoenix (replay fixtures when Phoenix is unreachable).
- Eval fills: `service.placeOrder` walks the live book, rejects with `market_closed:<reason>` when the snapshot is not tradable, applies the circuit breaker and the class leverage cap.
- Funded routing: `FUNDED_LIVE_MARKETS` defaults to these three; the router passes the symbol to Phoenix and rounds size down to the base lot.

## 4. Gaps (what this PRD fixes)

1. The picker has Crypto, Stocks and Commodities groups only. FX is reachable only by typing in the search box.
2. `px()` prints 2 decimals for any price above 1: EURUSD shows as 1.08, so the book, spread, chart axis, TP/SL and entry prices are useless. FX needs 5 decimals (JPY pair 3).
3. No token art: FX shows a three-letter monogram.
4. Closed-hours text is the raw reason ("after_hours", "session_closed"), and the picker does not say a market is closed.
5. No offline recording for FX, so with Phoenix unreachable the terminal has no FX book.
6. No tests pin any of the above.

## 5. Design

- **Picker**: new "FX" group (`class === "fx"`) between Stocks and Commodities. A row for a closed market shows a "Closed" tag. Search keeps working across groups.
- **Price formatting**: `priceDecimals(symbol)` in `lib/format.ts` (EURUSD 5, GBPUSD 5, USDJPY 3, others unchanged). `px(n, symbol?)` uses it, and every terminal price (header mark, bid/ask, book, trade tape, chart axis and OHLC, ticket, positions, orders, fills, TP/SL, close dialog, picker) passes the symbol.
- **Icons**: `EURUSD.svg`, `GBPUSD.svg`, `USDJPY.svg` in `public/tokens`: simple own-art currency badges (€, £, ¥). No third-party logos.
- **Closed text**: `closedText(reason)` maps Phoenix reasons to plain words ("Closed for the weekend or session break", "Market paused") and is used in the banner, ticket note and picker tag.
- **Fixtures**: record real EURUSD, GBPUSD and USDJPY books into `phoenix-books.json` (public reads, merge, other markets untouched). `scripts/record-fixtures.ts` gains the three symbols and a `FIXTURE_ONLY` filter.
- **Eval rules**: unchanged. Same daily loss, drawdown, leverage-after-fill, circuit breaker and 25x cap. No per-market leverage change is needed: Phoenix allows 100x and Garuda's 25x is the lower.
- **Funded routing**: no code change. Add tests that the default allowlist routes FX and the symbol reaches the venue untouched. FUNDED_LIVE_ROUTING and every live flag stay as they are.

## 6. Risks

- **Hours and weekend gaps**: FX closes on weekends. While closed the market is untradable (new orders rejected, the ticket button says "Market closed"). Reduce-only orders pass the closed check by design, so a position can be reduced when the market is open again or the feed is live. On reopen the mark can gap past a stop; the breach logic already evaluates equity at the new mark, so a gap can end a challenge. Trade FX with that in mind. Not changed here.
- **Fees**: Phoenix charges FX 0.0035% taker / 0.0005% maker. The sim charges the global 0.035% / 0.005% (10× higher), so eval FX is more expensive than the venue and funded mirror. This is conservative and matches the published rulebook, so it is left alone. Decision for Anthony: add a per-market fee override and publish it.
- **Static decimals**: price decimals are a table, so a Phoenix tick change would need an edit (tested against the recorded books).
- **USDJPY units**: treated as a USD-settled index perp (see §2). Confirmed from the book's notional, not from Phoenix docs.
- **Thin books**: FX top-of-book is about $5k per level. The $10k side-depth circuit breaker (within 0.5%) passes today; a thin hour could trip `circuit_breaker:depth`, which is working as designed.
- **Candles gaps over the weekend**: the chart has no bars while the market is closed. The chart is not padded.

## 7. Tasks

1. PRD (this file).
2. Format: `priceDecimals`, `px(n, symbol)`, `closedText`, unit tests.
3. Picker: FX group, closed tag, symbol-aware price. Tests for the grouping.
4. Wire the symbol into every terminal price site.
5. Icons.
6. Fixtures and recorder script. Tests that FX serves from replay (book, candles, eval fill, closed reject, 25x cap, circuit breaker passes on recorded books).
7. Router test: FX default allowlist and symbol pass-through; no live flags touched.
8. Typecheck, full tests, web build, screenshots.

## 8. Tests

- web: `priceDecimals`/`px` for the three pairs and unchanged for SOL, BTC, DOGE; picker groups include FX; `closedText`.
- api: `/rules` lists the three as `fx` at 25x; `/markets/EURUSD` and `/candles`; an EURUSD market order fills on a demo account; closed market rejects `market_closed:after_hours`; 26x leverage rejected.
- router: default `FUNDED_LIVE_MARKETS` routes the three, GBPUSD order reaches the venue unchanged, a non-listed symbol is rejected.
- Full suite, typecheck, `VITE_MINIAPP_TRADING=1 VITE_FARCASTER_WALLET=1` web build.

## 9. Out of scope

Deploy, live routing, new markets Phoenix does not list, per-market fees, rulebook text changes.

## 10. Ops

No migration. No env change. No new dependency.
