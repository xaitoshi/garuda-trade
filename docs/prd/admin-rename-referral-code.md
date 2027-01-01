# PRD: Admin rename of a referral code

Follows docs/prd/admin-wallet-directory.md and docs/prd/account-menu-referrals.md. Requested by Anthony: an affiliate already has a code and wants a custom one. A rename must retire the old code. It must not keep working as an alias.

## Current behaviour

- One live code per wallet. `referral_codes.code` is the primary key and `referral_codes.wallet` is unique. Codes are 4 to 16 letters or numbers, stored uppercase (`CODE_RE /^[A-Z0-9]{4,16}$/`).
- `POST /account/referral/code` (`claimCode`) returns the wallet's existing code and never changes it.
- The admin wallet directory (`AdminWallets`, `AffiliateControl` on the directory and on the account page) offers a custom code only while making a wallet an affiliate and only when that wallet has no code yet. If a code exists, the form says "Uses their code X".
- `POST /admin/wallets/:wallet/affiliate` (`makeAffiliate`) refuses a different custom code with 409 `wallet_has_code` and writes nothing.
- Clicks (`referral_clicks`), attributions (`referral_attributions`) and commissions (`commission_ledger`) store the code string that was used. Attribution and commission rows also store the referrer wallet. The affiliate dashboard counts clicks and signups by that code string, and commissions by referrer wallet.

## Goal

An admin can rename a wallet's existing referral code to a custom one. After the rename:

- The old code stops resolving. A click or a new signup that uses it is an unknown code. It is not an alias.
- The old code cannot be claimed by anyone, including the same wallet. Reissuing it would let a new owner inherit the click rows stored under that string.
- People already referred stay attributed to the same wallet. Past clicks, signups and commission rows stay theirs and are not rewritten or reassigned. The dashboard counts for the new code include that history.
- The affiliate's account menu shows the new code and a share link built from it.

## Admin UI

On the wallet directory row and on the account-page affiliate panel (`AffiliateControl`), whenever the wallet already has a code:

- A "Rename code" action opens an inline form: the current code, any retired codes (labelled retired, they do not work), and a new-code field.
- Save calls the rename endpoint. Cancel closes the form.
- The same 4 to 16 letters-or-numbers check runs in the form before the request. Empty is not a rename. Typing the current code is refused in the form.
- The referral-code column shows the live code and, when present, the retired codes.
- Making someone an affiliate is unchanged: a custom code is still only offered when they have none, and a different code on that action is still `wallet_has_code`. Rename is the only way to change a code.

## API

Admin auth is the existing `/admin` check (bearer token, or an allowlisted wallet). With no admin token configured the route is 404. A signed-in trader is 401.

`POST /admin/wallets/:wallet/referral-code` body `{ code }` (strict).

- Normalises with the same rule as `claimCode`: trim, uppercase, `^[A-Z0-9]{4,16}$`. Otherwise 400 `bad_code`.
- Unknown or non-address wallet: 400 `invalid_wallet`. Wallet with no live code: 404 `no_code`.
- The code they already have: 409 `same_code`. Nothing is written.
- A live code owned by any wallet: 409 `code_taken`. Nothing is written.
- A retired code (this wallet's or anyone else's): 409 `code_retired`. Nothing is written.
- Success: `{ code: { code, wallet, createdAt, previousCode } }`. `createdAt` stays the original claim time. The live row's code string is the new code. The previous code is inserted into `retired_referral_codes` in the same transaction.
- `claimCode` still returns the live code and does not rename. It also refuses a retired code with 409 `code_retired`, including a generated code that collides with one (the generator tries again).
- `GET /account/referral` returns the live code. Clicks and signups in `stats` are the wallet's history (live code plus every code retired for that wallet). Purchases and commission totals stay by referrer wallet, so they carry over.
- Click and bind look up live codes only. A retired code is `unknown_code` (click 404, bind `{ bound: false, reason: "unknown_code" }`). Resolving an affiliate by that string is 404 `not_found`.

## Data model

Migration `028_retired_referral_codes.sql` (not pg-only):

```sql
CREATE TABLE retired_referral_codes (
  code text PRIMARY KEY,
  wallet text NOT NULL,
  retired_at bigint NOT NULL,
  replaced_by text NOT NULL
);
CREATE INDEX retired_referral_codes_wallet_idx ON retired_referral_codes (wallet);
```

- `code` is the retired string. Primary key, so it cannot be retired twice and cannot be inserted as a new live code without the application also rejecting it.
- `wallet` is the wallet that owned it. `replaced_by` is the live code that replaced it (the code at the time of that rename; a later rename retires that one too).
- `referral_codes` keeps one row per wallet. The rename updates its primary key to the new code and keeps `created_at`.
- `referral_clicks`, `referral_attributions` and `commission_ledger` are not updated. The code column remains the code that was used. The referrer wallet on attributions and commissions stays the same wallet.
- Clicks have no wallet column, so the dashboard sums clicks whose code is the live code or any retired code of that wallet. Signups are counted by `referrer_wallet`. That is what makes the counts follow the wallet onto the new code without handing the old rows to whoever might have wanted the old string.

## Account menu

`AccountMenu` already loads `GET /account/referral` and builds the share link with `shareLink(dash.code)`. It also shows the live code on its own, next to that link, so the new code is visible as a code and inside `/?ref=CODE`. No second code is shown. Retired codes are not shown to the trader.

## Tests

- Rename a code that already has a click, a signup and a commission. The dashboard code is the new one. Clicks, signups, purchases and earned commission are unchanged. The attribution and commission rows still name the old code and the same referrer.
- A later purchase by someone already referred still commissions that referrer.
- The old code does not click, bind, or resolve. A second rename retires the middle code too. Neither retired string resolves, and both click counts still belong to the wallet.
- Collisions: live code `code_taken`, retired code `code_retired` (another wallet claiming it, and this wallet renaming back to it), same code `same_code`, bad length and characters `bad_code`, no code `no_code`. `claimCode` returns the live code and refuses the retired one.
- Non-admin: missing token, wrong token, and a trader session are 401. No admin token configured is 404.
- The wallet list returns `retiredCodes`, and search matches a retired code.
- Postgres store: the rename, the tombstone, and the carried counts round-trip.
- Web helper: the rename field uses the same 4 to 16 check and refuses the current code.

## Out of scope

No deploy. No env changes. No live-money flags. `makeAffiliate` / `wallet_has_code` stays as it is. Payouts are untouched: marking a commission paid still only records a signature.
