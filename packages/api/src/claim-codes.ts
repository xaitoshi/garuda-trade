import { createHash, randomBytes } from "node:crypto";
import type { Db } from "@garuda/db";
import { TIERS } from "@garuda/risk-engine";
import type { ChallengeService } from "./service.js";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type ClaimCodeStatus = "unused" | "claimed" | "expired" | "revoked";

export interface ClaimRedemption {
  id: string;
  wallet: string;
  challengeId: string;
  createdAt: number;
}

export interface ClaimCode {
  code: string;
  label?: string;
  note?: string;
  maxUses: number;
  uses: number;
  expiresAt?: number;
  revokedAt?: number;
  createdAt: number;
  createdBy: string;
  redemptions: ClaimRedemption[];
}

export interface ClaimCodeView {
  code: string;
  label?: string;
  note?: string;
  maxUses: number;
  uses: number;
  expiresAt?: number;
  revokedAt?: number;
  createdAt: number;
  createdBy: string;
  status: ClaimCodeStatus;
  /** Truncated. The full wallet stays in the store for the unique constraint. */
  claimers: { wallet: string; challengeId: string; createdAt: number }[];
}

export function truncateWallet(wallet: string): string {
  if (wallet.length < 10) return "••••";
  return `${wallet.slice(0, 4)}…${wallet.slice(-4)}`;
}

export function claimCodeStatus(row: ClaimCode, now: number): ClaimCodeStatus {
  if (row.revokedAt) return "revoked";
  if (row.expiresAt !== undefined && row.expiresAt <= now && row.uses < row.maxUses) return "expired";
  if (row.uses > 0) return "claimed";
  return "unused";
}

export function toClaimCodeView(row: ClaimCode, now: number): ClaimCodeView {
  return {
    code: row.code,
    label: row.label,
    note: row.note,
    maxUses: row.maxUses,
    uses: row.uses,
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    createdAt: row.createdAt,
    createdBy: row.createdBy,
    status: claimCodeStatus(row, now),
    claimers: row.redemptions.map((r) => ({ wallet: truncateWallet(r.wallet), challengeId: r.challengeId, createdAt: r.createdAt })),
  };
}

export interface ClaimStore {
  insert(rows: ClaimCode[]): Promise<void>;
  list(): Promise<ClaimCode[]>;
  get(code: string): Promise<ClaimCode | undefined>;
  /** Serialise work for one code. The function sees the current row and may mutate it. */
  withCode<T>(code: string, fn: (row: ClaimCode | undefined) => Promise<T>): Promise<T>;
  save(row: ClaimCode): Promise<void>;
}

export class InMemoryClaimStore implements ClaimStore {
  private rows = new Map<string, ClaimCode>();
  private chains = new Map<string, Promise<unknown>>();

  async insert(rows: ClaimCode[]) {
    for (const r of rows) this.rows.set(r.code, r);
  }
  async list() {
    return [...this.rows.values()].sort((a, b) => b.createdAt - a.createdAt || a.code.localeCompare(b.code));
  }
  async get(code: string) {
    const row = this.rows.get(code);
    return row ? structuredClone(row) : undefined;
  }
  async save(row: ClaimCode) {
    this.rows.set(row.code, structuredClone(row));
  }
  withCode<T>(code: string, fn: (row: ClaimCode | undefined) => Promise<T>): Promise<T> {
    const prev = this.chains.get(code) ?? Promise.resolve();
    const run = prev.then(() => fn(this.rows.get(code)), () => fn(this.rows.get(code)));
    this.chains.set(code, run.then(() => undefined, () => undefined));
    return run;
  }
}

function newCode(bytes = randomBytes(8)): string {
  let out = "SQ";
  for (const b of bytes) out += ALPHABET[b % ALPHABET.length];
  return out.slice(0, 10);
}

export function challengeIdForClaim(code: string, wallet: string): string {
  return `clm_${createHash("sha256").update(`${code}:${wallet}`).digest("hex").slice(0, 20)}`;
}

export class ClaimCodeService {
  constructor(
    private readonly store: ClaimStore,
    private readonly challenges: ChallengeService,
    private readonly now: () => number = Date.now,
  ) {}

  async generate(input: { count?: number; maxUses?: number; expiresAt?: number; label?: string; note?: string; actor: string }): Promise<ClaimCodeView[]> {
    const count = input.count ?? 1;
    if (!Number.isInteger(count) || count < 1 || count > 50) throw new ClaimError(400, "bad_count", "count must be 1 to 50");
    const maxUses = input.maxUses ?? 1;
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 1_000) throw new ClaimError(400, "bad_max_uses", "maxUses must be 1 to 1000");
    const now = this.now();
    if (input.expiresAt !== undefined && input.expiresAt <= now) throw new ClaimError(400, "bad_expiry", "expiresAt must be in the future");
    const rows: ClaimCode[] = [];
    const seen = new Set((await this.store.list()).map((r) => r.code));
    while (rows.length < count) {
      const code = newCode();
      if (seen.has(code)) continue;
      seen.add(code);
      rows.push({
        code,
        ...(input.label?.trim() ? { label: input.label.trim().slice(0, 80) } : {}),
        ...(input.note?.trim() ? { note: input.note.trim().slice(0, 280) } : {}),
        maxUses,
        uses: 0,
        ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
        createdAt: now,
        createdBy: input.actor,
        redemptions: [],
      });
    }
    await this.store.insert(rows);
    return rows.map((r) => toClaimCodeView(r, now));
  }

  async list(): Promise<ClaimCodeView[]> {
    const now = this.now();
    return (await this.store.list()).map((r) => toClaimCodeView(r, now));
  }

  async revoke(code: string): Promise<ClaimCodeView> {
    const now = this.now();
    return this.store.withCode(code, async (row) => {
      if (!row) throw new ClaimError(404, "code_not_found", "No claim code with that id");
      if (!row.revokedAt) {
        row.revokedAt = now;
        await this.store.save(row);
      }
      return toClaimCodeView(row, now);
    });
  }

  csv(): Promise<string> {
    return this.list().then((rows) => {
      const header = "code,status,uses,maxUses,expiresAt,label,createdAt";
      const lines = rows.map((r) => [r.code, r.status, r.uses, r.maxUses, r.expiresAt ?? "", csvCell(r.label ?? ""), r.createdAt].join(","));
      return [header, ...lines].join("\n") + "\n";
    });
  }

  /** Public check. Does not say who redeemed it. */
  async lookup(code: string): Promise<{ code: string; status: ClaimCodeStatus; tier: "squire"; accountSize: number; expiresAt?: number }> {
    const row = await this.store.get(normalise(code));
    if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid");
    const status = claimCodeStatus(row, this.now());
    return { code: row.code, status, tier: "squire", accountSize: TIERS.squire.accountSize, ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt } : {}) };
  }

  /**
   * Validate only (checkout "Have a code?"). Same checks and errors as redeem, in the same order, and writes nothing.
   * Codes are Squire only: any other tier is refused.
   */
  async check(code: string, wallet: string, tier?: string): Promise<{ code: string; valid: true; tier: "squire"; accountSize: number; priceUsd: 0; expiresAt?: number }> {
    assertSquireTier(tier);
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    const row = await this.store.get(key);
    assertRedeemable(row, wallet, this.now());
    return { code: row.code, valid: true, tier: "squire", accountSize: TIERS.squire.accountSize, priceUsd: 0, ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt } : {}) };
  }

  async redeem(code: string, wallet: string, knight?: string, tier?: string): Promise<{ state: Awaited<ReturnType<ChallengeService["create"]>>; replayed: boolean }> {
    assertSquireTier(tier);
    const key = normalise(code);
    if (!key) throw new ClaimError(400, "code_required", "Enter a code");
    return this.store.withCode(key, async (row) => {
      const now = this.now();
      assertRedeemable(row, wallet, now);
      const id = challengeIdForClaim(row.code, wallet);
      const state = await this.challenges.create(
        { tier: "squire", stage: "evaluation", wallet, knight: knight?.trim() || "Squire" },
        { id, claimCode: row.code },
      );
      row.uses += 1;
      row.redemptions.push({ id: `rdm_${id}`, wallet, challengeId: state.id, createdAt: now });
      await this.store.save(row);
      return { state, replayed: false };
    });
  }

  counts(now = this.now()): Promise<{ issued: number; unused: number; claimed: number; expired: number; revoked: number }> {
    return this.store.list().then((rows) => {
      const counts = { issued: rows.length, unused: 0, claimed: 0, expired: 0, revoked: 0 };
      for (const r of rows) counts[claimCodeStatus(r, now)] += 1;
      return counts;
    });
  }
}

/** Claim codes open Squire evaluations only. An omitted tier means Squire (the /claim page sends none). */
function assertSquireTier(tier: string | undefined): void {
  if (tier !== undefined && tier !== "squire") throw new ClaimError(400, "code_squire_only", "Codes only work for the Squire challenge");
}

/** The redeem gates, shared by redeem and the validate-only check. Fails closed on revoked and expired codes. */
function assertRedeemable(row: ClaimCode | undefined, wallet: string, now: number): asserts row is ClaimCode {
  if (!row) throw new ClaimError(404, "code_not_found", "That code is not valid");
  if (row.revokedAt) throw new ClaimError(410, "code_revoked", "This code has been revoked");
  if (row.redemptions.some((r) => r.wallet === wallet)) throw new ClaimError(409, "code_already_redeemed", "This wallet already redeemed that code");
  if (row.expiresAt !== undefined && row.expiresAt <= now) throw new ClaimError(410, "code_expired", "This code has expired");
  if (row.uses >= row.maxUses) throw new ClaimError(409, "code_exhausted", "This code has already been used");
}

export class ClaimError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function normalise(code: string): string {
  return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function csvCell(value: string): string {
  return /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

type Row = Record<string, unknown>;

/** Postgres / pg-mem. The per-code promise chain plus a unique (code, wallet) index. */
export class PgClaimStore implements ClaimStore {
  private chains = new Map<string, Promise<unknown>>();
  constructor(private readonly db: Db) {}

  async insert(rows: ClaimCode[]) {
    await this.db.tx(async (q) => {
      for (const r of rows) {
        await q.query(
          `INSERT INTO claim_codes (code, label, note, max_uses, uses, expires_at, revoked_at, created_at, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [r.code, r.label ?? null, r.note ?? null, r.maxUses, r.uses, r.expiresAt ?? null, r.revokedAt ?? null, r.createdAt, r.createdBy],
        );
      }
    });
  }

  async list() {
    const rows = (await this.db.query<Row>("SELECT * FROM claim_codes ORDER BY created_at DESC, code")).rows;
    const redemptions = (await this.db.query<Row>("SELECT * FROM claim_redemptions ORDER BY created_at")).rows;
    return rows.map((r) => this.hydrate(r, redemptions.filter((d) => d.code === r.code)));
  }

  async get(code: string) {
    const row = (await this.db.query<Row>("SELECT * FROM claim_codes WHERE code = $1", [code])).rows[0];
    if (!row) return undefined;
    const redemptions = (await this.db.query<Row>("SELECT * FROM claim_redemptions WHERE code = $1 ORDER BY created_at", [code])).rows;
    return this.hydrate(row, redemptions);
  }

  async save(row: ClaimCode) {
    await this.db.tx(async (q) => {
      await q.query(
        `UPDATE claim_codes SET label = $2, note = $3, max_uses = $4, uses = $5, expires_at = $6, revoked_at = $7 WHERE code = $1`,
        [row.code, row.label ?? null, row.note ?? null, row.maxUses, row.uses, row.expiresAt ?? null, row.revokedAt ?? null],
      );
      for (const r of row.redemptions) {
        await q.query(
          `INSERT INTO claim_redemptions (id, code, wallet, challenge_id, created_at) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (id) DO NOTHING`,
          [r.id, row.code, r.wallet, r.challengeId, r.createdAt],
        );
      }
    });
  }

  withCode<T>(code: string, fn: (row: ClaimCode | undefined) => Promise<T>): Promise<T> {
    const prev = this.chains.get(code) ?? Promise.resolve();
    const run = prev.then(async () => fn(await this.get(code)));
    this.chains.set(code, run.then(() => undefined, () => undefined));
    return run;
  }

  private hydrate(row: Row, redemptions: Row[]): ClaimCode {
    const num = (v: unknown) => (v === null || v === undefined ? undefined : Number(v));
    return {
      code: String(row.code),
      ...(row.label ? { label: String(row.label) } : {}),
      ...(row.note ? { note: String(row.note) } : {}),
      maxUses: Number(row.max_uses),
      uses: Number(row.uses),
      ...(num(row.expires_at) !== undefined ? { expiresAt: num(row.expires_at) } : {}),
      ...(num(row.revoked_at) !== undefined ? { revokedAt: num(row.revoked_at) } : {}),
      createdAt: Number(row.created_at),
      createdBy: String(row.created_by),
      redemptions: redemptions.map((r) => ({
        id: String(r.id),
        wallet: String(r.wallet),
        challengeId: String(r.challenge_id),
        createdAt: Number(r.created_at),
      })),
    };
  }
}
