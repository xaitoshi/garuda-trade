-- Sandbox accounts, API keys, backtests, candle cache, and the Phoenix tape.
-- The API secret is stored as a SHA-256 hash. No exchange key is stored here.

CREATE TABLE api_keys (
  id text PRIMARY KEY,
  secret_hash text NOT NULL UNIQUE,
  wallet text NOT NULL,
  name text NOT NULL,
  mode text NOT NULL,
  scopes text NOT NULL,
  account_id text NOT NULL,
  caps text,
  created_at bigint NOT NULL,
  last_used_at bigint,
  revoked_at bigint,
  last_ip text
);
CREATE INDEX api_keys_account_idx ON api_keys (account_id);
CREATE INDEX api_keys_wallet_idx ON api_keys (wallet);

CREATE TABLE api_key_messages (
  message_hash text PRIMARY KEY,
  wallet text NOT NULL,
  created_at bigint NOT NULL
);

CREATE TABLE sandbox_accounts (
  id text PRIMARY KEY,
  wallet text NOT NULL UNIQUE,
  tier text NOT NULL,
  state text NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE TABLE sandbox_backtests (
  id text PRIMARY KEY,
  owner text NOT NULL,
  request text NOT NULL,
  result text NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX sandbox_backtests_owner_idx ON sandbox_backtests (owner);

CREATE TABLE api_order_log (
  id text PRIMARY KEY,
  key_id text NOT NULL,
  account_id text NOT NULL,
  mode text NOT NULL,
  action text NOT NULL,
  payload text NOT NULL,
  result text NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX api_order_log_key_idx ON api_order_log (key_id, created_at);

CREATE TABLE api_idempotency (
  key_id text NOT NULL,
  idem_key text NOT NULL,
  status integer NOT NULL,
  body text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (key_id, idem_key)
);

CREATE TABLE candle_cache (
  cache_key text PRIMARY KEY,
  body text NOT NULL,
  stored_at bigint NOT NULL,
  expires_at bigint NOT NULL
);

CREATE TABLE market_ticks (
  id text PRIMARY KEY,
  symbol text NOT NULL,
  kind text NOT NULL,
  ts bigint NOT NULL,
  price double precision,
  size double precision,
  bid double precision,
  ask double precision,
  side text
);
CREATE INDEX market_ticks_symbol_ts_idx ON market_ticks (symbol, ts);
