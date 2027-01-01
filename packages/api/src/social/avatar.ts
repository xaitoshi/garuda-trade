import { sniffImage, type UploadMime } from "../uploads.js";
import { ServiceError } from "../service.js";

/** Decoded profile photos stay small: the client already crops to 256×256. */
export const AVATAR_MAX_BYTES = 120_000;

export interface AvatarImage {
  mime: UploadMime;
  bytes: Buffer;
}

/** Accept a data URL or raw base64. Type comes from magic bytes, never from the claimed MIME. */
export function parseAvatar(raw: string): AvatarImage {
  const trimmed = raw.trim();
  const m = trimmed.match(/^data:([a-z0-9.+/-]+);base64,(.*)$/is);
  const claimed = m?.[1]?.toLowerCase();
  if (claimed && (claimed.includes("svg") || claimed.includes("html") || claimed.includes("xml") || claimed.includes("javascript"))) {
    throw new ServiceError(415, "unsupported_image", "Use a PNG, JPG, WEBP or GIF image");
  }
  const b64 = (m ? m[2]! : trimmed).replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64) || b64.length === 0) throw new ServiceError(400, "invalid_avatar", "That is not a valid image");
  const bytes = Buffer.from(b64, "base64");
  if (!bytes.length) throw new ServiceError(400, "invalid_avatar", "The image is empty");
  if (bytes.length > AVATAR_MAX_BYTES) throw new ServiceError(413, "avatar_too_large", "Profile photos can be up to 120 KB");
  const mime = sniffImage(bytes);
  if (!mime) throw new ServiceError(415, "unsupported_image", "Use a PNG, JPG, WEBP or GIF image");
  if (claimed && claimed !== mime && !(claimed === "image/jpg" && mime === "image/jpeg")) {
    throw new ServiceError(415, "unsupported_image", "The file type does not match its contents");
  }
  return { mime, bytes };
}

export function avatarUrl(handle: string, updatedAt: number | null | undefined, hasAvatar: boolean): string | null {
  if (!hasAvatar) return null;
  return `/social/avatars/${encodeURIComponent(handle)}?v=${updatedAt ?? 0}`;
}
