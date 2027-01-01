# PRD: "code already used" notice at checkout

Version 1.0 · 2026-12-14 · Owner: Anthony (garuda.markets) · Status: built on `cursor/used-code-notice` (base 346e5fd), not deployed

## 1. Goal

Anthony: "if it has been used, there should be red small print that appears notifying users that the code has been used".

When someone enters a claim or promo code in the checkout "Have a code?" box and the code cannot be used, the checkout shows a short red line right under the code input that says why. Codes that were already used say so plainly.

## 2. Current state (346e5fd)

- One code model for free Squire claim codes and discount codes ($ off, % off) (`packages/api/src/claim-codes.ts`). `POST /claim/check` validates without writing. Codes are normalised (trim, upper case, punctuation dropped), so `SQUIRE-33NQX2` and `SQUIRE33NQX2` are the same code.
- The API already tells the cases apart by error code: `code_exhausted` (409), `code_already_redeemed` (409), `code_expired` (410), `code_revoked` (410), `code_not_found` (404).
- The web already shows the error under the input in red (`.dn.note`, 13px). Gaps:
  - The per-wallet message says "This wallet already redeemed that code.", which is jargon and reads differently for discount codes.
  - There is no machine-readable reason separate from the error code, and no split between a single-use code that was used and a multi-use code that ran out.
  - Nothing pins the notice being shown for the dashed form of a code, and there is no screenshot.

## 3. Design

### API

Keep every existing `error` code and status (other clients and tests rely on them). Add a `reason` field to the error body of code failures:

| reason | error code | When |
| --- | --- | --- |
| `used` | `code_exhausted` | A single-use code (max uses 1) was already used. |
| `exhausted` | `code_exhausted` | A multi-use code hit its max uses (used plus other wallets' live reservations). |
| `already_used_by_wallet` | `code_already_redeemed` | This wallet already used or redeemed this code. |
| `expired` | `code_expired` | Past its expiry. |
| `revoked` | `code_revoked` | Revoked by admin. |
| `invalid` | `code_not_found` | No such code. |

- Body: `{ error, message, reason }`. `reason` is only present on these code failures. `message` keeps the API's existing text.
- Applies to `POST /claim/check`, `POST /claim/redeem`, `GET /claim/lookup` and `POST /purchases/challenge` (quote with a code). No migration, no data change, no writes.

### Web (checkout)

Small red text directly under the code input (`.code-box .note`, red), `role="alert"`:

| reason | Text |
| --- | --- |
| `used`, `exhausted` | This code has already been used. |
| `already_used_by_wallet` | You've already used this code. |
| `expired` | This code has expired. |
| `invalid` | That code is not valid. |
| `revoked` | This code has been revoked. |

- The web uses `reason` when present and falls back to the error code, so a new web build works against the current API too.
- The input border turns red (existing `aria-invalid` style). Typing again clears the notice.
- Same notice when an applied code fails later (quantity re-check, or redeem at "Claim free Squire").

## 4. Tasks

1. API: `reason` on `ClaimError`, set in the redeem and discount gates; pass it through the error handler.
2. Web: message map by reason, fallback by error code, per-wallet copy.
3. Tests: API reasons for each case (free Squire and discount, dashed code form); web message mapping.
4. Full test suite and typecheck; screenshot of the notice on a local stub (never live).

## 5. Out of scope

Deploy, live DB, changing code rules, /claim page copy.
