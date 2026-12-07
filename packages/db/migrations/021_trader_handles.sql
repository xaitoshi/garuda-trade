-- Public trader handle for the Farcaster mini app. One handle per wallet.
-- The wallet is stored so the API can join listed accounts. Public responses do not return it.

CREATE TABLE trader_handles (
  handle text PRIMARY KEY,
  wallet text NOT NULL UNIQUE,
  fid bigint,
  updated_at bigint NOT NULL
);
