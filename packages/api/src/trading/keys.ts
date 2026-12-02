import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { verifyWalletSignature } from "../auth.js";

export type KeyMode = "sandbox" | "connected" | "personal";
export type KeyScope = "read" | "trade";

export interface KeyCaps {
  maxOrderNotionalUsd?: number;
  maxOrdersPerMin?: number;
  dailyLossUsd?: number;
}

export interface ApiKeyRecord {
  id: string;
  secretHash: string;
  wallet: string;
  name: string;
  mode: KeyMode;
  scopes: KeyScope[];
  accountId: string;
  caps?: KeyCaps;
  createdAt: number;
  lastUsedAt?: number;
  revokedAt?: number;
  lastIp?: string;
}

/** Canonical text the wallet signs. Field order is fixed. */
/** Stable caps line covered by the wallet signature. Alphabetical keys, `none` when unset. */
export function capsLine(caps?: KeyCaps): string {
  if (!caps) return "none";
  const parts: string[] = [];
  if (caps.dailyLossUsd !== undefined) parts.push(`dailyLossUsd=${caps.dailyLossUsd}`);
  if (caps.maxOrderNotionalUsd !== undefined) parts.push(`maxOrderNotionalUsd=${caps.maxOrderNotionalUsd}`);
  if (caps.maxOrdersPerMin !== undefined) parts.push(`maxOrdersPerMin=${caps.maxOrdersPerMin}`);
  return parts.length ? parts.join(",") : "none";
}

export function apiKeyMessage(p: {
  wallet: string;
  name: string;
  mode: KeyMode;
  scopes: readonly KeyScope[];
  accountId: string;
  timestamp: number;
  caps?: KeyCaps;
}): string {
  return [
    "Garuda API key",
    `wallet: ${p.wallet}`,
    `name: ${p.name}`,
    `mode: ${p.mode}`,
    `scopes: ${[...p.scopes].sort().join(",")}`,
    `account: ${p.accountId}`,
    `caps: ${capsLine(p.caps)}`,
    `timestamp: ${p.timestamp}`,
  ].join("\n");
}

export function hashSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export function hashMessage(message: string): string {
  return createHash("sha256").update(message).digest("hex");
}

/** Constant-time compare of two hex digests. False when the lengths differ. */
export function hashEquals(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

export function newKeyMaterial(): { id: string; secret: string; secretHash: string } {
  const id = `gk_${randomBytes(12).toString("base64url")}`;
  const secret = `gks_${randomBytes(32).toString("base64url")}`;
  return { id, secret, secretHash: hashSecret(secret) };
}

export function allows(scopes: readonly KeyScope[], need: KeyScope): boolean {
  if (need === "read") return scopes.includes("read") || scopes.includes("trade");
  return scopes.includes("trade");
}

export const KEY_MAX_AGE_MS = 5 * 60_000;

export function verifyKeySignature(p: {
  wallet: string;
  name: string;
  mode: KeyMode;
  scopes: readonly KeyScope[];
  accountId: string;
  timestamp: number;
  signature: string;
  now: number;
  caps?: KeyCaps;
}): { ok: true; message: string } | { ok: false; reason: string } {
  if (!Number.isFinite(p.timestamp) || Math.abs(p.now - p.timestamp) > KEY_MAX_AGE_MS) {
    return { ok: false, reason: "timestamp_out_of_range" };
  }
  const message = apiKeyMessage(p);
  if (!verifyWalletSignature(p.wallet, message, p.signature)) return { ok: false, reason: "bad_signature" };
  return { ok: true, message };
}
