# PRD: "Have a code?" on the Squire checkout

Version 1.0 · 2026-12-13 · Owner: Anthony (garuda.markets) · Status: built on `cursor/garuda-checkout-claim-code`, not deployed

> Update 2026-12-15: with knights on (mainnet), a free Squire code now goes through a user-signed knight mint (the user pays the Solana network fee, $0 USDC). See docs/prd/claim-knight-mint.md. The "Network fee: None" line and the signature-free redeem below no longer apply there.

## 1. Goal

A person who has a Squire claim code can use it right on the /challenges checkout instead of going to `/claim?code=`. A valid code brings the Squire price to **$0** and skips the USDC payment. It reuses the existing claim-code system (`packages/api/src/claim-codes.ts`, `POST /claim/redeem`, `/admin/claim-codes`, `docs/prd/verifiable-funded.md` §3.4 and §9). There is no new code system, table or migration.

## 2. UX

- **Where.** Step 2 of the checkout ("Pay with USDC") on /challenges, and the same checkout inside the Farcaster mini app (/m). The box only shows when the **Squire** trial is selected. Knight, Paladin and Ascended keep the normal checkout.
- **Empty state.** A small link, "Have a code?", under the totals. Clicking it opens a code field and an **Apply** button.
- **Valid code.** After Apply, the box says "Code SQ… applied: your Squire challenge is free." The line price and the Total show **$0.00**, with the $39 struck through. The quantity is set to 1 and the +/− stepper is disabled with the note "A code opens 1 account". The Network fee line says "None". The pay button becomes **Claim free Squire**. The heading stays the same. The user can click **Remove** to go back to paying.
- **Error state.** The box shows the server's message in red under the field, before anything is confirmed: "That code is not valid", "This code has expired", "This code has been revoked", "This wallet already redeemed that code", "This code has already been used". The price stays at the normal fee.
- **Not signed in.** Apply is disabled and the box says "Sign in to use a code", because the check needs to know the wallet.
- **Confirm.** "Claim free Squire" needs the Terms box ticked, like paying. It calls the existing redeem with the knight name from "Name your knight", so the naming flow is kept. The checkout then moves to step 3 (Reveal), the same as after a payment. The receipt reads "Code redeemed", "Amount paid $0.00", and "Claim code" instead of a transaction.
- If the code stops being valid between Apply and Claim (expired, revoked, used by someone else), the redeem fails, the error shows, and nothing is opened.

## 3. API

| Route | Change |
| --- | --- |
| `POST /claim/check` | **New, validate only.** Signed in (same auth as `/claim/redeem`). Body `{ code, tier? }`. Runs the same checks as redeem and writes nothing. Returns `{ code, valid: true, tier: "squire", accountSize, priceUsd: 0 }`, or the same error codes and statuses as redeem. Counts against the existing claim rate limit (8 per minute per wallet). |
| `POST /claim/redeem` | **Unchanged behaviour.** Optional body field `tier`: if it is sent and is not `squire`, the call fails with 400 `code_squire_only` before anything is redeemed. /claim does not send `tier`, so it behaves as before. |
| `GET /claim/lookup` | Unchanged. Public, and it does not know the wallet, so it cannot report "already redeemed". That is why the checkout uses `/claim/check`. |

Checks, in the same order as redeem: code exists (404 `code_not_found`), not revoked (410 `code_revoked`), this wallet has not redeemed this code (409 `code_already_redeemed`), not expired (410 `code_expired`), uses left (409 `code_exhausted`). Expired and revoked fail closed.

## 4. Edge cases

- **One redemption per wallet.** Kept as the existing rule: a wallet can redeem a given code once (unique `(code, wallet)`). A wallet that already redeemed code A can still use a different code B. Making it one free Squire per wallet ever would change /claim too and needs a migration, so it is not done here.
- **Quantity 1–10.** A code opens one account. Applying a code sets the quantity to 1, and the stepper is locked while a code is applied.
- **Squire sale closed or sold out.** The Squire checkout is not shown then, so the code box is not shown either. `/claim?code=` still works as before.
- **Per-wallet account caps.** Redeem still goes through `assertCanOpen`, so the aggregate cap still applies.
- **Tier switch.** Changing the selected tier clears any applied code.
- **Case and spaces.** Codes are normalised (trimmed, upper-cased, punctuation removed) the same way as redeem.
- **Knight mint.** Same as /claim: the NFT is minted if the chain is on.

## 5. Tests

- API (`packages/api/test/checkout-claim-code.test.ts`): check on a valid code returns valid and $0 and consumes nothing; invalid, expired and revoked codes fail with the redeem errors; a wallet that already redeemed gets 409; a non-Squire tier gets 400 `code_squire_only` on check and on redeem; check needs sign-in when auth is on; the rate limit applies; redeem without `tier` still works.
- Web (`packages/web/test/checkout-claim-code.test.ts`): the box only shows for Squire; quantity is forced to 1 with a code; error messages map for invalid, expired, revoked and already redeemed; $0 total.


---

# Part 2: discount codes ("$20 off", "10% off") on every tier

Version 1.0 · 2026-12-13 · Owner: Anthony (garuda.markets) · Status: built on `cursor/garuda-checkout-claim-code`, not deployed

## 6. Goal

Anthony wants codes that take money off a paid checkout, such as "$20 off" or "15% off", on **every paid tier**, next to the free Squire codes from Part 1. The same "Have a code?" box handles both. The free Squire code keeps working exactly as it does.

## 7. Design: one code model, three kinds

The cleanest fit is to extend the existing claim-code model rather than add a second one. One table, one admin page, one CSV, one rate limit, one set of statuses (unused, claimed, expired, revoked).

- `claim_codes` gets `kind` (`free_squire` | `usd_off` | `pct_off`, default `free_squire`) and `value` (dollars off, or percent off; null for free Squire). Existing rows get `free_squire` from the column default, so nothing changes for them.
- `claim_redemptions` gets `status` (`used` default | `reserved`), `order_id` and `expires_at`. Existing rows are `used`. A discount code **reserves** a use when the order is created and **consumes** it when payment is confirmed. The existing unique `(code, wallet)` index stays: one use per wallet per code.
- Migration: `packages/db/migrations/024_discount_codes.sql` (columns and one index only, no data rewrite).
- Why not a separate `discount_codes` table: it would duplicate generate, revoke, expiry, max uses, CSV, status and the admin table. The only genuinely different part is the lifecycle (reserve then consume, instead of consume at redeem), and that fits as a status on the redemption row.

### Behaviour by kind

| Kind | Where it is used | What it does |
| --- | --- | --- |
| `free_squire` | Squire checkout (and /claim) | Unchanged: $0, no payment, one redemption per wallet, opens a $5,000 Squire. |
| `usd_off` | Any paid tier | Takes `value` dollars off the order total. |
| `pct_off` | Any paid tier | Takes `value` percent off the order total. |

Discount codes are **not** redeemable at /claim (`POST /claim/redeem` answers 400 `code_not_free`: "This is a discount code. Enter it at checkout."). A free Squire code entered on a non-Squire tier still answers `code_squire_only`. Revives never take a code (the revive route has no code field; revives keep their own 20% off).

## 8. Pricing rules (server only)

- The server recomputes the price when it creates the order. The client sends a code and a quantity, never an amount; any amount a client sends is ignored. The USDC amount in the quote and the on-chain check come from the stored order.
- The discount applies **once to the whole order**, not per account. Order list total = tier fee x quantity (1 to 10). `usd_off`: total minus the dollar value. `pct_off`: total minus the percentage of the total, rounded to the cent.
- All maths is in cents. A discount that is at or above the order total is invalid for that order: error `discount_exceeds_price` with the reason ("This code takes $50.00 off, which is not less than the Knight order total of $39.00."). The same applies if the result would be under $0.01. No order can be created for $0.
- Order fields: `listUsd` (list fee per account) and `amountUsd` (what is paid, after the discount) as before; `discountPct` is the percentage (the code's value for `pct_off`, the effective percentage for `usd_off`); new `discountUsd` (total taken off), `discountCode` and `discountKind`. For a discounted multi-account order the total is stored in base units directly (`amountBaseUnits` from `amountUsd`), and payment verification checks it against `amountUsd`.

## 9. Uses, reservations and races

- **Reserve** at order creation, under the existing per-code lock: the code must exist, not be revoked or expired, the wallet must not already have **used** it, and used plus live reservations of other wallets must be below max uses. The reservation row carries the order id and the order's expiry.
- **Consume** when payment is confirmed (the order reaches fulfilment): the reservation becomes `used` and `uses` is recounted. This is idempotent, so reconcile retries are safe.
- **Release** when the order expires or is replaced by a new quote, and when a paid order is refunded. Expired reservations also stop counting on their own and are dropped the next time the code is touched.
- **One use per wallet per code:** the unique `(code, wallet)` index plus a check that the wallet has no used row. A wallet re-quoting with the same code replaces its own pending quote (the old order is expired and its reservation released first). If a payment for the old quote was already submitted, the re-quote is refused (`order_in_flight`).
- **Race safety:** reservation, consume and release all run inside the per-code lock, so concurrent quotes cannot take more than max uses (tested with parallel quotes). The lock is per API process, the same as the existing claim codes; the API runs as one pm2 process. The unique index backs up the one-per-wallet rule at the database.
- **Late payment edge (mainnet):** a payment that lands after the quote expired is still honoured at the quoted price. If the reservation was already released, consume records the use anyway (it can overshoot max uses by those rare late payments, never double-use a wallet).

## 10. API

| Route | Change |
| --- | --- |
| `POST /admin/claim-codes` | New optional `kind` (default `free_squire`) and `value` (`usd_off`: 0.01 to 10,000 dollars; `pct_off`: whole number 1 to 99). Same count, maxUses, expiresAt, label, note. Discount codes start with `DC`, free Squire codes with `SQ`. |
| `GET /admin/claim-codes`, `/admin/claim-codes.csv` | Rows include `kind` and `value`. CSV columns are appended at the end (`kind,value`) so existing columns keep their position. |
| `POST /claim/check` | Optional `quantity`. Free Squire: as before, plus `kind`. Discount: `{ code, valid, kind, value, tier, quantity, listUsd, discountUsd, totalUsd }`. Preview only, writes nothing; same checks and errors as the quote. |
| `POST /purchases/challenge` | Optional `code`. The quote returns `listUsd`, `discountUsd`, `discountCode` and the discounted `amountUsd`. A free Squire code here answers 400 `code_is_free_squire`. Counts against the claim rate limit (8 per minute per wallet). |
| `POST /claim/redeem` | Discount codes answer 400 `code_not_free`. Free codes unchanged. |

## 11. UX (checkout)

- The "Have a code?" box shows on every paid tier (not the Demo).
- **Free Squire code:** as Part 1.
- **Discount code:** after Apply the panel shows the list total struck through, a "Code DC… (-$20.00)" discount line, and the new total. The button stays "Pay $X USDC". Changing the quantity re-checks the code with the server so the numbers stay right. Remove puts the normal price back.
- Errors show before paying: not valid, expired, revoked, already used by this wallet, all used, or the price reason ("takes $50 off, which is not less than the Knight total of $39"). Switching tier clears an applied code.
- Receipt: "Amount paid $19.00 USDC" with a "Code DC… -$20.00" line.
- Admin /admin: the code generator gets a type (Free Squire, $ off, % off) and a value; the table shows type and value; revoke and CSV work for all kinds.

## 12. Edge cases

- Free Squire codes, /claim and the admin page keep working with no data change.
- Discount at or above the price: refused for that tier and quantity, with the reason. The same code can still be valid for a bigger tier or more accounts.
- Max uses reached, including concurrently: the extra quote is refused (`code_exhausted`).
- Expired and revoked codes fail closed, also at quote time (a code revoked after Apply but before Pay fails the quote).
- A quote left unpaid releases its use at expiry.
- Mainnet sale mode: a repeated quote with the same quantity and the same code returns the same order; a different code or none replaces it.
- Revive: no code field, no discount stacking.

## 13. Tests

- API (`packages/api/test/discount-codes.test.ts`): $ off, % off, multi-quantity (whole-order discount), expired, revoked, max uses reached including concurrent quotes, same wallet twice, discount at or above the price, a tampered client amount is ignored, tampered stored amount cannot be paid, use consumed on payment and released on expiry and refund, free Squire codes unchanged, discount codes refused at /claim/redeem, revive takes no code, admin create and CSV, Pg store round trip.
- Web: price preview maths and messages.
