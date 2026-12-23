-- One free Squire claim per wallet (GAR-52, docs/prd/claim-one-per-wallet.md).
-- free_claim_wallet is set only on a USED redemption of a free_squire code. NULL on discount redemptions, reservations and any
-- legacy duplicate, so the unique index cannot fail on existing data (NULLs never collide).
-- Backfill: the earliest used free claim of each wallet keeps its wallet here; a wallet that already claimed more than once
-- keeps only its first row indexed. The app check (claim-codes.ts) blocks new claims either way.

ALTER TABLE claim_redemptions ADD COLUMN free_claim_wallet text;

-- 1) mark every used free-squire redemption with its wallet
UPDATE claim_redemptions
SET free_claim_wallet = wallet
WHERE status = 'used'
  AND code IN (SELECT code FROM claim_codes WHERE kind = 'free_squire');

-- 2) a wallet with more than one: unmark every row that has an earlier one (created_at, then id), so only its first stays indexed
UPDATE claim_redemptions
SET free_claim_wallet = NULL
WHERE id IN (
  SELECT later.id
  FROM claim_redemptions earlier
  JOIN claim_redemptions later ON later.free_claim_wallet = earlier.free_claim_wallet
  WHERE earlier.id <> later.id
    AND (earlier.created_at < later.created_at OR (earlier.created_at = later.created_at AND earlier.id < later.id))
);

CREATE UNIQUE INDEX claim_redemptions_free_claim_wallet ON claim_redemptions (free_claim_wallet);
