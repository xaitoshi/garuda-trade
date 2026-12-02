# PRD: Sandbox and trading API

Version 1.0 · 2026-12-02 · Owner: Anthony (garuda.markets)

Founder decision (t1187u): ship the sandbox first, then connected trading on challenge accounts. Founder update (t1193u): long-range crypto history comes from CoinGecko. The key is read from the environment only.

This document is the spec. It does not change payout math, Path to Funded numbers, or `FUNDED_LIVE_*` / `ROUTING_ENABLED`.

## 1. What this is

A trader (or their own Claude) can:

1. Backtest a strategy on historical prices against Garuda's published rules.
2. Paper-trade a sandbox account on the live Phoenix book, through the same risk engine as an evaluation.
3. Later, with a separate key, place orders on a challenge account they already own.

Garuda does not host the strategy and does not hold an Anthropic key. The client calls Garuda.

Vanta's prop API is the category reference (one key, one account, same rules as the terminal, no payouts). Garuda adds market data, a sandbox, and backtests, which Vanta does not offer. Auth is Bearer with the secret hashed at rest, not HMAC.

## 2. Rules the simulator uses

The numbers are not copied here. They are `COMMON_RULES` in `packages/rules/src/published.ts`, evaluated by `RiskMonitor` and `fundedProgress`.

| Rule | Meaning in a backtest or paper account |
| --- | --- |
| 10% target | Closed balance, not open profit |
| Flat book | No open position at the end (a pass never flattens for you) |
| 3 UTC days | A day counts when a position is opened or closed |
| Best day ≤ 50% | Of the sum of profitable days. Soft gate, not a breach |
| 3% daily loss | Equity versus the start-of-day balance. A touch breaches |
| 6% static drawdown | Equity versus the starting balance. A touch breaches |

Tiers for a sandbox account: Squire $5,000, Knight $10,000, Paladin $15,000, Ascended $25,000.

## 3. Phase 1 — Sandbox

### 3.1 Page `/sandbox`

Same visual system as the rest of the site. The trader picks:

- a Phoenix market (crypto and EURUSD / GBPUSD / USDJPY)
- a timeframe and a date range
- a tier

Strategy input:

- a JSON list of timestamped orders, pasted or uploaded
- or a built-in template: moving-average cross, or breakout, with parameters

Output:

- equity curve
- trades table
- a rules verdict: each rule passed or failed, and when

`/sandbox/docs` explains keys, curl, and how to connect Claude.

### 3.2 Fill model

Backtests walk candles. They do not walk a historical L2 book.

- Market orders fill at the next bar's open.
- The fill is worse than that open by half the spread plus slippage. Defaults: FX 1 bp spread, major crypto 2 bp, everything else 3 bp, plus 1 bp slippage. Fees are Phoenix taker 0.035% and maker 0.005% (`PHOENIX_FEES`).
- A resting limit fills only when the bar trades through the price (`low < limit` for a buy, `high > limit` for a sell), at the limit, as maker.
- If a stop and a target are both inside the same bar, the stop fills and the target does not.
- A stop that gaps through fills at the open, still as a taker.
- Equity is checked on the adverse wick. A touch of the daily or static floor breaches and flattens there.
- Funding is applied when a bar carries an hourly rate. When it does not, the result says funding was unavailable.

Every result includes a caveat that this approximates Phoenix fills. It is not a replay of the book.

### 3.3 Candles

`GET /v1/candles` proxies and caches history.

Phoenix public candles, verified 2026-12-02 against the live API and the docs at `https://docs.phoenix.trade/api/exchange/get-candles`:

```
GET https://perp-api.phoenix.trade/v1/candles/{symbol}?timeframe=&startTime=&endTime=&limit=
```

`timeframe` is required. `startTime` and `endTime` are milliseconds. `limit` defaults to 2500 on Phoenix. A candle has `time`, `open`, `high`, `low`, `close`, and optional mark OHLC, volume, and trade count.

CoinGecko is the long-range source for crypto only (the Analyst host `pro-api.coingecko.com`). The process reads `COINGECKO_API_KEY` and sends it as a request header. The browser never sees it.

- Crypto, hourly and daily: `GET /api/v3/coins/{id}/ohlc/range`.
- Crypto, sub-hour, when the symbol has a Solana mint (SOL, JUP): on-chain pool OHLCV. The top pool is resolved and cached.
- Phoenix bars overwrite CoinGecko on the same timestamp, so the recent window stays Phoenix-shaped.
- FX, equities, and commodities stay on Phoenix. They are not CoinGecko coins.
- No key, or a CoinGecko error: Phoenix candles only, with a note. The request still succeeds when Phoenix has bars.

Responses that contain CoinGecko bars include the attribution `Data by Coingecko API`. The chart and the docs show the same line.

Cache: memory, and `candle_cache` when Postgres is on. Historical chunks are reused. Outbound calls are capped (`COINGECKO_MAX_RPM`, default 30).

### 3.4 Paper account

One sandbox account per wallet. It uses `SimEngine` on the live Phoenix book and `RiskMonitor` for the rules. Nothing is written to `challenges`. A paper order cannot graduate, pay out, or reach the funded router.

### 3.5 Recorder

`SANDBOX_RECORDER=true` (default off; only that value, case-insensitive) subscribes to Phoenix WebSocket public fills and the L2 book and stores top-of-book plus trades in `market_ticks`.

`SANDBOX_RECORDER_SYMBOLS` defaults to `BTC,ETH,SOL,EURUSD,GBPUSD,USDJPY`. `SANDBOX_TICK_RETENTION_HOURS` defaults to 72. `SANDBOX_TICK_MAX_ROWS` defaults to 200000. Older rows are deleted. Later backtests can replay this tape. v1 backtests still use candles.

### 3.6 API keys

Created from `/sandbox` with a wallet signature over a canonical message (wallet, name, mode, scopes, account, timestamp). The timestamp must be within five minutes. The same message cannot be reused.

- Id `gk_…` is public. Secret `gks_…` is shown once.
- Only the SHA-256 of the secret is stored. `Authorization: Bearer gks_…`.
- Scopes: `read`, `trade`. `trade` includes `read`.
- Mode: `sandbox` or `connected`. Bound to one account. Max 3 active keys per account. Revoke is immediate.
- A key cannot buy a challenge, request a payout, or change settings.

### 3.7 Rate limits

Fixed window, per key, headers on every `/v1` response (`X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`, and `Retry-After` on 429).

| Budget | Default |
| --- | --- |
| Reads | 120 / minute |
| Candles | 30 / minute (also a read) |
| Sandbox writes | 60 / minute |
| Connected writes | 20 / minute |
| Backtests | 8 / minute |
| Reject storm | 30 rejects in 10 minutes pauses writes for 15 minutes. One success clears the count. |

`Idempotency-Key` on writes. Unknown order fields are rejected. The server never accepts a client fill price.

### 3.8 MCP

`POST /mcp` and `POST /api/mcp` speak Streamable HTTP (JSON-RPC). Tools: `get_rules`, `get_markets`, `get_candles`, `run_backtest`, `get_backtest`, `get_account`, `get_positions`, `get_orders`, `get_fills`, `place_order`, `cancel_order`, `flatten`.

The same Bearer key. A connected `trade` key can place challenge orders. Docs tell the trader to start on a sandbox key.

The public paths are `https://garuda.markets/api/v1` and `https://garuda.markets/api/mcp`. Nginx and the Vite dev proxy strip `/api`, so the process also serves `/v1` and `/mcp`.

## 4. Phase 2 — Connected challenge trading

A `connected` key is bound to one evaluation the wallet owns.

- Place, cancel, and flatten call `ChallengeService` (the eval order path). The risk engine is the one the terminal uses.
- Optional caps on the key: max order notional, max orders per minute, and a daily-loss stop that blocks new exposure. Closes and cancels still pass the caps.
- Every order is written to `api_order_log` with the key id.
- A funded account is refused with `funded_api_disabled`. The message says funded routing is not on the API yet. The handler returns before `placeOrder`, so it cannot reach `FUNDED_LIVE_*`.
- A key cannot be created for another wallet's challenge, and a stored key is checked again at order time.

Terms, shown on `/verify` and `/challenges/rules`: your own strategy is allowed. Third-party copy trading and latency arbitrage are not. The rulebook already prohibits latency arbitrage. The API does not add a new pass rule and does not change a payout.

## 5. Data

Migration `017_trading_api.sql` (runs on pg-mem and Postgres):

- `api_keys`, `api_key_messages`
- `sandbox_accounts`, `sandbox_backtests`
- `api_order_log`, `api_idempotency`
- `candle_cache`, `market_ticks`

No wallet key, no CoinGecko key, and no admin token is stored in these tables. `api_keys.secret_hash` is a hash.

## 6. Environment

| Variable | Default | Effect |
| --- | --- | --- |
| `COINGECKO_API_KEY` | empty | Unset: crypto history falls back to Phoenix. Set only on the server. |
| `COINGECKO_MAX_RPM` | 30 | Cap on outbound CoinGecko calls for this process. |
| `SANDBOX_RECORDER` | off | `true` starts the Phoenix tape recorder. |
| `SANDBOX_RECORDER_SYMBOLS` | BTC,ETH,SOL,EURUSD,GBPUSD,USDJPY | Subscription list. |
| `SANDBOX_TICK_RETENTION_HOURS` | 72 | Delete ticks older than this. |
| `SANDBOX_TICK_MAX_ROWS` | 200000 | Also cap the table. |
| `PHOENIX_API_URL` | `https://perp-api.phoenix.trade` | Candle and recorder host. |

`FUNDED_LIVE_*` and `ROUTING_ENABLED` are unchanged. This API does not set them.

## 7. What this environment must not do

- No real Phoenix order and no USDC movement.
- No key in git, in the web bundle, in a screenshot, in a fixture, or in a log line.
- No change to `quotePayout` or the pass thresholds.

## 8. Deploy (VPS, pm2 `garuda-api`)

Host layout matches `scripts/ops/deploy-vps.sh`: code in `/opt/garuda`, secrets in `/opt/garuda/.env` (the deploy script does not overwrite it), pm2 app `garuda-api` on `127.0.0.1:4500`, nginx in front. The site calls `/api/…`. Nginx strips that prefix. Fastify therefore serves `/v1` and `/mcp`.

1. Land this branch on the production checkout. Do not commit `.env`.
2. On the VPS, set `COINGECKO_API_KEY` in `/opt/garuda/.env` if crypto history should use CoinGecko. Leave it empty to stay on Phoenix. Do not put the value in the repo, the web build, or pm2's public args.
3. Leave `SANDBOX_RECORDER` unset until you want the tape. Leave every `FUNDED_LIVE_*` and `ROUTING_ENABLED` flag as it already is.
4. Deploy with `scripts/ops/deploy-vps.sh`, or on the VPS: update `/opt/garuda`, `corepack pnpm@10.34.6 install --frozen-lockfile`, `pm2 restart garuda-api`.
5. Migrations run on boot. `017_trading_api` creates the tables. Confirm with `curl -fsS 127.0.0.1:4500/health` and `curl -fsS 127.0.0.1:4500/v1/rules`.
6. A trader creates a sandbox key on `/sandbox`, then points Claude at `https://garuda.markets/api/mcp` with `Authorization: Bearer gks_…`.

## 9. Acceptance

- [ ] `/sandbox` runs a backtest and shows the curve, the trades, and each rule.
- [ ] CoinGecko is used for crypto history only when the env key is set, with the attribution line. FX stays on Phoenix. No key falls back to Phoenix.
- [ ] The key string is not in the diff.
- [ ] Paper trading uses the sim engine and the risk monitor and does not write a challenge.
- [ ] Recorder stays off unless `SANDBOX_RECORDER=true`.
- [ ] Keys are hashed, scoped, capped at 3, and revocable.
- [ ] Rate limits and the reject pause return 429 with headers.
- [ ] MCP `tools/list` returns the sandbox tools.
- [ ] A connected key cannot bind or trade another wallet's account.
- [ ] A funded account is refused with `funded_api_disabled`.
- [ ] `/verify` states the copy-trading and latency terms.
