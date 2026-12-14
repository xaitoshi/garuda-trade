-- First-party visit tracking (docs/prd/admin-traffic.md). One row per page view (event='view') or mid-session wallet sign-in (event='connect').
-- No raw IP and no raw user agent: visitor_hash = sha256(daily salt | ip | ua). session_id is a random per-tab id from sessionStorage.

CREATE TABLE page_views (
  id text PRIMARY KEY,
  ts bigint NOT NULL,
  event text NOT NULL DEFAULT 'view',
  path text NOT NULL,
  referrer_host text,
  utm_source text,
  utm_medium text,
  utm_campaign text,
  device text NOT NULL DEFAULT 'unknown',
  session_id text NOT NULL,
  visitor_hash text NOT NULL,
  wallet text
);
CREATE INDEX page_views_ts_idx ON page_views (ts);
