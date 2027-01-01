-- Retired referral codes. An admin rename moves the wallet's live code and records the old one here.
-- A retired code does not resolve, and it cannot be claimed again: click rows are stored under the
-- code string, so reissuing it would hand that history to a new owner.
-- Attribution and commission rows are not rewritten.

CREATE TABLE retired_referral_codes (
  code text PRIMARY KEY,
  wallet text NOT NULL,
  retired_at bigint NOT NULL,
  replaced_by text NOT NULL
);
CREATE INDEX retired_referral_codes_wallet_idx ON retired_referral_codes (wallet);
