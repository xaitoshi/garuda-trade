# PRD: "Have a code?" on the Squire checkout

Version 1.0 · 2026-12-13 · Owner: Anthony (garuda.markets) · Status: built on `cursor/garuda-checkout-claim-code`, not deployed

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
