import type { Db } from "@garuda/db";
import { ServiceError } from "../service.js";

/** Public handle. Lowercase, 2–20 characters, letters, digits, underscore. */
export const HANDLE_RE = /^[a-z0-9_]{2,20}$/;

export interface TraderProfile {
  handle: string;
  wallet: string;
  fid: number | null;
  updatedAt: number;
}

/** What a public page is allowed to say about a profile. The wallet stays on the server. */
export interface PublicHandle {
  handle: string;
  fid: number | null;
  updatedAt: number;
}

export const toPublicHandle = (p: TraderProfile): PublicHandle => ({ handle: p.handle, fid: p.fid, updatedAt: p.updatedAt });

export function normalizeHandle(raw: string): string {
  const handle = raw.trim().toLowerCase();
  if (!HANDLE_RE.test(handle)) throw new ServiceError(400, "invalid_handle", "Use 2–20 letters, numbers, or underscores");
  return handle;
}

export interface TraderStore {
  getByHandle(handle: string): Promise<TraderProfile | undefined>;
  getByWallet(wallet: string): Promise<TraderProfile | undefined>;
  /** Replace this wallet's handle. 409 when another wallet already has it. */
  put(profile: TraderProfile): Promise<TraderProfile>;
}

export class InMemoryTraderStore implements TraderStore {
  private byHandle = new Map<string, TraderProfile>();
  private byWallet = new Map<string, string>();

  async getByHandle(handle: string) {
    const row = this.byHandle.get(handle);
    return row && { ...row };
  }

  async getByWallet(wallet: string) {
    const handle = this.byWallet.get(wallet);
    return handle ? this.getByHandle(handle) : undefined;
  }

  async put(profile: TraderProfile) {
    const taken = this.byHandle.get(profile.handle);
    if (taken && taken.wallet !== profile.wallet) throw new ServiceError(409, "handle_taken", "That handle is taken");
    const prev = this.byWallet.get(profile.wallet);
    if (prev && prev !== profile.handle) this.byHandle.delete(prev);
    const row = { ...profile };
    this.byHandle.set(row.handle, row);
    this.byWallet.set(row.wallet, row.handle);
    return { ...row };
  }
}

export class PgTraderStore implements TraderStore {
  constructor(private readonly db: Db) {}

  private row(r: { handle: string; wallet: string; fid: string | number | null; updated_at: string | number }): TraderProfile {
    return {
      handle: r.handle,
      wallet: r.wallet,
      fid: r.fid === null || r.fid === undefined ? null : Number(r.fid),
      updatedAt: Number(r.updated_at),
    };
  }

  async getByHandle(handle: string) {
    const r = (await this.db.query<{ handle: string; wallet: string; fid: string | number | null; updated_at: string | number }>("SELECT handle, wallet, fid, updated_at FROM trader_handles WHERE handle = $1", [handle])).rows[0];
    return r && this.row(r);
  }

  async getByWallet(wallet: string) {
    const r = (await this.db.query<{ handle: string; wallet: string; fid: string | number | null; updated_at: string | number }>("SELECT handle, wallet, fid, updated_at FROM trader_handles WHERE wallet = $1", [wallet])).rows[0];
    return r && this.row(r);
  }

  async put(profile: TraderProfile) {
    return this.db.tx(async (q) => {
      const taken = (await q.query<{ wallet: string }>("SELECT wallet FROM trader_handles WHERE handle = $1", [profile.handle])).rows[0];
      if (taken && taken.wallet !== profile.wallet) throw new ServiceError(409, "handle_taken", "That handle is taken");
      await q.query("DELETE FROM trader_handles WHERE wallet = $1", [profile.wallet]);
      await q.query("INSERT INTO trader_handles (handle, wallet, fid, updated_at) VALUES ($1, $2, $3, $4)", [profile.handle, profile.wallet, profile.fid, profile.updatedAt]);
      return { ...profile };
    });
  }
}
