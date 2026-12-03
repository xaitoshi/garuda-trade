# PRD: Sandbox strategy chat

Version 1.1 · 2026-12-02 · Owner: Anthony (garuda.markets)

**Decisions (approved):** provider is OpenRouter (`OPENROUTER_API_KEY`, `OPENROUTER_MODEL`, default `anthropic/claude-haiku-4.5`). With no key the chat is off and the page shows "Chat backtesting coming soon" while the form works. The RSI, short side, `stopLossPct` and `takeProfitPct` extension is in. Threads persist 30 days (migration 018).

**Built differently from the draft below:** the chat endpoint takes `{ message, threadId? }` and the server holds the history, so a client cannot forge earlier turns. Percent stops resolve from the actual fill price inside the engine. RSI exits default to none when a stop or take profit is set (50 otherwise). Entries use `ifFlat` so a stop-out followed by a new signal re-enters.

Founder decision (t1200u): add a chat interface on `/sandbox` so a trader can type a strategy in plain language and Garuda runs the backtest.

This document is the spec. It sits on top of `docs/prd/sandbox-and-trading-api.md`. It does not change payout math, Path to Funded numbers, or `FUNDED_LIVE_*` / `ROUTING_ENABLED`. It does not place a Phoenix order, move funds, or call `place_order` / `flatten`.

Live baseline at write time: branch `cursor/funded-subaccount-mirror-d587`, commit `c7e040a`, deployed at `/opt/garuda`.

## 1. What this is

Today `/sandbox` is a form: pick a market, a timeframe, a date range, a tier, then run an `ma_cross` or `breakout` template, or paste JSON orders. The engine already walks Phoenix candles (CoinGecko gap-fills crypto), applies the candle fill model (spread, slippage, Phoenix fees, funding), and scores the Path to Funded rules.

The chat is a second way to drive that same engine. The trader types, for example:

> buy BTC when RSI < 30, 2% stop, 4% take profit, last 90 days

Garuda turns that into the sandbox strategy spec, calls the same backtest path the MCP already exposes, and replies in the chat with the results. The existing results pane (equity curve, trades, rule verdict) updates at the same time. A follow-up like "tighten the stop to 1%" mutates the last parsed spec and reruns.

Garuda hosts this chat. The LLM key stays on the server. This is separate from a trader connecting their own Claude to `https://garuda.markets/api/mcp`, which already works and stays as-is.

## 2. Goals and non-goals

**Goals**

- A trader can describe a strategy in plain language and get a rules-aware backtest back, without writing JSON or picking template fields.
- Follow-ups rerun the last strategy with the requested change.
- The parsed spec is always visible, so the trader can see exactly what ran.
- The chat uses the existing `TradingService` methods behind the MCP tools `get_rules`, `get_markets`, `get_candles`, `run_backtest`, and `get_backtest`. It does not invent a second fill model.
- Cost, rate, and tool allowlists stay tight enough to run on the VPS.

**Non-goals (v1)**

- Placing paper, challenge, or funded orders from the chat. No `place_order`, `cancel_order`, or `flatten`.
- Hosting a trader's own Claude or Anthropic key. External MCP use is unchanged.
- Tick-tape replay. v1 still walks candles.
- A general trading advisor, news bot, or account-support bot.
- Multi-strategy portfolios, options, custom Python, or uploaded model weights.
- Changing `quotePayout`, pass thresholds, or any `FUNDED_LIVE_*` / `ROUTING_ENABLED` flag.

## 3. UX

The chat lives on `https://garuda.markets/sandbox`, in the same visual system as the rest of the page. It does not become a new route.

### 3.1 Layout

The current grid is a 340px form on the left and the results pane on the right (one column on small screens).

v1 keeps that results pane and adds a chat mode on the left:

- A "Chat" / "Form" switch at the top of the left column. Chat is the default for new visits. The form stays as the manual fallback (MA cross, breakout, JSON).
- Chat selected: the left column is a thread plus a prompt box. The right column is the existing results view (curve, fill caveat, CoinGecko attribution when used, rule verdicts, trades table).
- When a backtest finishes, the right pane updates from that result, same components as a form run.
- On a narrow screen the thread sits above the results.

The paper-account and API-key sections stay below, unchanged.

### 3.2 Conversation

1. Empty state shows one example at a time inside the input (see `docs/prd/strategy-chat-placeholder.md`), plus a one-line reminder that this is a sandbox backtest, not a live order. The earlier stack of tappable chips is retired.
2. The trader types a message and sends. The thread shows the message, then a short status line: parsing, fetching candles, running backtest.
3. Before or with the run, the thread shows the **parsed strategy** as a compact card (market, timeframe, range, tier, entry rule, stop, take profit, size, side). The trader can see and, if needed, switch to the form with those fields filled.
4. The assistant reply is short: the rules summary (`result.summary`), then PnL, win rate, max drawdown, fees, trade count, and whether funding was applied. It also notes the fill caveat in one line and the CoinGecko attribution when the series used it.
5. The equity curve and the trades table render in the right pane, not as ASCII in the thread. The thread can show a small sparkline, but the official curve is the existing `EquityCurve`.
6. Follow-ups operate on the last parsed spec. "Tighten the stop to 1%", "try ETH", "use 15m bars", "run it on Knight" each merge one change and rerun. "What does this rule mean?" can call `get_rules` and answer without rerunning.
7. If the ask cannot be expressed with supported primitives, the chat says so, names the closest thing it can run, and does not silently invent a different strategy.

Sign-in is required, same as `POST /v1/sandbox/backtests` on the live server. A signed-out visitor sees the examples and a sign-in prompt, not a free LLM call.

### 3.3 Example prompts

- Buy BTC when RSI drops under 30, 2% stop, 4% take profit, last 90 days
- ETH, 1h, last 30 days, 10/30 MA cross, 1.5% stop, Squire
- Breakout on EURUSD, 4h, 20-bar lookback, last 60 days, Knight
- Same thing, but tighten the stop to 1%

## 4. Architecture

### 4.1 Endpoint

`POST /v1/sandbox/chat` and `POST /api/v1/sandbox/chat` (nginx already strips `/api`).

Body, strict JSON:

```
{ "messages": [{ "role": "user" | "assistant", "content": string }], "threadId"?: string }
```

Auth: session token or sandbox API key with the `read` scope, same actor rules as a backtest. Connected keys may read and backtest; they still cannot trade through this endpoint, because the chat tool list has no write tools.

Response: the assistant message, the current parsed spec (or null), a `backtestId` when a run happened, and the same `result` payload `run_backtest` already returns, plus a derived `stats` object (see 4.5). Prefer streaming the assistant text (SSE or chunked) so the status lines appear quickly; if streaming slips, a single JSON response is acceptable for v1 as long as the wait is bounded.

Threads persist in Postgres (`sandbox_chat_threads`, `sandbox_chat_messages`, new migration after 017) so a refresh and a follow-up keep the last spec. A thread is owned by the wallet or key that created it. Retention: 30 days, cap 40 messages per thread.

The browser never talks to the LLM provider. It only calls Garuda.

### 4.2 Tool calling

The server runs a tool loop against `TradingService`, using the same implementations as `callTool` in `packages/api/src/trading/mcp.ts`. The chat allowlist is only:

| Tool | Why |
| --- | --- |
| `get_rules` | Explain a verdict or a pass rule |
| `get_markets` | Resolve "BTC" / "ether" to a listed symbol |
| `get_candles` | Only if the model must inspect a range; prefer not to dump long series into the prompt |
| `run_backtest` | The actual run: template or (rarely) compiled orders |
| `get_backtest` | Fetch a prior result by id |

`place_order`, `cancel_order`, `flatten`, `get_account`, `get_positions`, `get_orders`, and `get_fills` are not registered on this loop, even if the actor's key has `trade`. Arguments are validated with the existing Zod schemas in `routes.ts` before they reach the service.

The model must not invent fill prices. `TradingService` already rejects client fill prices. Orders still cap at 5,000. History still caps at 400 days. Timeframes stay `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `1d`.

Default path: the model fills a structured strategy spec and calls `run_backtest` with a **template**, not a huge order list. Raw `orders` are a fallback for a one-off that the templates cannot express, and only after a server-side compile (see 5). The model should not compute RSI by hand off a candle dump.

Loop cap: 6 tool rounds per user message. After a successful `run_backtest`, the server attaches `stats` and a truncated trade list (first and last 20) to the model, not the full curve.

### 4.3 Guardrails

- System prompt states: sandbox backtests only; no live or paper orders; do not claim a fill is a Phoenix book replay; include the fill caveat and CoinGecko attribution when relevant; never reveal env, keys, or internal paths.
- Tool allowlist is enforced in code, not only in the prompt.
- Prompt-injection in a user message cannot add a tool or raise caps.
- `run_backtest` is always `mode: sandbox`. This endpoint does not accept a challenge account id and cannot reach `FUNDED_LIVE_*`.
- Do not put `COINGECKO_API_KEY`, `DATABASE_URL`, wallet secrets, or the LLM key in a prompt, a tool result, a log line, or the web bundle.

### 4.4 Rate limits and cost caps

Existing backtest budget still applies: 8 backtests / minute per actor (key, wallet, or `ip:`), with the usual `X-RateLimit-*` headers.

Additional chat budgets (fixed window, same governor style):

| Budget | Default |
| --- | --- |
| Chat messages | 8 / minute and 40 / hour, per account, and per IP if signed-out attempts occur |
| LLM spend | Soft cap per account per UTC day, and a process-wide daily cap (env, see §7) |
| Tokens in | Cap per request; refuse oversized pasted dumps |
| Tokens out | Cap per request |
| Tool rounds | 6 per user message |

On 429, the thread shows a short retry message. If the daily spend cap is hit, the chat stops calling the model and can still run the **form**. Cost is metered from provider usage in the response, stored as integers (tenths of a cent) on the thread, never logged with the raw key.

### 4.5 Stats the chat must show

`BacktestResult` today has balances, the curve, trades (`fee`, `realizedPnl`), rules, and `summary`. It does not yet have a single win-rate or fee total. Add a pure helper `summarizeBacktest(result)` (no new fill logic) that returns:

- `pnl`: ending balance minus starting balance
- `pnlPct`
- `winRate`: share of closed round-trips with `realizedPnl > 0`
- `trades`: count, and wins / losses
- `fees`: sum of `trade.fee`
- `maxDrawdown`: peak-to-trough on `equityCurve` (informational; the 6% static rule remains a separate verdict)
- `funding`: `applied` or `unavailable`

The helper is also used by the right pane so the form and the chat show the same numbers.

## 5. Strategy primitives

The live templates are only `ma_cross` and `breakout`. They are long-only and they do not attach a percent stop or take profit. Anthony's example ("RSI < 30, 2% stop, 4% take profit") cannot be expressed faithfully without an extension.

v1 extends the existing template object (same `run_backtest` body, still strict) rather than inventing a second engine.

**Already supported, keep:**

- Markets on the Garuda whitelist (crypto and EURUSD / GBPUSD / USDJPY)
- Timeframe and date range (absolute dates, or "last N days", clamped so `to` is not in the future)
- Tier: Squire $5k, Knight $10k, Paladin $15k, Ascended $25k
- `ma_cross` (`fast`, `slow`) and `breakout` (`lookback`)
- `notionalUsd` (default remains 10% of starting balance)
- Optional `spreadBps` / `slippageBps` only when the trader asks to change the published model

**Add to the template (applied by `signalsFromTemplate`, server-side):**

| Field | Meaning |
| --- | --- |
| `name: "rsi"` | Wilder RSI on close. Defaults: `period` 14. Enter long when RSI crosses or closes below `entryBelow` (e.g. 30). Optional `entryAbove` for a short. Optional `exitLevel` to flatten on a return toward mid (default 50). |
| `side` | `long` (default, current behaviour), `short`, or `both` |
| `stopLossPct` | Stop as a percent of entry, converted to an absolute `stopLoss` on each entry order |
| `takeProfitPct` | Take profit as a percent of entry, converted to `takeProfit` on each entry |
| `stopLoss` / `takeProfit` | Absolute prices, if the trader gives prices instead of percents |

Percent stops apply to `ma_cross` and `breakout` as well, so "10/30 MA cross, 2% stop" works without a new name.

The fill model is unchanged: market fills at the next bar's open, worse by half the spread plus slippage; limits need a trade-through; if a stop and a target sit in the same bar, the stop wins; a gapped stop fills at the open as a taker; Phoenix taker 0.035% and maker 0.005%; funding when the bar carries a rate, otherwise the result says funding was unavailable.

**Unsupported asks (do not silently substitute):**

- Indicators or setups not in this list (VWAP, Ichimoku, order-flow, "AI picks", martingale, grid, hedging two symbols). Reply with what is missing and offer the closest primitive, or the JSON-order fallback.
- "Trade this live", "put it on my challenge", "buy the dip now". Refuse. Point at the paper account and, for challenge orders, the existing API key / MCP path — not this chat.
- Ranges over 400 days, or a request to ignore fees, spread, or the rulebook.
- Tick-perfect or L2 replay. Restate the candle caveat and run only if the trader still wants the candle approximation.

If a supported compile produces no orders, return the existing `no_orders` error in plain language ("no entries in that window") instead of inventing trades.

## 6. Security

- No real Phoenix order and no USDC movement. This chat cannot reach the funded router.
- The LLM key is read from the server environment only. It is not in git, the web bundle, a screenshot, a fixture, a pm2 public arg, or a log line.
- `COINGECKO_API_KEY` stays server-side, same rule as the sandbox PRD.
- A user cannot read another wallet's thread or backtest.
- Chat tools are a subset of MCP and cannot be widened by a prompt.
- Same key, session, and rate-limit rules as `/v1`. Unknown fields are rejected.

## 7. Environment

Add these only to the VPS `/opt/garuda/.env` (the deploy script does not overwrite it). Never commit a value:

| Variable | Default | Effect |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | empty | Unset: the chat is off, `POST /v1/sandbox/chat` returns 503 `chat_disabled`, and `/sandbox` shows "Chat backtesting coming soon". Server only. |
| `OPENROUTER_MODEL` | `anthropic/claude-haiku-4.5` | Any OpenRouter model that supports tool calling. |
| `OPENROUTER_BASE_URL` | `https://openrouter.ai/api/v1` | OpenAI-compatible endpoint. |
| `SANDBOX_CHAT_MAX_USD_PER_ACCOUNT_DAY` | `1` | Per wallet, per UTC day. |
| `SANDBOX_CHAT_MAX_USD_PER_DAY` | `20` | Whole process, per UTC day. |
| `SANDBOX_CHAT_PER_MIN` / `_PER_HOUR` / `_PER_IP_PER_MIN` | 8 / 40 / 20 | Message rate limits. |
| `OPENROUTER_PRICE_IN_PER_MTOK` / `_OUT_PER_MTOK` | 1 / 5 | Used only when OpenRouter reports no cost. |

`COINGECKO_*`, `SANDBOX_RECORDER*`, `FUNDED_LIVE_*`, and `ROUTING_ENABLED` are unchanged.

## 8. Acceptance

- [ ] `/sandbox` has a chat panel next to the existing results view, plus the form as a fallback.
- [ ] Example: "buy BTC when RSI < 30, 2% stop, 4% take profit, last 90 days" produces a visible parsed spec, runs `run_backtest` with an `rsi` template (not a model-invented order tape), and shows curve, trades, win rate, PnL, drawdown, fees, and the rules verdict.
- [ ] "Tighten the stop to 1%" reruns the same spec with a 1% stop and updates the right pane.
- [ ] An unsupported ask is refused or offered as a closest primitive, not silently changed.
- [ ] "Trade this live" / "place it on my challenge" is refused. No `place_order` tool is registered.
- [ ] Signed-out users cannot spend LLM budget. Signed-in users hit the chat and backtest rate limits and the daily spend caps.
- [ ] Crypto series that used CoinGecko still show `Data by Coingecko API`. The fill caveat still shows. End time is clamped to now so a "last 90 days" run can use CoinGecko.
- [ ] The provider key is not in the diff, the web build, or a log line.
- [ ] No change to payout math or `FUNDED_LIVE_*` / `ROUTING_ENABLED`.

## 9. Open questions

1. **LLM provider and key.** There is no `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, or `AI_GATEWAY` key in `/opt/garuda/.env`, the pm2 environment, or the box process environment. Recommendation: Anthropic Claude (`claude-haiku-4-5` or the current Haiku, Sonnet if Haiku misses tool calls) because this is a structured tool-calling job, the public MCP story is already Claude, and Haiku keeps the daily cap small. Alternatives: OpenAI or xAI, same architecture. Until a key is in `/opt/garuda/.env` only, the chat cannot go live.
2. **Confirm the template extension.** v1 adds `rsi`, `side`, `stopLossPct`, and `takeProfitPct` to the existing template. That is a small, server-side change to `signalsFromTemplate` and the Zod schema. If this should stay strictly on today's `ma_cross` / `breakout` / raw orders, the RSI example cannot be run faithfully.
3. **Persist threads across devices?** Proposed yes, 30 days, for follow-ups after a refresh. A session-only thread is simpler if that is preferred.
4. **Should v2 of this chat paper-trade or attach to a challenge?** Proposed no until the backtest chat is stable. The MCP and API keys already cover that path.

## 10. Build tasks

1. Add `summarizeBacktest` and show PnL, win rate, drawdown, and fees on the existing results pane (form and chat share it).
2. Extend `signalsFromTemplate` and the `run_backtest` Zod schema with `rsi`, `side`, `stopLossPct`, `takeProfitPct`, and absolute stop / target passthrough. Tests for RSI entries, percent stops, short side, and "stop wins when both are in the bar" (already true in the engine).
3. Clamp a "last N days" / end-of-today range to `now` so CoinGecko is not skipped. Coordinate with the end-time clamp already in flight; do not double-patch.
4. Migration for `sandbox_chat_threads` and `sandbox_chat_messages` (owner, spec JSON, last backtest id, spend counters).
5. Server tool loop: allowlisted MCP-equivalent tools, Zod validation, 6-round cap, truncated tool results, OpenRouter adapter (OpenAI-compatible).
6. `POST /v1/sandbox/chat` (and `/api/v1/sandbox/chat`): auth, rate limits, spend caps, thread ownership, no write tools.
7. `/sandbox` UI: Chat / Form switch, example prompts, parsed-spec card, status lines, thread follow-ups, right pane wired to the latest result. Same sign-in gate as a backtest.
8. Docs: a short section on `/sandbox/docs` for the in-page chat, without exposing the server key. External Claude MCP docs stay.
9. Guardrail tests: refused live-trade asks, no `place_order` in the tool list, user A cannot read user B's thread, 429 on chat and backtest budgets, 503 when the provider key is unset, key string absent from the web build.
10. Deploy to the VPS only after the provider key is in `/opt/garuda/.env` and Anthony has confirmed the open questions. Leave `FUNDED_LIVE_*` and `ROUTING_ENABLED` as they are. Do not commit `.env`.
