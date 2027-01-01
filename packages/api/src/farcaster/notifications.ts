import { parseWebhookEvent, verifyAppKeyWithNeynar } from "@farcaster/miniapp-node";
import type { Db } from "@garuda/db";
import { ServiceError } from "../service.js";

export interface NotificationToken {
  fid: number;
  token: string;
  url: string;
  /** Hub-checked app fid. Null when only the signature was verified. */
  appFid: number | null;
  enabled: boolean;
  updatedAt: number;
}

export interface NotificationStore {
  upsert(row: NotificationToken): Promise<void>;
  disableFid(fid: number, updatedAt: number): Promise<void>;
  get(fid: number, token: string): Promise<NotificationToken | undefined>;
}

export class InMemoryNotificationStore implements NotificationStore {
  private rows = new Map<string, NotificationToken>();
  private key(fid: number, token: string) {
    return `${fid}\n${token}`;
  }
  async upsert(row: NotificationToken) {
    this.rows.set(this.key(row.fid, row.token), { ...row });
  }
  async disableFid(fid: number, updatedAt: number) {
    for (const row of this.rows.values()) {
      if (row.fid === fid) {
        row.enabled = false;
        row.updatedAt = updatedAt;
      }
    }
  }
  async get(fid: number, token: string) {
    const row = this.rows.get(this.key(fid, token));
    return row && { ...row };
  }
}

export class PgNotificationStore implements NotificationStore {
  constructor(private readonly db: Db) {}

  async upsert(row: NotificationToken) {
    await this.db.tx(async (q) => {
      await q.query("DELETE FROM farcaster_notification_tokens WHERE fid = $1 AND token = $2", [row.fid, row.token]);
      await q.query(
        "INSERT INTO farcaster_notification_tokens (fid, token, url, app_fid, enabled, updated_at) VALUES ($1, $2, $3, $4, $5, $6)",
        [row.fid, row.token, row.url, row.appFid, row.enabled, row.updatedAt],
      );
    });
  }

  async disableFid(fid: number, updatedAt: number) {
    await this.db.query("UPDATE farcaster_notification_tokens SET enabled = false, updated_at = $2 WHERE fid = $1", [fid, updatedAt]);
  }

  async get(fid: number, token: string) {
    const r = (
      await this.db.query<{ fid: string | number; token: string; url: string; app_fid: string | number | null; enabled: boolean; updated_at: string | number }>(
        "SELECT fid, token, url, app_fid, enabled, updated_at FROM farcaster_notification_tokens WHERE fid = $1 AND token = $2",
        [fid, token],
      )
    ).rows[0];
    if (!r) return undefined;
    return {
      fid: Number(r.fid),
      token: r.token,
      url: r.url,
      appFid: r.app_fid === null || r.app_fid === undefined ? null : Number(r.app_fid),
      enabled: Boolean(r.enabled),
      updatedAt: Number(r.updated_at),
    };
  }
}

type WebhookEvent = { event: string; notificationDetails?: { url: string; token: string } };

/** Signature is always checked. The app key is checked against a hub only when NEYNAR_API_KEY is set. */
async function verifyAppKey(fid: number, appKey: string): Promise<{ valid: boolean; appFid: number }> {
  if (!process.env.NEYNAR_API_KEY?.trim()) return { valid: true, appFid: 0 };
  try {
    const checked = await verifyAppKeyWithNeynar(fid, appKey);
    return checked.valid ? { valid: true, appFid: checked.appFid } : { valid: false, appFid: 0 };
  } catch (e) {
    if (e instanceof Error && e.message.includes("NEYNAR_API_KEY")) return { valid: true, appFid: 0 };
    throw e;
  }
}

/** Accept one Farcaster mini app webhook. Stores or invalidates a token. Does not send a notification. */
export async function acceptWebhook(raw: unknown, store: NotificationStore, now: number): Promise<void> {
  let parsed: { fid: number; appFid: number; event: WebhookEvent };
  try {
    parsed = (await parseWebhookEvent(raw as never, verifyAppKey)) as { fid: number; appFid: number; event: WebhookEvent };
  } catch (e) {
    const name = e instanceof Error ? e.name : "";
    if (name.endsWith("InvalidEventDataError")) throw new ServiceError(400, "invalid_event", "Webhook event was not accepted");
    if (name.endsWith("InvalidDataError") || name.endsWith("InvalidAppKeyError")) throw new ServiceError(401, "invalid_signature", "Webhook signature was not accepted");
    if (name.endsWith("VerifyAppKeyError")) throw new ServiceError(503, "webhook_verify_unavailable", "Could not verify the app key");
    throw e;
  }
  const { fid, appFid, event } = parsed;
  const checked = appFid > 0 ? appFid : null;
  if (event.event === "miniapp_removed" || event.event === "notifications_disabled") {
    await store.disableFid(fid, now);
    return;
  }
  const details = event.notificationDetails;
  if ((event.event === "miniapp_added" || event.event === "notifications_enabled") && details?.token && details.url) {
    await store.upsert({ fid, token: details.token, url: details.url, appFid: checked, enabled: true, updatedAt: now });
  }
}
