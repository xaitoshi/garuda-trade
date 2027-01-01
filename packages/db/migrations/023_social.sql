-- Garuda Social (docs/prd/garuda-social.md, Phase 1): profiles, posts, replies, likes, reposts, bookmarks, follows,
-- and notifications. Rows are keyed by wallet on the server. Public responses show handles only, never the wallet.
-- Counters on social_posts are kept in the same transaction as the like, repost, or reply that changes them.
-- This migration does not move money and does not touch any challenge, payout, or checkout table.

CREATE TABLE social_profiles (
  wallet text PRIMARY KEY,
  display_name text,
  bio text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE TABLE social_posts (
  id text PRIMARY KEY,
  author text NOT NULL,
  -- null for a top-level post; the post this one replies to otherwise
  parent_id text,
  body text NOT NULL,
  -- immutable Garuda-verified card snapshot taken at post time (trade or payout), or null
  card jsonb,
  -- 'funded' | 'challenge' | null: which feed tab the card belongs to
  card_tag text,
  -- source id of the card (fill id or payout id), used to stop the same card being posted twice
  card_ref text,
  like_count integer NOT NULL DEFAULT 0,
  repost_count integer NOT NULL DEFAULT 0,
  reply_count integer NOT NULL DEFAULT 0,
  view_count integer NOT NULL DEFAULT 0,
  created_at bigint NOT NULL,
  deleted_at bigint,
  hidden_at bigint
);
CREATE INDEX social_posts_author_idx ON social_posts (author, created_at);
CREATE INDEX social_posts_parent_idx ON social_posts (parent_id, created_at);
CREATE INDEX social_posts_created_idx ON social_posts (created_at);
CREATE INDEX social_posts_tag_idx ON social_posts (card_tag, created_at);

CREATE TABLE social_likes (
  wallet text NOT NULL,
  post_id text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (wallet, post_id)
);

CREATE TABLE social_reposts (
  wallet text NOT NULL,
  post_id text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (wallet, post_id)
);
CREATE INDEX social_reposts_wallet_idx ON social_reposts (wallet, created_at);

CREATE TABLE social_bookmarks (
  wallet text NOT NULL,
  post_id text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (wallet, post_id)
);

CREATE TABLE social_follows (
  follower text NOT NULL,
  followee text NOT NULL,
  created_at bigint NOT NULL,
  PRIMARY KEY (follower, followee)
);
CREATE INDEX social_follows_followee_idx ON social_follows (followee);

CREATE TABLE social_notifications (
  id text PRIMARY KEY,
  -- recipient
  wallet text NOT NULL,
  -- 'follow' | 'like' | 'reply' | 'repost' | 'mention'
  kind text NOT NULL,
  actor text NOT NULL,
  post_id text,
  created_at bigint NOT NULL,
  read_at bigint
);
CREATE INDEX social_notifications_wallet_idx ON social_notifications (wallet, created_at);
