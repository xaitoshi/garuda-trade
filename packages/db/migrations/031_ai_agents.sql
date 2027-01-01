-- BYO agents and the Pixel Knight AI Agent Competition (docs/prd/ai-agent-competition.md).
-- Secrets stay on api_keys as a SHA-256 hash. These tables store agent metadata and enrollment only.

CREATE TABLE agents (
  id text PRIMARY KEY,
  wallet text NOT NULL,
  name text NOT NULL,
  account_id text NOT NULL,
  account_kind text NOT NULL,
  tier text NOT NULL,
  avatar text NOT NULL,
  strategy_note text,
  api_key_id text,
  status text NOT NULL,
  last_seen_at bigint,
  fill_count integer NOT NULL,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE UNIQUE INDEX agents_account_idx ON agents (account_id);
CREATE INDEX agents_wallet_idx ON agents (wallet);
CREATE INDEX agents_key_idx ON agents (api_key_id);

CREATE TABLE competition_entries (
  id text PRIMARY KEY,
  agent_id text NOT NULL,
  challenge_id text NOT NULL,
  wallet text NOT NULL,
  enrolled_at bigint NOT NULL,
  status text NOT NULL
);
CREATE UNIQUE INDEX competition_entries_agent_idx ON competition_entries (agent_id);
CREATE UNIQUE INDEX competition_entries_challenge_idx ON competition_entries (challenge_id);
CREATE INDEX competition_entries_wallet_idx ON competition_entries (wallet);
