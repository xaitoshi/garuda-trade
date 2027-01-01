-- Social profile photos. Bytes are stored as base64 after the server sniffs PNG, JPEG, WEBP, or GIF.
-- SVG, HTML, and other types are refused. This migration does not move money.

ALTER TABLE social_profiles ADD COLUMN avatar_mime text;
ALTER TABLE social_profiles ADD COLUMN avatar_b64 text;
