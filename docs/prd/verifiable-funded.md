# PRD: Verifiable funded accounts

Version 1.0 · 2026-11-30 · Owner: Anthony (garuda.markets)

This document is the spec. Implementation follows it. Numbers live in one module, `packages/rules/src/published.ts` (`@garuda/rules`). The risk engine and the web app both import that module.

## 1. Goals

1. When a trader is **funded** and live routing is switched on, their orders are real Phoenix orders on a firm account, and the fill that comes back is the fill on their Garuda account. Evaluations, the demo, and every account while the flag is off stay simulated against the live Phoenix book.
2. A stranger can open `/verify` and `/stats` and see the rules, the payout ledger, and the reserve address from the same code the engine runs. Empty means empty. No sample numbers.
3. A level-up, a graduation, and the moment an account becomes funded (or a claim code mints a Squire) is one full-screen ceremony, shown once, replayable from the barracks.
4. Ops can issue single-use Squire claim codes from an admin page that is not public.

## 2. What we are not changing

**Payouts still reduce account equity.** Today `quotePayout` sets the post-payout balance to the account size and the service writes a `payout_sweep` of minus the full gross profit. The trader is then paid 80% of that profit in USDC. The account equity falls by 100% of the closed profit. Vanta's rule that a payout never reduces equity is **not** adopted. This PR does not change that math. `/verify` states it in plain language.

The existing opt-in A-book router (`ROUTING_ENABLED`, size multiplier, `docs/phoenix-routing.md`) stays. It is a hedge copy of a simulated fill. It is not this feature. If `FUNDED_LIVE_ROUTING` is `live`, the A-book hook does not also copy that fill (no double order).

## 3. Scope

### 3.1 Funded live routing

Flag: `FUNDED_LIVE_ROUTING`. Default **off** (unset, `false`, or anything other than `true` / `1`).

| Mode | When | What a funded order does |
| --- | --- | --- |
| `disabled` | Flag off, or live was requested but the signer, cluster, or URL failed the guard | Unchanged. Simulated fill against the Phoenix book. |
| `dry_run` | Flag on, and `FUNDED_LIVE_DRY_RUN` is not `false` (this is the default once the flag is on) | Simulated fill, plus an audit row. Nothing is signed or sent. |
| `live` | Flag on, dry run false, cluster `devnet`, signer present, API and RPC URLs pass the devnet guard | Market order is sent. The venue fill is written onto the trader account. A rejected or failed send does **not** fall back to a simulated fill. |

Evaluations and the demo never enter this path.

**Account model.** Phoenix isolated subaccounts are children of one trader authority (`pdaIndex` 0, `subaccountIndex` > 0, one position each). Garuda allocates a stable subaccount index from `hash(challengeId, symbol)` in `1…65535` and stores it on the audit row. The devnet sender passes that index. There is no per-trader withdrawal key. The firm signer is a trade key from the environment, never a file in git.

**Markets.** The sim whitelist stays the published list (the previous 46, plus EURUSD, GBPUSD, and USDJPY at the 25x cap the rulebook reserved for FX). The live allowlist defaults to `EURUSD,GBPUSD,USDJPY` (`FUNDED_LIVE_MARKETS`). In `live` mode a funded order outside that allowlist is rejected with `not_on_live_book`. In `dry_run` and `disabled` those other markets still simulate, so turning the flag on in dry run does not break the current book.

**Limits, all blocking new exposure only. Reduces are still sent.**

- Per-account notional (`FUNDED_LIVE_MAX_ACCOUNT_NOTIONAL_USD`, default 50_000)
- Global notional (`FUNDED_LIVE_MAX_GLOBAL_NOTIONAL_USD`, default 250_000)
- Per-account daily loss (`FUNDED_LIVE_MAX_ACCOUNT_LOSS_USD`, default 1_500)
- Global daily loss (`FUNDED_LIVE_MAX_GLOBAL_LOSS_USD`, default 5_000)

**Kill switch.** `POST /admin/funded-live/halt` blocks new exposure and persists. `POST /admin/funded-live/resume` clears it. Reduces still go out.

**Idempotency.** `Idempotency-Key` on `POST /challenges/:id/orders`, or one the server mints and returns. The same key returns the stored fill and does not send again.

**Retries.** Transient venue errors retry up to 3 times with the same key. A rejection (slippage, lot size, signer) does not retry.

**Reconciliation.** A periodic compare of the venue's aggregate position to the sum of routed positions. Drift is logged and halts new exposure. It does **not** rewrite a trader fill. Fills land only from the submit response for that client order id. That is the opposite of a node silently overwriting fills.

**Logging.** Challenge id, symbol, size, status, signature, error. No email. No wallet.

**Cluster.** `FUNDED_LIVE_CLUSTER` must be `devnet`. URLs that look like mainnet, or the published `perp-api.phoenix.trade` host, are refused before any client is built. Tests use `MockFundedVenue`. No mainnet order is sent by this code path.

**What production needs before `live`.** See section 8.

Non-market orders and bracket TP/SL are rejected in `live` mode (`live_routing_market_only`, `live_routing_bracket_unsupported`) so a simulated exit cannot exist without a firm order. Dry run still allows them.

### 3.2 Transparency

- **Constants.** `@garuda/rules` holds targets, drawdowns, daily loss, tiers, the level ladder, the split, fees, caps, the FX allowlist, the changelog, and the payout-economics statement. Engine functions stay in `@garuda/risk-engine` and read these numbers. The web fallbacks import the same module.
- **`/verify`.** Entity, rules from that module, link to the source file, dated changelog, payout ledger with explorer links, CSV at `/verify/payouts.csv`, reserve panel. The ledger has amount, status, time, and signature. It does not include email or wallet.
- **`/stats`.** Paid payout count, total USD, median time to pay, funded account count. Zeros and a null time when there is nothing. No hand-typed figures.
- **Leaderboard and `/a/:id`.** Opt-in (`listed`, default off). Wallet shown only if `showWallet` is also on. Return and payouts come from the account ledger. Phoenix fills on the public page are audit rows with a signature, and only when that row was a live send. Otherwise the list is empty and the page says so.
- **Reserve.** `GARUDA_RESERVE_ADDRESS`. Unset: the panel says the address is not published and shows no balance. Set, without a mint: the address is shown and the balance is omitted. A balance is read only from the configured RPC and mint; a failed read is "unavailable", not zero pretending to be a reserve.

Nothing in this path calls a private scoring service. The page is this API plus, optionally, a public Solana RPC.

### 3.3 Knight ceremony

Events, stored on the account:

| Kind | When | Card |
| --- | --- | --- |
| `unlock` | A claim code opens a Squire evaluation | No knight → Squire, $5,000, Challenge |
| `funded` | A funded account is opened (claim approved) | Same tier, Challenge → Funded, Lv.1, that size |
| `level_up` | Funded scaling applies, including a graduation | Previous tier and size → new tier, level, and size |

Shown once: `seenAt` is null until `POST /challenges/:id/ceremonies/:id/seen`. The barracks can replay any stored ceremony without clearing `seenAt`. `/preview/level-up` renders a fixed preview and writes nothing.

The card uses the existing knight PNGs (1 Squire, 2 Knight, 3 Paladin, 4 Ascended) and the brand palette: ink `#08090a`, bone `#f4f4f5`, mute `#948f90`, fire `#ff5f01`, Inter. Share opens `https://x.com/intent/tweet` with the text in the query. It does not post. Download draws a PNG on a canvas from the same-origin art.

### 3.4 Admin and claim codes

**Auth.** The repo already gates `/admin/*` with `Authorization: Bearer $GARUDA_ADMIN_TOKEN` (SHA-256, constant-time). There is no `GARUDA_VPS_ADMIN_TOKEN`. This PR keeps that token and adds `GARUDA_ADMIN_WALLETS` (comma-separated pubkeys). A request is allowed if the bearer matches the token **or** the bearer is a Garuda session whose wallet is on the allowlist. If neither is configured, `/admin/*` stays 404. The page is `/admin`. It is not linked from the public nav.

**Codes.** An admin generates one code or a batch (1–50) for a **Squire evaluation**. Optional label, note, expiry, and max uses (default 1). Status is `unused`, `claimed` (at least one redemption, including a partial batch), `expired`, or `revoked`. Revoke stops new redemptions. CSV export lists codes and counts, not wallets.

**Redeem.** Signed-in user, `POST /claim/redeem` or `/claim?code=`. Server checks the code, rate-limits (8 per minute per wallet and per IP), and under a per-code lock creates the account then consumes one use. The same wallet cannot redeem twice (`409`). A second wallet cannot redeem a max-uses-1 code (`409`). Expiry and revoke fail closed.

**What the code creates.** A Squire **evaluation** at $5,000 with a knight minted to the signed-in wallet, the same shape as a paid Squire purchase, fee waived (`paymentRef` `claim:<code>`). It is not a funded account. The path to funded still applies. The `unlock` ceremony plays. This matches the existing purchase, which is the only way a Squire exists before a pass.

**Mint.** The existing knight minter. It already refuses mainnet RPC URLs and checks the devnet genesis hash. The authority key is `GARUDA_KEYPAIR_PATH` (gitignored). No new mint path, no mainnet mint. If the chain is off, the account still opens with a local knight id so the flow can be tested without a key; the UI says the NFT was not minted onchain.

**Dashboard extras.** `GET /admin/overview`: accounts by tier, code counts, payout count and total from the payout store, funded-live mode and halt. Real rows only. Claimer wallets are truncated to four and four characters before they leave the API.

## 4. Data model

**Account JSON** (`challenges.state`), new fields:

- `ceremonies[]`: `{ id, kind, ts, fromTier, fromLevel, fromSize, toTier, toLevel, toSize, seenAt? }`
- `listing`: `{ listed, showWallet, updatedAt }`

**`funded_live_orders`:** one row per attempt. Unique `(challenge_id, client_order_id)`. Status `dry_run | sent | failed | skipped | pending`. Signature, price, size, subaccount index, error. No wallet column.

**`funded_live_state`:** halt flag and daily PnL counters.

**`claim_codes`:** `code` PK, `label`, `note`, `max_uses`, `uses`, `expires_at`, `revoked_at`, `created_at`, `created_by`.

**`claim_redemptions`:** `id` PK, `code`, `wallet` (stored for the unique constraint, not returned in full), `challenge_id`, `created_at`. Unique `(code, wallet)`.

## 5. Flows

**Funded market order, live.** Client sends the order with an idempotency key. Service runs the usual gates (whitelist, feed, leverage). If the account is funded and the mode is `live`, the router checks the kill switch, the allowlist, and the notional and loss caps, then asks the venue. On success the engine records that price and size (it does not walk the book). On failure the order is rejected. Risk and level-up run as they do today.

**Level-up.** Unchanged economics: 5% closed profit since the last level and one paid payout, flat book, under the $300k cap. The new row in `scaling.history` is paired with a `level_up` ceremony.

**Claim code.** Admin `POST /admin/claim-codes`. User opens `/claim?code=`. Redeem locks the code, `ChallengeService.create({ tier: "squire", stage: "evaluation" })` with `claimCode` set (this skips the USDC requirement and, when the chain is on, mints), then increments `uses` and inserts the redemption. The response includes the account. The client shows the ceremony and marks it seen.

**Public verify.** `GET /verify` reads `@garuda/rules`, the payout store, and the reserve env. It does not read a second config.

## 6. Risks

| Risk | Mitigation |
| --- | --- |
| A live send fails and we sim-fill anyway, so the firm and the trader diverge | Live failure rejects the order |
| Retry double-sends | Same client order id; venue and store return the first signature |
| Mainnet send from a bad URL | Cluster and host guards run before the SDK client exists |
| Signer leaked in a log or a commit | Env only, deleted from `process.env` after read, never logged, gitignore already covers `.env` and `.keys/` |
| Drift "corrected" by inventing a fill | Reconcile halts and logs. It does not write fills |
| A-book and live routing both fire | Live mode skips the A-book hook |
| Claim code race | Per-code lock plus unique `(code, wallet)` and `uses < max_uses` |
| Public page leaks an email or a wallet | Ledger and leaderboard omit them unless `showWallet` is on. Admin JSON truncates claimer wallets |
| Fake stats | Aggregates are counts over stored rows. Missing reserve is null |

Phoenix's published perp API host is mainnet. This PR does not point the sender at it. A devnet API URL has to be set explicitly and its host must look like devnet or localhost. Until that URL exists, `live` cannot be turned on, and `dry_run` is the switch that proves the audit trail.

## 7. Acceptance criteria

- [ ] `docs/prd/verifiable-funded.md` is this file.
- [ ] `@garuda/rules` is the only copy of the ladder, the 3% / 6% / 10% / 80% figures, and the changelog. Tests lock the ladder: Squire 5_000 / 6_666.67 / 8_333.33, Knight 10_000 / 11_666.67 / 13_333.33, Paladin 15_000 / 18_333.33 / 21_666.67, Ascended 25_000 only (no scaling above it).
- [ ] With the flag unset, existing order tests pass and health reports `fundedLiveRouting: "disabled"`.
- [ ] A funded market order in `live` mode with the mock venue fills at the venue price. An evaluation order does not call the venue. A second submit with the same key does not call the venue again. A transient failure retries. Caps and the halt block increases. Logs contain no wallet. A mainnet URL throws before a client is built.
- [ ] `/verify`, `/stats`, `/leaderboard`, `/a/:id` render real payloads and empty states. CSV has no wallet column. Opt-in hides a wallet.
- [ ] Payout quote still resets the balance to the account size. The verify copy says equity falls.
- [ ] Ceremony is stored, marked seen, replayable, and previewable at `/preview/level-up`. Share is an intent URL.
- [ ] Claim codes: generate, revoke, CSV, redeem once, second redeem fails, expiry and revoke fail. The opened account is a Squire evaluation of $5,000.
- [ ] `/admin` is 404 without a token or allowlist, and 401 with a bad token.
- [ ] No edit to the Vercel analytics snippet.

## 8. Switching funded routing on (devnet, not production mainnet)

```
FUNDED_LIVE_ROUTING=true
FUNDED_LIVE_DRY_RUN=true
FUNDED_LIVE_CLUSTER=devnet
FUNDED_LIVE_API_URL=https://<phoenix-devnet-api>
FUNDED_LIVE_RPC_URL=https://api.devnet.solana.com
FUNDED_FIRM_AUTHORITY=<firm pubkey>
FUNDED_FIRM_SIGNER_KEYPAIR=[64 bytes]    # trade key, secret, never committed
PHOENIX_BUILDER_CODE=                    # optional, already in the repo as a placeholder
PHOENIX_BUILDER_AUTHORITY=               # optional Flight builder
FUNDED_LIVE_MARKETS=EURUSD,GBPUSD,USDJPY
FUNDED_LIVE_MAX_ACCOUNT_NOTIONAL_USD=50000
FUNDED_LIVE_MAX_GLOBAL_NOTIONAL_USD=250000
FUNDED_LIVE_MAX_ACCOUNT_LOSS_USD=1500
FUNDED_LIVE_MAX_GLOBAL_LOSS_USD=5000
```

Watch `GET /admin/funded-live` until the dry-run rows look right. Then set `FUNDED_LIVE_DRY_RUN=false` on a host whose API URL passed the guard. Halt with `POST /admin/funded-live/halt`. Do not point this at mainnet. The guard will refuse it.

Reserve, separate from routing:

```
GARUDA_RESERVE_ADDRESS=
GARUDA_RESERVE_MINT=
GARUDA_RESERVE_RPC_URL=https://api.devnet.solana.com
GARUDA_ADMIN_TOKEN=
GARUDA_ADMIN_WALLETS=
```

## 9. How to test the claim-code flow

1. `pnpm install` and `pnpm test`.
2. Copy `.env.example` to `.env`. Set `GARUDA_ADMIN_TOKEN` to at least 24 characters (`openssl rand -hex 32`). Leave `FUNDED_LIVE_ROUTING` unset.
3. `pnpm api` (memory store if `DATABASE_URL` is empty).
4. Seed one code: `GARUDA_ADMIN_TOKEN=… pnpm tsx scripts/claim-seed.ts`. It prints `/claim?code=…`.
5. Or open `/admin`, paste the token, generate a code, copy the claim link.
6. In a second browser profile, sign in with Privy (or the dev wallet: `VITE_DEV_WALLET=1 pnpm web:dev`). Open the claim link. Redeem.
7. The Squire ceremony plays. The barracks shows a $5,000 Squire **challenge**. Redeeming again returns 409.
8. Onchain mint: set `GARUDA_CHAIN=devnet`, run `pnpm chain:setup`, and restart the API. Redeem with a fresh wallet. The response includes `knightId`. Open it on `https://explorer.solana.com/address/<knightId>?cluster=devnet`. The platform key never goes in git.

## 10. Task breakdown

1. Publish `@garuda/rules` and point the engine and the web fallbacks at it.
2. Add the funded-live router, mock venue, devnet guard, and tests. Wire it behind the flag, default off.
3. Add verify, stats, opt-in leaderboard, public account, reserve panel.
4. Add ceremonies, the overlay, the PNG, the X intent, the preview route, barracks replay.
5. Add claim codes, redeem, `/admin`, overview, tests, seed script.
6. Document payout equity on `/verify`. Do not change the sweep.

## 11. Vanta ideas

Adopted, as behavior not as code:

- One published constants module and tests, so a rule change is a diff.
- A public `/verify` page: entity, rules, source link, changelog, ledger, CSV.
- Public stats from the same store, with an explicit simulated-vs-live label.
- Public account pages and a leaderboard keyed to an opt-in identity.
- A reserve address on that page, not only a payout sender.

Not adopted:

- Bittensor weights, Theta collateral, mothership sync, or any fill that a primary node can overwrite.
- An external plagiarism or martingale service in the verification path.
- "A payout never reduces equity." Garuda sweeps gross profit back to account size.
- Simulated funded accounts as the end state. Live routing is the funded path, off until the firm turns it on.
- Copying Vanta's Python, API, or UI.
