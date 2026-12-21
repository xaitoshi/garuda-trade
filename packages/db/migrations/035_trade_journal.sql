-- Trade journal (docs/prd/trade-journal.md). Private notes on closed trades, keyed by wallet.
-- Unique (challenge_id, trade_ref) makes tagging a closed trade idempotent.
-- This migration does not move money and does not touch challenge, payout, or checkout tables.

CREATE TABLE trade_journal_entries (
  id text PRIMARY KEY,
  wallet text NOT NULL,
  challenge_id text NOT NULL,
  trade_ref text NOT NULL,
  symbol text NOT NULL,
  side text NOT NULL,
  entry_price double precision NOT NULL,
  exit_price double precision NOT NULL,
  size double precision NOT NULL,
  realized_pnl double precision NOT NULL,
  opened_at bigint NOT NULL,
  closed_at bigint NOT NULL,
  thesis text,
  setup_tags jsonb NOT NULL,
  mistake_tags jsonb NOT NULL,
  auto_flags jsonb NOT NULL,
  note text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  UNIQUE (challenge_id, trade_ref)
);
CREATE INDEX trade_journal_wallet_idx ON trade_journal_entries (wallet, closed_at);
CREATE INDEX trade_journal_challenge_idx ON trade_journal_entries (challenge_id, closed_at);

CREATE TABLE trade_journal_pending_thesis (
  wallet text NOT NULL,
  challenge_id text NOT NULL,
  symbol text NOT NULL,
  thesis text NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (wallet, challenge_id, symbol)
);
