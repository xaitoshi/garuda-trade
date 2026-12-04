# PRD: Prop as a service

Version 1.0 · 2026-12-04 · Owner: Anthony (garuda.markets)

This document is the spec. It does not change payout math, Path to Funded numbers, checkout verification, or any live-money switch (`FUNDED_LIVE_ROUTING`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `ROUTING_ENABLED`, `GARUDA_CHAIN`, and the rest). No Phoenix order is placed from a partner request while those switches stay as they are. No money moves by itself. This file is the only change.

## 1. What this is

Garuda Markets is the prop firm. Another trading platform (a partner) sells Garuda challenge accounts and runs the simulated evaluation inside its own UI. The trader never has to open garuda.markets to buy or to trade the evaluation. When a fee is paid, the partner earns a rev share.

Two ways in, and a third that waits:

1. **Headless API.** The partner's server calls Garuda. This is the integration that ships.
2. **TypeScript SDK.** A thin client over that API, package `@garuda/partner-sdk`, for partners who do not want to hand-roll HTTP.
3. **Embeddable widget.** An iframe Garuda hosts, for a partner that does not want to build a ticket. It is a later phase. The long-lived partner key never goes in a browser.

Garuda keeps the rules, the risk engine, the simulator, USDC settlement, payouts, the claim review, and any later Phoenix routing. The partner keeps its users, its screens, and its own login.

A partner is not an affiliate. Affiliates are wallets with a referral code (`020_referrals.sql`, standard rate 1,000 bps, a custom rate only when it sits above that standard). A partner is a business an admin creates, with its own keys and its own ledger. One company can be both. The two programs do not pay the same order twice.

## 2. What the code does today

The numbers live in one file, `packages/rules/src/published.ts` (`RULES_VERSION` 1.5.0). Paid tiers:

| Tier | Size | Fee | Revive fee |
| --- | --- | --- | --- |
| Squire | $5,000 | $39 | $31.20 |
| Knight | $10,000 | $79 | $63.20 |
| Paladin | $15,000 | $119 | $95.20 |
| Ascended | $25,000 | $200 | $160 |

`COMMON_RULES`: 3% daily loss on equity versus the start-of-day balance, 6% static drawdown from the starting balance, 10% target on closed balance, flat book, at least 3 UTC trading days, best day at most 50% of profitable days, 80% profit split, $20 minimum payout. `ACCOUNT_CAPS`: $200,000 of evaluation size and $300,000 of funded size, aggregated per wallet. Demo is free, has no payouts, and is not for sale here.

Evaluation orders fill in `SimEngine` against the live Phoenix book. `RiskMonitor` breaches on a touch and flattens. A pass sets risk status `passed`. A breach sets `wounded`. Nothing in that path is a Phoenix order.

Checkout is `PurchaseService`: quote, the payer sends USDC, `confirm` verifies the transfer (mint, destination, amount, payer, reference), then fulfils. Order statuses are `pending`, `paid`, `fulfilled`, `expired`, `refund_pending`, `refund_failed`, `refunded`, and `refund_due`. Mainnet checkout is a separate switch, `CHECKOUT_MAINNET`, exact string `true` plus a valid receiver, and it refuses to sit next to devnet. With the switch off, the process stays on its current cluster. Squire sales take a row in `sale_slots` (enforced cap 101, public cap 100, opens 2026-12-04 22:00 SGT). Knight, Paladin, and Ascended follow `WAITLIST_TIERS` and quote as `waitlist_only`. Revives quote as `revive_closed` while that sale mode is on. A fulfilled order calls `onFulfilled` in `packages/worker/src/server.ts`, which calls `ReferralService.recordPurchase`.

Trader API keys (`017_trading_api.sql`) are `gk_…` / `gks_…`. Only the SHA-256 is stored (`hashSecret`, `hashEquals`). Modes are `sandbox`, `connected`, and `personal`. Scopes are `read` and `trade`. A funded account is refused with `funded_api_disabled` inside `TradingService`, before `ChallengeService.placeOrder`. Writes take `Idempotency-Key` and store the response in `api_idempotency`. Limits are in-process, per key, via `KeyGovernor`.

Sign-in is a Solana wallet. `POST /auth/verify` checks a signature. `POST /auth/privy` checks a Privy access token and opens a session on one linked Solana wallet (embedded or external). The session row stores a token hash and that wallet. There is no user id separate from the wallet. Migration `015_drop_kyc_claim.sql` moved identity-check claims to the risk-review queue. New claims do not collect documents. Approve opens the funded account. Execution of that account stays simulated unless funded live routing is already on.

Knight NFTs are Metaplex Core and run only when `GARUDA_CHAIN` is on. Unset, the chain stays off. A paid challenge still opens without a mint. This spec does not turn the chain on.

There is no partner, no webhook, and no outbound HTTP to a customer system.

## 3. What stays Garuda's

| Piece | Where it lives | What a partner can do |
| --- | --- | --- |
| Rule numbers | `COMMON_RULES`, `TIERS` | Read them. The 3 / 6 / 10 / 80 figures are not parameters on a partner request |
| Risk and pass | `RiskMonitor`, `fundedProgress` | Send orders. Breach, pass, flatten, and the four pass gates run on the server |
| Evaluation fills | `SimEngine` on the Phoenix book | Send an order intent. The server never accepts a client fill price. Unknown order fields are rejected |
| Checkout | `PurchaseService`, `sale_slots` | Ask for a quote and submit the transfer signature. The receiver, the mint, and the cap stay Garuda's |
| Claim review | `POST /admin/claims/:id/approve` | Submit the claim. Approval stays on `/admin` |
| Payouts | `PayoutService` | Nothing in the MVP. The partner key cannot request one |
| Funded routing | `routeOrSimulate`, `packages/router` | Nothing until a later phase, and then only an order intent. The partner cannot set a flag, pick a cluster, or hold a Phoenix key |
| A-book hedge | `ROUTING_ENABLED`, `PUT /admin/routing/traders/:challengeId` | Nothing. No partner route can select a trader |

The partner owns the screen, the session its users already have, and the mapping from its user id to a Garuda subject.

Terms already published for API trading still apply (`API_TRADING_TERMS`): a user's own strategy is allowed. Third-party copy trading and latency arbitrage are not. A partner placing the orders one user asked for, on that user's account, is that user's strategy. One signal copied onto many subjects is copy trading and is out of scope. This spec does not add a detector.

## 4. Partner accounts and keys

An admin creates the partner. There is no public application and no directory, same as the affiliate desk.

A partner row holds a name, a status (`active` or `suspended`), a treasury Solana address (the wallet rev share is later paid to, and the wallet that must not earn a commission by paying itself), an optional rate in basis points, and two caps. Suspended partners fail every call with `partner_suspended`.

### 4.1 Keys

Partner keys are a new table. They are not rows in `api_keys`.

- Id `gpk_…`, secret `gpks_…`, shown once.
- Stored as SHA-256 of the secret, compared with the existing `hashEquals`. Lists and logs return the id, the scopes, the env, and timestamps. They never return the secret or the hash.
- Env is `sandbox` or `production`, fixed at creation.
- Scopes: `catalog`, `checkout`, `read`, `trade`, `webhooks`. `trade` includes `read`. `checkout` does not include `trade`. There is no payout scope.
- At most 5 active keys per partner per env, so a platform can rotate. Revoke is immediate.
- Created only from `/admin`. `POST /v1/keys` (the wallet-signed trader key) refuses a partner mode.

The prefixes are distinct on purpose. `TradingService.authenticate` resolves a `gks_…` bearer against `api_keys` only, so a partner secret cannot open `/v1/orders`. The partner routes accept a `gpks_…` bearer only, so a trader key cannot open `/v1/partner`.

### 4.2 Sandbox and production

A sandbox key can list tiers, upsert a subject, open one simulated evaluation per tier for that subject, and trade it. The open does not create a `payment_orders` row, does not take a `sale_slots` row, and does not write a commission. The account is tagged `partner_sandbox`. Claim on it returns `sandbox_no_claim`. It cannot become a funded account.

A production key uses `PurchaseService` for quotes and confirms. It trades only evaluations that a fulfilled partner checkout opened. It cannot see the sandbox subject's accounts, and the sandbox key cannot see production ones. Subjects are unique on `(partner, env, external user id)`.

If the process has no checkout configured, a production quote returns `503 checkout_unavailable`. The handler does not set `CHECKOUT_MAINNET` and does not invent a receiver.

### 4.3 Admin

`/admin` gains a Partners section under the existing affiliate desk. The page is already behind the admin token or an allowlisted wallet, and it stays off the public nav.

- Create and suspend a partner. Set the treasury address, the rate, and the caps.
- Issue a key (env and scopes). The secret is shown once in that response.
- Revoke a key.
- List the partner commission ledger. Mark a pending row paid with a transaction signature, or void a pending row.

Nothing on this screen sends USDC, calls the payout executor, or posts to the funded router.

## 5. User identity

Today the owner of a challenge is `challenges.wallet`, and caps sum over that string. The partner API adds a subject in front of that.

`PUT /v1/partner/subjects` with `externalUserId` (1–128 characters, letters, digits, and `._:@-`) creates the subject or returns the one this partner and this env already have. Two partners using the same external id get two subjects.

`POST …/wallet` binds one Solana address. The address must pass `parseWallet` (base58, 32 bytes). The first bind sticks. A second address returns `wallet_bound`. The treasury address of any partner returns `self_wallet`. One Solana address can be bound to one subject in the whole system, so two external ids cannot split the $200,000 evaluation cap across each other, and a direct purchase on garuda.markets by that wallet counts toward the same cap.

Production checkout and production trading require the bound wallet. The checkout payer is that wallet. On fulfil, `challenges.wallet` is that address, so a later sign-in on garuda.markets (wallet signature or Privy, if that wallet is the one Privy linked) shows the same challenge in Barracks. The partner user does not need a Garuda session, and the partner API does not call Privy.

A sandbox subject may trade with no wallet. The challenge stores `psub:<subject id>` in the wallet column. That string is not a Solana address, so it cannot quote a USDC checkout and it cannot be a referral code owner.

KYC stays as it is. Garuda does not collect documents. A passed partner account claims into the same risk review as everyone else (hedging, collusion, feed or latency exploits, account sharing). Who, if anyone, screens a partner's users for jurisdiction or sanctions before a production key is issued is an open question in section 15. This spec does not add a country list or a document upload.

## 6. Endpoints

Public paths are `https://garuda.markets/api/v1/partner/…`. Nginx strips `/api`, so the process also serves `/v1/partner/…`, the same split the trading API uses. Auth is `Authorization: Bearer gpks_…`. A missing scope is `403 insufficient_scope`. A suspended partner is `403 partner_suspended`.

Every JSON body is strict. A field this spec does not name is a 400. The server never takes a fill price, a rule override, a cluster, or a routing mode.

Responses include `"version": "1"`. A client may send `X-Garuda-Api-Version: 1`. Any other value on that header is `400 unsupported_version`. A missing header means version 1.

### 6.1 Catalog

`GET /tiers` (scope `catalog`). Paid tiers from `TIERS`, plus the live sale state the site already computes: Squire `prelaunch`, `open`, `sold_out`, or `closed`, and the other tiers `waitlist` when the server has them on the waitlist. Each row has `id`, `name`, `accountSize`, `feeUsd`, `reviveFeeUsd`, and `sale`. Demo is omitted.

`GET /rules` (scope `catalog`). `RULES_VERSION`, `COMMON_RULES`, the four path-to-funded gates, `ACCOUNT_CAPS`, revive rules, Phoenix fee rates, and the API trading terms line. Partners show this text. They do not get a copy they can edit.

`GET /v1/rules` and `GET /rules` stay as they are for the public site. The partner route is a scoped read of the same numbers.

### 6.2 Subjects

- `PUT /subjects` `{ "externalUserId" }` → `{ "subjectId", "externalUserId", "wallet": null | "<address>" }`. Idempotent.
- `GET /subjects/:externalUserId`
- `POST /subjects/:externalUserId/wallet` `{ "wallet" }`. Scope `checkout`. Requires `Idempotency-Key`.

### 6.3 Checkout

Production keys, scope `checkout`.

`POST /checkouts` `{ "externalUserId", "tier" }`. Requires `Idempotency-Key` and a bound wallet. The handler calls `PurchaseService.quoteChallenge` for that wallet and tier. Sale slots, the waitlist, revive closure, and `assertCanOpen` behave as they do on the site. A Squire quote holds a slot. A waitlisted tier returns `waitlist_only`. The response is the existing payment instructions: `orderId`, `amountUsd`, `amountBaseUnits`, `mint`, `treasury` (the configured receiver, which is a public address), `reference`, `expiresAt`, `cluster`.

Who pays: the bound wallet sends the USDC. Garuda does not pull. The partner does not choose a different receiver. The quote records a link from `orderId` to this partner and subject (section 11). It does not, by itself, write a commission.

`POST /checkouts/:id/confirm` `{ "signature" }` runs the existing `confirm`. Fulfilled opens the evaluation, sets the challenge wallet to the payer, and links the challenge to the subject. The same order confirmed again returns the fulfilled result.

If the verified payer is a partner treasury address, the account is not opened. On the mainnet checkout path the order becomes `refund_due` (money taken, nothing delivered, an admin refunds by hand, which is the current mainnet rule). On the devnet path the confirm is refused with `partner_payer_refused` and the order is not fulfilled. Either way, no commission row is written. An admin can later mark a partner `treasury_payer = allowed`. That is a wholesale purchase: the account may open, and it still earns no rev share. The default is refused.

`GET /checkouts/:id` returns the order status and, once fulfilled, the `challengeId`.

Sandbox keys have `POST /sandbox/accounts` `{ "externalUserId", "tier" }` instead of a checkout. One active sandbox evaluation per subject per tier. A second call returns that account.

### 6.4 Trading, account, and progress

Scope `read` for the GETs, `trade` for place, cancel, and flatten. The account must belong to a subject of this partner and this env. Anything else is `404 account_not_found` (not a hint that the id exists on another partner).

`GET /accounts?externalUserId=` lists that subject's challenges: `id`, `tier`, `stage`, `status`, `lifecycle`, `createdAt`.

`GET /accounts/:id` returns the trading view the terminal already builds, plus the partner fields:

- `stage` (`evaluation` or `funded`), `status` (`active`, `passed`, or `wounded`), `lifecycle` (`active`, `dormant`, `archived`)
- `execution` (`simulated`, or whatever the process already reports when funded live routing is on). The partner reads this. It cannot set it
- `startingBalance`, `balance`, `equity`, `realizedPnl`, `feesPaid`, `fundingPaid`
- `risk`: the `RiskSnapshot` fields (`startOfDayBalance`, `dailyFloor`, `drawdownFloor`, `dailyUsedPct`, `drawdownUsedPct`, `dailyRemaining`, `drawdownRemaining`, `targetProgressPct`)
- `pathToFunded`: `closedProfit`, `targetMet`, `flat`, `tradingDays`, `daysMet`, `bestDay`, `eligible`, `next`, and `claim` when one exists

`GET /accounts/:id/positions`, `/orders`, `/fills` match the trading API lists.

`POST /accounts/:id/orders` takes the same body as `POST /v1/orders`: `symbol`, `side` (`buy` or `sell`), `size`, `type` (`market` or `limit`), `limitPrice` when the type is `limit`, optional `reduceOnly`, `stopLoss`, `takeProfit`. Requires `Idempotency-Key`. The handler runs the funded guard in section 8, then `ChallengeService.placeOrder`. A reject from the risk engine is `422` with the engine reason, and it counts toward the reject storm.

`DELETE /accounts/:id/orders/:orderId` cancels. `POST /accounts/:id/flatten` flattens. Both run the same guard.

### 6.5 Claim

`POST /accounts/:id/claim`, scope `trade`, requires `Idempotency-Key`. This is the existing claim: the evaluation must be `passed` and eligible, and the claim lands in `under_review`. The partner cannot approve or reject. Sandbox accounts return `sandbox_no_claim`. A rejected claim stays rejected.

## 7. Status transitions and webhooks

The account field `status` is the risk status. The webhook name for a breach uses the word operators already say out loud.

| What happened | Account | Webhook |
| --- | --- | --- |
| Evaluation opens | `stage=evaluation`, `status=active`, `next=trade` | none |
| Equity touches the daily floor or the static floor | `status=wounded`, positions flattened | `challenge.breached` |
| Closed +10%, flat, 3 UTC days, best day within 50% | `status=passed`, `next=claim` | `challenge.passed` |
| Partner submits the claim | `claim.status=under_review`, `next=under_review` | `challenge.claimed` |
| Admin approves | a new funded account, `claim.fundedId` set, `next=funded` | `challenge.funded` |
| Admin rejects | `claim.status=rejected`, `next=rejected` | `claim.rejected` |
| Checkout fulfils | payment order `fulfilled` | `checkout.fulfilled` |

`challenge.funded` means the review opened the funded account. It does not mean the partner can trade it. Trading that id still returns `funded_api_disabled` until section 8's later phase. Dormancy (90 days) and archive (365 days) on a funded account are reported on `lifecycle` and do not get their own events in the MVP.

`payout.paid` is named now and is not sent in the MVP. The payload, when the later payout phase exists, is `{ "event", "eventId", "createdAt", "partnerId", "externalUserId", "challengeId", "payoutId", "amountUsd" }`. Until then a partner that subscribes to the name simply receives nothing.

### 7.1 Delivery

`POST /webhooks` `{ "url" }`, scope `webhooks`, one URL per partner per env. HTTPS only. The host must resolve to a public address. Localhost, link-local, and private ranges are refused (`webhook_url_refused`), so a partner key cannot be aimed at the instance metadata service.

The signing secret is `gwhs_…`, shown once. Garuda has to compute the HMAC later, so this secret cannot be stored as a hash. It is stored encrypted. Registration returns `503 webhook_signing_unconfigured` until the operator has set `PARTNER_WEBHOOK_ENC_KEY` on the server. This spec does not set that variable, and it is not a live-money switch. List responses show the last four characters of the secret and never the ciphertext.

Each delivery is `POST` with the raw JSON body and these headers:

- `X-Garuda-Timestamp` — unix milliseconds
- `X-Garuda-Event` — the name from the table
- `X-Garuda-Event-Id` — stable id, unique per event
- `X-Garuda-Signature` — `v1=` plus hex HMAC-SHA256 of `` `${timestamp}.${rawBody}` ``

The partner treats a repeat `eventId` as the same event. Garuda retries on a non-2xx, a timeout (10 seconds), or a connection failure: after 1 minute, 5 minutes, 30 minutes, 2 hours, and 6 hours, then stops. The attempt log stores the event id, the HTTP status, and the time. It does not store the signing secret, the partner API secret, or the body of an error page that echoes a header.

The body always has `event`, `eventId`, `createdAt`, `partnerId`, `env`, `externalUserId`, and `challengeId` when there is an account. `checkout.fulfilled` adds `orderId`, `tier`, `amountUsd`. `challenge.funded` adds `fundedAccountId`. `challenge.breached` adds `rule` (`daily_loss` or `max_drawdown`).

## 8. Funded stage

### 8.1 The guard today

`TradingService` refuses a funded account in three places, all of them before `ChallengeService.placeOrder`:

- `bindAccount` — a `connected` key aimed at a challenge whose `stage` is not `evaluation` throws `403 funded_api_disabled` ("Funded accounts are not available on the API yet…") and the key is not stored against that account.
- `scope` — a `personal` key whose `X-Garuda-Account` header names a non-evaluation challenge throws `403 funded_api_disabled` ("This key cannot trade a funded account…") before the actor is treated as connected.
- `ownedChallenge` — `stage === "funded"`, or any stage other than `evaluation`, throws `funded_api_disabled`. `placeConnected` calls `ownedChallenge` and only then calls `challenges.placeOrder`.

`placeOrder` is the method that reaches `routeOrSimulate`. That method talks to Phoenix only when the account is funded, not a demo, and the funded-live holder is already in a mode other than `disabled`. Live mode uses the venue fill and does not fall back to the book if the send fails. Dry-run records the intent and then simulates. With the flag off, the call simulates. The A-book router is a different path: it copies a simulated fill for a trader an admin has opted in, and only when `ROUTING_ENABLED` is on. No route in the API sets either flag.

Because the three throws return first, a trader key cannot reach `FUNDED_LIVE_*` or the A-book hook through the trading API.

### 8.2 What the MVP does with it

Partner place, cancel, and flatten call one helper, `assertEvaluationTradable`, and then `placeOrder`. The helper throws the same `403 funded_api_disabled` when `stage` is not `evaluation`, and it returns before `placeOrder`. Cancel and flatten use it too, so a partner cannot flatten a funded book either.

The three trader-key throws stay. A `gpks_…` token is not a row in `api_keys`, so it never enters `bindAccount`, `scope`, or `ownedChallenge`. A `gks_…` token is rejected on the partner routes. The partner body has no mode, no cluster, and no fill price for a caller to smuggle through.

A funded id still appears in `GET /accounts` after an admin approves the claim, including `execution` and the risk snapshot. Reads stay allowed. Writes do not.

### 8.3 What changes when partners may trade funded

This phase is not the MVP. It ships only after the firm is already routing funded orders for the Garuda UI, by the existing env switches. The phase does not turn those switches on.

The only new authority is a scope, `funded_trade`, granted per key by an admin. `trade` does not include it. Default keys do not have it.

`assertEvaluationTradable` grows one branch:

- Trader keys: unchanged. They never carry `funded_trade`.
- Partner key without `funded_trade`: still `funded_api_disabled` on any non-evaluation account, before `placeOrder`.
- Partner key with `funded_trade`, on a funded account linked to its subject, and only when that funded account is the `claim.fundedId` of an approved claim: call the existing `placeOrder`.

`placeOrder` and `routeOrSimulate` stay as they are. If funded live routing is off, the order simulates, which is what the terminal does today. If it is live, the Phoenix order is signed inside `packages/router` by the firm's delegate. The partner does not receive the firm wallet, the delegate, a subaccount, or a position authority. A live send that fails still does not fall back to a simulated fill.

`RiskMonitor` still runs inside `placeOrder`. A breach still flattens. The partner cannot skip it. Optional key caps, the same shape as today's `KeyCaps` (`maxOrderNotionalUsd`, `maxOrdersPerMin`, `dailyLossUsd`), may be set by the admin on that key. Closes and cancels still pass the caps, as they do for trader keys.

The A-book opt-in stays on `PUT /admin/routing/traders/:challengeId`. Partner credentials fail the existing `/admin` check.

## 9. Rev share

A commission exists when a production checkout this partner created becomes `fulfilled`, the kind is `challenge` (and `revive`, once revives are on sale again), and the verified payer is the subject's own wallet.

The row is written from the same `onFulfilled` hook that today calls `recordPurchase`. If the order has a partner link, the hook writes the partner row and does not call `recordPurchase`. A direct purchase on garuda.markets has no partner link, and `recordPurchase` runs as it does now. One order earns one program.

The formula is the existing `commissionUsd`: `Math.round(amountUsd * rateBps) / 10000`. $39 at 1,000 bps is $3.90. The rate and the amount are copied onto the row. A later edit to the partner's rate does not change rows already written.

The rate is `partners.rate_bps`, an integer from 0 to 5,000, or empty. Empty means: read `referral_settings.default_rate_bps` (seeded at 1,000) at the moment of the sale and copy that number. This is a read of the referral setting. It does not write one.

`affiliate_rates` is the wrong table. A row there means the wallet is an affiliate, and the rate must be strictly above the standard rate (`rate_not_higher`). A partner is not that wallet, and a negotiated rate is allowed to equal 10% or to sit below it. Partner rates live on the partner row.

The ledger mirrors `commission_ledger`: one row per `order_id`, status `pending`, `paid`, or `void`. Quotes, expired orders, and refunds do not insert a row. If a fulfilled order later becomes `refunded` or `refund_due` while the commission is still `pending`, the row becomes `void`. A row already `paid` stays paid. Clawing it back is an admin action outside this spec, same as referrals. The server does not send a transfer in either direction.

Marking paid matches `ReferralService.markPaid`. The admin posts a signature string, 32–128 characters, no spaces. The same signature again is a no-op. A different signature on a paid row is `409 already_paid`. Void is allowed only from `pending`.

### 9.1 Abuse

- The verified payer equals any partner treasury: no row. With the default treasury policy, the account does not open either (section 6.3).
- A subject cannot bind a treasury address (`self_wallet`).
- One Solana wallet, one subject, system-wide.
- The per-wallet evaluation cap ($200,000) and funded cap ($300,000) still run in `assertCanOpen`, and they include challenges that wallet opened on garuda.markets.
- Each partner has `max_open_evaluations` and `daily_fee_usd`. Empty means the starter defaults: 25 open production evaluations, and $2,000 of fulfilled challenge fees per UTC day. `0` on either cap refuses a new production quote with `partner_cap`. Sandbox accounts do not count.
- The same `order_id` cannot earn twice.
- Sandbox opens do not write a row.
- A `?ref=` cookie on the payer's wallet does not also write `commission_ledger` for a partner order.

## 10. Limits, idempotency, versioning, SDK

### 10.1 Rate limits

Partner keys use their own `KeyGovernor`, so a partner's traffic does not spend a trader's window and a trader does not spend a partner's. The limiter is in-process. Two replicas each keep their own counters, which is the same limitation the trading API documents today.

| Budget | Default |
| --- | --- |
| Reads, including catalog | 300 / minute / key |
| Checkout quotes | 30 / minute / key |
| Confirms | 30 / minute / key |
| Order writes | 60 / minute / key, and 20 / minute / subject |
| Reject storm | 30 rejects in 10 minutes pauses writes for 15 minutes. One success clears the count |

Every partner response carries `X-RateLimit-Limit`, `X-RateLimit-Remaining`, and `X-RateLimit-Reset`. A 429 also carries `Retry-After`. The body code is `rate_limited`, or `too_many_failed_requests` when the storm pause is what fired.

### 10.2 Idempotency

`Idempotency-Key` is required on wallet bind, checkout quote, confirm, place order, and claim. The key matches `[A-Za-z0-9_-]{8,128}`.

Rows go in `partner_idempotency`, keyed by `(key_id, idem_key)`, with a SHA-256 of the canonical body, the status, and the response body. A retry with the same key and the same body returns the stored response, including a 4xx that was the first answer. The same key with a different body is `409 idempotency_mismatch`.

Rows may be dropped after 24 hours. `PurchaseService.confirm` is still safe to call again after that, because fulfilment is already idempotent on the order id. Partner retries are not written into `api_idempotency`, which stays the trader-key table.

### 10.3 Versioning

The prefix is `/v1/partner`. A breaking change (a removed field, a renamed field, a new required input) is `/v2/partner`. Adding a field to a response is not a break. The SDK pins the prefix it was built for.

### 10.4 SDK

New workspace package `packages/partner-sdk`, npm name `@garuda/partner-sdk`. It is a `fetch` client. It does not depend on `@garuda/api`, and it does not contain a Phoenix signer, a USDC key, or a flag. Node 20 or newer. The package stays private in the monorepo until a later publish task. This spec does not publish it and does not put a token in the repo.

Methods: `tiers`, `rules`, `upsertSubject`, `bindWallet`, `createCheckout`, `confirmCheckout`, `openSandboxAccount`, `listAccounts`, `getAccount`, `positions`, `orders`, `fills`, `placeOrder`, `cancelOrder`, `flatten`, `claim`, `verifyWebhook`.

The constructor takes `{ baseUrl, apiKey }`. The key is the caller's. The documented example reads `process.env.GARUDA_PARTNER_KEY` and never a literal.

`verifyWebhook(secret, headers, rawBody)` checks the timestamp is within five minutes and that the HMAC matches, with a constant-time compare.

A minimal production purchase, in order:

1. `upsertSubject({ externalUserId: "user_1842" })`
2. `bindWallet("user_1842", payerWallet)` once
3. `createCheckout({ externalUserId: "user_1842", tier: "squire" })` with an idempotency key
4. The partner's UI asks that wallet to send the USDC to `treasury` for `amountBaseUnits` of `mint`, with the `reference`
5. `confirmCheckout(orderId, signature)`
6. Poll `getAccount` or wait for `checkout.fulfilled`, then `placeOrder` on the evaluation id

Sandbox skips steps 3–5 and calls `openSandboxAccount`.

### 10.5 Widget (later)

`POST /embed-sessions` (scope `trade`) returns a token that lives five minutes, names one subject and one account, and can read and trade that account. It cannot check out and it cannot mint another token. The iframe is `https://garuda.markets/embed/account/:id`. The browser receives the short token. It never receives `gpks_…`.

### 10.6 Docs

`/sandbox/docs` stays the trader page. A new `/partners/docs` describes keys, scopes, the funded refusal, the webhook signature, and the sequence above. It links back to the published rules. It contains no secret and no receiver beyond telling the reader the quote response carries the treasury address.

## 11. Data

Migration `021_partners.sql`, on Postgres and on the in-memory test database. Money columns are double precision, times are milliseconds, matching `020_referrals.sql`.

| Table | Role |
| --- | --- |
| `partners` | id `prt_…`, name, status, treasury wallet, `rate_bps` nullable, caps, `treasury_payer` default `refused` |
| `partner_api_keys` | id, secret hash, partner id, env, scopes, caps, created, last used, revoked. No secret column |
| `partner_subjects` | unique `(partner_id, env, external_user_id)`, optional wallet. Wallet unique across the table when set |
| `partner_accounts` | challenge id, partner id, subject id, env, `sandbox` boolean |
| `partner_orders` | order id primary key, partner id, subject id. Lookup for the fulfil hook |
| `partner_commissions` | same shape as `commission_ledger`, with `partner_id` and `subject_id` in place of the referrer wallet. Unique on `order_id`. Status `pending`, `paid`, `void` |
| `partner_webhooks` | url, encrypted signing secret, env, partner id |
| `partner_webhook_deliveries` | event id, attempt, status, next attempt time |
| `partner_idempotency` | `(key_id, idem_key)`, body hash, status, body, created |

`api_keys`, `commission_ledger`, `referral_attributions`, and `payment_orders` are not altered. The partner link is `partner_orders`, read by the fulfil hook, so the USDC verifier stays the one the site uses.

No API secret, no webhook secret, no admin token, and no wallet private key is stored in the clear in these tables. `partner_api_keys.secret_hash` is a hash. The webhook signing secret is ciphertext.

## 12. Phases

Each phase is a build on its own. Acceptance is what a test has to show. None of the phases set a live-money flag or change `quotePayout`.

The MVP is phases 1 through 6: a partner can open a simulated challenge, get paid-for production evaluations settled by the existing checkout, earn a rev share that an admin marks paid by hand, and hear about pass, breach, and funding. Funded trading through the partner, the widget, and partner-initiated payouts come after.

### Phase 1 — Partner records and keys

Migration `021` tables `partners` and `partner_api_keys`. Admin create, issue, revoke, suspend. Hash only.

- [ ] A new key returns `gpks_…` once. A following GET of the admin list has no secret and no hash.
- [ ] Revoke makes the next call `401`.
- [ ] A `gks_…` bearer on `/v1/partner/tiers` is `401`. A `gpks_…` bearer on `POST /v1/orders` is `401`.
- [ ] The sixth active key in one env is `409`.
- [ ] Suspended partner is `403 partner_suspended` on every partner route.

### Phase 2 — Subjects and catalog

- [ ] `GET /tiers` matches `TIERS` fees and sizes, and matches `GET /launch` for Squire state and the waitlist.
- [ ] `GET /rules` matches `COMMON_RULES` and `RULES_VERSION`.
- [ ] The same `externalUserId` returns the same subject. A second partner with that id gets a different subject.
- [ ] Binding a second wallet is `wallet_bound`. Binding a treasury is `self_wallet`. The same Solana address on two subjects is refused.
- [ ] No call to Privy.

### Phase 3 — Sandbox evaluations

- [ ] `POST /sandbox/accounts` opens an evaluation at the tier size, `execution` simulated, and a second call returns it.
- [ ] Place, cancel, and flatten go through `ChallengeService` and `RiskMonitor`. A touch of the daily or static floor sets `wounded` and flattens.
- [ ] A client `fillPrice` field is `400`.
- [ ] The call writes no `payment_orders` row, no `sale_slots` row, and no commission.
- [ ] Claim returns `sandbox_no_claim`.
- [ ] A funded challenge id, placed with this key, returns `funded_api_disabled` and `placeOrder` is not entered.

### Phase 4 — Production checkout and rev share

- [ ] Quote and confirm use `PurchaseService`. A fulfilled Squire consumes a sale slot. A waitlisted tier is `waitlist_only`.
- [ ] The challenge wallet is the payer, and the account is linked to the subject.
- [ ] One `partner_commissions` row, `pending`, at the snapshotted bps. A second fulfil of the same order does not insert another.
- [ ] That order does not insert `commission_ledger`. A normal site purchase by a referred wallet still does.
- [ ] Treasury payer: no account on the default policy, no commission either way.
- [ ] Expired and never-paid orders do not earn. A refund of a pending commission voids it.
- [ ] Mark paid stores the signature and does not broadcast. A second, different signature is `409`.
- [ ] The 26th open evaluation, or a quote that would pass the daily fee cap, is `partner_cap`.
- [ ] `CHECKOUT_MAINNET` and `GARUDA_CHAIN` are unread by the new routes except through the checkout service the process already built.

### Phase 5 — Webhooks

- [ ] `checkout.fulfilled`, `challenge.passed`, `challenge.breached`, `challenge.claimed`, `challenge.funded`, and `claim.rejected` each deliver once for one transition.
- [ ] The signature matches the documented HMAC over the raw body. A body edited in flight fails `verifyWebhook`.
- [ ] A non-2xx is retried. The same `eventId` is reused.
- [ ] With `PARTNER_WEBHOOK_ENC_KEY` unset, registration is `503` and nothing is stored in the clear.
- [ ] A private or link-local URL is refused.
- [ ] `payout.paid` is not sent.

### Phase 6 — SDK and docs

- [ ] `@garuda/partner-sdk` performs the sandbox sequence and the checkout sequence against a local server in a test, with the key read from the environment inside the test.
- [ ] The package does not depend on `@garuda/api`.
- [ ] `/partners/docs` states the funded refusal, the scopes, and the webhook signature.
- [ ] The diff contains no `gpks_` secret, no `gwhs_` secret, and no admin token.

### Phase 7 — Funded trading for partners (after the MVP)

- [ ] A key without `funded_trade` still receives `funded_api_disabled` before `placeOrder`.
- [ ] A trader `gks_…` key still receives `funded_api_disabled` on a funded account.
- [ ] A partner key with `funded_trade` reaches `placeOrder` only for the funded account opened by that subject's approved claim.
- [ ] With funded live routing off, that order is simulated and no Phoenix submit runs.
- [ ] The partner request cannot carry a routing mode. The A-book admin route still requires the admin token.
- [ ] This phase's diff does not set `FUNDED_LIVE_ROUTING`, `ROUTING_ENABLED`, or `FUNDED_SUBACCOUNT_FUNDING`.

### Phase 8 — Widget (after the MVP)

- [ ] The embed token expires in five minutes, names one account, and cannot call checkout.
- [ ] The iframe loads without a `gpks_…` value in the page or in its requests.

### Phase 9 — Payouts through the partner (after the MVP)

- [ ] A payout still requires the existing eligibility (funded, flat, above the minimum) and the existing admin path.
- [ ] The destination is the bound wallet, never the partner treasury.
- [ ] `payout.paid` fires after the payout is paid, and it does not fire on a quote.

## 13. Out of scope

- Automatic USDC for rev share, and any clawback transfer.
- Partner-specific rule numbers, tiers, or profit splits.
- A partner call that approves a claim, halts routing, flattens the firm book, or opts a trader into the A-book.
- Trader keys (`gks_…`) trading a funded account.
- Publishing the SDK, or deploying this.
- Turning on knight minting, mainnet checkout, or funded routing.
- A KYC document flow.
- A detector for copy trading. The prohibition stands. Detection is a later design.
- Revives, until the sale mode stops returning `revive_closed`. The ledger already has a place for them.

## 14. What a build of this must not do

- No edit to `FUNDED_LIVE_ROUTING`, `ROUTING_ENABLED`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `GARUDA_CHAIN`, or the Squire sale flags, in code or in an env file.
- No secret in git, in the web bundle, in a fixture, in a log line, or in this document.
- No change to `quotePayout`, the pass thresholds, or the commission formula used by referrals.
- No second checkout verifier. Partner quotes go through `PurchaseService`.

## 15. Open questions

1. **Merchant of record.** This spec keeps USDC on Garuda's existing receiver and keeps refunds on the existing admin mark-refunded flow. Confirm the partner is not the merchant of record.
2. **Privy.** This spec does not require a Garuda session or a Privy login for a partner's user. Confirm that holds through the evaluation, and that a payout later still requires the bound Solana wallet rather than a Privy user id.
3. **Screening.** Garuda dropped document KYC in migration 015. Does a production partner key wait on a contract that puts jurisdiction and sanctions screening on the partner, or does Garuda need an allowlist before the first production key?
4. **Treasury pays.** The default refuses a treasury payer and never pays commission on one. `treasury_payer = allowed` is wholesale: the account can open, the rev share stays zero. Is wholesale something to build in the MVP, or leave the flag off until a partner asks?
5. **Rate versus the public 10%.** Partner rates may be anywhere from 0 to 5,000 bps, including below the referral standard. Affiliates stay above it. Confirm partners should not inherit the affiliate floor.
6. **One earner per order.** A partner checkout does not also pay a `?ref=` commission. Confirm.
7. **Sale cap.** Partner Squire quotes consume `sale_slots` and cannot sell a waitlisted tier. Confirm a partner does not get a private allocation.
8. **Sandbox claims.** A sandbox evaluation cannot be claimed into a funded account. Confirm.
9. **Shared caps.** The $200,000 evaluation cap and the $300,000 funded cap are per wallet and include accounts bought on garuda.markets. Confirm a partner user who also buys direct shares that cap.
10. **Starter partner caps.** 25 open production evaluations and $2,000 of fees per UTC day, until an admin raises them. Confirm the numbers.
11. **Same wallet at two partners.** The second bind fails. The alternative is unique per partner, which would let one wallet hold two cap buckets. Confirm the global unique.
12. **Copy trading.** The contractual ban is in this spec. A detector is not. Is the ban enough for the first partners?
13. **Custody at the funded phase.** Phoenix orders stay on Garuda's delegate. The partner does not bring venue keys. Confirm before phase 7 is scheduled.
14. **Payout destination.** The bound wallet, never the partner treasury. Confirm.
15. **White label.** Rules responses name Garuda and the published split. This spec does not offer partner-branded rule text. Confirm.
16. **Webhook secret at rest.** Registration waits until `PARTNER_WEBHOOK_ENC_KEY` is set, rather than storing the signing secret in plaintext. Confirm that delay is acceptable.
17. **Revive fees.** Once revives are on sale, the same bps applies to a fulfilled revive. Confirm.
18. **Risk-review clock.** The public rules say about one business day. Partner claims use that same queue. Confirm there is no separate SLA.

## 16. Checks

These apply to the MVP build, when it happens. They are not run by landing this document.

- `pnpm typecheck` and `pnpm test`, including the in-memory migration runner for `021_partners.sql`.
- The phase acceptance lists above.
- A sandbox place against a funded id returns `funded_api_disabled`, and a test spy shows `placeOrder` was not called.
- Admin mark-paid on a partner commission does not call the payout executor and does not call the router.
- `/health` still reports the routing and funded-live labels from the process env, unchanged by partner traffic.
