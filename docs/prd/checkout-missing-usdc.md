# PRD: stop checkout before Phantom when USDC or SOL cannot pay

Version 1.0 · 2026-12-28 · Owner: Garuda Markets web (`packages/web`) · Status: built on `cursor/checkout-missing-usdc-8f4b`, not deployed

Phantom shows "Request blocked / This dApp could be malicious" on paid checkout when the buyer has SOL but no USDC token account. A read-only simulation of that checkout failed with "invalid account data". This spec is the pre-wallet check. It does not change the payment transaction, server verification, or any live-money flag.

## 1. What is broken

`payQuote` in `packages/web/src/lib/pay.ts` reads `getTokenAccountBalance` for the buyer's USDC associated token account.

- If the account exists and holds less than the quote, checkout stops with `Not enough USDC: this needs $X.XX on Solana` and never opens the wallet.
- On mainnet, every other error from that call is swallowed, including a confirmed missing account (`could not find account`). The unsigned transfer is still handed to the wallet.
- Phantom then simulates a `transferChecked` from an account that does not exist, fails, and blocks the request as possibly malicious.
- Checkout also never checks whether the buyer has enough SOL for the network fee.

A hung, timed-out, rate-limited, or unreachable RPC must still let a buyer who may have funds continue. The wallet and the server still check.

## 2. Design

Keep `buildPaymentTx`, `confirmPayment`, and the API payment verification unchanged. Use only JSON-RPC methods already allowed by `packages/api/src/rpc-proxy.ts`: `getAccountInfo`, `getTokenAccountBalance`, `getBalance`, and `getFeeForMessage`.

### 2.1 Missing USDC account on mainnet

On a mainnet quote, before opening the wallet:

1. `getAccountInfo` on the buyer's USDC associated token account. A successful `null` means the account is confirmed missing.
2. If that read fails, `getTokenAccountBalance` still runs. A JSON-RPC answer of `could not find account` is also a confirmed missing account.
3. Either confirmation stops checkout with the same `Not enough USDC: this needs $X.XX on Solana` line used when the account exists but is short.

`getAccountInfo` returning account data means the account exists. Timeouts, rate limits, proxy/upstream errors, and network failures are not treated as a missing account. Those keep today's mainnet behavior: skip the check and continue.

Devnet keeps the existing "no Solana USDC yet" message when the token account cannot be read.

### 2.2 SOL for the network fee

After the USDC check, and still before `onStep("wallet")`:

1. `getBalance` for the buyer.
2. `getFeeForMessage` for the compiled payment when that read succeeds; otherwise the 5,000 lamport base fee for one signature.

If the SOL balance is confirmed lower than that fee, stop with `Not enough SOL: this wallet needs a little SOL to pay the network fee.`

If `getBalance` times out or fails, do not block. A failed fee read does not block a wallet whose confirmed SOL balance already covers the base fee.

### 2.3 Out of scope

- Changing the payment transaction, including creating the buyer's USDC account.
- Server payment verification.
- Live-money flags, `.env`, secrets, and sending any transaction.
- Deploying.

## 3. Acceptance

1. Mainnet, confirmed missing USDC account: wallet `send` is not called; the buyer sees `Not enough USDC: this needs $X.XX on Solana`.
2. Confirmed SOL below the network fee: wallet `send` is not called; the buyer sees the SOL message in 2.2.
3. RPC timeout, rate limit, or network error on the USDC or SOL reads: checkout still opens the wallet.
4. USDC account present with enough balance, and enough SOL: checkout proceeds as today.
5. Existing insufficient-USDC, hanging-RPC, and confirm-poll tests still pass.
6. `packages/web` tests and the web build pass.
