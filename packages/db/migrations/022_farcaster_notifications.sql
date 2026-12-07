-- Notification tokens from Farcaster mini app webhooks.
-- Storing one does not send a notification and does not move money.

CREATE TABLE farcaster_notification_tokens (
  fid bigint NOT NULL,
  token text NOT NULL,
  url text NOT NULL,
  app_fid bigint,
  enabled boolean NOT NULL,
  updated_at bigint NOT NULL,
  PRIMARY KEY (fid, token)
);
