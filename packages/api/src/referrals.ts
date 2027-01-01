import { randomBytes } from "node:crypto";
import type { Db } from "@garuda/db";
import { parseWallet } from "./auth.js";
import { ServiceError } from "./service.js";

/** Standard referral rate until an admin changes `referral_settings.default_rate_bps`. 1,000 bps = 10%. */
export const DEFAULT_RATE_BPS = 1000;
const RATE_KEY = "default_rate_bps";
const CODE_RE = /^[A-Z0-9]{4,16}$/;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type CommissionStatus = "pending" | "paid";

export interface ReferralCode {
  code: string;
  wallet: string;
  createdAt: number;
}

/** A code an admin renamed away from. It does not resolve, and it cannot be claimed again. */
export interface RetiredCode {
  code: string;
  wallet: string;
  retiredAt: number;
  replacedBy: string;
}

export interface Attribution {
  wallet: string;
  code: string;
  referrerWallet: string;
  capturedAt?: number;
  boundAt: number;
}

export interface Commission {
  id: string;
  orderId: string;
  referrerWallet: string;
  referredWallet: string;
  code: string;
  orderKind: string;
  amountUsd: number;
  rateBps: number;
  commissionUsd: number;
  status: CommissionStatus;
  paidTx?: string;
  paidAt?: number;
  createdAt: number;
}

export interface AffiliateRate {
  wallet: string;
  rateBps: number;
  updatedAt: number;
}

export interface ReferralStore {
  getSetting(key: string): Promise<string | undefined>;
  setSetting(key: string, value: string): Promise<void>;
  getCode(code: string): Promise<ReferralCode | undefined>;
  getCodeByWallet(wallet: string): Promise<ReferralCode | undefined>;
  /** False when the code, the wallet, or a retired code is already taken. */
  insertCode(row: ReferralCode): Promise<boolean>;
  isRetired(code: string): Promise<boolean>;
  listRetired(): Promise<RetiredCode[]>;
  /**
   * Replace this wallet's live code with `to` and retire `from` in the same step.
   * `from` must still be the live code. Nothing is written when the result is not `ok`.
   */
  renameCode(wallet: string, from: string, to: string, at: number): Promise<"ok" | "missing" | "taken" | "retired">;
  /** Clicks on the live code and on every code retired for this wallet. */
  countClicksForWallet(wallet: string): Promise<number>;
  /** Signups whose referrer is this wallet, whichever code they used. */
  countSignupsForWallet(wallet: string): Promise<number>;
  /** False when this visitor already clicked this code. */
  insertClick(id: string, code: string, visitorId: string, at: number): Promise<boolean>;
  countClicks(code: string): Promise<number>;
  getAttribution(wallet: string): Promise<Attribution | undefined>;
  /** False when this wallet is already attributed. */
  insertAttribution(row: Attribution): Promise<boolean>;
  countSignups(code: string): Promise<number>;
  /** Admin directory: every referral code, and the signups bound to each referrer wallet. */
  listCodes(): Promise<ReferralCode[]>;
  referredCounts(): Promise<Map<string, number>>;
  getRate(wallet: string): Promise<number | undefined>;
  setRate(wallet: string, rateBps: number, at: number): Promise<void>;
  deleteRate(wallet: string): Promise<void>;
  listRates(): Promise<AffiliateRate[]>;
  /** False when this order already has a commission row. */
  insertCommission(row: Commission): Promise<boolean>;
  getCommission(id: string): Promise<Commission | undefined>;
  getCommissionByOrder(orderId: string): Promise<Commission | undefined>;
  saveCommission(row: Commission): Promise<void>;
  listCommissions(): Promise<Commission[]>;
  commissionsForReferrer(wallet: string): Promise<Commission[]>;
}

const dup = (e: unknown) => /unique|duplicate/i.test((e as Error).message ?? "");

export function normalizeCode(raw: string | undefined): string | undefined {
  const code = (raw ?? "").trim().toUpperCase();
  return CODE_RE.test(code) ? code : undefined;
}

/** USD commission from a purchase amount and a rate in basis points. $39 at 1000 bps is $3.90. */
export function commissionUsd(amountUsd: number, rateBps: number): number {
  if (!Number.isFinite(amountUsd) || amountUsd < 0 || !Number.isInteger(rateBps)) return 0;
  return Math.round(amountUsd * rateBps) / 10_000;
}

function generateCode(): string {
  const bytes = randomBytes(8);
  return [...bytes].map((b) => ALPHABET[b % ALPHABET.length]).join("");
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export class MemoryReferralStore implements ReferralStore {
  settings = new Map<string, string>([[RATE_KEY, String(DEFAULT_RATE_BPS)]]);
  codes = new Map<string, ReferralCode>();
  byWallet = new Map<string, string>();
  retired = new Map<string, RetiredCode>();
  clicks = new Set<string>();
  clickCounts = new Map<string, number>();
  attributions = new Map<string, Attribution>();
  signups = new Map<string, number>();
  rates = new Map<string, AffiliateRate>();
  commissions = new Map<string, Commission>();
  byOrder = new Map<string, string>();

  async getSetting(key: string) {
    return this.settings.get(key);
  }
  async setSetting(key: string, value: string) {
    this.settings.set(key, value);
  }
  async getCode(code: string) {
    const row = this.codes.get(code);
    return row && { ...row };
  }
  async getCodeByWallet(wallet: string) {
    const code = this.byWallet.get(wallet);
    return code ? this.getCode(code) : undefined;
  }
  async insertCode(row: ReferralCode) {
    if (this.codes.has(row.code) || this.byWallet.has(row.wallet) || this.retired.has(row.code)) return false;
    this.codes.set(row.code, { ...row });
    this.byWallet.set(row.wallet, row.code);
    return true;
  }
  async isRetired(code: string) {
    return this.retired.has(code);
  }
  async listRetired() {
    return [...this.retired.values()].sort((a, b) => b.retiredAt - a.retiredAt || a.code.localeCompare(b.code)).map((r) => ({ ...r }));
  }
  async renameCode(wallet: string, from: string, to: string, at: number) {
    const current = this.byWallet.get(wallet);
    if (current !== from || !this.codes.has(from)) return "missing" as const;
    if (this.codes.has(to)) return "taken" as const;
    if (this.retired.has(to)) return "retired" as const;
    const row = this.codes.get(from)!;
    this.codes.delete(from);
    const next = { ...row, code: to };
    this.codes.set(to, next);
    this.byWallet.set(wallet, to);
    this.retired.set(from, { code: from, wallet, retiredAt: at, replacedBy: to });
    return "ok" as const;
  }
  async countClicksForWallet(wallet: string) {
    const codes = new Set<string>();
    const live = this.byWallet.get(wallet);
    if (live) codes.add(live);
    for (const r of this.retired.values()) if (r.wallet === wallet) codes.add(r.code);
    let n = 0;
    for (const code of codes) n += this.clickCounts.get(code) ?? 0;
    return n;
  }
  async countSignupsForWallet(wallet: string) {
    let n = 0;
    for (const a of this.attributions.values()) if (a.referrerWallet === wallet) n += 1;
    return n;
  }
  async insertClick(id: string, code: string, visitorId: string) {
    const key = `${code}:${visitorId}`;
    if (this.clicks.has(key)) return false;
    this.clicks.add(key);
    void id;
    this.clickCounts.set(code, (this.clickCounts.get(code) ?? 0) + 1);
    return true;
  }
  async countClicks(code: string) {
    return this.clickCounts.get(code) ?? 0;
  }
  async getAttribution(wallet: string) {
    const row = this.attributions.get(wallet);
    return row && { ...row };
  }
  async insertAttribution(row: Attribution) {
    if (this.attributions.has(row.wallet)) return false;
    this.attributions.set(row.wallet, { ...row });
    this.signups.set(row.code, (this.signups.get(row.code) ?? 0) + 1);
    return true;
  }
  async countSignups(code: string) {
    return this.signups.get(code) ?? 0;
  }
  async listCodes() {
    return [...this.codes.values()].map((r) => ({ ...r }));
  }
  async referredCounts() {
    const out = new Map<string, number>();
    for (const a of this.attributions.values()) out.set(a.referrerWallet, (out.get(a.referrerWallet) ?? 0) + 1);
    return out;
  }
  async getRate(wallet: string) {
    return this.rates.get(wallet)?.rateBps;
  }
  async setRate(wallet: string, rateBps: number, at: number) {
    this.rates.set(wallet, { wallet, rateBps, updatedAt: at });
  }
  async deleteRate(wallet: string) {
    this.rates.delete(wallet);
  }
  async listRates() {
    return [...this.rates.values()].map((r) => ({ ...r }));
  }
  async insertCommission(row: Commission) {
    if (this.byOrder.has(row.orderId)) return false;
    this.commissions.set(row.id, { ...row });
    this.byOrder.set(row.orderId, row.id);
    return true;
  }
  async getCommission(id: string) {
    const row = this.commissions.get(id);
    return row && { ...row };
  }
  async getCommissionByOrder(orderId: string) {
    const id = this.byOrder.get(orderId);
    return id ? this.getCommission(id) : undefined;
  }
  async saveCommission(row: Commission) {
    this.commissions.set(row.id, { ...row });
    this.byOrder.set(row.orderId, row.id);
  }
  async listCommissions() {
    return [...this.commissions.values()].sort((a, b) => b.createdAt - a.createdAt).map((r) => ({ ...r }));
  }
  async commissionsForReferrer(wallet: string) {
    return [...this.commissions.values()].filter((r) => r.referrerWallet === wallet).map((r) => ({ ...r }));
  }
}

function num(v: unknown): number {
  return typeof v === "number" ? v : Number(v);
}

function commissionFrom(r: Record<string, unknown>): Commission {
  return {
    id: String(r.id),
    orderId: String(r.order_id),
    referrerWallet: String(r.referrer_wallet),
    referredWallet: String(r.referred_wallet),
    code: String(r.code),
    orderKind: String(r.order_kind),
    amountUsd: num(r.amount_usd),
    rateBps: num(r.rate_bps),
    commissionUsd: num(r.commission_usd),
    status: String(r.status) as CommissionStatus,
    paidTx: r.paid_tx == null ? undefined : String(r.paid_tx),
    paidAt: r.paid_at == null ? undefined : num(r.paid_at),
    createdAt: num(r.created_at),
  };
}

export class PgReferralStore implements ReferralStore {
  constructor(private readonly db: Db) {}

  async getSetting(key: string) {
    const r = await this.db.query<{ value: string }>("SELECT value FROM referral_settings WHERE key = $1", [key]);
    return r.rows[0]?.value;
  }
  async setSetting(key: string, value: string) {
    await this.db.query(
      `INSERT INTO referral_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = $2`,
      [key, value],
    );
  }
  async getCode(code: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT code, wallet, created_at FROM referral_codes WHERE code = $1", [code]);
    const row = r.rows[0];
    return row ? { code: String(row.code), wallet: String(row.wallet), createdAt: num(row.created_at) } : undefined;
  }
  async getCodeByWallet(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT code, wallet, created_at FROM referral_codes WHERE wallet = $1", [wallet]);
    const row = r.rows[0];
    return row ? { code: String(row.code), wallet: String(row.wallet), createdAt: num(row.created_at) } : undefined;
  }
  async insertCode(row: ReferralCode) {
    if (await this.isRetired(row.code)) return false;
    try {
      await this.db.query("INSERT INTO referral_codes (code, wallet, created_at) VALUES ($1, $2, $3)", [row.code, row.wallet, row.createdAt]);
      return true;
    } catch (e) {
      if (dup(e)) return false;
      throw e;
    }
  }
  async isRetired(code: string) {
    const r = await this.db.query("SELECT 1 FROM retired_referral_codes WHERE code = $1", [code]);
    return r.rows.length > 0;
  }
  async listRetired() {
    const r = await this.db.query<Record<string, unknown>>("SELECT code, wallet, retired_at, replaced_by FROM retired_referral_codes ORDER BY retired_at DESC, code");
    return r.rows.map((row) => ({ code: String(row.code), wallet: String(row.wallet), retiredAt: num(row.retired_at), replacedBy: String(row.replaced_by) }));
  }
  async renameCode(wallet: string, from: string, to: string, at: number) {
    const fail = (reason: "missing" | "taken" | "retired") => Object.assign(new Error(reason), { reason });
    try {
      return await this.db.tx(async (q) => {
        const cur = await q.query<Record<string, unknown>>("SELECT code FROM referral_codes WHERE wallet = $1", [wallet]);
        const row = cur.rows[0];
        if (!row || String(row.code) !== from) throw fail("missing");
        const live = await q.query("SELECT 1 FROM referral_codes WHERE code = $1", [to]);
        if (live.rows.length > 0) throw fail("taken");
        const dead = await q.query("SELECT 1 FROM retired_referral_codes WHERE code = $1", [to]);
        if (dead.rows.length > 0) throw fail("retired");
        await q.query(
          "INSERT INTO retired_referral_codes (code, wallet, retired_at, replaced_by) VALUES ($1, $2, $3, $4)",
          [from, wallet, at, to],
        );
        const updated = await q.query("UPDATE referral_codes SET code = $1 WHERE wallet = $2 AND code = $3", [to, wallet, from]);
        if (updated.rowCount === 0) throw fail("missing");
        return "ok" as const;
      });
    } catch (e) {
      const reason = (e as { reason?: string }).reason;
      if (reason === "missing" || reason === "taken" || reason === "retired") return reason;
      if (dup(e)) return "taken";
      throw e;
    }
  }
  async countClicksForWallet(wallet: string) {
    const r = await this.db.query<{ n: number | string }>(
      `SELECT COUNT(*) AS n FROM referral_clicks
       WHERE code IN (SELECT code FROM referral_codes WHERE wallet = $1)
          OR code IN (SELECT code FROM retired_referral_codes WHERE wallet = $1)`,
      [wallet],
    );
    return num(r.rows[0]?.n ?? 0);
  }
  async countSignupsForWallet(wallet: string) {
    const r = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM referral_attributions WHERE referrer_wallet = $1", [wallet]);
    return num(r.rows[0]?.n ?? 0);
  }
  async insertClick(id: string, code: string, visitorId: string, at: number) {
    try {
      await this.db.query("INSERT INTO referral_clicks (id, code, visitor_id, created_at) VALUES ($1, $2, $3, $4)", [id, code, visitorId, at]);
      return true;
    } catch (e) {
      if (dup(e)) return false;
      throw e;
    }
  }
  async countClicks(code: string) {
    const r = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM referral_clicks WHERE code = $1", [code]);
    return num(r.rows[0]?.n ?? 0);
  }
  async getAttribution(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT wallet, code, referrer_wallet, captured_at, bound_at FROM referral_attributions WHERE wallet = $1", [wallet]);
    const row = r.rows[0];
    return row
      ? { wallet: String(row.wallet), code: String(row.code), referrerWallet: String(row.referrer_wallet), capturedAt: row.captured_at == null ? undefined : num(row.captured_at), boundAt: num(row.bound_at) }
      : undefined;
  }
  async insertAttribution(row: Attribution) {
    try {
      await this.db.query(
        "INSERT INTO referral_attributions (wallet, code, referrer_wallet, captured_at, bound_at) VALUES ($1, $2, $3, $4, $5)",
        [row.wallet, row.code, row.referrerWallet, row.capturedAt ?? null, row.boundAt],
      );
      return true;
    } catch (e) {
      if (dup(e)) return false;
      throw e;
    }
  }
  async countSignups(code: string) {
    const r = await this.db.query<{ n: number | string }>("SELECT COUNT(*) AS n FROM referral_attributions WHERE code = $1", [code]);
    return num(r.rows[0]?.n ?? 0);
  }
  async listCodes() {
    const r = await this.db.query<Record<string, unknown>>("SELECT code, wallet, created_at FROM referral_codes");
    return r.rows.map((row) => ({ code: String(row.code), wallet: String(row.wallet), createdAt: num(row.created_at) }));
  }
  async referredCounts() {
    const r = await this.db.query<Record<string, unknown>>("SELECT referrer_wallet, COUNT(*) AS n FROM referral_attributions GROUP BY referrer_wallet");
    return new Map(r.rows.map((row) => [String(row.referrer_wallet), num(row.n)] as const));
  }
  async getRate(wallet: string) {
    const r = await this.db.query<{ rate_bps: number }>("SELECT rate_bps FROM affiliate_rates WHERE wallet = $1", [wallet]);
    return r.rows[0] ? num(r.rows[0].rate_bps) : undefined;
  }
  async setRate(wallet: string, rateBps: number, at: number) {
    await this.db.query(
      `INSERT INTO affiliate_rates (wallet, rate_bps, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (wallet) DO UPDATE SET rate_bps = $2, updated_at = $3`,
      [wallet, rateBps, at],
    );
  }
  async deleteRate(wallet: string) {
    await this.db.query("DELETE FROM affiliate_rates WHERE wallet = $1", [wallet]);
  }
  async listRates() {
    const r = await this.db.query<Record<string, unknown>>("SELECT wallet, rate_bps, updated_at FROM affiliate_rates ORDER BY updated_at DESC");
    return r.rows.map((row) => ({ wallet: String(row.wallet), rateBps: num(row.rate_bps), updatedAt: num(row.updated_at) }));
  }
  async insertCommission(row: Commission) {
    try {
      await this.db.query(
        `INSERT INTO commission_ledger (id, order_id, referrer_wallet, referred_wallet, code, order_kind, amount_usd, rate_bps, commission_usd, status, paid_tx, paid_at, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [row.id, row.orderId, row.referrerWallet, row.referredWallet, row.code, row.orderKind, row.amountUsd, row.rateBps, row.commissionUsd, row.status, row.paidTx ?? null, row.paidAt ?? null, row.createdAt],
      );
      return true;
    } catch (e) {
      if (dup(e)) return false;
      throw e;
    }
  }
  async getCommission(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM commission_ledger WHERE id = $1", [id]);
    return r.rows[0] ? commissionFrom(r.rows[0]) : undefined;
  }
  async getCommissionByOrder(orderId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM commission_ledger WHERE order_id = $1", [orderId]);
    return r.rows[0] ? commissionFrom(r.rows[0]) : undefined;
  }
  async saveCommission(row: Commission) {
    await this.db.query(
      `UPDATE commission_ledger SET status = $2, paid_tx = $3, paid_at = $4 WHERE id = $1`,
      [row.id, row.status, row.paidTx ?? null, row.paidAt ?? null],
    );
  }
  async listCommissions() {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM commission_ledger ORDER BY created_at DESC");
    return r.rows.map(commissionFrom);
  }
  async commissionsForReferrer(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM commission_ledger WHERE referrer_wallet = $1 ORDER BY created_at DESC", [wallet]);
    return r.rows.map(commissionFrom);
  }
}

export interface ReferralDashboard {
  code: string | null;
  rateBps: number;
  standardRateBps: number;
  affiliate: boolean;
  stats: { clicks: number; signups: number; purchases: number; earnedUsd: number; pendingUsd: number; paidUsd: number };
}

export interface BindResult {
  bound: boolean;
  already?: boolean;
  reason?: "bad_code" | "unknown_code" | "self";
  code?: string;
  referrerWallet?: string;
}

export class ReferralService {
  readonly store: ReferralStore;
  private readonly now: () => number;

  constructor(opts: { store?: ReferralStore; now?: () => number } = {}) {
    this.store = opts.store ?? new MemoryReferralStore();
    this.now = opts.now ?? Date.now;
  }

  async defaultRate(): Promise<number> {
    const raw = await this.store.getSetting(RATE_KEY);
    const n = raw === undefined ? DEFAULT_RATE_BPS : Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 5000 ? n : DEFAULT_RATE_BPS;
  }

  async setDefaultRate(rateBps: number): Promise<number> {
    if (!Number.isInteger(rateBps) || rateBps < 0 || rateBps > 5000) {
      throw new ServiceError(400, "bad_rate", "Standard rate is basis points from 0 to 5000");
    }
    await this.store.setSetting(RATE_KEY, String(rateBps));
    return rateBps;
  }

  /** Affiliate rates have to sit above the standard rate. */
  private async higherRate(rateBps: number): Promise<number> {
    if (!Number.isInteger(rateBps) || rateBps < 1 || rateBps > 5000) {
      throw new ServiceError(400, "bad_rate", "Affiliate rate is basis points from 1 to 5000");
    }
    const standard = await this.defaultRate();
    if (rateBps <= standard) {
      throw new ServiceError(400, "rate_not_higher", `Affiliate rate must be above the standard rate of ${standard} bps`);
    }
    return rateBps;
  }

  async claimCode(wallet: string, requested?: string): Promise<ReferralCode> {
    const existing = await this.store.getCodeByWallet(wallet);
    if (existing) return existing;
    if (requested !== undefined && requested.trim() !== "") {
      const code = normalizeCode(requested);
      if (!code) throw new ServiceError(400, "bad_code", "A code is 4 to 16 letters or numbers");
      if (await this.store.isRetired(code)) throw new ServiceError(409, "code_retired", "That code was retired and cannot be used again");
      const row = { code, wallet, createdAt: this.now() };
      if (!(await this.store.insertCode(row))) {
        const mine = await this.store.getCodeByWallet(wallet);
        if (mine) return mine;
        if (await this.store.isRetired(code)) throw new ServiceError(409, "code_retired", "That code was retired and cannot be used again");
        throw new ServiceError(409, "code_taken", "That code is already claimed");
      }
      return row;
    }
    for (let i = 0; i < 6; i++) {
      const row = { code: generateCode(), wallet, createdAt: this.now() };
      if (await this.store.insertCode(row)) return row;
      const mine = await this.store.getCodeByWallet(wallet);
      if (mine) return mine;
    }
    throw new ServiceError(503, "code_unavailable", "Could not allocate a referral code");
  }

  async click(raw: string, visitorId: string): Promise<{ counted: boolean }> {
    const code = normalizeCode(raw);
    if (!code) throw new ServiceError(400, "bad_code", "Referral code is 4 to 16 letters or numbers");
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(visitorId)) throw new ServiceError(400, "bad_visitor", "visitorId is required");
    const row = await this.store.getCode(code);
    if (!row) throw new ServiceError(404, "unknown_code", "Unknown referral code");
    const counted = await this.store.insertClick(`clk_${randomBytes(8).toString("hex")}`, row.code, visitorId, this.now());
    return { counted };
  }

  /** First code wins. Self-referral and unknown codes do not bind and do not throw. */
  async bind(wallet: string, raw: string | undefined, capturedAt?: number): Promise<BindResult> {
    const code = normalizeCode(raw);
    if (!code) return { bound: false, reason: "bad_code" };
    const existing = await this.store.getAttribution(wallet);
    if (existing) return { bound: true, already: true, code: existing.code, referrerWallet: existing.referrerWallet };
    const owner = await this.store.getCode(code);
    if (!owner) return { bound: false, reason: "unknown_code" };
    if (owner.wallet === wallet) return { bound: false, reason: "self" };
    const row: Attribution = {
      wallet,
      code: owner.code,
      referrerWallet: owner.wallet,
      capturedAt: capturedAt && Number.isFinite(capturedAt) ? capturedAt : undefined,
      boundAt: this.now(),
    };
    if (!(await this.store.insertAttribution(row))) {
      const again = await this.store.getAttribution(wallet);
      return { bound: true, already: true, code: again?.code, referrerWallet: again?.referrerWallet };
    }
    return { bound: true, code: row.code, referrerWallet: row.referrerWallet };
  }

  async dashboard(wallet: string): Promise<ReferralDashboard> {
    const [code, custom, standard] = await Promise.all([
      this.store.getCodeByWallet(wallet),
      this.store.getRate(wallet),
      this.defaultRate(),
    ]);
    const empty = { clicks: 0, signups: 0, purchases: 0, earnedUsd: 0, pendingUsd: 0, paidUsd: 0 };
    if (!code) {
      return { code: null, rateBps: custom ?? standard, standardRateBps: standard, affiliate: custom !== undefined, stats: empty };
    }
    const rows = await this.store.commissionsForReferrer(wallet);
    const sum = (status?: CommissionStatus) => rows.filter((r) => !status || r.status === status).reduce((s, r) => s + r.commissionUsd, 0);
    return {
      code: code.code,
      rateBps: custom ?? standard,
      standardRateBps: standard,
      affiliate: custom !== undefined,
      stats: {
        clicks: await this.store.countClicksForWallet(wallet),
        signups: await this.store.countSignupsForWallet(wallet),
        purchases: rows.length,
        earnedUsd: round2(sum()),
        pendingUsd: round2(sum("pending")),
        paidUsd: round2(sum("paid")),
      },
    };
  }

  /** A referral code resolves to its owner. Anything else must be a Solana address. */
  async resolveAffiliate(query: string): Promise<{ wallet: string; code: string | null }> {
    const raw = query.trim();
    const code = normalizeCode(raw);
    if (code) {
      const row = await this.store.getCode(code);
      if (row) return { wallet: row.wallet, code: row.code };
    }
    if (parseWallet(raw)) {
      const owned = await this.store.getCodeByWallet(raw);
      return { wallet: raw, code: owned?.code ?? null };
    }
    throw new ServiceError(404, "not_found", "No wallet or referral code matches that");
  }

  async grantAffiliate(query: string, rateBps: number): Promise<AffiliateRate & { code: string | null }> {
    const found = await this.resolveAffiliate(query);
    const rate = await this.setAffiliateRate(found.wallet, rateBps);
    return { ...rate, code: found.code };
  }

  /**
   * One-click affiliate for a wallet the admin picked from the directory. Everything is validated before anything is written:
   * the wallet, the rate (above the standard rate) and the custom code. A wallet that has no code gets one (random, or the admin's
   * custom code through claimCode's rules). A wallet that already has a code keeps it, and a different custom code is refused.
   */
  async makeAffiliate(wallet: string, rateBps: number, requestedCode?: string): Promise<AffiliateRate & { code: string; codeCreated: boolean }> {
    if (!parseWallet(wallet)) throw new ServiceError(400, "invalid_wallet", "Not a Solana address");
    await this.higherRate(rateBps);
    const wanted = requestedCode === undefined || requestedCode.trim() === "" ? undefined : requestedCode;
    const existing = await this.store.getCodeByWallet(wallet);
    if (existing && wanted !== undefined && normalizeCode(wanted) !== existing.code) {
      throw new ServiceError(409, "wallet_has_code", `That wallet already has the code ${existing.code}`);
    }
    const row = existing ?? (await this.claimCode(wallet, wanted));
    const rate = await this.setAffiliateRate(wallet, rateBps);
    return { ...rate, code: row.code, codeCreated: !existing };
  }

  /**
   * Change the wallet's live referral code. The previous code is retired in the same write: it stops resolving,
   * and nobody can claim it. Clicks, attributions and commissions already stored are left as they are.
   */
  async renameCode(wallet: string, requested: string): Promise<ReferralCode & { previousCode: string }> {
    if (!parseWallet(wallet)) throw new ServiceError(400, "invalid_wallet", "Not a Solana address");
    const code = normalizeCode(requested);
    if (!code) throw new ServiceError(400, "bad_code", "A code is 4 to 16 letters or numbers");
    const existing = await this.store.getCodeByWallet(wallet);
    if (!existing) throw new ServiceError(404, "no_code", "That wallet has no referral code to rename");
    if (existing.code === code) throw new ServiceError(409, "same_code", "That is already their code");
    if (await this.store.isRetired(code)) throw new ServiceError(409, "code_retired", "That code was retired and cannot be used again");
    const taken = await this.store.getCode(code);
    if (taken) throw new ServiceError(409, "code_taken", "That code is already claimed");
    const result = await this.store.renameCode(wallet, existing.code, code, this.now());
    if (result === "retired") throw new ServiceError(409, "code_retired", "That code was retired and cannot be used again");
    if (result === "taken") throw new ServiceError(409, "code_taken", "That code is already claimed");
    if (result === "missing") throw new ServiceError(404, "no_code", "That wallet has no referral code to rename");
    return { code, wallet, createdAt: existing.createdAt, previousCode: existing.code };
  }

  async revokeAffiliate(wallet: string): Promise<{ wallet: string; revoked: true }> {
    if (!parseWallet(wallet)) throw new ServiceError(400, "invalid_wallet", "Not a Solana address");
    if ((await this.store.getRate(wallet)) === undefined) throw new ServiceError(404, "not_affiliate", "That wallet is not an affiliate");
    await this.store.deleteRate(wallet);
    return { wallet, revoked: true };
  }

  async setAffiliateRate(wallet: string, rateBps: number): Promise<AffiliateRate> {
    if (!parseWallet(wallet)) throw new ServiceError(400, "invalid_wallet", "Not a Solana address");
    const rate = await this.higherRate(rateBps);
    const at = this.now();
    await this.store.setRate(wallet, rate, at);
    return { wallet, rateBps: rate, updatedAt: at };
  }

  /**
   * Write one ledger row for a fulfilled checkout. No row when the buyer was not referred.
   * Safe to call again for the same order: the existing row is returned.
   */
  async recordPurchase(p: { orderId: string; wallet: string; kind: string; amountUsd: number }): Promise<Commission | undefined> {
    const existing = await this.store.getCommissionByOrder(p.orderId);
    if (existing) return existing;
    const attr = await this.store.getAttribution(p.wallet);
    if (!attr || attr.referrerWallet === p.wallet) return undefined;
    const custom = await this.store.getRate(attr.referrerWallet);
    const rateBps = custom ?? (await this.defaultRate());
    const row: Commission = {
      id: `com_${randomBytes(8).toString("hex")}`,
      orderId: p.orderId,
      referrerWallet: attr.referrerWallet,
      referredWallet: p.wallet,
      code: attr.code,
      orderKind: p.kind,
      amountUsd: p.amountUsd,
      rateBps,
      commissionUsd: commissionUsd(p.amountUsd, rateBps),
      status: "pending",
      createdAt: this.now(),
    };
    if (!(await this.store.insertCommission(row))) return this.store.getCommissionByOrder(p.orderId);
    return row;
  }

  /** Record a signature an admin already sent. Does not broadcast or transfer anything. */
  async markPaid(id: string, signature: string): Promise<Commission> {
    const sig = signature.trim();
    if (sig.length < 32 || sig.length > 128 || /\s/.test(sig)) {
      throw new ServiceError(400, "bad_signature", "Paste the payout transaction signature");
    }
    const row = await this.store.getCommission(id);
    if (!row) throw new ServiceError(404, "not_found", "Unknown commission");
    if (row.status === "paid") {
      if (row.paidTx !== sig) throw new ServiceError(409, "already_paid", "This commission is already marked paid");
      return row;
    }
    row.status = "paid";
    row.paidTx = sig;
    row.paidAt = this.now();
    await this.store.saveCommission(row);
    return row;
  }

  async adminView() {
    const [standardRateBps, rates, commissions] = await Promise.all([
      this.defaultRate(),
      this.store.listRates(),
      this.store.listCommissions(),
    ]);
    const withCodes = await Promise.all(rates.map(async (r) => ({ ...r, code: (await this.store.getCodeByWallet(r.wallet))?.code ?? null })));
    return { standardRateBps, rates: withCodes, commissions };
  }
}
