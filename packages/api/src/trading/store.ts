import type { Db } from "@garuda/db";
import type { TierId } from "@garuda/risk-engine";
import type { ApiKeyRecord, KeyCaps, KeyMode, KeyScope } from "./keys.js";

export interface PaperRecord {
  id: string;
  wallet: string;
  tier: TierId;
  /** JSON snapshot of the sim account and the risk monitor. */
  state: string;
  createdAt: number;
  updatedAt: number;
}

export interface BacktestRecord {
  id: string;
  owner: string;
  request: string;
  result: string;
  createdAt: number;
}

export interface OrderLog {
  id: string;
  keyId: string;
  accountId: string;
  mode: string;
  action: string;
  payload: string;
  result: string;
  createdAt: number;
}

export interface Tick {
  id: string;
  symbol: string;
  kind: "trade" | "book";
  ts: number;
  price?: number;
  size?: number;
  bid?: number;
  ask?: number;
  side?: string;
}

export interface IdemRow {
  keyId: string;
  idemKey: string;
  status: number;
  body: string;
  createdAt: number;
}

export interface TradingStore {
  saveKey(k: ApiKeyRecord): Promise<void>;
  getKeyByHash(hash: string): Promise<ApiKeyRecord | undefined>;
  getKey(id: string): Promise<ApiKeyRecord | undefined>;
  keysForAccount(accountId: string): Promise<ApiKeyRecord[]>;
  keysForWallet(wallet: string): Promise<ApiKeyRecord[]>;
  /** False when this signed message was already used. */
  saveKeyMessage(hash: string, wallet: string, at: number): Promise<boolean>;
  savePaper(p: PaperRecord): Promise<void>;
  getPaperByWallet(wallet: string): Promise<PaperRecord | undefined>;
  getPaper(id: string): Promise<PaperRecord | undefined>;
  saveBacktest(b: BacktestRecord): Promise<void>;
  getBacktest(id: string): Promise<BacktestRecord | undefined>;
  /** Newest first, capped. The owner is the session wallet or the key id that ran it. */
  listBacktests(owner: string, limit: number): Promise<BacktestRecord[]>;
  saveOrderLog(row: OrderLog): Promise<void>;
  orderLogFor(keyId: string): Promise<OrderLog[]>;
  putCache(key: string, body: string, expiresAt: number, now: number): Promise<void>;
  getCache(key: string, now: number): Promise<string | undefined>;
  insertTicks(rows: Tick[]): Promise<void>;
  ticksFor(symbol: string): Promise<Tick[]>;
  pruneTicks(olderThan: number, maxRows: number): Promise<number>;
  saveIdem(row: IdemRow): Promise<void>;
  getIdem(keyId: string, idemKey: string): Promise<IdemRow | undefined>;
}

function packKey(k: ApiKeyRecord): ApiKeyRecord {
  return { ...k, scopes: [...k.scopes], caps: k.caps ? { ...k.caps } : undefined };
}

export class MemoryTradingStore implements TradingStore {
  keys = new Map<string, ApiKeyRecord>();
  messages = new Set<string>();
  papers = new Map<string, PaperRecord>();
  backtests = new Map<string, BacktestRecord>();
  logs: OrderLog[] = [];
  cache = new Map<string, { body: string; expiresAt: number }>();
  ticks: Tick[] = [];
  idems = new Map<string, IdemRow>();

  async saveKey(k: ApiKeyRecord) {
    this.keys.set(k.id, packKey(k));
  }
  async getKeyByHash(hash: string) {
    return [...this.keys.values()].find((k) => k.secretHash === hash);
  }
  async getKey(id: string) {
    const k = this.keys.get(id);
    return k ? packKey(k) : undefined;
  }
  async keysForAccount(accountId: string) {
    return [...this.keys.values()].filter((k) => k.accountId === accountId).map(packKey);
  }
  async keysForWallet(wallet: string) {
    return [...this.keys.values()].filter((k) => k.wallet === wallet).map(packKey);
  }
  async saveKeyMessage(hash: string) {
    if (this.messages.has(hash)) return false;
    this.messages.add(hash);
    return true;
  }
  async savePaper(p: PaperRecord) {
    this.papers.set(p.id, { ...p });
  }
  async getPaperByWallet(wallet: string) {
    return [...this.papers.values()].find((p) => p.wallet === wallet);
  }
  async getPaper(id: string) {
    return this.papers.get(id);
  }
  async saveBacktest(b: BacktestRecord) {
    this.backtests.set(b.id, { ...b });
  }
  async getBacktest(id: string) {
    return this.backtests.get(id);
  }
  async listBacktests(owner: string, limit: number) {
    return [...this.backtests.values()]
      .filter((b) => b.owner === owner)
      .sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }
  async saveOrderLog(row: OrderLog) {
    this.logs.push({ ...row });
  }
  async orderLogFor(keyId: string) {
    return this.logs.filter((l) => l.keyId === keyId);
  }
  async putCache(key: string, body: string, expiresAt: number) {
    this.cache.set(key, { body, expiresAt });
  }
  async getCache(key: string, now: number) {
    const row = this.cache.get(key);
    return row && row.expiresAt > now ? row.body : undefined;
  }
  async insertTicks(rows: Tick[]) {
    this.ticks.push(...rows.map((r) => ({ ...r })));
  }
  async ticksFor(symbol: string) {
    return this.ticks.filter((t) => t.symbol === symbol).sort((a, b) => a.ts - b.ts);
  }
  async pruneTicks(olderThan: number, maxRows: number) {
    const before = this.ticks.length;
    this.ticks = this.ticks.filter((t) => t.ts >= olderThan).sort((a, b) => a.ts - b.ts);
    if (this.ticks.length > maxRows) this.ticks = this.ticks.slice(this.ticks.length - maxRows);
    return before - this.ticks.length;
  }
  async saveIdem(row: IdemRow) {
    this.idems.set(`${row.keyId}:${row.idemKey}`, { ...row });
  }
  async getIdem(keyId: string, idemKey: string) {
    return this.idems.get(`${keyId}:${idemKey}`);
  }
}

function scopesOf(s: string): KeyScope[] {
  return s.split(",").filter((x): x is KeyScope => x === "read" || x === "trade");
}

function keyFromRow(row: Record<string, unknown>): ApiKeyRecord {
  return {
    id: String(row.id),
    secretHash: String(row.secret_hash),
    wallet: String(row.wallet),
    name: String(row.name),
    mode: String(row.mode) as KeyMode,
    scopes: scopesOf(String(row.scopes)),
    accountId: String(row.account_id),
    caps: row.caps ? (JSON.parse(String(row.caps)) as KeyCaps) : undefined,
    createdAt: Number(row.created_at),
    lastUsedAt: row.last_used_at == null ? undefined : Number(row.last_used_at),
    revokedAt: row.revoked_at == null ? undefined : Number(row.revoked_at),
    lastIp: row.last_ip == null ? undefined : String(row.last_ip),
  };
}

export class PgTradingStore implements TradingStore {
  constructor(private readonly db: Db) {}

  async saveKey(k: ApiKeyRecord) {
    await this.db.query(
      `INSERT INTO api_keys (id, secret_hash, wallet, name, mode, scopes, account_id, caps, created_at, last_used_at, revoked_at, last_ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
       ON CONFLICT (id) DO UPDATE SET last_used_at = EXCLUDED.last_used_at, revoked_at = EXCLUDED.revoked_at, last_ip = EXCLUDED.last_ip, caps = EXCLUDED.caps`,
      [k.id, k.secretHash, k.wallet, k.name, k.mode, k.scopes.join(","), k.accountId, k.caps ? JSON.stringify(k.caps) : null, k.createdAt, k.lastUsedAt ?? null, k.revokedAt ?? null, k.lastIp ?? null],
    );
  }
  async getKeyByHash(hash: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM api_keys WHERE secret_hash = $1", [hash]);
    return r.rows[0] ? keyFromRow(r.rows[0]) : undefined;
  }
  async getKey(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM api_keys WHERE id = $1", [id]);
    return r.rows[0] ? keyFromRow(r.rows[0]) : undefined;
  }
  async keysForAccount(accountId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM api_keys WHERE account_id = $1", [accountId]);
    return r.rows.map(keyFromRow);
  }
  async keysForWallet(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM api_keys WHERE wallet = $1", [wallet]);
    return r.rows.map(keyFromRow);
  }
  async saveKeyMessage(hash: string, wallet: string, at: number) {
    const existing = await this.db.query("SELECT 1 FROM api_key_messages WHERE message_hash = $1", [hash]);
    if (existing.rows.length) return false;
    await this.db.query("INSERT INTO api_key_messages (message_hash, wallet, created_at) VALUES ($1,$2,$3)", [hash, wallet, at]);
    return true;
  }
  async savePaper(p: PaperRecord) {
    await this.db.query(
      `INSERT INTO sandbox_accounts (id, wallet, tier, state, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (id) DO UPDATE SET tier = EXCLUDED.tier, state = EXCLUDED.state, updated_at = EXCLUDED.updated_at`,
      [p.id, p.wallet, p.tier, p.state, p.createdAt, p.updatedAt],
    );
  }
  async getPaperByWallet(wallet: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM sandbox_accounts WHERE wallet = $1", [wallet]);
    return r.rows[0] ? paperFrom(r.rows[0]) : undefined;
  }
  async getPaper(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM sandbox_accounts WHERE id = $1", [id]);
    return r.rows[0] ? paperFrom(r.rows[0]) : undefined;
  }
  async saveBacktest(b: BacktestRecord) {
    await this.db.query("INSERT INTO sandbox_backtests (id, owner, request, result, created_at) VALUES ($1,$2,$3,$4,$5)", [b.id, b.owner, b.request, b.result, b.createdAt]);
  }
  async getBacktest(id: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM sandbox_backtests WHERE id = $1", [id]);
    const row = r.rows[0];
    return row ? backtestFrom(row) : undefined;
  }
  async listBacktests(owner: string, limit: number) {
    const r = await this.db.query<Record<string, unknown>>(
      "SELECT * FROM sandbox_backtests WHERE owner = $1 ORDER BY created_at DESC, id DESC LIMIT $2",
      [owner, limit],
    );
    return r.rows.map(backtestFrom);
  }
  async saveOrderLog(row: OrderLog) {
    await this.db.query(
      "INSERT INTO api_order_log (id, key_id, account_id, mode, action, payload, result, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [row.id, row.keyId, row.accountId, row.mode, row.action, row.payload, row.result, row.createdAt],
    );
  }
  async orderLogFor(keyId: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM api_order_log WHERE key_id = $1 ORDER BY created_at", [keyId]);
    return r.rows.map((row) => ({
      id: String(row.id),
      keyId: String(row.key_id),
      accountId: String(row.account_id),
      mode: String(row.mode),
      action: String(row.action),
      payload: String(row.payload),
      result: String(row.result),
      createdAt: Number(row.created_at),
    }));
  }
  async putCache(key: string, body: string, expiresAt: number, now: number) {
    await this.db.query(
      `INSERT INTO candle_cache (cache_key, body, stored_at, expires_at) VALUES ($1,$2,$3,$4)
       ON CONFLICT (cache_key) DO UPDATE SET body = EXCLUDED.body, stored_at = EXCLUDED.stored_at, expires_at = EXCLUDED.expires_at`,
      [key, body, now, expiresAt],
    );
  }
  async getCache(key: string, now: number) {
    const r = await this.db.query<Record<string, unknown>>("SELECT body FROM candle_cache WHERE cache_key = $1 AND expires_at > $2", [key, now]);
    return r.rows[0] ? String(r.rows[0].body) : undefined;
  }
  async insertTicks(rows: Tick[]) {
    for (const t of rows) {
      await this.db.query(
        "INSERT INTO market_ticks (id, symbol, kind, ts, price, size, bid, ask, side) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)",
        [t.id, t.symbol, t.kind, t.ts, t.price ?? null, t.size ?? null, t.bid ?? null, t.ask ?? null, t.side ?? null],
      );
    }
  }
  async ticksFor(symbol: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM market_ticks WHERE symbol = $1 ORDER BY ts", [symbol]);
    return r.rows.map(tickFrom);
  }
  async pruneTicks(olderThan: number, maxRows: number) {
    const deleted = await this.db.query("DELETE FROM market_ticks WHERE ts < $1", [olderThan]);
    const left = await this.db.query<Record<string, unknown>>("SELECT id, ts FROM market_ticks ORDER BY ts DESC");
    const extra = left.rows.slice(maxRows);
    for (const row of extra) await this.db.query("DELETE FROM market_ticks WHERE id = $1", [row.id]);
    return (deleted.rowCount ?? deleted.rows.length) + extra.length;
  }
  async saveIdem(row: IdemRow) {
    await this.db.query(
      `INSERT INTO api_idempotency (key_id, idem_key, status, body, created_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (key_id, idem_key) DO NOTHING`,
      [row.keyId, row.idemKey, row.status, row.body, row.createdAt],
    );
  }
  async getIdem(keyId: string, idemKey: string) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM api_idempotency WHERE key_id = $1 AND idem_key = $2", [keyId, idemKey]);
    const row = r.rows[0];
    return row ? { keyId, idemKey, status: Number(row.status), body: String(row.body), createdAt: Number(row.created_at) } : undefined;
  }
}

function backtestFrom(row: Record<string, unknown>): BacktestRecord {
  return { id: String(row.id), owner: String(row.owner), request: String(row.request), result: String(row.result), createdAt: Number(row.created_at) };
}

function paperFrom(row: Record<string, unknown>): PaperRecord {
  return { id: String(row.id), wallet: String(row.wallet), tier: String(row.tier) as TierId, state: String(row.state), createdAt: Number(row.created_at), updatedAt: Number(row.updated_at) };
}

function tickFrom(row: Record<string, unknown>): Tick {
  return {
    id: String(row.id),
    symbol: String(row.symbol),
    kind: String(row.kind) as Tick["kind"],
    ts: Number(row.ts),
    price: row.price == null ? undefined : Number(row.price),
    size: row.size == null ? undefined : Number(row.size),
    bid: row.bid == null ? undefined : Number(row.bid),
    ask: row.ask == null ? undefined : Number(row.ask),
    side: row.side == null ? undefined : String(row.side),
  };
}
