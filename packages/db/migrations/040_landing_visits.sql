-- How far each visit to the home page got (docs/prd/visitor-journeys.md). One row per page view of it, updated while the
-- person is there. Joined to page_views by session_id for who it was. No wallet, email, IP, user agent or typed text.

CREATE TABLE landing_visits (
  id text PRIMARY KEY,
  session_id text NOT NULL,
  started_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  seq integer NOT NULL,
  layout text NOT NULL,
  -- [[block, seconds], ...] in the order of the page that person saw
  blocks text NOT NULL,
  -- index in blocks of the deepest one reached
  deep integer NOT NULL,
  last_block text NOT NULL,
  gone boolean NOT NULL,
  next_path text,
  via text,
  returns integer NOT NULL
);
CREATE INDEX landing_visits_started_at_idx ON landing_visits (started_at);
