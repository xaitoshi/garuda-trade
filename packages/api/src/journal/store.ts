import type { Db } from "@garuda/db";

export interface JournalRow {
  id: string;
  wallet: string;
  challengeId: string;
  tradeRef: string;
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  exitPrice: number;
  size: number;
  realizedPnl: number;
  openedAt: number;
  closedAt: number;
  thesis: string | null;
  setupTags: string[];
  mistakeTags: string[];
  autoFlags: string[];
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface PendingThesis {
  wallet: string;
  challengeId: string;
  symbol: string;
  thesis: string;
  updatedAt: number;
}

export interface JournalStore {
  get(challengeId: string, tradeRef: string): Promise<JournalRow | undefined>;
  listByWallet(wallet: string): Promise<JournalRow[]>;
  upsert(row: JournalRow): Promise<JournalRow>;
  getPending(wallet: string, challengeId: string, symbol: string): Promise<PendingThesis | undefined>;
  listPending(wallet: string): Promise<PendingThesis[]>;
  putPending(row: PendingThesis): Promise<void>;
  clearPending(wallet: string, challengeId: string, symbol: string): Promise<void>;
}

const keyOf = (challengeId: string, tradeRef: string) => `${challengeId}\0${tradeRef}`;
const pendingKey = (wallet: string, challengeId: string, symbol: string) => `${wallet}\0${challengeId}\0${symbol}`;

export class MemoryJournalStore implements JournalStore {
  rows = new Map<string, JournalRow>();
  pending = new Map<string, PendingThesis>();

  async get(challengeId: string, tradeRef: string) {
    const row = this.rows.get(keyOf(challengeId, tradeRef));
    return row ? { ...row, setupTags: [...row.setupTags], mistakeTags: [...row.mistakeTags], autoFlags: [...row.autoFlags] } : undefined;
  }
  async listByWallet(wallet: string) {
    return [...this.rows.values()].filter((r) => r.wallet === wallet).map((r) => ({ ...r, setupTags: [...r.setupTags], mistakeTags: [...r.mistakeTags], autoFlags: [...r.autoFlags] }));
  }
  async upsert(row: JournalRow) {
    const copy = { ...row, setupTags: [...row.setupTags], mistakeTags: [...row.mistakeTags], autoFlags: [...row.autoFlags] };
    this.rows.set(keyOf(row.challengeId, row.tradeRef), copy);
    return { ...copy, setupTags: [...copy.setupTags], mistakeTags: [...copy.mistakeTags], autoFlags: [...copy.autoFlags] };
  }
  async getPending(wallet: string, challengeId: string, symbol: string) {
    return this.pending.get(pendingKey(wallet, challengeId, symbol));
  }
  async listPending(wallet: string) {
    return [...this.pending.values()].filter((p) => p.wallet === wallet);
  }
  async putPending(row: PendingThesis) {
    this.pending.set(pendingKey(row.wallet, row.challengeId, row.symbol), { ...row });
  }
  async clearPending(wallet: string, challengeId: string, symbol: string) {
    this.pending.delete(pendingKey(wallet, challengeId, symbol));
  }
}

type Raw = Record<string, unknown>;
const num = (v: unknown) => Number(v);
const strOrNull = (v: unknown) => (v === null || v === undefined ? null : String(v));

function tagsOf(v: unknown): string[] {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string") {
    try {
      const parsed = JSON.parse(v) as unknown;
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function rowFrom(r: Raw): JournalRow {
  return {
    id: String(r.id),
    wallet: String(r.wallet),
    challengeId: String(r.challenge_id),
    tradeRef: String(r.trade_ref),
    symbol: String(r.symbol),
    side: String(r.side) === "short" ? "short" : "long",
    entryPrice: num(r.entry_price),
    exitPrice: num(r.exit_price),
    size: num(r.size),
    realizedPnl: num(r.realized_pnl),
    openedAt: num(r.opened_at),
    closedAt: num(r.closed_at),
    thesis: strOrNull(r.thesis),
    setupTags: tagsOf(r.setup_tags),
    mistakeTags: tagsOf(r.mistake_tags),
    autoFlags: tagsOf(r.auto_flags),
    note: strOrNull(r.note),
    createdAt: num(r.created_at),
    updatedAt: num(r.updated_at),
  };
}

const COLS =
  "id, wallet, challenge_id, trade_ref, symbol, side, entry_price, exit_price, size, realized_pnl, opened_at, closed_at, thesis, setup_tags, mistake_tags, auto_flags, note, created_at, updated_at";

export class PgJournalStore implements JournalStore {
  constructor(private readonly db: Db) {}

  async get(challengeId: string, tradeRef: string) {
    const r = (await this.db.query<Raw>(`SELECT ${COLS} FROM trade_journal_entries WHERE challenge_id = $1 AND trade_ref = $2`, [challengeId, tradeRef])).rows[0];
    return r && rowFrom(r);
  }
  async listByWallet(wallet: string) {
    const r = await this.db.query<Raw>(`SELECT ${COLS} FROM trade_journal_entries WHERE wallet = $1 ORDER BY closed_at DESC`, [wallet]);
    return r.rows.map(rowFrom);
  }
  async upsert(row: JournalRow) {
    await this.db.query(
      `INSERT INTO trade_journal_entries (${COLS})
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       ON CONFLICT (challenge_id, trade_ref) DO UPDATE SET
         thesis = EXCLUDED.thesis,
         setup_tags = EXCLUDED.setup_tags,
         mistake_tags = EXCLUDED.mistake_tags,
         auto_flags = EXCLUDED.auto_flags,
         note = EXCLUDED.note,
         symbol = EXCLUDED.symbol,
         side = EXCLUDED.side,
         entry_price = EXCLUDED.entry_price,
         exit_price = EXCLUDED.exit_price,
         size = EXCLUDED.size,
         realized_pnl = EXCLUDED.realized_pnl,
         opened_at = EXCLUDED.opened_at,
         closed_at = EXCLUDED.closed_at,
         updated_at = EXCLUDED.updated_at`,
      [
        row.id,
        row.wallet,
        row.challengeId,
        row.tradeRef,
        row.symbol,
        row.side,
        row.entryPrice,
        row.exitPrice,
        row.size,
        row.realizedPnl,
        row.openedAt,
        row.closedAt,
        row.thesis,
        JSON.stringify(row.setupTags),
        JSON.stringify(row.mistakeTags),
        JSON.stringify(row.autoFlags),
        row.note,
        row.createdAt,
        row.updatedAt,
      ],
    );
    return (await this.get(row.challengeId, row.tradeRef))!;
  }
  async getPending(wallet: string, challengeId: string, symbol: string) {
    const r = (await this.db.query<Raw>("SELECT wallet, challenge_id, symbol, thesis, updated_at FROM trade_journal_pending_thesis WHERE wallet = $1 AND challenge_id = $2 AND symbol = $3", [wallet, challengeId, symbol])).rows[0];
    return r && { wallet: String(r.wallet), challengeId: String(r.challenge_id), symbol: String(r.symbol), thesis: String(r.thesis), updatedAt: num(r.updated_at) };
  }
  async listPending(wallet: string) {
    const r = await this.db.query<Raw>("SELECT wallet, challenge_id, symbol, thesis, updated_at FROM trade_journal_pending_thesis WHERE wallet = $1", [wallet]);
    return r.rows.map((x) => ({ wallet: String(x.wallet), challengeId: String(x.challenge_id), symbol: String(x.symbol), thesis: String(x.thesis), updatedAt: num(x.updated_at) }));
  }
  async putPending(row: PendingThesis) {
    await this.db.query(
      `INSERT INTO trade_journal_pending_thesis (wallet, challenge_id, symbol, thesis, updated_at) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (wallet, challenge_id, symbol) DO UPDATE SET thesis = EXCLUDED.thesis, updated_at = EXCLUDED.updated_at`,
      [row.wallet, row.challengeId, row.symbol, row.thesis, row.updatedAt],
    );
  }
  async clearPending(wallet: string, challengeId: string, symbol: string) {
    await this.db.query("DELETE FROM trade_journal_pending_thesis WHERE wallet = $1 AND challenge_id = $2 AND symbol = $3", [wallet, challengeId, symbol]);
  }
}
