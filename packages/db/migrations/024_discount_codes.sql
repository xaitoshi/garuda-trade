-- Discount codes ("$20 off", "15% off") share the claim-code tables.
-- claim_codes.kind: free_squire (existing behaviour, the default for every existing row) | usd_off | pct_off.
-- claim_codes.value: dollars off (usd_off) or percent off (pct_off). NULL for free_squire.
-- A discount code reserves a use when a checkout order is created (status 'reserved', order_id, expires_at) and
-- consumes it when payment is confirmed (status 'used'). Existing redemptions are all 'used'.
-- The unique (code, wallet) index from 014 stays: one use per wallet per code.

ALTER TABLE claim_codes ADD COLUMN kind text NOT NULL DEFAULT 'free_squire';
ALTER TABLE claim_codes ADD COLUMN value double precision;

ALTER TABLE claim_redemptions ADD COLUMN status text NOT NULL DEFAULT 'used';
ALTER TABLE claim_redemptions ADD COLUMN order_id text;
ALTER TABLE claim_redemptions ADD COLUMN expires_at bigint;
CREATE INDEX claim_redemptions_order ON claim_redemptions (order_id);
