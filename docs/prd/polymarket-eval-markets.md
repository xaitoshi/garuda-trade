# PRD: Polymarket Compute and Pre-IPO markets for evaluation

Version 1.1 · 2026-12-21 · Owner: Anthony (garuda.markets) · Status: built on `cursor/polymarket-compute-markets-edc4`

This supersedes the Compute-only draft in `docs/prd/polymarket-compute-markets.md`.

## 1. Goal

Add Polymarket Perps **Compute** (`H100`, `H200`, `B200`, `B300`) and **AI Pre-IPO** (`OPENAI`, `ANT`, `DEEPSEEK`, `DATABRICKS`, `PERPLEXITY`, `COGNITION`, `CBRS`, `UNITREE`) so evaluation and demo accounts can paper-trade them against the live Polymarket book. Funded accounts stay on Phoenix. Live-money flags stay untouched.

## 2. Problem

Garuda evaluation prices Phoenix markets only. Polymarket lists GPU-hour and AI Pre-IPO perps that Phoenix does not. Those markets need their own public feed, categories, decimals, and leverage caps, without putting Phoenix or funded routing at risk.

## 3. Scope

In scope:
- Public market data from `https://api.perpetuals.polymarket.com` through `@polymarket/client` (`createPublicClient()`).
- Eval / demo / sandbox simulation on the 12 symbols.
- Composite feed: Phoenix symbols stay on Phoenix; Compute and Pre-IPO use Polymarket.
- Terminal tabs **Compute** and **Pre-IPO**.
- Per-instrument max leverage (3x or 10x) and price / quantity decimals.

Out of scope:
- Funded routing of any of the 12 markets.
- Any change to `FUNDED_LIVE_MARKETS`, `FUNDED_LIVE_ROUTING`, `FUNDED_LIVE_DRY_RUN`, `ROUTING_ENABLED`, `GARUDA_FUNDED_MAINNET`.
- Authenticated Polymarket trading.
- Other Polymarket Pre-IPO names that were not requested (ANDURIL, RAMP, REVOLUT, STRIPE).
- Deploy, VPS, rulebook version bump.

## 4. Instrument specs (live Polymarket Perps, read 2026-12-21)

| Garuda | Venue | id | class | max lev | price dp | qty dp | min notional |
| --- | --- | --- | --- | --- | --- | --- | --- |
| H100 | H100-USD | 99 | compute | 3x | 3 | 3 | $10 |
| B300 | B300-USD | 100 | compute | 3x | 3 | 3 | $10 |
| B200 | B200-USD | 101 | compute | 3x | 3 | 3 | $10 |
| H200 | H200-USD | 111 | compute | 3x | 3 | 3 | $10 |
| OPENAI | OPENAI-USD | 102 | pre_ipo | 10x | 1 | 5 | $10 |
| ANT | ANT-USD | 97 | pre_ipo | 10x | 3 | 3 | $10 |
| DEEPSEEK | DEEPSEEK-USD | 110 | pre_ipo | 3x | 2 | 4 | $10 |
| DATABRICKS | DATABRICKS-USD | 103 | pre_ipo | 3x | 2 | 4 | $10 |
| PERPLEXITY | PERPLEXITY-USD | 104 | pre_ipo | 3x | 2 | 4 | $10 |
| COGNITION | COGNITION-USD | 105 | pre_ipo | 3x | 2 | 4 | $10 |
| CBRS | CBRS-USD | 85 | pre_ipo | 10x | 2 | 4 | $10 |
| UNITREE | UNITREE-USD | 90 | pre_ipo | 10x | 3 | 3 | $10 |

- Funding interval is 1h. Ticker funding is already a fraction per hour.
- Venue categories vary (`commodity`, `equity`, `pre_ipo`). Garuda uses `compute` and `pre_ipo` so these names do not inherit Phoenix equity or commodity caps.
- Marks seen: H100 ~2.72, OPENAI ~1400, ANT ~144, DEEPSEEK ~281, DATABRICKS ~242, PERPLEXITY ~40, COGNITION ~79, CBRS ~139, UNITREE ~106.

## 5. Architecture

```
CachedProvider
  └─ CompositeMarketDataProvider
       ├─ Phoenix symbols → PhoenixSdkProvider (or recorded Phoenix replay)
       └─ Compute + Pre-IPO → PolymarketPerpsProvider (SDK public client)
                                └─ last-good cache, then recorded Polymarket books
```

A Polymarket outage does not flip Phoenix markets to replay. Phoenix being down does not move Compute or Pre-IPO onto Phoenix.

## 6. Risk and leverage

- Compute class cap 3x.
- Pre-IPO class cap 10x, with per-symbol caps matching Polymarket: OPENAI / ANT / CBRS / UNITREE 10x; DEEPSEEK / DATABRICKS / PERPLEXITY / COGNITION 3x.
- Same daily loss, drawdown, stale feed, SL/TP, and breach path as other eval markets.
- Opening orders below $10 notional are rejected.
- Live circuit breaker is unchanged: spread > 100 bps or ±0.5% depth < $10k pauses new orders. On the 2026-12-21 read, DEEPSEEK (~1075 bps), PERPLEXITY, and UNITREE were thinner than that bar; OPENAI, ANT, DATABRICKS, COGNITION, and CBRS cleared it. The breaker is working as designed.

## 7. Eval-only boundary

- All 12 symbols are on the sim whitelist.
- None are added to `FUNDED_LIVE_MARKETS`.
- Funded accounts cannot open or increase these positions (`eval_only_market`). Reduce-only remains available if a position exists.
- Funded routing continues to talk only to Phoenix.

## 8. UI

- Picker tabs **Compute** and **Pre-IPO**.
- Prices use each instrument's Polymarket decimals (OPENAI `1400.2`, H100 `2.724`, ANT `143.988`).
- Size steps use venue quantity decimals.
- Picker rows show an **Eval** tag.
- Own-art badges; no third-party logos.

## 9. Test plan

- Fake Polymarket client tests: book mapping, composite routing, Phoenix isolation.
- Risk: whitelist length 65, class and leverage per symbol, funded allowlist unchanged.
- API: `/rules`, books, candles, eval fill on H100 and OPENAI, leverage reject, min notional, funded reject.
- Web: both groups, decimals, size steps.
- Router: default allowlist still EURUSD, GBPUSD, USDJPY.
- Optional `LIVE=1` sanity against Polymarket.
- `pnpm test`, web `tsc --noEmit`, production web build.

## 10. Funded follow-up (not this change)

Funded trading on Polymarket is a separate venue project (pUSD, session keys, fees, margin). Evaluation listing does not start that work.
