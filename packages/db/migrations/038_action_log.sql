-- What people did on the site, one row per action the API accepted or refused (docs/prd/action-log.md).
-- No tokens, signatures, emails, IPs or message texts: only the fields listed in packages/api/src/action-log.ts.

CREATE TABLE action_log (
  id text PRIMARY KEY,
  ts bigint NOT NULL,
  wallet text,
  action text NOT NULL,
  target text,
  ok boolean NOT NULL,
  status integer NOT NULL,
  reason text,
  detail jsonb
);
CREATE INDEX action_log_ts_idx ON action_log (ts);
CREATE INDEX action_log_wallet_idx ON action_log (wallet, ts);
