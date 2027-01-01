# PRD: Email sign-in, card checkout, and SOL fee cover

Version 1.0 · 2026-12-28 · Status: built on `cursor/email-card-checkout-576d`, not deployed

## 1. Goal

A visitor who has only an email address and a credit card can sign in, buy Solana USDC into their own wallet, and complete the existing USDC checkout for a challenge account. Browser-wallet sign-in and the current USDC pay button stay as they are.

Live-money flags stay untouched: `FUNDED_LIVE_ROUTING`, `FUNDED_LIVE_DRY_RUN`, `ROUTING_ENABLED`, `EARLY_MINT_ENABLED`, `GARUDA_AUTH`, `FUNDED_SUBACCOUNT_FUNDING`, `GARUDA_FUNDED_MAINNET`, `CHECKOUT_MAINNET`. This work does not send mainnet transactions.

## 2. Task split

| # | Work | Done when |
| --- | --- | --- |
| A | Email sign-in | Privy turns on from the public app id on `GET /health` (or `VITE_PRIVY_APP_ID`). Header and checkout say **Sign in**, not only Connect wallet. Secret never ships in the web build. |
| B | Card option | Checkout offers **Pay with card**. Privy `useDepositFunds` (fallback `useFundWallet`) buys USDC on Solana into the buyer's wallet. UI covers wait, cancel, and an expired checkout quote. Amounts under the onramp floor buy the floor; leftover USDC stays in the wallet. |
| C | SOL fee cover | New flag `CHECKOUT_FEE_SPONSOR`, off by default. Prefer Privy `sponsor: true` on the embedded-wallet checkout send. Server fee payer is a fallback, limited to the exact checkout payment for a valid open order, rate limited, and never the treasury/platform key. |
| D | Verify | Tests, web build, desktop 1440×900 and mobile 390×844 screenshots, no mobile horizontal overflow. |

## 3. Sign-in

- `GET /health` returns `privyAppId` when `PRIVY_APP_ID` is set. The web app uses `VITE_PRIVY_APP_ID` if present, otherwise that public id. Production builds from a clean checkout still get email sign-in once the API has Privy keys.
- `PRIVY_APP_SECRET` stays server-only.
- Signed out + Privy on: header **Sign in**. Menu: email or wallet first, browser-wallet signature as the fallback.
- Existing wallet-adapter connect + `POST /auth/nonce` / `/auth/verify` is unchanged.

## 4. Card checkout

Installed SDK: `@privy-io/react-auth@3.51.1`. Prefer `useDepositFunds` with `destination: { asset: 'usdc', chain: 'solana', wallet }` and `fiat` card. If that hook is unavailable, `useFundWallet` from `@privy-io/react-auth/solana` with `asset: 'USDC'` and `defaultFundingMethod: 'card'`.

Flow: quote stays the existing USDC quote. If the wallet is short USDC, **Pay with card** opens the onramp, then the page waits until the USDC balance covers the quote (or the buyer cancels). If the checkout quote expired while waiting, a new quote is requested before the existing `transferChecked` pay. Card cancel leaves the quote unpaid.

Onramp floor: **$20**. Challenge prices can be $5 after a discount. The card step buys `max(price, $20)` and tells the buyer the extra USDC stays in their wallet.

Card onramps deliver **mainnet** USDC. Devnet and stub checkout keep the USDC button; card is shown when Privy is on so the path can be reviewed, and stub still uses simulated pay.

## 5. SOL fees

Paid checkout today sets the buyer as `feePayer`, so the wallet needs SOL. Paid knight mint after checkout is server-side and does not ask the buyer to sign. Free Squire claim still has the buyer sign and pay knight rent in SOL; that path is unchanged.

When `CHECKOUT_FEE_SPONSOR=true`:

1. Embedded Privy wallet: send the same payment with `sponsor: true` (Privy dashboard gas sponsorship).
2. If that send fails and a dedicated fee-payer key is configured: buyer signs a transaction whose fee payer is that key; `POST /purchases/:id/sponsor` checks the order is open and owned by the session, the tx is exactly the checkout USDC payment (optional treasury ATA create + `transferChecked` of the quoted amount, order reference attached), signs as fee payer, and sends. Rejects CloseAccount, sponsor SOL/USDC outflows, extra programs, wrong amount/mint/treasury/wallet, expired or foreign orders. Rate limited. The treasury/platform key is refused as the fee payer.

Browser-wallet pay is unchanged (buyer remains fee payer).

## 6. Owner setup (not in this repo)

API: `PRIVY_APP_ID`, `PRIVY_APP_SECRET`. Optional web: `VITE_PRIVY_APP_ID` (same id). Fee cover: `CHECKOUT_FEE_SPONSOR=true`, and for the server fallback a **new** key in `CHECKOUT_FEE_PAYER_KEYPAIR_PATH` funded with SOL.

Privy dashboard: Email login; Embedded wallets → Solana, create on login for users without wallets; allowed origins; Funding → card onramps; for Privy gas: Fee sponsorship → Sponsor gas fees, Solana, allow client-side sponsorship, prepaid credits (or Enterprise postpaid), TEE execution.

## 7. Tests

- API: health exposes public app id and never the secret; sponsor off → 404; sponsor rejects drain attempts, wrong order, expired quote; rate limit.
- Web: runtime app id; Sign in label; card amount floor; wait/cancel/expired quote helpers; sponsored pay uses the sponsor path only when the flag is on; existing `payQuote` still sets the buyer as fee payer.
