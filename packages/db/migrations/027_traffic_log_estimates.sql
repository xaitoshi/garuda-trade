-- Pre-tracking traffic estimates from the VPS nginx logs (docs/prd/admin-traffic.md, "Before tracking").
-- Daily aggregates only: no IPs, no user agents, no wallets. Days are Singapore days.
-- Runs once via schema_migrations. The seed itself is idempotent: ON CONFLICT updates existing rows.

CREATE TABLE traffic_log_estimates (
  day date PRIMARY KEY,
  app_visitors integer NOT NULL,
  page_loads integer NOT NULL,
  page_load_ips integer NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'nginx-log',
  note text
);

INSERT INTO traffic_log_estimates (day, app_visitors, page_loads, page_load_ips, source, note) VALUES
  ('2026-11-30', 38, 426, 26, 'nginx-log', 'partial day: logs start 08:32 SGT 30 Nov'),
  ('2026-12-01', 24, 651, 33, 'nginx-log', NULL),
  ('2026-12-02', 32, 533, 63, 'nginx-log', NULL),
  ('2026-12-03', 30, 367, 49, 'nginx-log', NULL),
  ('2026-12-04', 49, 307, 67, 'nginx-log', NULL),
  ('2026-12-05', 33, 62, 38, 'nginx-log', NULL),
  ('2026-12-06', 25, 49, 30, 'nginx-log', NULL),
  ('2026-12-07', 56, 137, 88, 'nginx-log', NULL),
  ('2026-12-08', 33, 103, 80, 'nginx-log', NULL),
  ('2026-12-09', 19, 29, 25, 'nginx-log', NULL),
  ('2026-12-10', 60, 95, 70, 'nginx-log', NULL),
  ('2026-12-11', 30, 47, 41, 'nginx-log', NULL),
  ('2026-12-12', 19, 30, 23, 'nginx-log', NULL),
  ('2026-12-13', 827, 817, 289, 'nginx-log', NULL),
  ('2026-12-14', 555, 670, 226, 'nginx-log', 'partial day: up to tracking go-live 23:30 SGT')
ON CONFLICT (day) DO UPDATE SET
  app_visitors = EXCLUDED.app_visitors,
  page_loads = EXCLUDED.page_loads,
  page_load_ips = EXCLUDED.page_load_ips,
  source = EXCLUDED.source,
  note = EXCLUDED.note;
