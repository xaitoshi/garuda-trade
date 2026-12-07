# PRD: Trading challenge accounts in the Farcaster mini app

Version 1.0 · 2026-12-07 · Owner: Anthony (@xaitoshi, FID 1490687)

This document is the spec. Anthony approved it on 2026-12-07 (`d7a516a`) with the decisions below. Implementation follows this file.

## Decisions

1. **Auth is option A.** The Farcaster Solana wallet signs the existing nonce (`POST /auth/nonce`, `POST /auth/verify`). The bearer and the wallet-owned accounts stay as they are. If the Farcaster client exposes no Solana wallet, the desk does not invent one. It shows **Open on garuda.markets** and does not post orders. Option B (Quick Auth FID linked to an existing Privy or browser wallet) is a future fallback, not this build.
2. **Demo and evaluation accounts are tradable.** Funded accounts get no ticket. The link is `https://garuda.markets/terminal/:id`. The server rejects `source: "miniapp"` on a funded account.
3. **The desk is the current `/terminal` page.** It reuses that page’s components: the candlestick chart (`PriceChart` on lightweight-charts), the 5m / 15m / 1h / 4h / 1d timeframe toggle, entry and resting TP/SL lines, the order ticket, the book, positions, orders, history, and the rule meters. A ~424px frame uses the terminal’s phone layout (chart, then positions, ticket in the trade sheet). Do not add a feature `/terminal` does not already have, except the items in this list: the funded block, `source: "miniapp"`, the missing-wallet fallback, the two flags, and a cast button on a listed account’s closing fill.
4. **Cast after a close only when the account is listed.** Unlisted accounts do not get the cast button. The cast sits on the terminal’s History tab. There is no separate history route.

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
- A second chart, a second ticket, or a second positions panel. The desk renders the terminal’s own components.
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

**Built: option A.** On `/m/desk` only, and only when the trading flag is on, mount `FarcasterSolanaProvider`. That wallet signs the current nonce. `POST /auth/verify` returns the same bearer. `GET /challenges` is that wallet’s accounts. No new account model.

If `sdk.isInMiniApp()` is true and `sdk.wallet.getSolanaProvider()` is missing or throws, the desk shows **Open on garuda.markets** and does not post. Outside a Farcaster client (the normal browser, including local screenshots) the existing session and wallet stay available so the main site’s sign-in still works.

**Future, not built: option B.** Quick Auth (SIWF) proves a FID. It does not prove a Solana wallet, so it cannot replace `authorize`. A later table could link that FID to a wallet that already completed `POST /auth/verify` or `POST /auth/privy`. The trading bearer would still be the Garuda session.

**Not in this version:** opening a challenge that has no wallet, or treating a FID as the owner of an account.

Whichever option is chosen, the public mini app pages (`/m/trade/:id`, leaderboard, trader) stay as they are: no session, no wallet, no FID except the owner button and a trader’s own optional `fid` for Follow.

## 5. Screens

All under the existing `/m` shell (ink `#08090a`, Geist Pixel Circle for headings and figures, Inter for body). Width 424px. Routes must not collide with the verified card at `/m/trade/:id`.

| Route | Screen |
| --- | --- |
| `/m/desk` | Account list. Same accounts as `/terminal` with no id, shown as a list so a funded account is not opened into the ticket. |
| `/m/desk/:id` | The terminal for that account, when it is demo or evaluation. |

`/m/trade/:id` stays the verified card. The desk does not use that path.

**Account list.** Rows from `GET /challenges`: knight, tier, stage, equity, status. Demo and evaluation open `/m/desk/:id`, which renders `Terminal` with `desk`. Funded rows open the funded state on that same route: no ticket, **Open on garuda.markets** → `https://garuda.markets/terminal/:id`. Empty list: start the free demo (the terminal’s button) or open `/m/start`. Wounded accounts show their status and a link to the site. They do not open the ticket.

**The account screen is the terminal.** Chart, market picker, book, trade sheet, `OrderTicket`, `PositionsPanel` (positions, orders, history, balances), `ClosePosition`, `PathToFundedPanel`, and the battle header are the components `/terminal/:id` already renders. Polling stays `POLL` (market 1.5s, candles 30s, account 2s). The phone layout already in `pilot-terminal.css` (max-width 820px) is what a 424px frame gets. `desk` also forces that stacked layout inside the mini-app column.

Orders the desk posts send `source: "miniapp"` and a fresh `Idempotency-Key`. The terminal’s own calls omit both, so `/terminal` is unchanged. Leverage stays a sizing aid inside `OrderTicket` (`sizeForPct` / `roundSize`). The POST body stays base size. The ticket still offers market, limit, and stop, because the terminal does.

**History and cast.** The terminal’s History tab. When `listing.listed` is true, a closing fill (`closedSize > 0`) gets a link to `/m/trade/:fillId` and a Cast button (`sdk.actions.composeCast`). Unlisted accounts do not get that button. The desk does not turn listing on.

**Funded.** Do not render `OrderTicket` or the trade bar. One status line and the link above.

Nginx in `docs/prd/farcaster-mini-app.md` proxies `/m/` to the API for the verified cards. `/m/desk` is the web app (the SPA), not an API HTML page. A proxy for `/m/` must exclude `/m/desk` so the SPA serves it.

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

Prices, candles, and account state use the terminal’s polls (`POLL`: market 1.5s, candles 30s, account 2s). Candle timeframes are the terminal’s `5m`, `15m`, `1h`, `4h`, `1d`. The worker’s Phoenix poll is what moves marks onto the account. The desk does not open a Phoenix socket and does not add matching code. `ChallengeService.placeOrder` remains the only write.

## 9. Decisions recorded

The four questions in the draft are closed. See **Decisions** at the top. Option B stays written in section 4 as a future fallback and is not implemented.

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
4. **M — Account list and funded state.** `GET /challenges`. Demo and evaluation open the terminal at `/m/desk/:id`. Funded shows the garuda.markets link and no ticket.
5. **L — Mount the terminal.** `/m/desk/:id` renders the current terminal (chart, ticket, book, positions, meters) with `desk` set. Phone layout at 424px. Desk orders add `source` and `Idempotency-Key`. `/terminal` omits both.
6. **S — History cast.** On the terminal History tab, a listed closing fill can cast `/m/trade/:fillId`. Unlisted fills do not get the button.
7. **S — Tests and 424px pass.** Cases in section 10. Screenshots of the account list, the terminal ticket (chart and trade sheet), positions, the funded link, and the missing-wallet fallback.

## 12. Acceptance

- [ ] This file is the spec. The desk reuses `/terminal` and does not invent a second ticket or chart.
- [ ] The desk uses the endpoints in section 3.1 and does not add a matcher.
- [ ] Funded accounts cannot be traded from the desk. The link is `https://garuda.markets/terminal/:id`.
- [ ] Both flags default off. Unset flags leave the main terminal and live-money behaviour as they are.
- [ ] Public pages still show no wallet.
- [ ] No copy-trading control.
