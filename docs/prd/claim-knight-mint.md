# PRD: free Squire codes mint the knight (user-signed claim)

Version 1.0 · 2026-12-15 · Owner: Anthony (garuda.markets) · Status: built on `cursor/claim-knight-mint`, not deployed

## 1. Problem

On mainnet (CHECKOUT_MAINNET=true, KNIGHT_MINT_ENABLED=true) the challenge service runs with `deferKnightMint`: `create` saves the
account and only `PurchaseService` mints the knight after a paid order. `ClaimCodeService.redeem` calls `create` directly, so a
free Squire code opens a $5,000 account with **no knight NFT**. Live check (2026-12-15): all 6 redeemed free codes have no knight
(`knight_id` empty); the 1 paid Squire has its onchain knight.

## 2. Goal

- A free Squire code still goes through a **checkout transaction the user signs**. The user pays the Solana network fee and the
  asset rent in SOL, and **$0 USDC**. The knight NFT is created **in that same transaction**.
- Every new account from now on, from a code or a payment, has its knight. Paid checkout already mints after payment
  (`bestEffortKnightMint` plus the reconcile retry). With knights configured, the old no-signature redeem is refused, so a code
  can no longer open an account without a knight. Demo accounts still have no knight (by design).

## 3. Flow

1. Checkout (or /claim): the user applies a free Squire code, names the knight, ticks Terms and presses **Claim free Squire**.
2. Web calls `POST /claim/prepare { code, knight, tier: "squire" }`.
3. The server validates the code (same checks as redeem), checks the account can be opened (`assertCanCreate`: caps), reserves
   one use for this wallet for 10 minutes, and builds ONE legacy transaction:
   - fee payer and rent payer: **the user's wallet** (not signed by the server);
   - one Metaplex Core `create` instruction into the Garuda Knights collection, owner = user, name `Knight <name>`, the Squire
     metadata URI, plugins Attributes (tier squire, level 1, active, challengeId) and PermanentFreezeDelegate (frozen), both with
     UpdateAuthority as authority, exactly like the server-paid mint;
   - pre-signed by the asset key (derived from the mint key and the claim id) and by the mint authority **only as the collection
     authority**. The mint authority pays no SOL. Any change to the message voids the server signatures.
   - No USDC instruction: the price is $0.
4. Web decodes the transaction, the wallet (Privy embedded, browser wallet or Farcaster) adds its signature and sends it, the same
   send path as the USDC checkout.
5. Web polls `POST /claim/confirm { code }`. The server reads the predicted asset address onchain. When it exists, is a genuine
   knight of our collection and is owned by the wallet, the server opens the Squire (`clm_` id, `paymentRef claim:<code>`), links
   the knight to it, and turns the reservation into a use.
6. Checkout moves to Reveal; the receipt says "Code redeemed", "Amount paid $0.00", the claim code and "Knight minted".

## 4. API

| Route | Change |
| --- | --- |
| `POST /claim/prepare` | **New.** Signed in. Body `{ code, knight?, tier? }`. Claim rate limit (8 a minute per wallet). Returns one of: `{ status: "sign", challengeId, asset, transaction (base64), blockhash, lastValidBlockHeight, expiresAt, cluster }`; `{ status: "minted", challengeId, asset }` when this claim's knight is already onchain (call confirm); `{ status: "opened", state }` when knights are not configured (dev/stub: the old direct redeem). Errors: the redeem errors, plus caps (`assertCanCreate`). |
| `POST /claim/confirm` | **New.** Signed in. Body `{ code, signature? }` (signature is informational). Own rate limit (30 a minute per wallet) so polling works. 201 `{ state, replayed, asset }` once the knight is onchain. 409 `mint_not_found` while it is not visible yet (the web keeps polling). 409 `mint_mismatch` if the asset is not a genuine knight owned by the wallet. Replays return the same account. |
| `POST /claim/redeem` | When knights are configured (mainnet), answers 409 `mint_required` ("Claim from the checkout: your wallet signs the knight mint"). Without knights (dev/stub) unchanged. |
| `POST /claim/check` | Unchanged response. Counting is shared with prepare (below). |

Chain seam: `UserPaidKnightMint.buildUserMint({ owner, payer, name, attrs, orderId, frozen })` on `MetaplexCoreKnights` and
`FakeKnights`. `ClaimCodeService` takes `{ knights, cluster, mintTtlMs }`; the worker passes the mainnet knights (or the devnet
ones under GARUDA_CHAIN). No new table or migration: the reservation is a `claim_redemptions` row with `status = reserved`,
`order_id` = challenge id, `expires_at` (columns from migration 024).

## 5. Web

- `lib/claimMint.ts`: prepare, sign and send, confirm poll (2 s, about 2 minutes on mainnet). Readable errors: declined in wallet,
  not enough SOL for the fee, still processing ("do not claim again; refresh in a minute").
- Checkout (`Challenges.tsx`): Claim free Squire uses it. Button steps: "Preparing your knight...", "Approve in your wallet...",
  "Minting your knight...". Network fee line with a code: "~$0.01 + knight rent in SOL" instead of "None". Receipt: "Knight minted".
- /claim (`Claim.tsx`): same helper, so /claim?code= also mints.

## 6. Idempotency

- The claim id is the existing `challengeIdForClaim(code, wallet)`, and the asset address is derived from it. One code plus one
  wallet can only ever produce one asset address, so a re-prepare, a resend or two tabs can never mint two knights.
- Prepare again with a live reservation refreshes it (same id); prepare after the knight landed returns `minted`.
- Confirm is idempotent: a used redemption returns the same account (`replayed: true`); `create` with the same id returns the
  existing account; linking the knight is a no-op when it already matches.

## 7. Failure handling

- **User declines or the tx fails / expires (blockhash ~1 to 2 minutes):** nothing is minted, nothing opens. The reservation lapses
  after 10 minutes; the user can press Claim again at once (prepare rebuilds with a fresh blockhash).
- **Not enough SOL:** the wallet or the network rejects; web shows "This wallet needs a little SOL to pay the network fee and the
  knight's rent". No account, no knight.
- **Knight landed but confirm never ran** (tab closed): the next prepare returns `minted`, or confirm alone opens it. The asset
  is the proof the user paid the fee, so confirm opens the account **even if the reservation lapsed, the code was revoked or ran out
  meanwhile** (same rule as late USDC payments). This can overshoot max uses by those rare cases, never per wallet.
- **Account cannot open after the mint** (cap reached between prepare and confirm): confirm returns the cap error, the knight stays
  with the user, the reservation stays; ops can fix the cap and confirm again. Prepare checks caps first so this is rare.
- **RPC down at confirm:** 5xx or `mint_not_found`; the web keeps polling, then shows "still processing".
- **Max uses race:** reserve runs under the per-code lock and counts used plus other wallets' live reservations.

## 8. Tests

- Chain: `buildUserMint` builds one legacy tx, fee payer = user (unsigned), Core create with the owner, collection and asset,
  pre-signed by the asset key and the authority, asset address = the order's predicted address.
- API (`packages/api/test/claim-knight-mint.test.ts`): prepare returns a tx and reserves a use; confirm before the mint lands
  is 409 `mint_not_found`; after it lands the Squire opens with the knight linked and the code is used; replay returns the same
  account; re-prepare reuses the same asset; one-use code reserved by wallet A is exhausted for wallet B, and frees after expiry;
  a late confirm after expiry still opens; `/claim/redeem` is 409 `mint_required` with knights; no knights keeps the old
  direct redeem via prepare (`opened`); revoked and expired codes fail at prepare; with `deferKnightMint` the account is never
  opened without its knight.
- Web (`packages/web/test/claim-mint.test.ts`): the helper signs and sends the server tx with the user as fee payer, polls
  confirm through `mint_not_found`, handles `opened` and `minted`, and maps decline and no-SOL errors.

## 9. Backfill: the 6 existing claimers without a knight (not built)

The user must pay the fee, so the server cannot just mint them (that would be Garuda paying). Options:

- **A. "Mint your knight" button (recommended).** On the account (Barracks and the terminal header) of a claim account with no
  knight, show "Mint your knight". It calls a new `POST /challenges/:id/knight/prepare` (same `buildUserMint`, asset derived
  from the challenge id, which is the same claim id, so it is the same address prepare would have used), the user signs, and
  `POST /challenges/:id/knight/confirm` links it. Safe, user-paid, idempotent, reuses this whole flow.
- **B. Gate on it.** Same as A, but the account cannot trade (or cannot pass / claim funded) until the knight is minted. Stronger
  nudge, but changes rules for live accounts.
- **C. Garuda pays for these 6 only.** Run the existing knight backfill CLI against the 6 claim accounts (about 6 x rent in SOL from
  the mint key). Fastest, but against "the user pays the fee" and needs Anthony's explicit go (mainnet mint).
- **D. Leave them.** They keep knightless accounts; only new claims mint.

Funded accounts need the knight that passed, so a knightless claim account cannot go funded. A, B or C must happen before any of
the 6 pass.

## 10. Open questions

- Should free claims take a Squire sale slot (the 100 cap)? Today they do not; the UI count is a separate change.
- Rent: the exact SOL a user pays (fee + Core asset rent) should be measured on devnet before the copy shows a number.
