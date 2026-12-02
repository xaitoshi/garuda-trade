# PRD: Account menu, referrals, and personal trading keys

Version 1.0 · 2026-12-02 · Owner: Anthony (garuda.markets)

This document is the spec. It does not change payout math, Path to Funded numbers, checkout verification, or any live-money switch (`FUNDED_LIVE_ROUTING`, `CHECKOUT_MAINNET`, `FUNDED_SUBACCOUNT_FUNDING`, `ROUTING_ENABLED`, and the rest). No money moves by itself.

## 1. What this is

A signed-in trader (wallet signature or Privy email, once Privy is configured) gets an Account control in the top right. It opens a menu on desktop and a full-height sheet on a phone, in the same dark panel style as the rest of the site.

The menu, top to bottom:

1. **Get capital.** A primary button. It opens the existing challenge tier page (`/challenges`). That page already shows Squire $5,000 / $39, Knight $10,000 / $79, Paladin $15,000 / $119, and Ascended $25,000 / $200, and it already applies the launch state: Squire follows the sale window (prelaunch, open, sold out, closed) and Knight, Paladin, and Ascended sit on the waitlist when the server says they do. Choosing an open tier continues into the existing USDC checkout (quote, pay, confirm). This spec does not add a second checkout.
2. **Barracks.** A short list of the signed-in wallet's challenge accounts (name, tier, status), each linking to the existing Barracks page. Empty state links to Barracks and to challenges.
3. **Referral link.** The wallet claims one code. The share URL is `https://garuda.markets/?ref=CODE` (the current origin in local dev). The trader can copy it and see clicks, signups, purchases, and commission earned.
4. **Apply to be an affiliate.** A short form: X handle, audience size, links, and an optional note. It creates a pending application.
5. **Trading API for Claude.** Create and revoke personal API keys. The secret is shown once. Only its SHA-256 is stored. A link points at the existing `/sandbox/docs` page.

The wallet pill stays. Account appears only after a session exists.

## 2. Referral attribution

There is no referral code in the product today. This adds one.

### 2.1 First visit

`?ref=CODE` on any page is the first touch.

- If the browser has no stored code yet, save it in `localStorage` (`garuda.ref`, plus the time) and in a `garuda_ref` cookie (90 days, `SameSite=Lax`, `Secure` on https).
- A later `?ref=` does not replace that code.
- The first save also posts one click. The same visitor id and code are counted once.

### 2.2 Bind at sign-in

When a session is created (wallet signature `POST /auth/verify` or Privy `POST /auth/privy`), the client sends the stored code. The server also accepts `ref` on those two bodies so the bind happens in the sign-in request.

Rules:

- Unknown code: sign-in still succeeds, nothing is bound.
- The wallet that owns the code cannot bind it (no self-referral).
- The first successful bind sticks. A second code does not replace it.
- One row per referred wallet.

A signup is an attribution row. A purchase is a fulfilled checkout order by that wallet.

### 2.3 Codes

One code per wallet. The trader can type one (4–16 letters or digits, stored uppercase) or take a generated one. A taken code is refused. Claiming again returns the code they already have.

## 3. Commission

### 3.1 When a row is written

A commission ledger row is inserted when a referred wallet's checkout order becomes `fulfilled` (challenge or revive). Quotes, expired orders, and refunds do not earn. The same order id cannot earn twice.

The row stores the purchase amount, the rate in basis points, and the commission in USD at that moment. Later rate edits do not rewrite old rows.

`commission = round(amountUsd × rateBps) / 10000`, so $39 at 1,000 bps is $3.90 and $39 at 2,000 bps is $7.80.

### 3.2 Rates

- The standard rate is a setting, default **1,000 bps (10%)**. Admins can set it from 0 to 5,000 bps.
- An approved affiliate has their own rate, and it must be **higher than the current standard rate**. That rate is what their future referrals earn. Everyone else earns the standard rate.
- Approving an application requires that higher rate. Editing an affiliate's rate has the same rule.

### 3.3 Paying commission

Admins mark a pending row paid by recording a transaction signature string (32–128 characters, no spaces). The server does not send tokens, does not call a payout executor, and does not touch the funded router. Marking the same signature again is a no-op. A different signature on an already-paid row is refused.

## 4. Affiliate applications

Fields: handle (X, without a required @), audience size (free text), links, optional note.

One pending application per wallet. An approved wallet cannot apply again. A rejected wallet can submit a new one.

Statuses: `pending`, `approved`, `rejected`.

## 5. Personal API keys

Created and revoked from the Account menu while signed in. No second wallet signature: the session is the authorization. This is separate from the sandbox-page key, which still requires a signed message and is still bound to one account.

- Id `gk_…`, secret `gks_…`, shown once.
- Stored as SHA-256 of the secret. Lists and logs never return the secret or the hash.
- Mode `personal`, account id `self`. Scopes `read` and `trade` (trade includes read). At most 3 active personal keys per wallet.
- With no account selected, the key uses that wallet's sandbox (created on first use, Squire size).
- Header `X-Garuda-Account: <challenge id>` selects one evaluation the wallet owns.
- A funded account, another wallet's account, payouts, and checkout are refused. The refusal for a funded account is `funded_api_disabled`, and it returns before `placeOrder`, so it cannot reach `FUNDED_LIVE_*`.
- Bearer `gks_…` is not a session. `/purchases` and `/payouts` stay on session auth and reject the key.
- Revoke is immediate.

The docs page states the same limits and links back to Account.

## 6. Admin

`/admin` gains three blocks, behind the existing admin token or allowlisted wallet. Nothing here is linked from the public nav.

- Standard rate: read and update.
- Applications: list, approve with a rate, reject with an optional note.
- Affiliate rates: edit the custom rate.
- Commission ledger: list, mark paid with a signature.

## 7. Data

Migration `020_referrals.sql` (runs on Postgres and on the in-memory test database):

| Table | Role |
| --- | --- |
| `referral_settings` | `default_rate_bps`, seeded at 1000 |
| `referral_codes` | one code per wallet |
| `referral_clicks` | one row per code and visitor |
| `referral_attributions` | one referred wallet, the code, the referrer |
| `affiliate_applications` | the form and its status |
| `affiliate_rates` | custom bps per approved affiliate |
| `commission_ledger` | one row per fulfilled order, unique on `order_id` |

Personal keys reuse `api_keys` (`mode = personal`). No new secret column.

## 8. Out of scope

- Automatic USDC transfers for commission.
- Changing checkout, sale caps, or live-money flags.
- Keys that can buy a challenge, request a payout, or trade a funded account.
- Public affiliate directory.
