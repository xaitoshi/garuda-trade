# PRD: Admin wallet directory and one-click affiliates

Follows docs/prd/admin-accounts.md and docs/prd/account-menu-referrals.md. Requested 2026-12-14 by Anthony: "is there a way to see all the wallet addresses already set up and connected to Garuda in the admin dashboard? then I can just search and add them as affiliates".

## Goal
From /admin, see every wallet that has ever connected to Garuda, search it, and make it an affiliate in one click, without asking the person to claim a code first.

## Scope
- In: admin-only wallet list (+ search, sort, paging), a "make affiliate" action that also creates a referral code when the wallet has none, the same control on the account detail page.
- Out: no migration, no new tables, no payouts changes, no change to the public referral flow. Revoke and rate-edit keep using the existing endpoints.

## Data sources (no migration)
A wallet is "known" when it appears in any of: `sessions.wallet` (sign-ins), the challenge store (any account incl. demo), `referral_codes.wallet`, `affiliate_rates.wallet`.
- first seen = earliest of session created_at and account createdAt. last seen = latest of the same. Null only for wallets known solely from referral tables.
- sessions = number of sign-in rows (all, incl. expired or revoked). Sessions are rows, not unique visits.
- accounts = all challenge accounts for the wallet incl. demo. active challenges = non-demo, evaluation stage, status active, not archived (the same rule as /admin/overview `challenges.active`).
- referral code = `referral_codes` row for the wallet. affiliate rate = `affiliate_rates` row. referred signups = `referral_attributions` rows whose referrer is the wallet.

## API (admin auth only, same as other /admin routes; routes exist only when referrals are configured)
- `GET /admin/wallets` query: `q` (case-insensitive substring of the wallet or the referral code), `affiliate` (`yes` | `no`), `sort` (`lastSeen` default | `firstSeen` | `sessions` | `accounts` | `referred`), `dir` (default `desc`), `page` (from 1), `pageSize` (default 25, max 100).
  - Returns `{ total, page, pageSize, standardRateBps, wallets[] }`.
  - Extra query for the account page: `account` (an account id: returns only that account's owner row, 404 for an unknown id) and `wallet` (exact address). `GET /admin/accounts/:id` is unchanged and still shows only the shortened wallet.
  - Wallet row: `wallet` (full, admin only), `firstSeen`, `lastSeen`, `sessions`, `accounts`, `activeChallenges`, `accountIds` (newest first, max 20), `code` | null, `rateBps` | null (null = not an affiliate), `referred`.
  - Ties break on wallet so paging is stable. Wallets with no last seen sort last.
- `POST /admin/wallets/:wallet/affiliate` body `{ rateBps, code? }`.
  - Validates the wallet and that the rate is above the standard rate (`rate_not_higher`, `bad_rate`) before writing anything.
  - If the wallet has no code, creates one through `claimCode` (custom `code` uses its validation: 4 to 16 letters or numbers, `bad_code`, `code_taken` 409). Random code if none given.
  - If the wallet already has a code and a different custom `code` is passed: 409 `wallet_has_code` (nothing is written).
  - Sets the rate with the existing `setAffiliateRate`. Returns `{ affiliate: { wallet, rateBps, code, codeCreated, updatedAt } }`.
  - Editing a rate: existing `POST /admin/affiliates/:wallet/rate`. Revoking: existing `POST /admin/affiliates/:wallet/revoke` (the code stays, the rate returns to standard).

## UI
- /admin: "Wallets" section above Affiliates. Search box (debounced), "Affiliates only" filter, sortable headers, paging. Columns: wallet (full, mono, Copy button), first seen, last seen, sign-ins, accounts, active challenges, referral code, referred, affiliate.
- Affiliate cell: "Make affiliate" opens an inline form (rate %, custom code input only when the wallet has no code) with Save/Cancel. If already an affiliate: rate shown with Edit (inline rate) and Revoke. Errors from the API show in the page error line.
- Row click opens the newest account's detail page when the wallet has accounts. Buttons, inputs and Copy do not trigger it.
- Account detail page: an "Affiliate" panel with the full owner wallet, a Copy button and the same control. It reads the owner row with `GET /admin/wallets?account=<id>`.

## Tests
- API: list (all sources, counts, active challenges, sort, paging), search (wallet substring, code substring, no match), make affiliate with no code (random and custom), with an existing code, wrong custom code on a wallet that has one, rate not above default, bad rate, bad code, code taken, invalid wallet, auth required (401, and 404 when no admin token), edit then revoke through the existing routes shows up in the list.
- Web helpers: bps/percent conversion and validation, query builder.
- Repo typecheck, test suite, web build with `VITE_MINIAPP_TRADING=1 VITE_FARCASTER_WALLET=1`.

## Tasks
- T1 PRD.
- T2 `AuthStore.walletActivity()` (memory + Pg), `ReferralStore.listCodes()` and `referredCounts()` (memory + Pg).
- T3 `ReferralService.makeAffiliate`, `admin-wallets.ts` list builder.
- T4 Routes (`/admin/wallets`, `/admin/wallets/:wallet/affiliate`).
- T5 API tests.
- T6 Web: lib helpers, `AffiliateControl`, `AdminWallets`, wiring in Admin and AdminAccount.
- T7 Web tests, typecheck, tests, build, screenshots with fake data.
- T8 Commit and push the branch. No deploy.

## Deploy notes
No migration. No env changes. API and web both change, so a deploy needs the API restart and the web bundle swap.
