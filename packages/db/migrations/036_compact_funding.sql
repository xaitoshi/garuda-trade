-- pg-only
-- Compact funding_payments to one row per challenge, symbol, UTC hour and position size.
-- Until now the risk worker appended a funding row on every market tick (about one per second per open position),
-- which grew this table to millions of rows, loaded all of them into memory and re-scanned them on every tick.
-- The engine now keeps the current hour open in the challenge state and writes one row when the hour closes
-- (SimAccount.pendingFunding), so this only rewrites the history.
-- Totals per challenge and per UTC day are unchanged: amounts are summed, the row keeps the latest rate, mark and ts.
-- Challenges with a funded scaling cursor (state.scaling.fundingFrom > 0) index into this ledger by row number,
-- so they are left as they are.
-- TRUNCATE frees the space at once and fires no row triggers; the append-only trigger stays in place.

CREATE TEMP TABLE fp_skip ON COMMIT DROP AS
SELECT id AS challenge_id FROM challenges
WHERE COALESCE((state::jsonb -> 'scaling' ->> 'fundingFrom')::int, 0) > 0;

CREATE TEMP TABLE fp_new ON COMMIT DROP AS
SELECT challenge_id, seq, symbol, amount, rate_hourly, mark_price, position_size, ts
FROM funding_payments
WHERE challenge_id IN (SELECT challenge_id FROM fp_skip);

INSERT INTO fp_new (challenge_id, seq, symbol, amount, rate_hourly, mark_price, position_size, ts)
SELECT challenge_id,
       (row_number() OVER (PARTITION BY challenge_id ORDER BY first_seq) - 1)::int,
       symbol, amount, rate_hourly, mark_price, position_size, ts
FROM (
  SELECT challenge_id, symbol, position_size,
         min(seq) AS first_seq,
         sum(amount) AS amount,
         (array_agg(rate_hourly ORDER BY seq DESC))[1] AS rate_hourly,
         (array_agg(mark_price ORDER BY seq DESC))[1] AS mark_price,
         max(ts) AS ts
  FROM funding_payments
  WHERE challenge_id NOT IN (SELECT challenge_id FROM fp_skip)
  GROUP BY challenge_id, symbol, ts / 3600000, position_size
) g;

TRUNCATE funding_payments;
INSERT INTO funding_payments (challenge_id, seq, symbol, amount, rate_hourly, mark_price, position_size, ts)
SELECT challenge_id, seq, symbol, amount, rate_hourly, mark_price, position_size, ts FROM fp_new;
