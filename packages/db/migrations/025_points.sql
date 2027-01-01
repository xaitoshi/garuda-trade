-- Garuda Points (docs/prd/points.md). 1 point = $0.01. One row per ledger movement.
-- kind: earn | spend | adjust. reason: purchase | pass | funded | checkout | admin.
-- status: posted (counts), held (a checkout hold: counts against the balance until it is posted or released), released (does not count).
-- idem_key makes every credit and every checkout hold happen once: purchase:<orderId>, pass:<challengeId>, funded:<challengeId>, spend:<orderId>.
-- Balance = SUM(points) WHERE status IN ('posted', 'held'). No money moves here.

CREATE TABLE points_ledger (
  id text PRIMARY KEY,
  wallet text NOT NULL,
  kind text NOT NULL,
  reason text NOT NULL,
  points integer NOT NULL,
  status text NOT NULL DEFAULT 'posted',
  ref text,
  idem_key text NOT NULL UNIQUE,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE INDEX points_ledger_wallet_idx ON points_ledger (wallet, created_at);
CREATE INDEX points_ledger_ref_idx ON points_ledger (ref);
