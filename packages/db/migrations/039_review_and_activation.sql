-- Manual review settings, and who turned a funded subaccount on.
-- The process never writes a USDC transfer. activated_by is an admin label, not a wallet.

CREATE TABLE review_settings (
  id text PRIMARY KEY,
  min_review_hours double precision NOT NULL,
  review_target_text text NOT NULL,
  claims_paused integer NOT NULL,
  updated_at bigint NOT NULL
);

ALTER TABLE funded_subaccounts ADD COLUMN activated_at bigint;
ALTER TABLE funded_subaccounts ADD COLUMN activated_by text;

-- Main-account mode puts every funded account on Phoenix subaccount 0.
-- Isolated indexes stay unique. Index 0 may be shared.
DROP INDEX IF EXISTS funded_subaccounts_index_unique;
CREATE UNIQUE INDEX funded_subaccounts_isolated_unique
  ON funded_subaccounts (trader_pda_index, subaccount_index)
  WHERE subaccount_index > 0;
