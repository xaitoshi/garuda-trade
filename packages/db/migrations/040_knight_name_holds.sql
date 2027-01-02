-- Short holds so two checkouts cannot be offered the same knight name (docs/prd/unique-knight-names.md).
-- Existing duplicate names on challenges are left as they are: this table does not rewrite accounts.
-- Holds expire; the app deletes expired rows when a name is suggested or checked. No per-tick write.

CREATE TABLE knight_name_holds (
  name_key text PRIMARY KEY,
  name text NOT NULL,
  holder text NOT NULL,
  expires_at bigint NOT NULL,
  created_at bigint NOT NULL
);
CREATE INDEX knight_name_holds_holder_idx ON knight_name_holds (holder);
CREATE INDEX knight_name_holds_expires_idx ON knight_name_holds (expires_at);
