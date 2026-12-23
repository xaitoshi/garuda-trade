import type { Db } from "@garuda/db";
import { normalizeEmail } from "./early.js";
import { ServiceError } from "./service.js";

/**
 * Wallet-linked contact email (docs/prd/wallet-profile-email.md).
 * Stored lowercased. No inbox verification. Public Social and leaderboard routes never read this.
 */

export interface WalletProfileRow {
  wallet: string;
  email: string | null;
  emailUpdatedAt: number | null;
  emailPromptDismissedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface WalletProfileView {
  email: string | null;
  promptDismissed: boolean;
  emailUpdatedAt: number | null;
}

export class WalletEmailTakenError extends Error {
  constructor() {
    super("email_taken");
  }
}

export interface WalletProfileStore {
  get(wallet: string): Promise<WalletProfileRow | undefined>;
  put(row: WalletProfileRow): Promise<void>;
  byEmail(email: string): Promise<WalletProfileRow | undefined>;
}

export class MemoryWalletProfileStore implements WalletProfileStore {
  rows = new Map<string, WalletProfileRow>();

  async get(wallet: string) {
    const r = this.rows.get(wallet);
    return r && { ...r };
  }

  async put(row: WalletProfileRow) {
    if (row.email) {
      for (const other of this.rows.values()) {
        if (other.wallet !== row.wallet && other.email === row.email) throw new WalletEmailTakenError();
      }
    }
    this.rows.set(row.wallet, { ...row });
  }

  async byEmail(email: string) {
    const want = email.trim().toLowerCase();
    for (const r of this.rows.values()) if (r.email === want) return { ...r };
  }
}

const COLS = "wallet, email, email_updated_at, email_prompt_dismissed_at, created_at, updated_at";

function numOrNull(v: unknown) {
  return v === null || v === undefined ? null : Number(v);
}

function fromRaw(r: Record<string, unknown>): WalletProfileRow {
  return {
    wallet: String(r.wallet),
    email: r.email === null || r.email === undefined ? null : String(r.email),
    emailUpdatedAt: numOrNull(r.email_updated_at),
    emailPromptDismissedAt: numOrNull(r.email_prompt_dismissed_at),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function isUniqueViolation(e: unknown) {
  const m = `${(e as Error).message ?? ""} ${(e as { constraint?: string }).constraint ?? ""} ${(e as { detail?: string }).detail ?? ""}`;
  return /unique|duplicate/i.test(m);
}

export class PgWalletProfileStore implements WalletProfileStore {
  constructor(private readonly db: Db) {}

  async get(wallet: string) {
    const r = (await this.db.query<Record<string, unknown>>(`SELECT ${COLS} FROM wallet_profiles WHERE wallet = $1`, [wallet])).rows[0];
    return r && fromRaw(r);
  }

  async put(row: WalletProfileRow) {
    try {
      const n = await this.db.query(
        `UPDATE wallet_profiles SET email = $2, email_updated_at = $3, email_prompt_dismissed_at = $4, updated_at = $5 WHERE wallet = $1`,
        [row.wallet, row.email, row.emailUpdatedAt, row.emailPromptDismissedAt, row.updatedAt],
      );
      if (!n.rowCount) {
        await this.db.query(
          `INSERT INTO wallet_profiles (${COLS}) VALUES ($1, $2, $3, $4, $5, $6)`,
          [row.wallet, row.email, row.emailUpdatedAt, row.emailPromptDismissedAt, row.createdAt, row.updatedAt],
        );
      }
    } catch (e) {
      if (isUniqueViolation(e)) throw new WalletEmailTakenError();
      throw e;
    }
  }

  async byEmail(email: string) {
    const r = (await this.db.query<Record<string, unknown>>(`SELECT ${COLS} FROM wallet_profiles WHERE lower(email) = $1`, [email.trim().toLowerCase()])).rows[0];
    return r && fromRaw(r);
  }
}

export interface EarlyEmailLookup {
  byWallet(wallet: string): Promise<{ email: string } | undefined>;
}

export class WalletProfileService {
  constructor(
    private readonly store: WalletProfileStore,
    private readonly now: () => number = Date.now,
    private readonly early?: EarlyEmailLookup,
  ) {}

  async get(wallet: string): Promise<WalletProfileView> {
    const row = await this.ensure(wallet);
    return viewOf(row);
  }

  async save(wallet: string, raw: string | null): Promise<WalletProfileView> {
    const row = await this.ensure(wallet);
    const t = this.now();
    let email: string | null = null;
    if (raw !== null && raw.trim() !== "") {
      const next = normalizeEmail(raw);
      if (!next) throw new ServiceError(400, "invalid_email", "Enter a valid email address");
      const taken = await this.store.byEmail(next);
      if (taken && taken.wallet !== wallet) throw new ServiceError(409, "email_taken", "That email is already tied to another wallet");
      email = next;
    }
    const next: WalletProfileRow = { ...row, email, emailUpdatedAt: t, updatedAt: t };
    try {
      await this.store.put(next);
    } catch (e) {
      if (e instanceof WalletEmailTakenError) throw new ServiceError(409, "email_taken", "That email is already tied to another wallet");
      throw e;
    }
    return viewOf(next);
  }

  async dismiss(wallet: string): Promise<WalletProfileView> {
    const row = await this.ensure(wallet);
    if (row.emailPromptDismissedAt !== null) return viewOf(row);
    const t = this.now();
    const next: WalletProfileRow = { ...row, emailPromptDismissedAt: t, updatedAt: t };
    await this.store.put(next);
    return viewOf(next);
  }

  /** Load the row, creating it when needed, and copy an early-claim email if this wallet still has none. */
  private async ensure(wallet: string): Promise<WalletProfileRow> {
    const t = this.now();
    let row = await this.store.get(wallet);
    if (!row) {
      row = { wallet, email: null, emailUpdatedAt: null, emailPromptDismissedAt: null, createdAt: t, updatedAt: t };
      await this.store.put(row);
    }
    if (!row.email && this.early) {
      const claim = await this.early.byWallet(wallet);
      const copied = claim ? normalizeEmail(claim.email) : undefined;
      if (copied) {
        const taken = await this.store.byEmail(copied);
        if (!taken || taken.wallet === wallet) {
          const next = { ...row, email: copied, emailUpdatedAt: t, updatedAt: t };
          try {
            await this.store.put(next);
            row = next;
          } catch (e) {
            if (!(e instanceof WalletEmailTakenError)) throw e;
          }
        }
      }
    }
    return (await this.store.get(wallet)) ?? row;
  }
}

function viewOf(row: WalletProfileRow): WalletProfileView {
  return {
    email: row.email,
    promptDismissed: row.emailPromptDismissedAt !== null,
    emailUpdatedAt: row.emailUpdatedAt,
  };
}
