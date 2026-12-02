-- pg-only
-- Graduation no longer waits on an identity check.
-- Claims stored as kyc_pending move into the risk-review queue (under_review).
-- A claim already rejected stays rejected. There are no such rows in production; this is safe to re-run
-- because the WHERE clause matches only the old status.

UPDATE challenges
SET state = jsonb_set(state, '{claim,status}', '"under_review"')
WHERE state->'claim'->>'status' = 'kyc_pending';
