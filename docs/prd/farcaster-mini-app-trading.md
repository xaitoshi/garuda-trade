# PRD: Trading challenge accounts in the Farcaster mini app

Version 1.0 · 2026-12-07 · Owner: Anthony (@xaitoshi, FID 1490687)

This document is the spec. **No code in this change.** Implementation waits for approval.

The mini app already exists (`docs/prd/farcaster-mini-app.md`): verified cards, `/m/share`, the hosted manifest, and USDC checkout behind `VITE_FARCASTER_WALLET` (default off). This PRD adds a trading desk for **simulated challenge accounts** on that same surface. It does not add a second matching engine.

## 1. Goals

1. A signed-in trader can open, manage, and close positions on a **challenge or demo** account from inside the Farcaster frame (~424px wide), using the same order API and the same sim engine the garuda.markets terminal uses.
2. A **funded** account is visible in the picker and cannot be traded here. The screen links to the main terminal. Funded orders can hit a live venue when live-routing flags are on. This desk must not send them.
3. Rules the trader sees (daily loss, drawdown, profit target, trading days) are the numbers the server already computes. The client does not decide a pass, a breach, or a fill.
4. After a close, a listed account can share the existing verified card (`/m/trade/:fillId`) into a cast. Unlisted accounts do not get a public card.

## 2. Out of scope

- Copy trading. No copy button, deep link, or CTA.
- Trading a funded account in the mini app, including partial close, brackets, and cancel on that account.
- New matching, a new leverage parameter, or a new order type. There is no amend endpoint today. Changing a resting order is cancel, then place.
- Changing `FUNDED_LIVE_ROUTING`, `ROUTING_ENABLED`, `CHECKOUT_MAINNET`, `EARLY_MINT_ENABLED`, `payouts.enabled`, or any other live-money flag.
- Sending Farcaster notifications.
- A full charting terminal (the book, the battle scene, the lightweight-charts pane). Price and 24h change are in this version. A chart is a later task if Anthony wants it.
- Accounts that exist only as a Farcaster FID, with no Solana wallet. Challenge rows are owned by a wallet.

## 3. What already exists

The terminal at `/terminal/:id` is the reference. It is gated by `Gate` (“sign in to trade”) and polls. There is no browser WebSocket for account state.

### 3.1 Endpoints the terminal uses

Public, no session:

| Method | Path | Used for |
| --- | --- | --- |
| GET | `/rules` | Whitelist, class, and max leverage per symbol (`markets[]`), plus the published daily-loss, drawdown, and path-to-funded numbers. |
| GET | `/markets/:symbol` | Mark, bid, ask, mid, funding, tradable flag, top of book. Cached about 750ms. Symbol may be `SOL` or `SOL-PERP`. |
| GET | `/markets/:symbol/candles?tf=1h&limit=…` | 24h change. The terminal computes it with `changePct(candles, mark, 24)` in `packages/web/src/lib/trade.ts`. The API does not return a 24h field. |
| GET | `/markets/:symbol/trades` | The tape. Not required for the first desk. |

Session required when `GARUDA_AUTH` is not `off` (`authorize` on the account):

| Method | Path | Used for |
| --- | --- | --- |
| GET | `/challenges` | The signed-in wallet’s accounts. |
| GET | `/challenges/:id` | Account, equity, positions (with unrealised P&L), open orders, recent fills, `risk` (daily loss and drawdown meters), `pathToFunded` on evaluations, `scaling` on funded accounts. Refresh is on unless `?refresh=false`. |
| POST | `/challenges/:id/orders` | Place. Body: `symbol`, `side` `buy`\|`sell`, `size` in **base units**, `type` `market`\|`limit`\|`stop`, optional `limitPrice`, `triggerPrice`, `reduceOnly`, `postOnly`, `takeProfit`, `stopLoss`. `Idempotency-Key` header. 201 accepted, 422 rejected. Rate limit: **30 per 10s per wallet** (`orders` in `DEFAULT_RATE_LIMITS`). |
| DELETE | `/challenges/:id/orders/:orderId` | Cancel a resting order. |

Close and partial close are not separate routes. `ClosePosition.tsx` posts a **reduce-only** order in base size (market or limit). A smaller size than the position is a partial close.

There is **no leverage field** on the order. The ticket’s leverage slider only converts equity into a base size (`sizeForPct`, `roundSize`). The engine then rejects a size that would break the symbol cap (`leverageCap`) or the account’s margin. The mini app must do the same: USD and leverage are inputs to that conversion, and the POST body stays base size.

`POST /challenges/:id/tick` exists and returns state. The terminal does not need it for the live loop. The worker already polls Phoenix (`GARUDA_POLL_MS`, default 1s) and marks accounts. The browser polls `GET /challenges/:id` every **2s** and the market every **1.5s** (`POLL` in `packages/web/src/lib/config.ts`). The desk uses those same intervals. No new socket.

### 3.2 Auth today

`GARUDA_AUTH=off` is dev only. Otherwise every account route needs `Authorization: Bearer`.

Two ways to get that bearer, both already built:

1. **Wallet signature.** `POST /auth/nonce` then `POST /auth/verify`. The wallet signs a nonce (Ed25519, no fee). Session lasts 24h. Token prefix `gr_`.
2. **Privy.** `POST /auth/privy` with a Privy access token. Email login creates an embedded Solana wallet. The session is still bound to that wallet.

`GET /challenges` lists accounts for `walletOf(session)`. Ownership of `POST /orders` is the same check (`authorize`). A second wallet gets 403.

`VITE_FARCASTER_WALLET=1` (default **off**) mounts `FarcasterSolanaProvider` on `/m/start` only, so checkout can use the Farcaster Solana wallet. It does not sign the Garuda nonce by itself, and it has not been proven inside a real Farcaster client (open question in the mini app PRD).

Trader handles (`PUT /account/handle`) store an optional `fid` next to a wallet for the public trader page. That row is **not** a trading session. A FID in that table must not authorize orders.

### 3.3 Sim vs funded

`placeOrder` on an evaluation or demo account simulates against the Phoenix book. On a funded account, the same route can send a real venue order when funded-live routing is live. That flag stays untouched. The desk’s job is to **not call** `POST /orders` for `stage === "funded"`.

A client can still call the API directly. That is the existing terminal, not a new hole. See section 6 for the product guard and its limit.

## 4. Auth approach for the mini app

**Recommendation: option A for the first build.** Anthony should confirm it before implementation, because the Farcaster wallet path is still unproven.

**Option A — Farcaster Solana wallet, existing nonce.** On the trading routes only, and only when the trading flag is on, mount `FarcasterSolanaProvider` the same way `/m/start` does when `VITE_FARCASTER_WALLET=1`. The wallet signs the current nonce. `POST /auth/verify` returns the same bearer. `GET /challenges` is that wallet’s accounts. No new account model. Quick Auth is not required to trade.

**Option B — Quick Auth (SIWF) plus a link to a wallet the trader already uses on the site.** `sdk.experimental.quickAuth` or the current SIWF action proves a FID. It does not prove a Solana wallet, so it cannot replace `authorize`. A new table `farcaster_wallet_links` (`fid` unique, `wallet` unique, `linked_at`) is written only after both a verified FID and a successful `POST /auth/verify` or `POST /auth/privy` for that wallet. The bearer used for orders is still the Garuda session. The FID is stored so we know which Farcaster user is at the desk. It is never returned on public pages.

Option B is the one to build if Anthony wants people who already signed in with Privy on garuda.markets to trade in the frame without the Farcaster wallet being their trading key. It is more code. It is the right fallback if option A cannot `signMessage`.

**Not in this version:** opening a challenge that has no wallet, or treating a FID as the owner of an account.

Whichever option is chosen, the public mini app pages (`/m/trade/:id`, leaderboard, trader) stay as they are: no session, no wallet, no FID except the owner button and a trader’s own optional `fid` for Follow.

## 5. Screens

All under the existing `/m` shell (ink `#08090a`, Geist Pixel Circle for headings and figures, Inter for body). Width 424px. Routes must not collide with the verified card at `/m/trade/:id`.

| Route | Screen |
| --- | --- |
| `/m/desk` | Account picker. |
| `/m/desk/:id` | One account: price header, rule meters, ticket, positions, orders. |
| Sheet on the desk | Market list. |
| Sheet on the desk | Close or partial close. |
| `/m/desk/:id/history` | Closed fills. Each row links to `/m/trade/:fillId` when the account is listed. |

**Account picker.** Rows from `GET /challenges`: knight, tier, stage, equity, status. Demo and evaluation are selectable. Funded rows are visible, marked Funded, and open the funded empty state instead of the ticket. Empty list: link to `/m/start` (checkout stays behind its own flag). Wounded or archived accounts show status and do not open the ticket.

**Market list.** Symbols from `GET /rules` → `markets` (the whitelist, with class and max leverage). Search and the same groups the terminal uses (crypto, stocks, commodities). Each visible row calls `GET /markets/:symbol?depth=1` for mark, and `GET /markets/:symbol/candles?tf=1h&limit=30` once for 24h change via `changePct`. Token art already lives in `/tokens`. Untradable markets stay in the list and cannot be ordered (`tradable` from the snapshot).

**Desk header.** Symbol, mark, 24h change, bid/ask in one line. No chart in v1.

**Rule meters.** Read-only, from `GET /challenges/:id`:

- Evaluation: `risk.dailyUsedPct` / `dailyRemaining`, `risk.drawdownUsedPct` / `drawdownRemaining`, and `pathToFunded` (closed profit vs target, flat, trading days, best day). Same four gates as `PathToFundedPanel`.
- Demo: daily loss and drawdown only. `pathToFunded` is null. Do not invent a target.
- Funded: do not show a ticket. One line of status (tier, size, equity) and **Open on garuda.markets** → `https://garuda.markets/terminal/:id`.

**Order ticket.** Long/short. Size in USD (converted to base with mark, `roundSize`, before POST) and the resulting base size shown under it. Leverage slider from 1 to `maxLeverage` for that symbol, used only as the sizing aid the terminal uses. Type: market or limit. Optional TP and SL prices, sent as `takeProfit` and `stopLoss` on the entry, which is what the service already stores. Submit calls `POST /challenges/:id/orders` with base `size`, `Idempotency-Key` set to a new id per tap. 422 shows `reason` from the server. No stop-entry type on this ticket in v1 (the API allows `type: "stop"`; the mobile ticket does not need it yet).

**Positions.** From `state.positions`: side, size, entry, mark, unrealised P&L. Close opens the close sheet: 25/50/100 percent or a base size, market or limit, `reduceOnly: true`. Partial close is a size below the position.

**Open orders.** From `state.openOrders`. Cancel calls `DELETE`. To change a price, cancel and place again.

**History.** `state.recentFills` that closed size. Link to `/m/trade/:fillId` only when `listing.listed` is true. Otherwise the row has no public URL. **Share** after a close that returned a closing fill: `sdk.actions.composeCast` with the absolute `/m/trade/:fillId` URL, and only if the account is listed. If it is not listed, the button says the card is private until the trader lists the account (existing `PUT /challenges/:id/listing`). The desk does not turn listing on by itself.

## 6. Security

- The browser never decides a fill, a breach, or a pass. It displays `GET /challenges/:id` and the 422 body.
- Orders stay on `POST /challenges/:id/orders`. The server keeps whitelist, margin, leverage cap, reduce-only, stop side, and the sim. The mini app does not get a parallel route that skips those checks.
- The trading flag does **not** turn those checks off, and it does **not** disable the route for the main terminal.
- Product guard: the desk sends `source: "miniapp"` on orders it places. If `source` is `miniapp` and `stage` is `funded`, the server rejects with 403 `miniapp_funded_use_terminal` and does not call the venue. Omitting `source` keeps today’s behaviour, so this is not a substitute for `authorize`. It stops the desk, and a modified desk, from using the mini app client path on a funded account.
- Auth binding: orders require the existing bearer. Option B’s FID link is stored server-side and is not a substitute for that bearer. Public responses still omit wallets.
- Rate limits stay: 30 orders / 10s / wallet, plus the existing IP and wallet limits. No new limiter unless tests show the desk double-posts. Idempotency keys stop a double-tap creating two orders.
- Logs for this surface: challenge id, symbol, side, size, status. No email, no wallet, no FID, no notification token.

## 7. Feature flag

`MINIAPP_TRADING_ENABLED` on the API, default **off** (unset, `false`, or anything other than `true` / `1`).

`VITE_MINIAPP_TRADING` on the web build, default **off**. The desk nav and `/m/desk` render only when this is `1`.

Both must be on for the desk to place orders. If the web flag is on and the API flag is off, the desk loads and shows “Trading in the mini app is off” with a link to `https://garuda.markets/terminal`. It does not post orders.

This flag is not `VITE_FARCASTER_WALLET`. Checkout stays independently off. Option A may turn the wallet provider on for `/m/desk` only while the trading flag is on, without turning checkout’s flag on.

## 8. Realtime and the engine

Prices: poll `GET /markets/:symbol` every 1.5s and candles for 24h every 30s, matching the terminal. Account: poll `GET /challenges/:id` every 2s. The worker’s Phoenix poll is what moves marks onto the account. The desk does not open a Phoenix socket and does not add matching code. `ChallengeService.placeOrder` remains the only write.

## 9. Open questions for Anthony

1. **Auth.** Option A (Farcaster Solana wallet signs the existing nonce) or option B (Quick Auth FID linked to a Privy or browser wallet that already owns the account)? A is less code and is unproven in a real client. B is what Privy users need if the Farcaster wallet cannot `signMessage`.
2. **Demo in the picker.** This spec includes demo (it is simulated and never routed live) and evaluation. Confirm demo should be tradable here, or evaluation only.
3. **Chart.** This version is price and 24h only. Say if the first build must include the candle chart.
4. **Share when unlisted.** This spec refuses `composeCast` until the account is listed, and does not list it automatically. Confirm that, or allow a cast that points at a card which will read “No public trade”.

## 10. Rollout and tests

Flag off in production until Anthony turns both switches on. No deploy in the implementation PR beyond what he already does for the API and the web build. Nginx for `/m` is the snippet in `docs/prd/farcaster-mini-app.md`. The desk is under `/m/desk`, so that snippet already covers it once applied.

Tests, all with the flag on in the test process and off by default in the suite’s other cases:

- Flag off: desk UI does not post; a `source: "miniapp"` order is still rejected for a funded account once that guard exists, and accepted for an evaluation when the flag is on.
- Evaluation market order through the existing route still fills in the sim. A second post with the same idempotency key does not double-fill.
- Reduce-only close and a smaller partial close. Cancel a resting limit.
- Funded account: client does not render a ticket; server returns 403 `miniapp_funded_use_terminal` when `source` is `miniapp`.
- 422 for a stop on the wrong side and for a non-whitelist symbol. The body is the engine’s reason.
- Order rate limit still returns 429 past 30 in 10s.
- Public `/m/trade/:id` and logs from a desk order contain no wallet and no FID.
- 24h change matches `changePct` on a fixed candle fixture. Empty candles show no percent, not zero.
- Existing terminal tests stay green with the flag unset. Live-money flags are not read or written by the new code.

Manual check at 424px: picker, market sheet, ticket, position close, history link, funded link, share button hidden when unlisted.

## 11. Task breakdown

Sizes are relative (S, M, L), not calendar time.

1. **S — Flag.** `MINIAPP_TRADING_ENABLED` and `VITE_MINIAPP_TRADING`, both default off. Desk route shell that refuses to post when either is off. No change to live-money flags.
2. **S — Funded guard.** `source: "miniapp"` on desk orders. Server 403 for funded. Tests for evaluation still filling and funded rejecting. Main terminal omits `source` and is unchanged.
3. **M — Auth, option A.** Mount the Farcaster Solana provider on `/m/desk` only when the trading flag is on. Reuse nonce verify and the session bearer. Document the sign-in failure if `signMessage` is missing. Option B is a separate task if Anthony chooses it (M: link table, migration, both proofs required).
4. **M — Picker and funded state.** `GET /challenges` list, demo and evaluation open the desk, funded shows the garuda.markets link. Empty and wounded states.
5. **M — Market sheet.** Rules whitelist, mark poll, 24h from candles via `changePct`, untradable disabled.
6. **L — Ticket.** USD and base size, leverage as a sizing aid only, market/limit, TP/SL, idempotency key, 422 text. Posts the existing order body.
7. **M — Positions, close, orders.** Unrealised P&L from state. Reduce-only close and partial. Cancel. No amend.
8. **S — Meters.** Render `risk` and `pathToFunded` from the payload. Demo omits the path block.
9. **S — History and cast.** Rows from closing fills. Link to `/m/trade/:fillId` when listed. `composeCast` only when listed.
10. **S — Tests and 424px pass.** Cases in section 10. Screenshots of picker, ticket, position, funded link, and one share image of a close.

## 12. Acceptance

- [ ] This file is the spec, and no trading code landed with it.
- [ ] The desk uses the endpoints in section 3.1 and does not add a matcher.
- [ ] Funded accounts cannot be traded from the desk. The link is `https://garuda.markets/terminal/:id`.
- [ ] Both flags default off. Unset flags leave the main terminal and live-money behaviour as they are.
- [ ] Public pages still show no wallet.
- [ ] No copy-trading control.
