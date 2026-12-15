# PRD: Squire live count (GAR-53)

## Problem
GET /launch showed a fixed `left` (SQUIRE_DISPLAY_LEFT, default 93). It did not move when Squires sold, and it ignored free-code claims, which are real accounts.

## Rule (no hard-coded numbers)
`left = max(0, displayCap - paid sold - held checkout slots - free-code accounts opened - live free-claim holds)`

- displayCap = 100 (SQUIRE_DISPLAY_CAP, unchanged).
- paid sold, held checkout slots: `sale_slots` rows (sold, and held with an unexpired quote), as before.
- free-code accounts: `claim_redemptions` rows with status `used` on a `free_squire` code.
- live free-claim holds: `claim_redemptions` rows with status `reserved` and `expires_at` in the future on a `free_squire` code (a prepared knight mint, 10 minutes).
- Discount-code (usd_off / pct_off) redemptions are not counted again: those orders already own a `sale_slots` row.

## One number everywhere
- `SquireSale.status()` computes it. `state` is `sold_out` when it is 0.
- Paid checkout: `SquireSale.hold` passes the free-code count to the slot store, which refuses a new slot when free slots <= that count (an order that already holds a slot is unaffected; paying an existing quote is never refused).
- Free claims: `ClaimCodeService` asks the sale for `left` before opening or holding. At 0 it returns 409 `sold_out` and the code is not used up. A wallet renewing its own live hold is allowed at 0; `confirm` of a landed knight always opens (the user already paid the fee).

## API
GET /launch keeps `{ squire: { tier, state, opensAt, cap, left, sold, checkout } }`. `sold` stays paid sold. Added: `claimed` (free-code accounts + live claim holds).

## Removed
SQUIRE_DISPLAY_LEFT and its default of 93. The env var is ignored.

## Not changed
No flags, no migration, no web change (the claim page already shows the API message). One-per-wallet is a separate, undeployed branch.

## Known limits
- A free claim and a paid checkout starting in the same millisecond can both pass the check for the last slot (no shared DB lock across the two tables). The count then reads 0 and both are honoured: at most one over.
- Test wallets may use the extra enforced slot above 100, as before.

## Tests
packages/api/test/squire-live-count.test.ts (formula, /launch shape, close together, Postgres slot + claim stores, holds lapse, discount codes not double counted).
