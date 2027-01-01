# PRD: free Squire claim, the user signs first (GAR-54)

Status: built on branch `cursor/claim-user-signs-first` (off 84eb978). Not deployed.
Owner ask (16 Dec 2026): "build the fix now" for the Phantom "Request blocked / This dApp could be malicious" screen on free claims.

## 1. Problem

`/claim/prepare` (docs/prd/claim-knight-mint.md) returns the knight `CreateV2` transaction already signed by the asset key and
the collection authority. The wallet then gets a transaction that other keys signed before the user. Phantom treats that as a
multi-signer transaction it cannot safely simulate, and shows a full-page "Request blocked" with "Proceed anyway (unsafe)".
Since the knight mint went live, `/claim/prepare` returned 200 56 times from 8 IPs, but only 2 claims finished.

Phantom's guidance (docs.phantom.com, "Domain and transaction warnings"): limit the transaction to one signer; if more are
needed, have Phantom sign first, then add the other signatures to the transaction it returns, and submit it yourself.

## 2. Flow

1. Web: `POST /claim/prepare { code, knight, tier }` (unchanged request).
2. Server: the same checks as today (code, wallet, sold out, hold, caps). It builds the same legacy `CreateV2` with the user
   as fee and rent payer, but **unsigned** (all 3 signature slots empty). It simulates it (`sigVerify: false`,
   `replaceRecentBlockhash: false`). If simulation fails because the wallet is short of SOL, it answers 409
   `insufficient_sol` with the amount needed and the balance. Otherwise it returns the transaction plus a `ticket`.
3. Web: the wallet **signs only** (`signTransaction`: wallet-adapter, Privy `useSignTransaction`, the Farcaster provider
   through wallet-adapter). It never sends.
4. Web: `POST /claim/submit { code, transaction, ticket }` with the user-signed transaction.
5. Server: verifies (section 4), adds the asset and authority signatures, sends, confirms (resending while it waits), then
   opens the account through the same code path as `/claim/confirm`. It returns `{ state, replayed, asset, signature }`.
6. Stale blockhash (the user took too long): `/claim/submit` answers 409 `blockhash_expired`. The web calls prepare
   again (same hold, same claim id, same asset address) and asks the wallet once more, with "That took a little long.
   Approve once more in your wallet." Up to 2 retries.

`/claim/confirm` stays for the "knight landed but the tab closed" case. `/claim/redeem` still answers 409
`mint_required` when knights are on.

## 3. What the server keeps between prepare and submit

Nothing new. **No migration.**
- The asset keypair is already derived on demand from the mint key and the claim id (`knightAssetKeypair`), so it is
  never stored or sent anywhere.
- The ticket is `HMAC-SHA256(key, "v1:" + claimId + ":" + payer + ":" + sha256(message))`, where the key is an HMAC of the
  mint key with a fixed label. Only the server can make one, and it binds the exact message bytes to this claim and wallet.
- The hold is the existing reserved redemption row (10 minutes). Submit requires this wallet's hold to be live, or the
  knight to exist already.

Why a ticket and not a stored message hash: storing it needs a new column (a migration, and GAR-52 already adds 028). The
HMAC gives the same guarantee with nothing stored and nothing to roll back.

## 4. Security checks on submit (in order)

1. Signed in; the per-wallet claim rate limit applies.
2. Code exists, is a free Squire code; this wallet already used it: replay (returns the account, sends nothing).
3. The knight for this claim already exists onchain: skip sending, go straight to opening (idempotent double submit).
4. This wallet holds a live hold on the code, otherwise 409 `hold_expired` (prepare again).
5. Ticket matches the submitted message (`message_mismatch`, 400). Any change to the message (instructions, accounts,
   blockhash, payer) fails here.
6. Fee payer (account 0) is the session wallet (`wrong_payer`, 400).
7. Exactly 3 required signers: the wallet, this claim's asset, the mint authority (`bad_signers`, 400).
8. The wallet's ed25519 signature over the message is valid (`bad_signature`, 400).
9. Only then does the server sign (asset key, authority) and send. "Blockhash not found" or "block height exceeded" gives 409
   `blockhash_expired`; other send errors give 502 `send_failed`; no confirmation within about 40 s gives 503
   `not_confirmed` (safe to submit again: same transaction, same signature, and the asset address cannot be created twice).

All of it runs under the per-code lock (`withCode`), so two submits for one code run one after the other. The second
sees the knight or the used redemption and replays.

## 5. API changes

- `POST /claim/prepare`: `status: "sign"` now carries `ticket`, and `transaction` is unsigned. New error 409 `insufficient_sol`
  (`needLamports`, `haveLamports` in the message).
- `POST /claim/submit` (new, signed in, claim rate limit): body `{ code, transaction (base64), ticket }`. Returns 201
  `{ state, replayed, asset, signature? }`.
- Unchanged: `/claim/check`, `/claim/confirm`, `/claim/redeem`, the Squire counter, paid checkout, all env flags.

## 6. Rollout and rollback

Deploy only on Anthony's go. The API and web must ship together: the old web cannot use the new prepare (the server
signatures are gone), and the new web needs `/claim/submit`.
1. Backup tag `2026-12-16-signfirst`: tar of the API source dirs, plus the web root, the same as earlier releases.
2. Copy the changed API files, `pm2 restart garuda-api`, health check, then swap in the web build (VITE_MINIAPP_TRADING=1
   VITE_FARCASTER_WALLET=1).
3. Verify with a throwaway wallet session: prepare with a bad code gives 404; with a real code, the transaction has 3 empty
   signature slots; submit with a tampered transaction gives 400 `message_mismatch`.
4. Rollback: restore the API tarball and the swapped-out web root, write `84eb978` to DEPLOYED_COMMIT, `pm2 restart garuda-api`.

## 7. Risks

- A wallet that changes the message while signing (for example by adding priority-fee instructions) fails with
  `message_mismatch`. Phantom does not change transactions on `signTransaction`; the UI says to try again or switch wallets.
- Phantom may still show "domain not reviewed yet" until its domain review clears. That is separate from this fix (review form).
- The server now pays nothing but does send the transaction: an RPC outage shows `send_failed` or `not_confirmed`, and the claim can be retried.
