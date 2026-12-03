-- Squire launch (Fri 4 Dec 2026 22:00 SGT): capped sale and the waitlist for the other paid tiers.
--
-- sale_slots: one row per reserved or sold Squire. slot runs 1..cap, so the primary key (sale, slot) makes overselling
-- impossible even when buyers race: the loser of a race gets a unique violation and re-reads. A quote holds a slot
-- (status 'held', expires_at set) until it is paid ('sold') or expires (row deleted, slot free again).
CREATE TABLE sale_slots (
  sale text NOT NULL,
  slot integer NOT NULL,
  order_id text NOT NULL UNIQUE,
  status text NOT NULL,
  created_at bigint NOT NULL,
  expires_at bigint,
  PRIMARY KEY (sale, slot)
);
CREATE INDEX sale_slots_status_idx ON sale_slots (sale, status);

-- tier_waitlist: Knight, Paladin and Ascended sign-ups while only Squire is on sale. One entry per tier and email
-- (stored lowercased, same rules as /early). wallet is the signed-in wallet when there is one.
CREATE TABLE tier_waitlist (
  id text PRIMARY KEY,
  tier text NOT NULL,
  email text NOT NULL,
  wallet text,
  ip_hash text,
  created_at bigint NOT NULL,
  UNIQUE (tier, email)
);
