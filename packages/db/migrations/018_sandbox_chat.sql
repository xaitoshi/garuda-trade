-- Sandbox strategy chat: threads, messages and LLM spend counters.
-- Threads expire after 30 days (pruned by the API). No provider key and no secret is stored here.

CREATE TABLE sandbox_chat_threads (
  id text PRIMARY KEY,
  owner text NOT NULL,
  spec text,
  last_backtest_id text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);
CREATE INDEX sandbox_chat_threads_owner_idx ON sandbox_chat_threads (owner, updated_at);
CREATE INDEX sandbox_chat_threads_updated_idx ON sandbox_chat_threads (updated_at);

CREATE TABLE sandbox_chat_messages (
  id text PRIMARY KEY,
  thread_id text NOT NULL,
  seq integer NOT NULL,
  role text NOT NULL,
  content text NOT NULL,
  meta text,
  created_at bigint NOT NULL
);
CREATE INDEX sandbox_chat_messages_thread_idx ON sandbox_chat_messages (thread_id, seq);

CREATE TABLE sandbox_chat_usage (
  owner text NOT NULL,
  day text NOT NULL,
  cost_micro_usd bigint NOT NULL DEFAULT 0,
  tokens_in bigint NOT NULL DEFAULT 0,
  tokens_out bigint NOT NULL DEFAULT 0,
  requests integer NOT NULL DEFAULT 0,
  PRIMARY KEY (owner, day)
);
