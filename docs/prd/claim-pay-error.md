# PRD: show every free Squire claim failure on the Pay step

Version 1.0 · 2026-12-29 · Owner: Anthony (garuda.markets) · Status: built on `cursor/claim-low-sol-error-d973`, not deployed

## 1. Goal

Checkout and UI. On the Pay step of "Claim your Squire", **Claim free Squire** must never fail silently. A wallet that cannot pay the network fee sees a clear low-SOL line next to the button, including the approximate SOL needed when the API sends it. Every other claim failure on that step is visible there too.

Baseline: five wallets hit `POST /claim/prepare` 409 `insufficient_sol` between 6:32 and 6:48 PM KST on 29 Dec 2026. The button went to "Preparing your knight..." and back to "Claim free Squire" with no error. Later taps got 429 `rate_limited`, also with no error.

## 2. Current state

- `claimWithCode()` in `packages/web/src/pages/Challenges.tsx` stores the failure in `claimErr`.
- `claimErr` is passed to `CodeBox`, which lives on the Order step. With a code applied, `CodeBox` returns the "applied" row and does not render `error`.
- The Pay step error line is `buy.error`, and it is hidden while a free code is applied (`buy.error && !codeApplied`).
- `codeErrorText()` is written for the code box. A claim `ApiError` that is not a code failure falls through to the API `message`. Network failures on Apply say "That code could not be checked."
- The claim button should never fail silently: API errors, network failures, thrown exceptions, early returns, wallet rejection, a missing wallet, and unexpected prepare responses all need a visible message. No specific reason uses a plain fallback.

## 3. Design

- Keep backend claim logic, fee sponsorship, and checkout layout unchanged.
- Add `claimErrorText()` for the claim tap. Map `insufficient_sol` to a gas-fee line and include `detail.needLamports` when present (3,000,000 lamports = 0.003 SOL).
- Reuse the existing Pay-step error line (`.dn.note`, `role="alert"`, `data-testid="pay-error"`) under **Claim free Squire**.
- Show `claimErr` on the Pay step even if a code problem cleared the applied code. Clear it when a new code is applied, when a USDC or card payment starts, when leaving the Pay step, and when continuing from Order to Pay, so a later paid checkout still shows `buy.error` and a discount re-check stays on the Order step.
- Guard `claimWithKnight()` so an unexpected prepare payload throws the fallback instead of a blank or cryptic failure.
- `/claim` keeps `errorText()` (API or thrown message). This change is the checkout Pay step.

Fallback copy: `The claim could not be completed. Try again.`

Low-SOL copy with amount: `This wallet does not have enough SOL to cover gas fees. It needs about 0.003 SOL.`

Low-SOL copy without amount: `This wallet does not have enough SOL to cover gas fees.`

## 4. Error inventory

Messages below are what the checkout shows after this change. Code lookup is the Order-step "Have a code?" box (`codeErrorText`). Claim is the Pay-step **Claim free Squire** tap (`claimErrorText`). Sources: `packages/api/src/app.ts`, `packages/api/src/claim-codes.ts`, `packages/api/src/service.ts`, `packages/chain/src/metaplex-knights.ts`, `packages/web/src/lib/api.ts`, `packages/web/src/lib/claimCode.ts`, `packages/web/src/lib/claimMint.ts`, `packages/web/src/pages/Challenges.tsx`.

Shared HTTP on `/claim/check`, `/claim/prepare`, `/claim/submit`, `/claim/confirm`: IP limit 300/min (`Too many requests (ip)`), wallet limit 120/min (`Too many requests (wallet)`), claim limit 8/min on check/prepare/submit (`Too many requests (claim)`), confirm limit 40/min. Auth on: missing session is 401 `unauthorized`. Zod body failures are 400 `invalid_request` with no `message`. Uncaught throws are 500 `internal_error`. Claim routes 404 `not_found` when claim codes are not configured. No wallet on the route is 400 `wallet_required` (`Sign in first`).

| Step | Condition | API status / code, or client cause | Message the user sees |
| --- | --- | --- | --- |
| Lookup | Empty code field | Client: `normaliseCode` empty | Enter a code. |
| Lookup | Code missing | 404 `code_not_found` (`reason: invalid`) | That code is not valid. |
| Lookup | Code revoked | 410 `code_revoked` | This code has been revoked. |
| Lookup | This wallet already redeemed this code | 409 `code_already_redeemed` | You've already used this code. |
| Lookup | Code expired | 410 `code_expired` | This code has expired. |
| Lookup | Code used up (single-use or max uses) | 409 `code_exhausted` | This code has already been used. |
| Lookup | Free code on a non-Squire tier | 400 `code_squire_only` | That is a free Squire code. It only works on the Squire challenge. |
| Lookup | Discount code cannot price this order | 400 `discount_exceeds_price` | API message, e.g. This code takes $50.00 off, which is not less than the Knight order total of $39.00. |
| Lookup | Discount code on demo / unknown tier | 400 `unknown_tier` | Codes apply to paid challenges |
| Lookup | Discount quantity outside 1–10 | 400 `bad_quantity` | Buy between 1 and 10 accounts at a time |
| Lookup | Wallet already claimed a different free code | 409 `wallet_already_claimed` | This wallet has already claimed a free account. To claim another code, sign in with a different wallet. |
| Lookup | Not signed in | 401 `unauthorized` or 400 `wallet_required` | Sign in to use a code. |
| Lookup | Claim / IP / wallet rate limit | 429 `rate_limited` | Too many tries. Wait a minute and try again. |
| Lookup | Claim codes not configured | 404 `not_found` | Codes are not available right now. |
| Lookup | Network failure | Client `ApiError` 0 `network` | Cannot reach the Garuda API |
| Lookup | Other API error with a message | Other `ApiError` | API `message`, or That code could not be checked. |
| Lookup | Non-API throw | Client exception | That code could not be checked. Try again. |
| Claim | Empty normalised code | 400 `code_required` | Enter a code. |
| Claim | Code missing | 404 `code_not_found` | That code is not valid. |
| Claim | Code revoked | 410 `code_revoked` | This code has been revoked. |
| Claim | This wallet already redeemed this code | 409 `code_already_redeemed` | You've already used this code. |
| Claim | Code expired | 410 `code_expired` | This code has expired. |
| Claim | Code used up | 409 `code_exhausted` | This code has already been used. |
| Claim | Discount code sent to prepare | 400 `code_not_free` | This is a discount code. Enter it at checkout. |
| Claim | Tier is not Squire | 400 `code_squire_only` | That is a free Squire code. It only works on the Squire challenge. |
| Claim | Wallet already claimed a different free code | 409 `wallet_already_claimed` | This wallet has already claimed a free account. To claim another code, sign in with a different wallet. |
| Claim | Squire sale cap reached | 409 `sold_out` | Squire is sold out: every account is taken, so this code cannot open a new one. |
| Claim | Evaluation account-size cap | 403 `evaluation_cap_exceeded` | Aggregate evaluation account size would exceed $200,000 |
| Claim | Wallet short of SOL at prepare simulate | 409 `insufficient_sol` (`needLamports`, often `haveLamports`) | This wallet does not have enough SOL to cover gas fees. It needs about 0.003 SOL. |
| Claim | Wallet short of SOL at submit send, amount absent | 409 `insufficient_sol` without usable amount | This wallet does not have enough SOL to cover gas fees. |
| Claim | Prepare simulation failed for another reason | 409 `simulation_failed` | The knight mint would fail right now: … |
| Claim | Knights off and `/claim/redeem` used | 409 `mint_required` | Claim from the checkout: your wallet signs the knight mint (you pay only the network fee). |
| Claim | Confirm/submit when knights are off | 400 `mint_not_needed` | Knights are not minted here: redeem the code directly |
| Claim | Hold expired | 409 `hold_expired` | Your claim hold ran out. Press Claim again. |
| Claim | Knight not on chain yet (confirm poll ends) | 409 `mint_not_found` until tries run out | Your knight was sent but is still minting. Refresh in a minute or look in Accounts. Do not claim again. |
| Claim | Knight not genuine or not owned by wallet | 409 `mint_mismatch` | That knight does not belong to this wallet |
| Claim | Wallet changed the transaction | 400 `message_mismatch` | Your wallet changed the claim transaction, so it could not be used. Try again, or use Phantom, Solflare or Backpack. |
| Claim | Fee payer is not the signed-in wallet | 400 `wrong_payer` | The claim must be paid by the signed-in wallet. |
| Claim | Unexpected signers | 400 `bad_signers` | Unexpected signers on the claim transaction. |
| Claim | Missing or invalid wallet signature | 400 `bad_signature` | Your wallet's signature is missing or invalid. Approve the claim in your wallet again. |
| Claim | Stale blockhash after sign retries | 409 `blockhash_expired` | That took a little long and the transaction expired. Approve once more in your wallet. |
| Claim | RPC send failed | 502 `send_failed` | The network did not take the claim transaction: … |
| Claim | Submit not confirmed; confirm poll ends | 503 `not_confirmed`, then confirm timeout | Your knight was sent but is still minting. Refresh in a minute or look in Accounts. Do not claim again. |
| Claim | Not signed in | 401 `unauthorized` or 400 `wallet_required` | Sign in to use a code. |
| Claim | Claim / IP / wallet rate limit | 429 `rate_limited` | Too many tries. Wait a minute and try again. |
| Claim | Claim codes not configured | 404 `not_found` | Codes are not available right now. |
| Claim | Invalid body | 400 `invalid_request` | The claim could not be completed. Try again. |
| Claim | Server throw | 500 `internal_error` | The claim could not be completed. Try again. |
| Claim | Network failure | Client `ApiError` 0 `network` | Cannot reach the Garuda API |
| Claim | No wallet connected | Client: `paySigner.publicKey` missing | Connect a wallet to claim |
| Claim | Wallet cannot sign | Client: `paySigner.sign` missing | This wallet cannot sign transactions. Try Phantom, Solflare or Backpack. |
| Claim | User declined in the wallet | Client: reject / decline / denied / cancel | You declined the transaction in your wallet. |
| Claim | Wallet reports insufficient SOL / missing account | Client: insufficient / lamports / prior credit | This wallet does not have enough SOL to cover gas fees. |
| Claim | Prepare tx fee payer is another wallet | Client check after decode | This claim was prepared for another wallet. Sign in again and retry. |
| Claim | Unexpected prepare payload | Client: missing status, tx, ticket, or state | The claim could not be completed. Try again. |
| Claim | Claim tap with no Squire / no applied code | Client early return | The claim could not be completed. Try again. |
| Claim | Other thrown `Error` with a message | Client exception | That error message |
| Claim | Throw with no usable message | Unknown value or empty message | The claim could not be completed. Try again. |

`mint_not_found`, confirm 5xx, and confirm 429 are retried by `confirmClaimMint` and are not shown unless polling ends. `blockhash_expired` and `hold_expired` on submit retry prepare up to two times before the message above. `not_confirmed`, submit `timeout`, and submit 504 go to confirm poll instead of showing immediately.

## 5. Acceptance

1. Low-SOL prepare failure shows the gas-fee line under **Claim free Squire** on desktop 1440×900 and mobile 390×844. Mobile `scrollWidth <= innerWidth`.
2. Rate limit and other claim failures on that step are visible on the same line.
3. A failure with no specific reason shows `The claim could not be completed. Try again.`
4. Tests cover the mapping, including fallback. Web tests, typecheck, and web build pass.
5. No mainnet orders and no real funds. Screenshots use a mocked API.

## 6. Out of scope

Sponsoring fees, changing `/claim/prepare` or other backend claim logic, `/claim` page copy, deploy.
