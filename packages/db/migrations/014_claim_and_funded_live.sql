-- Claim codes (Squire evaluations) and the funded-live audit log.
-- Wallets on redemptions exist so a code cannot be redeemed twice by the same wallet.
-- The public and admin JSON truncate them. funded_live_orders has no wallet column.

CREATE TABLE claim_codes (
  code text PRIMARY KEY,
  label text,
  note text,
  max_uses integer NOT NULL,
  uses integer NOT NULL,
  expires_at bigint,
  revoked_at bigint,
  created_at bigint NOT NULL,
  created_by text NOT NULL
);

CREATE TABLE claim_redemptions (
  id text PRIMARY KEY,
  code text NOT NULL,
  wallet text NOT NULL,
  challenge_id text NOT NULL,
  created_at bigint NOT NULL
);
CREATE UNIQUE INDEX claim_redemptions_code_wallet ON claim_redemptions (code, wallet);

CREATE TABLE funded_live_orders (
  id text PRIMARY KEY,
  client_order_id text NOT NULL,
  challenge_id text NOT NULL,
  symbol text NOT NULL,
  side text,
  size double precision NOT NULL,
  price double precision,
  notional double precision NOT NULL,
  status text NOT NULL,
  signature text,
  error text,
  subaccount_index integer,
  attempts integer NOT NULL,
  ts bigint NOT NULL
);
CREATE INDEX funded_live_orders_client_idx ON funded_live_orders (challenge_id, client_order_id);

CREATE TABLE funded_live_state (
  key text PRIMARY KEY,
  value text NOT NULL,
  updated_at bigint NOT NULL
);
