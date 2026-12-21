-- Wallet profile email (docs/prd/wallet-profile-email.md).
-- One optional contact address per signed-in wallet. Stored lowercased. No verification.
-- Public Social and leaderboard responses never read this table.
-- This migration does not move money and does not touch challenge, payout, or checkout tables.

CREATE TABLE wallet_profiles (
  wallet text PRIMARY KEY,
  email text,
  email_updated_at bigint,
  email_prompt_dismissed_at bigint,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

-- Unique among saved addresses. NULL emails stay distinct, so many wallets can have none.
CREATE UNIQUE INDEX wallet_profiles_email_lower_idx ON wallet_profiles ((lower(email)));

-- Copy early-access emails onto wallets that do not already have a profile row.
-- Skip a claim whose email is already saved on another wallet.
-- NOT IN (not NOT EXISTS): pg-mem cannot resolve correlated aliases in this INSERT.
INSERT INTO wallet_profiles (wallet, email, email_updated_at, email_prompt_dismissed_at, created_at, updated_at)
SELECT wallet, lower(email), updated_at, NULL, created_at, updated_at
FROM early_claims
WHERE email IS NOT NULL
  AND wallet NOT IN (SELECT wallet FROM wallet_profiles)
  AND lower(email) NOT IN (SELECT lower(email) FROM wallet_profiles WHERE email IS NOT NULL);

-- Fill a profile that already exists (for example after Skip for now) and still has no email.
UPDATE wallet_profiles
SET email = lower(early_claims.email),
    email_updated_at = early_claims.updated_at,
    updated_at = early_claims.updated_at
FROM early_claims
WHERE wallet_profiles.wallet = early_claims.wallet
  AND wallet_profiles.email IS NULL
  AND lower(early_claims.email) NOT IN (SELECT lower(email) FROM wallet_profiles WHERE email IS NOT NULL);
