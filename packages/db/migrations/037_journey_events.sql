-- Visitor journeys (docs/prd/visitor-journeys.md): pages, stops, clicks and checkout steps inside one browser-tab session.
-- Joined to page_views by session_id for the device and source. No wallet, email, IP, user agent or typed text is stored.

CREATE TABLE journey_events (
  id text PRIMARY KEY,
  ts bigint NOT NULL,
  session_id text NOT NULL,
  visit integer NOT NULL,
  kind text NOT NULL,
  path text NOT NULL,
  target text,
  detail text,
  seconds integer,
  depth integer
);
CREATE INDEX journey_events_ts_idx ON journey_events (ts);
