# PRD: Polymarket GPU compute perps for evaluation

Version 1.0 · 2026-12-21 · Owner: Anthony (garuda.markets) · Status: built on `cursor/polymarket-compute-markets-edc4`

## 1. Goal

Add Polymarket Perps GPU-hour markets **H100, H200, B200, B300** to Garuda so evaluation and demo accounts can paper-trade them against the live Polymarket book. Funded accounts stay on Phoenix. Live-money flags stay untouched.

## 2. Problem

Garuda evaluation currently prices every whitelist market from Phoenix. Polymarket lists GPU compute perps that Phoenix does not. Traders cannot try those markets in a challenge, and mixing the two venues in one Phoenix client would put live Phoenix feeds at risk.

## 3. Scope

In scope:
- Public market data from Polymarket Perps (`https://api.perpetuals.polymarket.com`) through the official TypeScript SDK `@polymarket/client` (`createPublicClient()`).
- Eval / demo / sandbox simulation on the four compute symbols.
- Composite feed: Phoenix symbols keep the existing Phoenix path; compute symbols use Polymarket.
- Rules, risk, worker ticks, orderbook, candles, tape, and order placement for eval.
- Terminal Compute tab, 3-decimal GPU-hour prices, eval-only labelling.

Out of scope:
- Funded routing of H100 / H200 / B200 / B300.
- Any change to `FUNDED_LIVE_MARKETS`, `FUNDED_LIVE_ROUTING`, `FUNDED_LIVE_DRY_RUN`, `ROUTING_ENABLED`, `GARUDA_FUNDED_MAINNET`, or other live-money flags.
- Authenticated Polymarket trading (`createSecureClient`, sessions, deposits).
- Deploy, VPS, rulebook version bump.

## 4. Instrument specs (live Polymarket Perps, read 2026-12-21)

Verified with `createPublicClient().fetchPerpsInstruments()` and `GET /v1/info/instruments`.

| Garuda symbol | Venue symbol | instrument_id | max leverage | funding | qty decimals | price decimals | min notional |
| --- | --- | --- | --- | --- | --- | --- | --- |
| H100 | H100-USD | 99 | 3x | 1h | 3 | 3 | $10 |
| B300 | B300-USD | 100 | 3x | 1h | 3 | 3 | $10 |
| B200 | B200-USD | 101 | 3x | 1h | 3 | 3 | $10 |
| H200 | H200-USD | 111 | 3x | 1h | 3 | 3 | $10 |

- Quote asset on the venue is pUSD; Garuda treats prices as USD GPU-hour quotes (H100 printed about $2.727).
- Venue category is `commodity`. Garuda lists them as class `compute` so they do not inherit the 8x commodity cap.
- Funding rate on the ticker is already a fraction per hour (same unit as the sim).
- Marks seen: H100 ~2.73, H200 ~5.04, B200 ~7.79, B300 ~10.35.
- Live books on the read date cleared Garuda's circuit breaker (spread ≤ 100 bps, ±0.5% depth ≥ $10k). H200 was the widest (~61 bps).

## 5. Architecture

```
Challenge / worker / HTTP
        │
        ▼
 CachedProvider
        │
        ▼
 CompositeMarketDataProvider
   ├─ Phoenix symbols  → PhoenixSdkProvider (or recorded Phoenix replay)
   └─ H100/H200/B200/B300 → PolymarketPerpsProvider (SDK public client)
                              └─ last-good cache, then recorded compute books
```

- Phoenix ping failure still falls back to recorded Phoenix books. Compute stays on its own venue (live, then recorded compute books). A Polymarket outage does not flip Phoenix markets to replay.
- SDK reads used: `fetchPerpsInstruments`, `fetchPerpsTicker` / `fetchPerpsTickers`, `fetchPerpsBook`, `listPerpsCandles`, `listPerpsTrades`. Direct REST is only a fallback if a specific SDK read is missing.
- Worker stays on `PollingFeed`. Public REST polling is enough; a websocket is optional later.
- `@polymarket/client` 0.24.0 declares Node ≥ 24. This environment is Node 22 and the public reads succeeded; document that constraint.

## 6. Risk and leverage

- Class `compute`, cap **3x**, matching Polymarket `max_leverage`.
- Same daily loss, static drawdown, stale feed, circuit breaker, SL/TP, and liquidation/breach path as other eval markets.
- Size step 0.001 GPU-hours (`quantity_decimals: 3`).
- Opening orders below $10 notional are rejected (`min_notional`).
- Sim fees stay Garuda's published 0.035% / 0.005% (conservative vs Polymarket's lower schedule).

## 7. Eval-only boundary

- The four symbols are on the sim whitelist.
- They are **not** added to `FUNDED_LIVE_MARKETS`.
- A funded account cannot open or increase a compute position (`eval_only_market`). Reduce-only remains available if a position somehow exists.
- When funded live routing is `live`, non-allowlist symbols already reject with `not_on_live_book`. The eval-only gate covers the default case where funded fills still simulate.
- Funded routing continues to talk only to Phoenix.

## 8. UI

- Market picker tab **Compute** (`class === "compute"`).
- Prices print at 3 decimals (`2.727`).
- Picker rows show an **Eval** tag.
- Markets page lists the four under Compute, evaluation only.
- Own-art GPU badges; no third-party logos.

## 9. Test plan

- Unit tests with a fake Polymarket client (no CI network): book mapping, funding fraction, candle/trade mapping, composite routing, Phoenix isolation, fallback to recorded books.
- Risk: whitelist length 57, class `compute`, 3x cap, funded allowlist unchanged.
- API: `/rules`, `/markets/H100`, candles, eval fill, 4x reject, min notional, funded reject, Phoenix SOL still fills.
- Web: Compute group, 3 decimals, size step 0.001.
- Router: default `FUNDED_LIVE_MARKETS` still EURUSD, GBPUSD, USDJPY; compute symbols absent.
- Optional live sanity (`LIVE=1`) against `https://api.perpetuals.polymarket.com`.
- `pnpm test`, web `tsc --noEmit`, production web build.

## 10. Funded follow-up (not this change)

Adding these markets for funded trading is a separate project: Polymarket is a different venue from Phoenix (pUSD, EVM session keys, different fees and margin). It needs a funded execution path, allowlist, dry-run, and mainnet guards of its own. Evaluation listing does not start that work.
