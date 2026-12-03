-- One Phoenix isolated subaccount per funded Garuda account.
-- subaccount_index 0 is the platform cross account (treasury) and is never inserted here.
-- No wallet column.

CREATE TABLE funded_subaccounts (
  challenge_id text PRIMARY KEY,
  subaccount_index integer NOT NULL,
  trader_pda_index integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  onchain integer NOT NULL DEFAULT 0,
  account_size_usd double precision NOT NULL,
  collateral_usd double precision NOT NULL DEFAULT 0,
  halted integer NOT NULL DEFAULT 0,
  drift integer NOT NULL DEFAULT 0,
  drift_detail text,
  error text,
  last_reconcile_at bigint,
  created_at bigint NOT NULL,
  funded_at bigint,
  updated_at bigint NOT NULL
);
CREATE UNIQUE INDEX funded_subaccounts_index_unique ON funded_subaccounts (trader_pda_index, subaccount_index);

CREATE TABLE funded_subaccount_positions (
  challenge_id text NOT NULL,
  symbol text NOT NULL,
  size double precision NOT NULL,
  price double precision NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (challenge_id, symbol)
);
