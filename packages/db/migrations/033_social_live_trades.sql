-- Social live trade attachments (docs/prd/social-live-trade-attachments.md).
-- The post keeps a snapshot in card jsonb and a live pointer so reads can reprice uPnL.
-- This migration does not move money and does not touch challenge, payout, or checkout tables.

ALTER TABLE social_posts ADD COLUMN live_challenge_id text;
ALTER TABLE social_posts ADD COLUMN live_symbol text;
CREATE INDEX social_posts_live_idx ON social_posts (live_challenge_id, live_symbol);
