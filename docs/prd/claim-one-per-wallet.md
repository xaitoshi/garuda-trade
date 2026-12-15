# PRD: one free claim code per wallet (GAR-52)

Version 1.0 · 2026-12-15 · Owner: Anthony (garuda.markets) · Status: built on `cursor/claim-one-per-wallet` (off 2ceb10f), not deployed

## 1. Problem

A wallet can claim as many free Squire codes as it has codes (the only guard is one use per code per wallet). Anthony: one account
can claim one free code; to claim another the user signs in with a new wallet.

## 2. Rule

- A wallet gets **one** free Squire claim, from any code. The limit is per wallet address, not per login.
- Blocked when the wallet already has (a) a completed free claim on a different code, or (b) a live (unexpired, 10 minute) prepare
  hold on a different code.
- Error: HTTP **409**, `error: "wallet_already_claimed"`, message
  `This wallet has already claimed a free account. To claim another code, sign in with a different wallet.`
- The check runs **before** the knight mint transaction is built, so the user never signs or pays. The rejected code is **not**
  consumed and no hold is written.
- Same wallet + same code stays idempotent: re-prepare, confirm after a landed mint and replays all behave as before. A wallet
  finishing its own in-progress claim is never blocked.
- Discount codes ($ off, % off) are unaffected.

## 3. Where it applies

`POST /claim/prepare`, `POST /claim/confirm`, `POST /claim/redeem` (the dev/stub direct path; mainnet answers `mint_required` first) and
`POST /claim/check` (the checkout "Have a code?" box, so the user hears it before pressing Claim).

Concurrency: one in-process lock per wallet around prepare, confirm and direct redeem, so two codes cannot be prepared at the same time.

## 4. Database

Migration `028_claim_one_per_wallet.sql`:
- `claim_redemptions.free_claim_wallet text` (NULL for discount redemptions, holds and legacy duplicates).
- Backfill: the earliest used free-Squire redemption of each wallet gets its wallet; **later duplicates stay NULL** so the unique index
  can never fail on existing data. Live check 2026-12-15: 1 wallet already has 2 free claims, so the constraint skips that extra row.
- Unique index on `free_claim_wallet`. The store sets it when a free redemption becomes `used`, and never changes it on a row that is
  already used. A violation maps to `wallet_already_claimed`. Migrations run at API boot, each in a transaction.

The app check is the main guard (it also covers holds); the index is the backstop for completed claims.

## 5. Web

`/claim` and the checkout code box show the API message. The checkout also clears the applied code on this error, since pressing
Claim again cannot work for this wallet.

## 6. Tests

API (in-memory and Postgres store): second code blocked at prepare, confirm and redeem with no hold and the code unused; the
other wallet still claims it; live hold on another code blocks; expired hold does not; same-code retries idempotent; discount
codes unaffected; DB index rejects a second used free claim and the migration skips legacy duplicates. Web: message mapping.
