# PRD: Garuda Points (star points)

Owner: Anthony. Status: built on branch `cursor/garuda-points`, not deployed.

## Why
Retention, and a reason to come back after a failed challenge. Points are cashback that only buys Garuda accounts:
no transfer, no cash-out, no token. Builds on the checkout codes (docs/prd/checkout-claim-code.md).

## Rules (decided by the owner)
- **Unit:** 1 point = $0.01. A ledger per wallet (the signed-in user's wallet).
- **Earn on purchase:** a paid challenge-account order earns **10% of the USD actually paid** (after any code and
  after points): `floor(paidCents / 10)`. A $39 Squire earns **390**. Credited only when the order is fulfilled
  (paid and the account opened). One credit per order (idempotency key `purchase:<orderId>`).
- **Free accounts earn 0 on purchase:** a free Squire claim code opens an account without an order, so nothing is credited.
- **Performance bonus** (added 2026-12-13): 50% of the tier's list price in points, split across the two steps the
  rules have:
  - **25% when the evaluation passes** (the risk engine's `pass` event). Key `pass:<challengeId>`.
  - **25% when the funded account opens** (the risk review approves the claim). Key `funded:<challengeId>`.
  - Squire $39: 975 + 975 = **1,950**. Demo earns nothing. Free-claimed accounts **do** earn the bonus.
  - Credited from a ChallengeService milestone hook, and healed by a reconcile scan (passed evaluations and approved
    claims) so a crash between the pass and the credit cannot lose a bonus.
- **Spend at checkout:** a "Use points" toggle. No code exchange: points come straight off the order.
  - Order of operations: list price x quantity -> discount code -> points.
  - **Cap:** points cover at most **50% of the order total after the code**: `floor(totalCents / 2)`.
  - The order **never reaches $0** (the cap leaves at least half, and at least one cent).
  - Server-authoritative: the client sends `usePoints` and optionally a requested maximum; the server clamps to
    min(requested, available balance, cap). No client amount is trusted.
- **Holds:** quoting with points places a **hold** (a spend row with status `held`) that lowers the available balance.
  - Payment confirmed -> the hold is **consumed** (status `posted`).
  - Quote expired, replaced, refunded or refund-due -> the hold is **released** (status `released`). Same places the
    discount-code use is released.
  - A newer points quote replaces the wallet's older pending points quote, so one hold per wallet at a time.
  - Late mainnet payment on a released hold: the spend is posted anyway (the buyer paid the points price). The
    balance can then go below zero and later earnings pay it back.

## Data
Migration **025_points.sql**: `points_ledger` (id, wallet, kind earn|spend|adjust, reason purchase|pass|funded|checkout|admin,
points signed int, status posted|held|released, ref, idem_key UNIQUE, created_at, updated_at). Balance = sum of posted
and held rows. Orders keep `pointsUsed` and `pointsUsd` in their JSON.

## API
- `GET /points` (signed in): `{ balance, held, lifetimeEarned, pointUsd, earnRate, capPct, bonus, history[] }`.
- `POST /purchases/challenge` takes `usePoints?: boolean` and `points?: int` (requested max). The quote answers
  `pointsUsed`, `pointsUsd`, and `amountUsd` net of both.

## UI
- A **dotted tapered cross** (dot-matrix, canvas; option C: 4 equal diamond-tapered arms, one dot at each tip): dots assemble into it on mount, a slow shimmer runs across the lit dots,
  a burst when new points are earned (a bigger burst for pass/funded bonuses), and a short pulse when points are applied.
- Header/account area: star + balance (opens the points history in the account menu).
- Checkout: star + balance + "Use points" toggle with the cap note, and a "Points -$x.xx" line in the total.
- prefers-reduced-motion: static star, no burst, numbers cut instead of roll.

## Tasks
1. PRD (this file).
2. Pure pricing/earn functions + PointsService + in-memory and Postgres stores + migration 025.
3. Checkout integration in PurchaseService (quote, pay check, consume, release, earn on fulfil).
4. Milestone hook in ChallengeService (pass, funded) + reconcile.
5. API routes and worker wiring.
6. Web: api client, points lib, DotStar component, header + checkout UI, earn burst.
7. Tests: earn calc, free claims 0, cap, stacking, never $0, hold/release, idempotent credit, bonuses.

## Open questions for the owner
- Revive purchases earn nothing for now (not an account purchase). Should they earn 10%?
- Points never expire in this version. Add a 90-day expiry?
- Funded bonus is paid when the funded account opens, not on first payout. OK?
