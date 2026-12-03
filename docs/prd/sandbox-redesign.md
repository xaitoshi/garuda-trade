# PRD: Sandbox page redesign

Version 1.0 · 2026-12-03 · Owner: Anthony (garuda.markets)

This document is the spec. It sits on top of `docs/prd/sandbox-and-trading-api.md`, `docs/prd/sandbox-chat.md`, and `docs/prd/account-menu-referrals.md`. It does not change payout math, Path to Funded numbers, checkout verification, or any live-money switch (`FUNDED_LIVE_ROUTING`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `ROUTING_ENABLED`, and the rest). No Phoenix order is placed from this page. No money moves.

## 1. What this is

`/sandbox` today is a full-viewport hero (the dotted terrain field) and, under it, a two-column tool: chat or form on the left, results on the right, then a paper-account panel and an API-key panel.

This redesign makes the page one place to describe a strategy and read the backtest:

1. The terrain field is the fixed background of the whole page.
2. The strategy prompt sits in the center, under the headline, in the shape of a single chat composer.
3. Past backtests sit in a left sidebar.
4. The paper account and the API keys leave this page and live in the Account menu.

## 2. Background

One canvas, `SandboxHeroField`, draws the landing terrain (seed 7319). It already stops when the tab is hidden, when the canvas is off screen, and when `prefers-reduced-motion: reduce` is set and the pointer is idle. Today that canvas is absolutely positioned inside `.sand-hero`, which is one viewport tall. Everything under the hero is a flat dark page.

Backtests are already stored. `TradingService.backtest` writes `sandbox_backtests` (`id`, `owner`, `request`, `result`, `created_at`) and `GET /v1/sandbox/backtests/:id` returns one row to its owner. There is no list. The owner is the session wallet, or the API key id when a key ran the backtest. Chat runs go through the same `backtest` method, so they are in the same table.

The Account menu (this branch) already has Barracks and "Trading API for Claude" (personal keys, secret shown once, at most three active). The sandbox page still mints wallet-signed sandbox and challenge keys, and it still opens the paper account. Those two panels are what this spec removes from `/sandbox`.

## 3. Goals and non-goals

**Goals**

- The terrain animation is visible behind every part of `/sandbox`, including a long result, and it is still one canvas.
- A signed-in trader can type a strategy in the centered composer, with the rotating example placeholder and the type-ahead, and read the thread and the result underneath.
- The same trader can reopen any backtest this wallet saved, from a sidebar that collapses and becomes a drawer on a phone.
- Paper-account controls and API-key controls are only in the Account menu.
- A signed-out visitor sees the same layout and a sign-in prompt wherever a run, a history list, or a key would need a session.

**Non-goals**

- Changing fill rules, the candle model, chat tool allowlists, or rate limits.
- A new backtest table. The existing `sandbox_backtests` rows are the history.
- Placing a paper, challenge, or funded order from the composer. Chat still cannot call `place_order`.
- Changing checkout, payouts, funded routing, or any live-money flag.
- Hosting the trader's Claude. Personal keys and the MCP docs stay as they are.

## 4. Layout

### 4.1 Fixed terrain

`SandboxHeroField` mounts once, `position: fixed` over the viewport, `pointer-events: none`, behind the page (`z-index: -1`). Pointer wash and click ripples listen on `window`, so the field still reacts while clicks hit the composer and the sidebar.

A second fixed veil, also behind the page, darkens the field with a radial gradient: lighter behind the headline, darker toward the edges. Panels keep a near-opaque background. The headline gets a soft shadow. The footer on this route gets the same treatment so the disclaimer stays readable.

`prefers-reduced-motion: reduce` is unchanged: the field paints one frame and does not loop until the pointer is actually moving. The rotating placeholder also holds still and shows the first example.

The canvas unmounts when the trader leaves `/sandbox`. `/sandbox/docs` does not get the field.

### 4.2 Composer

Empty state: the column is centered in the viewport. Order, top to bottom:

- Eyebrow "Sandbox"
- Headline, two lines: "Backtest a strategy." / "Then trade it."
- "Powered by" CoinGecko and Phoenix, same marks as today
- One wide rounded composer
- A quiet Chat / Form switch

The composer is a single rounded bar: a multiline field and a round send button inside it. No separate button row. No example chips.

Placeholder: while the field is empty, it shows one example from `CHAT_EXAMPLES` at a time and advances every few seconds. With reduced motion it stays on the first example.

Type-ahead: once the trader has typed, examples that contain the text (case-insensitive, not an exact match) list under the bar, up to four. If an example starts with the typed text, the rest is shown as muted ghost text in the field. Tab accepts the highlighted example, or the ghost when nothing is highlighted. Arrow keys move the highlight. Enter sends, unless a suggestion was highlighted with the arrows, in which case Enter fills it. Escape closes the list. Clicking a row fills the field and does not send.

Sign-in: the composer is visible signed out. Sending calls the existing sign-in. It does not call the model.

Chat off (`chat_disabled` / no provider key): the composer stays. Sending shows "Chat backtesting coming soon" and the form opens. The form is the same fields as today (market, timeframe, dates, tier, MA cross, breakout, RSI, JSON orders) and still posts `POST /v1/sandbox/backtests`.

Chat on: send posts `POST /v1/sandbox/chat` with the current thread id. Follow-ups keep that thread. "New chat" clears it.

### 4.3 Thread and results

Before the first message and before a reopened backtest, nothing sits under the composer except the one-line reminder and the docs link. The stage is vertically centered.

After a send, or after a form run, or after a sidebar click:

- The stage aligns to the top. The headline and the composer stay where they are. The page scrolls.
- Chat messages flow under the composer, full width of the column, not inside a fixed-height box. The trader's lines are bubbles. The assistant's reply includes the parsed-strategy card already built for chat (market, range, entry, stop, take profit, size, stats) and "Edit in form".
- Under the thread, the existing result: verdict, equity curve, stats, fill caveat, CoinGecko line, rule rows, trades table.

Reopening a saved backtest replaces that block with the saved result and a one-line label (the sidebar name). It does not pretend to be the live chat thread. The next send starts a new chat.

### 4.4 Sidebar

Left column, about 272px, full height of the page under the header.

Header: "Backtests" and a collapse control. Collapsed, the column is a rail with a control that opens it again.

Each row: name, date, PnL. The name is `SYMBOL · timeframe · kind` (`BTC · 1h · RSI`, `ETH · 1h · MA cross`, `EURUSD · 4h · Breakout`, or `SYMBOL · timeframe · JSON orders`). The date is the UTC day. PnL is the stored `stats.pnl`, colored up or down, with Passed or the status word beside it. The open row is marked.

Click loads `GET /v1/sandbox/backtests/:id` and shows that result. The list refreshes after a form run and after a chat run.

Empty: "No backtests yet."
Signed out: "Sign in to see your backtests." and a sign-in button. No local copy of someone else's runs.

Phone (max-width 820px): the column is not in the grid. A "Backtests" button opens a drawer from the left, with a backdrop. The drawer closes on backdrop click, on the close control, and after a row is chosen. The drawer sits above the bottom tab bar.

### 4.5 Account menu

**Barracks.** Under the challenge list, a "Paper account" block:

- Copy: one paper account per wallet, marked on the Phoenix book, same risk engine, cannot become a funded account.
- If none exists, say so. `GET /v1/account` returns 404 `sandbox_missing` in that case. That is not an error banner.
- Tier chips (Squire, Knight, Paladin, Ascended), Open, and Reset. These call the existing `POST /v1/sandbox/accounts`.
- When one exists: id, status, equity, position count. The test id `paper-account` moves here with that text.

**Trading API for Claude.** One section, not two.

- The personal-key flow stays: name, Create key, secret once, revoke, cap of three active personal keys, link to `/sandbox/docs`.
- The sandbox-page actions move into the same section: "Sandbox key" and "Challenge key". Both still require the connected wallet's signature and `POST /v1/keys`. A sandbox key is bound to the paper account (the server creates it when the account id is `sandbox`). A challenge key binds the first challenge on the wallet, and says so when there is none. Funded accounts stay refused by the server.
- The list is `GET /v1/keys` (every mode on the wallet: personal, sandbox, connected), each row showing name and mode. Revoke uses `DELETE /v1/keys/:id`. Personal keys are not listed a second time from `/account/api-keys`.
- The secret line keeps `api-key-secret` and `api-secret`.

The Account button still renders only when a session exists. Signed-out traders use the sign-in prompt on `/sandbox`.

## 5. API

No new table and no new migration. `sandbox_backtests` already has `owner` indexed.

`TradingStore.listBacktests(owner, limit)` returns that owner's rows, newest `created_at` first, at most 40.

`GET /v1/sandbox/backtests` and `GET /api/v1/sandbox/backtests`

- Auth: same as `GET /v1/sandbox/backtests/:id`. Signed out on a server with auth is 401.
- Owner: `key id`, else session wallet, else `public` when auth is off. A wallet does not see rows stored under a key id, and the reverse. That matches how rows are written today.
- Body:

```
{ "backtests": [{ "id", "createdAt", "name", "symbol", "timeframe", "tier", "passed", "pnl", "pnlPct", "status" }] }
```

The list does not include the equity curve or the trades. `name` is derived from the stored request. `pnl` comes from `result.stats` when present, otherwise ending balance minus starting balance. A row whose JSON cannot be parsed still lists, as "Strategy", with zero PnL.

`GET /v1/sandbox/backtests/:id` gains `request`, the parsed request object (or null). `result` is unchanged. Chat and MCP keep reading `.result`.

## 6. Out of scope

- Renaming old backtests by hand. The name is always derived.
- Sharing a backtest, deleting one, or editing its label.
- Running the composer against a funded account.
- A second animation, a video, or a canvas taller than the viewport.
- Deploying this change.

## 7. Checks

- `pnpm typecheck` and `pnpm test`.
- Desktop `/sandbox` with no run: centered headline, one composer, sidebar empty or prompting sign-in, terrain behind the whole view.
- Desktop after a run and with saved rows: thread or result under the composer, sidebar rows with name, date, and PnL, click reopens.
- Phone: composer still centered, sidebar hidden until the Backtests control opens the drawer.
- Account menu: Barracks shows the paper account, Trading API shows personal keys and the sandbox and challenge key actions in that same section.
- `/sandbox` has no paper panel and no API-key panel.
