# PRD: Wallet profile email (no verification)

Version 1.0 · 2026-12-21 · Owner: Anthony (garuda.markets) · Status: spec, then build on `cursor/wallet-profile-email-7124`

A trader who signs in with a wallet can attach an email address to that wallet. Garuda uses it later for payout alerts, breach warnings, and early-bird drops. This pass stores the address. It does not send mail, and it does not verify the inbox.

This document does not change payout math, checkout, or any live-money switch.

## 1. Goal

After wallet sign-in, a trader with no saved email sees a short prompt: add an email, or skip for now. The owner can add, change, or clear the address later in Profile settings and the Account menu. Only that signed-in owner can read their own email.

## 2. UX flow

1. The trader signs in with a wallet (or already has a session).
2. The client loads `GET /account/email`.
3. If `email` is null and `promptDismissed` is false, a modal opens:
   - Title: **Add your email**
   - Body: **Get payout alerts, breach warnings, and early-bird drops.**
   - Email field, **Save**, **Skip for now**
4. **Save** trims the input, sends it to `PUT /account/email`, and closes the modal on success. A bad format or a taken address stays in the modal with the server message.
5. **Skip for now** calls `POST /account/email/dismiss`. The modal stays closed on reload.
6. `/social` Profile settings (own profile) and the Account menu both show an Email field so a trader who skipped can add one later, or update the saved address.

The modal uses the dark terminal surface and the orange Save button. There is no OTP, magic link, or inbox check.

## 3. Schema and migration

`social_profiles` and `trader_handles` are Social identity. Email is account contact data and must exist even when the wallet has not joined Social. New table `wallet_profiles`, keyed by wallet:

| Column | Type | Meaning |
| --- | --- | --- |
| `wallet` | `text` PK | Signed-in wallet |
| `email` | `text` | Lowercased address, or null |
| `email_updated_at` | `bigint` | When the owner last set or cleared the email |
| `email_prompt_dismissed_at` | `bigint` | When they chose Skip for now |
| `created_at` / `updated_at` | `bigint` | Row timestamps (ms, same as the rest of the schema) |

Migration `035_wallet_profile_email.sql`:

- Create the table.
- Unique index on `lower(email)`. Postgres unique indexes treat null as distinct, so many wallets can have no email. Stored values are already lowercased; `lower(email)` still catches a mixed-case write.
- Does not move money and does not touch challenge, payout, or checkout tables.

Timestamps stay `bigint` milliseconds to match `social_profiles` and `early_claims`.

## 4. Backfill from `early_claims`

`early_claims` already stores one lowercased email per wallet. The migration copies that email onto `wallet_profiles` when:

- the claim wallet matches, and
- the profile has no email yet, and
- no other profile already holds that email.

The SQL is idempotent: a second run inserts nothing and overwrites nothing. Memory / stub stores do the same copy on read, so local dev matches Postgres after a claim exists.

## 5. API

All three routes require a session. They sit under `/account/` so the existing sign-in hook applies.

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/account/email` | `{ email, promptDismissed, emailUpdatedAt }` for the signed-in wallet |
| `PUT` | `/account/email` | Body `{ email: string \| null }`. Trim + lowercase, format-check with the same `normalizeEmail` as `/early`, save immediately. `null` or `""` clears the address. |
| `POST` | `/account/email/dismiss` | Records Skip for now. Idempotent. |

Errors:

- `400 invalid_email` when the format fails
- `409 email_taken` with a short message when another wallet already saved that address
- `401 unauthorized` when there is no session

No verification step. A well-formed address is stored as soon as the owner saves it.

## 6. Privacy boundaries

- Only the authenticated owner may read their email, through `/account/email`.
- Public `/social` profiles, feeds, search, `/social/me`, leaderboards, and unauthenticated routes never include `email`.
- Internal DB reads and admin SQL may see the column. This pass does not add email to `/admin/wallets` or any other admin JSON.
- `/early` already keeps claim emails off public responses. That stays true.

## 7. Stub and memory parity

`MemoryWalletProfileStore` and `PgWalletProfileStore` implement the same interface. `buildApp` defaults to memory. The worker uses Postgres when `DATABASE_URL` is set. Tests cover both stores.

## 8. Test plan

- `normalizeEmail` still trims and lowercases; bad strings fail.
- Save, update, and clear on the owner route.
- Duplicate email returns 409 and does not overwrite the first owner.
- Dismiss persists across a second GET.
- Unauthenticated GET/PUT/dismiss return 401.
- Migration backfill copies `early_claims.email` only when the profile email is empty, and a second migrate/backfill is a no-op.
- `GET /social/profiles/:handle`, `/social/feed`, `/social/me`, and `/leaderboard` do not contain the saved address or an `email` field.
- `pnpm test`, web `tsc --noEmit`, and `VITE_MINIAPP_TRADING=1 VITE_FARCASTER_WALLET=1` production web build.
