# PRD: Phoenix FX markets, wave 2 (USDKRW, USDCHF, USDCAD, AUDUSD)

Version 1.0 · 2026-12-16 · Owner: Anthony (garuda.markets) · Status: built on `cursor/phoenix-fx-markets` (base 5601684 = web 5601684 + API 7989c35), not deployed

## 1. Goal

Anthony: "Now fx markets on phoenix ... Add them to garuda, since we r using phoenix SDK."

Phoenix tweeted on 2026-12-16 05:03 SGT (2026-12-15 21:03 UTC): "Now live on Phoenix: USD/KRW, USD/CHF, USD/CAD, AUD/USD. Tradable as perps on Solana at up to 100x leverage." Add them next to the FX trio already on Garuda (EURUSD, GBPUSD, USDJPY, docs/prd/terminal-phoenix-fx.md) for evaluation trading, with prices that read like FX, and a routing path for funded accounts that stays off.

## 2. Research (Phoenix public API, read 2026-12-16, read-only)

Source: `GET https://perp-api.phoenix.trade/exchange/markets` (125 markets) and the book/mark stream through the Rise SDK the repo already uses (`@ellipsis-labs/rise` ^0.7.4). **No SDK upgrade is needed**: the SDK loads markets from the API, and the four resolve by symbol, stream and snapshot today.

| Symbol | Name | Status | Phoenix max lev | Base lot | Price decimals | Taker / maker | Funding | Spread seen | Garuda cap |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| USDKRW | Won, KRW per USD | active | 100x | 0.0001 | 2 (1348.62) | 0.035% / 0.005% | hourly interval, 8h period, max 0.23%/h | ~50 bps | **5x (proposed)** |
| USDCHF | Swiss Franc, CHF per USD | active | 100x | 1 | 5 (0.87016) | 0.035% / 0.005% | same, max 0.23%/h | ~5 bps | 25x |
| USDCAD | Canadian Dollar, CAD per USD | active | 100x | 0.1 | 5 (1.44432) | 0.035% / 0.005% | same, max 0.23%/h | ~2-4 bps | 25x |
| AUDUSD | Australian Dollar, USD per AUD | active | 100x | 1 | 5 (0.64246) | 0.035% / 0.005% | same, max 0.23%/h | ~2 bps | 25x |

- Market addresses (public): USDKRW `65hdMzScKRNhC3kbw4bf8LYDHDARgk6JZnEecwgdGsP9`, USDCHF `64GXnpUbLQcb3pizZhMkzWzdmUs2mWsVJcd164dSBwqV`, USDCAD `CN3mjwyUGsQXxBxmnMETyqT6hh2SfCJxgbJQbNTn9mxn`, AUDUSD `FnSoifo8ALrT53KePcGjX23F9Gk955y8p8LjysH4FBWQ`. The code never needs them: the SDK resolves the symbol.
- Fees: unlike the first trio (0.0035% / 0.0005%), Phoenix charges these four 0.035% / 0.005%, the same as the sim's global rate. Eval and venue fees match.
- Hours: like the trio, each carries `commodityMetadata` (status, isAfterHours, isReopen) and no calendar. All four were `active` on a Wednesday.
- Units: USD-settled index perps. PnL = size × price change in USDC, notional = size × price (same treatment as USDJPY). Book depth within 0.5% of mid is about $270k-$360k per side, far above the $10k circuit breaker.
- Funding was 0 at listing (open interest small). Max funding per interval is about 0.23%.

## 3. Pairs and caps

- Whitelist: class `fx`, so all of them are in the FX picker group.
- Cap: the FX class cap (25x, the rulebook's FX reservation, which the trio uses) for USDCHF, USDCAD, AUDUSD.
- **USDKRW 5x (decision for Anthony).** Its book is about 50 bps wide. At 25x a market order loses about 9% of equity to the spread at once, and the test shows even 10x trips the 3% daily loss on the fill. A per-market cap (`LEVERAGE_CAP_BY_SYMBOL`) holds it at 5x. Options: keep 5x, raise it when Phoenix tightens the book, or leave USDKRW out.
- Tiers: every tier, same as the trio (the whitelist is per firm, not per tier). Decision for Anthony if FX should be limited by tier.

## 4. Price precision and size

- `priceDecimals`: USDKRW 2, USDCHF 5, USDCAD 5, AUDUSD 5 (USDKRW prints 1,348.62). Every terminal price site already passes the symbol.
- Size step from price already equals the Phoenix base lot for all four (USDKRW 0.0001, USDCHF 1, USDCAD 0.1, AUDUSD 1). The router rounds down to the base lot from the SDK.

## 5. Market hours (weekends)

Same handling as the trio and GOLD, from Phoenix's flags, not a hard-coded calendar:
- Closed (`after_hours` / `session_*` / paused): new orders are rejected with `market_closed:<reason>`; the ticket says "Market closed" and the picker shows a Closed tag.
- Reduce-only orders pass the closed check, so a position can be cut when a book is there.
- Open positions stay open over the weekend at the last mark. Resting limit orders stay resting and fill only against a live book.
- Daily loss and drawdown keep using the mark. A Monday gap can move the mark past a stop and breach a challenge; that is the existing behaviour and is documented, not changed.
- Inactivity: the only inactivity rule is 90-day dormancy, which a weekend does not touch.

## 6. Funding

Phoenix funding feeds the sim the same way as every market (hourly rate from the snapshot). Nothing new.

## 7. Funded routing

- The router passes the symbol to Phoenix and rounds to the base lot. No code change.
- **The funded default allowlist stays EURUSD, GBPUSD, USDJPY.** The four are evaluation-only until Anthony adds them to `FUNDED_LIVE_MARKETS` (an env value). FUNDED_LIVE_ROUTING, FUNDED_LIVE_DRY_RUN and every live flag stay as they are. Tests show an allowlist that names them is parsed correctly.

## 8. UI

FX picker group (already there), icons (own-art badges: ₩, Fr, C$, A$), FX decimals, rule page FX line lists all seven, closed text unchanged.

## 9. Not changed / decisions for Anthony

1. USDKRW cap 5x (or exclude).
2. Add the four to the funded routing allowlist, and when.
3. Rulebook version: the whitelist grows (docs/trading-rules.md table updated). RULES_VERSION and the changelog are not bumped in this branch; bump to 1.6.0 at deploy if he wants it published.
4. The sandbox recorder default (`SANDBOX_RECORDER_SYMBOLS`) still records BTC, ETH, SOL and the trio.

## 10. Tests

- api `fx-markets-dec15.test.ts`: whitelist and caps, /rules, books and candles from recorded live books, eval fill with fee, cap enforcement, USDKRW spread breach rationale, weekend closed rejection with reduce-only pass, funded default unchanged.
- web: decimals, icons, size steps vs base lots.
- router: default allowlist unchanged; an override that names the four parses.
- risk-engine: whitelist count 53.
- `scripts/fx-live-check.ts`: read-only live stream check.

## 11. Ops

No migration. No env change. No new dependency. API and web ship together (the web needs /rules to list them; the API change is the whitelist).
