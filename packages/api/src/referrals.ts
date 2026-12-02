import { randomBytes } from "node:crypto";
import type { Db } from "@garuda/db";
import { ServiceError } from "./service.js";

/** Standard referral rate until an admin changes `referral_settings.default_rate_bps`. 1,000 bps = 10%. */
export const DEFAULT_RATE_BPS = 1000;
const RATE_KEY = "default_rate_bps";
const CODE_RE = /^[A-Z0-9]{4,16}$/;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export type ApplicationStatus = "pending" | "approved" | "rejected";
export type CommissionStatus = "pending" | "paid";

export interface ReferralCode {
  code: string;
  wallet: string;
  createdAt: number;
}

export interface Attribution {
  wallet: string;
  code: string;
  referrerWallet: string;
  capturedAt?: number;
  boundAt: number;
}

export interface AffiliateApplication {
  id: string;
  wallet: string;
  handle: string;
  audienceSize: string;
  links: string;
  note?: string;
  status: ApplicationStatus;
  createdAt: number;
  reviewedAt?: number;
  reviewNote?: string;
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
  /** False when the code or the wallet is already taken. */
  insertCode(row: ReferralCode): Promise<boolean>;
  /** False when this visitor already clicked this code. */
  insertClick(id: string, code: string, visitorId: string, at: number): Promise<boolean>;
  countClicks(code: string): Promise<number>;
  getAttribution(wallet: string): Promise<Attribution | undefined>;
  /** False when this wallet is already attributed. */
  insertAttribution(row: Attribution): Promise<boolean>;
  countSignups(code: string): Promise<number>;
  insertApplication(row: AffiliateApplication): Promise<void>;
  latestApplication(wallet: string): Promise<AffiliateApplication | undefined>;
  getApplication(id: string): Promise<AffiliateApplication | undefined>;
  saveApplication(row: AffiliateApplication): Promise<void>;
  listApplications(): Promise<AffiliateApplication[]>;
  getRate(wallet: string): Promise<number | undefined>;
  setRate(wallet: string, rateBps: number, at: number): Promise<void>;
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
  clicks = new Set<string>();
  clickCounts = new Map<string, number>();
  attributions = new Map<string, Attribution>();
  signups = new Map<string, number>();
  applications = new Map<string, AffiliateApplication>();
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
    if (this.codes.has(row.code) || this.byWallet.has(row.wallet)) return false;
    this.codes.set(row.code, { ...row });
    this.byWallet.set(row.wallet, row.code);
    return true;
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
  async insertApplication(row: AffiliateApplication) {
    this.applications.set(row.id, { ...row });
  }
  async latestApplication(wallet: string) {
    const rows = [...this.applications.values()].filter((a) => a.wallet === wallet).sort((a, b) => b.createdAt - a.createdAt);
    return rows[0] && { ...rows[0] };
  }
  async getApplication(id: string) {
    const row = this.applications.get(id);
    return row && { ...row };
  }
  async saveApplication(row: AffiliateApplication) {
    this.applications.set(row.id, { ...row });
  }
  async listApplications() {
    return [...this.applications.values()].sort((a, b) => b.createdAt - a.createdAt).map((a) => ({ ...a }));
  }
  async getRate(wallet: string) {
    return this.rates.get(wallet)?.rateBps;
  }
  async setRate(wallet: string, rateBps: number, at: number) {
    this.rates.set(wallet, { wallet, rateBps, updatedAt: at });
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

function appFrom(r: Record<string, unknown>): AffiliateApplication {
  return {
    id: String(r.id),
    wallet: String(r.wallet),
    handle: String(r.handle),
    audienceSize: String(r.audience_size),
    links: String(r.links),
    note: r.note == null ? undefined : String(r.note),
    status: String(r.status) as ApplicationStatus,
    createdAt: num(r.created_at),
    reviewedAt: r.reviewed_at == null ? undefined : num(r.reviewed_at),
    reviewNote: r.review_note == null ? undefined : String(r.review_note),
  };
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
    try {
      await this.db.query("INSERT INTO referral_codes (code, wallet, created_at) VALUES ($1, $2, $3)", [row.code, row.wallet, row.createdAt]);
      return true;
    } catch (e) {
      if (dup(e)) return false;
      throw e;
    }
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
  async insertApplication(row: AffiliateApplication) {
    await this.db.query(
      `INSERT INTO affiliate_applications (id, wallet, handle, audience_size, links, note, status, created_at, reviewed_at, review_note)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [row.id, row.wallet, row.handle, row.audienceSize, row.links, row.note ?? null, row.status, row.createdAt, row.reviewedAt ?? null, row.reviewNote ?? null],
    );
  }
  async latestApplication(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM affiliate_applications WHERE wallet = $1 ORDER BY created_at DESC LIMIT 1", [wallet]);
    return r.rows[0] ? appFrom(r.rows[0]) : undefined;
  }
  async getApplication(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM affiliate_applications WHERE id = $1", [id]);
    return r.rows[0] ? appFrom(r.rows[0]) : undefined;
  }
  async saveApplication(row: AffiliateApplication) {
    await this.db.query(
      `UPDATE affiliate_applications SET status = $2, reviewed_at = $3, review_note = $4 WHERE id = $1`,
      [row.id, row.status, row.reviewedAt ?? null, row.reviewNote ?? null],
    );
  }
  async listApplications() {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM affiliate_applications ORDER BY created_at DESC");
    return r.rows.map(appFrom);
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
  application: AffiliateApplication | null;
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
      const row = { code, wallet, createdAt: this.now() };
      if (!(await this.store.insertCode(row))) {
        const mine = await this.store.getCodeByWallet(wallet);
        if (mine) return mine;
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
    const [code, application, custom, standard] = await Promise.all([
      this.store.getCodeByWallet(wallet),
      this.store.latestApplication(wallet),
      this.store.getRate(wallet),
      this.defaultRate(),
    ]);
    const empty = { clicks: 0, signups: 0, purchases: 0, earnedUsd: 0, pendingUsd: 0, paidUsd: 0 };
    if (!code) {
      return { code: null, rateBps: custom ?? standard, standardRateBps: standard, affiliate: custom !== undefined, application: application ?? null, stats: empty };
    }
    const rows = await this.store.commissionsForReferrer(wallet);
    const sum = (status?: CommissionStatus) => rows.filter((r) => !status || r.status === status).reduce((s, r) => s + r.commissionUsd, 0);
    return {
      code: code.code,
      rateBps: custom ?? standard,
      standardRateBps: standard,
      affiliate: custom !== undefined,
      application: application ?? null,
      stats: {
        clicks: await this.store.countClicks(code.code),
        signups: await this.store.countSignups(code.code),
        purchases: rows.length,
        earnedUsd: round2(sum()),
        pendingUsd: round2(sum("pending")),
        paidUsd: round2(sum("paid")),
      },
    };
  }

  async apply(wallet: string, input: { handle: string; audienceSize: string; links: string; note?: string }): Promise<AffiliateApplication> {
    const handle = input.handle.trim().replace(/^@/, "");
    const audienceSize = input.audienceSize.trim();
    const links = input.links.trim();
    const note = input.note?.trim() || undefined;
    if (handle.length < 1 || handle.length > 40) throw new ServiceError(400, "bad_handle", "Handle is 1 to 40 characters");
    if (audienceSize.length < 1 || audienceSize.length > 40) throw new ServiceError(400, "bad_audience", "Audience size is 1 to 40 characters");
    if (links.length < 1 || links.length > 500) throw new ServiceError(400, "bad_links", "Add a link, up to 500 characters");
    if (note && note.length > 500) throw new ServiceError(400, "bad_note", "Note is at most 500 characters");
    const latest = await this.store.latestApplication(wallet);
    if (latest?.status === "pending") throw new ServiceError(409, "application_pending", "You already have an application waiting");
    if (latest?.status === "approved") throw new ServiceError(409, "already_affiliate", "This wallet is already an affiliate");
    const row: AffiliateApplication = {
      id: `aff_${randomBytes(8).toString("hex")}`,
      wallet,
      handle,
      audienceSize,
      links,
      note,
      status: "pending",
      createdAt: this.now(),
    };
    await this.store.insertApplication(row);
    return row;
  }

  async approve(id: string, rateBps: number): Promise<AffiliateApplication> {
    const app = await this.store.getApplication(id);
    if (!app) throw new ServiceError(404, "not_found", "Unknown application");
    const rate = await this.higherRate(rateBps);
    if (app.status === "rejected") throw new ServiceError(409, "not_pending", "This application was rejected");
    if (app.status === "pending") {
      app.status = "approved";
      app.reviewedAt = this.now();
      await this.store.saveApplication(app);
    }
    await this.store.setRate(app.wallet, rate, this.now());
    return app;
  }

  async reject(id: string, note?: string): Promise<AffiliateApplication> {
    const app = await this.store.getApplication(id);
    if (!app) throw new ServiceError(404, "not_found", "Unknown application");
    if (app.status !== "pending") throw new ServiceError(409, "not_pending", `Application is ${app.status}`);
    const reviewNote = note?.trim() || undefined;
    if (reviewNote && reviewNote.length > 500) throw new ServiceError(400, "bad_note", "Note is at most 500 characters");
    app.status = "rejected";
    app.reviewedAt = this.now();
    app.reviewNote = reviewNote;
    await this.store.saveApplication(app);
    return app;
  }

  async setAffiliateRate(wallet: string, rateBps: number): Promise<AffiliateRate> {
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
    const [standardRateBps, applications, rates, commissions] = await Promise.all([
      this.defaultRate(),
      this.store.listApplications(),
      this.store.listRates(),
      this.store.listCommissions(),
    ]);
    return { standardRateBps, applications, rates, commissions };
  }
}
