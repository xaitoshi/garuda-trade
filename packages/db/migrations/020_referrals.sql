-- Referral codes, first-touch attribution, affiliate applications, and a commission ledger.
-- Commission rows are written when a checkout order is fulfilled. Paying one is a manual note
-- (a transaction signature). This migration does not move money.

CREATE TABLE referral_settings (
  key text PRIMARY KEY,
  value text NOT NULL
);
INSERT INTO referral_settings (key, value) VALUES ('default_rate_bps', '1000');

CREATE TABLE referral_codes (
  code text PRIMARY KEY,
  wallet text NOT NULL UNIQUE,
  created_at bigint NOT NULL
);

CREATE TABLE referral_clicks (
  id text PRIMARY KEY,
  code text NOT NULL,
  visitor_id text NOT NULL,
  created_at bigint NOT NULL,
  UNIQUE (code, visitor_id)
);
CREATE INDEX referral_clicks_code_idx ON referral_clicks (code);

CREATE TABLE referral_attributions (
  wallet text PRIMARY KEY,
  code text NOT NULL,
  referrer_wallet text NOT NULL,
  captured_at bigint,
  bound_at bigint NOT NULL
);
CREATE INDEX referral_attr_code_idx ON referral_attributions (code);
CREATE INDEX referral_attr_referrer_idx ON referral_attributions (referrer_wallet);

CREATE TABLE affiliate_applications (
  id text PRIMARY KEY,
  wallet text NOT NULL,
  handle text NOT NULL,
  audience_size text NOT NULL,
  links text NOT NULL,
  note text,
  status text NOT NULL,
  created_at bigint NOT NULL,
  reviewed_at bigint,
  review_note text
);
CREATE INDEX affiliate_apps_wallet_idx ON affiliate_applications (wallet, created_at);
CREATE INDEX affiliate_apps_status_idx ON affiliate_applications (status);

CREATE TABLE affiliate_rates (
  wallet text PRIMARY KEY,
  rate_bps integer NOT NULL,
  updated_at bigint NOT NULL
);

CREATE TABLE commission_ledger (
  id text PRIMARY KEY,
  order_id text NOT NULL UNIQUE,
  referrer_wallet text NOT NULL,
  referred_wallet text NOT NULL,
  code text NOT NULL,
  order_kind text NOT NULL,
  amount_usd double precision NOT NULL,
  rate_bps integer NOT NULL,
  commission_usd double precision NOT NULL,
  status text NOT NULL,
  paid_tx text,
  paid_at bigint,
  created_at bigint NOT NULL
);
CREATE INDEX commission_referrer_idx ON commission_ledger (referrer_wallet, created_at);
