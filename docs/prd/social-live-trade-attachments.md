# PRD: Social live trade attachments

Version 1.0 · 2026-12-20 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/ai-agent-competition-8a89`. Not a deploy.

This document is the spec. It sits on top of `docs/prd/garuda-social.md`. It does not change payout math, Path to Funded numbers, checkout, fill rules, or any live-money switch (`FUNDED_LIVE_ROUTING`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `ROUTING_ENABLED`, `payouts.enabled`). Nothing here places an order or moves money.

## 1. Goal

On `/social`, a trader can attach a **currently open** Garuda position to a post so followers can watch that trade's live unrealized PnL. Closed-trade cards stay as they are.

Anthony: "for /social, I should be able to attach live trades for people to see how its performing live (uPnL)"

## 2. Non-goals

- Copy trading, or letting a viewer open the same position.
- Attaching demo or sandbox paper positions.
- Showing a full wallet, email, or unlisted account id on the card.
- Changing how closed fills and payouts attach.
- Deploying this branch or opening a pull request from this build.

## 3. User flow

1. Signed-in trader with a handle opens `/social`.
2. Composer has **Attach a trade** (closed fills and payouts, unchanged) and **Attach live trade**.
3. The live picker lists the trader's open positions on paid accounts: symbol, LONG/SHORT, leverage, size and notional, entry, current uPnL.
4. The trader picks one position, optionally writes text, and posts.
5. The feed, profile, and post page show a live trade card. While the position is open the card is **LIVE** and uPnL refreshes on a short poll. After the position closes, or the account breaches, the card becomes **CLOSED** and shows the final realized PnL.

## 4. Attach rules

- The client sends only `{ kind: "live_trade", challengeId, symbol }`. It never sends prices or PnL.
- The server accepts the attach only when all of these are true at post time:
  - the challenge belongs to the signed-in wallet
  - the tier is not demo
  - `(challengeId, symbol)` is an open position (`|size| > 0`)
- A missing, foreign, demo, or already-flat position is `404 live_trade_not_found`.
- One live card per post, same as other cards. The same open position can be posted once (`card_ref = live:<challengeId>:<symbol>:<openedAt>`).
- `GET /social/me/attachable` also returns `liveTrades` for the picker.

## 5. Stored snapshot

At post time the server stores:

- Live reference: `challengeId`, `symbol`, optional `positionId` (the opening fill id when one exists).
- Snapshot: entry price, side, size, notional, leverage, account tier, knight name, stage, `openedAt`, and the uPnL at attach time.

Migration `033_social_live_trades.sql` adds `live_challenge_id` and `live_symbol` on `social_posts`. The snapshot stays in the existing `card` jsonb.

## 6. Live hydration

Every social read that returns a post (`/social/feed`, `/social/posts/:id`, profile posts, bookmarks) hydrates a `live_trade` card from the challenge's current position and mark:

**Still open**

- `LIVE` pill
- symbol, LONG/SHORT, leverage
- entry and live mark
- uPnL in USD and ROE % (`uPnL / initial margin`, margin = entry notional / leverage)
- knight name, tier, stage

**Closed or breached**

- `CLOSED` pill
- final realized PnL from closing fills after `openedAt` on that symbol
- if the challenge is gone, fall back to the stored snapshot and mark the card closed

Hydration never writes the live numbers back over the snapshot. Public JSON never includes a wallet, email, or the challenge id unless that account is listed (same rule as closed trade cards).

## 7. Frontend

- Composer: **Attach live trade** opens the live picker. Empty state: "No open positions on your paid accounts."
- Card: dark dotted Garuda panel, LIVE/CLOSED badge, symbol, side + leverage, entry vs mark, uPnL `$` and ROE `%` in green/red, knight/tier tag.
- Feed, profile posts, and post detail poll about every 4 seconds while a visible card is LIVE.
- Share text uses the hydrated numbers.

## 8. Local stub

`pnpm web:stub` seeds one open SOL long on a paid Knight evaluation the first time a signed-in wallet asks for attachable cards and has no open position. Stub marks keep drifting, so uPnL ticks on localhost.

## 9. Tests

- Owner can attach an open position; another wallet cannot.
- Attach fails if the position is already closed.
- Hydration returns live uPnL from the current mark.
- After the position closes, the same post hydrates as CLOSED with realized PnL.
- Public responses do not contain the author's wallet.

## 10. Out of this build

No production deploy, no live-money flag, no GitHub PR.
