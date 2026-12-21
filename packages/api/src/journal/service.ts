import { randomUUID } from "node:crypto";
import { ServiceError } from "../service.js";
import type { ChallengeStore } from "../store.js";
import { AUTO_FLAGS, SETUP_TAGS, autoFlagsFor, closedTradesOf, type AutoFlag, type ClosedTrade } from "./flags.js";
import type { JournalRow, JournalStore } from "./store.js";

export const THESIS_MAX = 280;
export const NOTE_MAX = 2000;
export const TAG_MAX = 8;

export interface JournalEntry {
  id: string | null;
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
  autoFlags: AutoFlag[];
  note: string | null;
  tagged: boolean;
}

export interface JournalSummary {
  totalLogged: number;
  winRate: number | null;
  avgWin: number | null;
  avgLoss: number | null;
  profitFactor: number | null;
  mostCostlyLeak: { flag: string; netPnl: number; trades: number } | null;
}

export interface BucketStat {
  key: string;
  trades: number;
  wins: number;
  winRate: number | null;
  netPnl: number;
}

export interface DayStat {
  day: string;
  netPnl: number;
  trades: number;
}

export interface JournalList {
  entries: JournalEntry[];
  byDay: DayStat[];
  byTag: BucketStat[];
  byFlag: BucketStat[];
  summary: JournalSummary;
}

export interface JournalFilters {
  challengeId?: string;
  symbol?: string;
  tag?: string;
  flag?: string;
  result?: "win" | "loss";
}

const utcDay = (ts: number) => new Date(ts).toISOString().slice(0, 10);
const winRate = (wins: number, trades: number) => (trades > 0 ? Math.round((wins / trades) * 1000) / 1000 : null);

function cleanText(v: string | null | undefined, max: number, field: string): string | null {
  if (v === undefined) return null;
  if (v === null) return null;
  const t = v.trim();
  if (t.length === 0) return null;
  if (t.length > max) throw new ServiceError(400, "invalid_request", `${field} is at most ${max} characters`);
  return t;
}

function cleanTags(tags: string[] | undefined, field: string): string[] | undefined {
  if (tags === undefined) return undefined;
  if (!Array.isArray(tags)) throw new ServiceError(400, "invalid_request", `${field} must be a string array`);
  const out: string[] = [];
  for (const raw of tags) {
    if (typeof raw !== "string") throw new ServiceError(400, "invalid_request", `${field} must be a string array`);
    const t = raw.trim();
    if (!t) continue;
    if (t.length > 24) throw new ServiceError(400, "invalid_request", `${field} tags are at most 24 characters`);
    if (!out.includes(t)) out.push(t);
  }
  if (out.length > TAG_MAX) throw new ServiceError(400, "invalid_request", `${field} has at most ${TAG_MAX} tags`);
  return out;
}

export function summarizeJournal(entries: JournalEntry[]): { summary: JournalSummary; byDay: DayStat[]; byTag: BucketStat[]; byFlag: BucketStat[] } {
  const wins = entries.filter((e) => e.realizedPnl > 0);
  const losses = entries.filter((e) => e.realizedPnl < 0);
  const grossWin = wins.reduce((a, e) => a + e.realizedPnl, 0);
  const grossLoss = Math.abs(losses.reduce((a, e) => a + e.realizedPnl, 0));
  const byDayMap = new Map<string, DayStat>();
  const byTagMap = new Map<string, BucketStat>();
  const byFlagMap = new Map<string, BucketStat>();
  const bump = (map: Map<string, BucketStat>, key: string, e: JournalEntry) => {
    const cur = map.get(key) ?? { key, trades: 0, wins: 0, winRate: null, netPnl: 0 };
    cur.trades += 1;
    if (e.realizedPnl > 0) cur.wins += 1;
    cur.netPnl = Math.round((cur.netPnl + e.realizedPnl) * 100) / 100;
    map.set(key, cur);
  };
  for (const e of entries) {
    const day = utcDay(e.closedAt);
    const d = byDayMap.get(day) ?? { day, netPnl: 0, trades: 0 };
    d.trades += 1;
    d.netPnl = Math.round((d.netPnl + e.realizedPnl) * 100) / 100;
    byDayMap.set(day, d);
    for (const tag of e.setupTags) bump(byTagMap, tag, e);
    for (const flag of e.autoFlags) bump(byFlagMap, flag, e);
  }
  for (const b of [...byTagMap.values(), ...byFlagMap.values()]) b.winRate = winRate(b.wins, b.trades);
  const leaks = [...byFlagMap.values()].filter((b) => b.netPnl < 0).sort((a, b) => a.netPnl - b.netPnl);
  const summary: JournalSummary = {
    totalLogged: entries.length,
    winRate: winRate(wins.length, entries.length),
    avgWin: wins.length ? Math.round((grossWin / wins.length) * 100) / 100 : null,
    avgLoss: losses.length ? Math.round((losses.reduce((a, e) => a + e.realizedPnl, 0) / losses.length) * 100) / 100 : null,
    profitFactor: grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : wins.length ? null : null,
    mostCostlyLeak: leaks[0] ? { flag: leaks[0].key, netPnl: leaks[0].netPnl, trades: leaks[0].trades } : null,
  };
  if (grossLoss === 0 && grossWin > 0) summary.profitFactor = null;
  return {
    summary,
    byDay: [...byDayMap.values()].sort((a, b) => a.day.localeCompare(b.day)),
    byTag: [...byTagMap.values()].sort((a, b) => b.trades - a.trades || a.key.localeCompare(b.key)),
    byFlag: [...byFlagMap.values()].sort((a, b) => a.netPnl - b.netPnl),
  };
}

export class JournalService {
  constructor(
    private readonly opts: {
      store: JournalStore;
      challenges: ChallengeStore;
      now?: () => number;
    },
  ) {}

  private now() {
    return this.opts.now?.() ?? Date.now();
  }

  private async ownedChallenges(wallet: string) {
    return this.opts.challenges.list({ wallet });
  }

  private merge(wallet: string, trade: ClosedTrade, flags: AutoFlag[], stored: JournalRow | undefined, pendingThesis: string | null): JournalEntry {
    const thesis = stored?.thesis ?? pendingThesis;
    const setupTags = stored?.setupTags ?? [];
    const mistakeTags = stored?.mistakeTags ?? [];
    const note = stored?.note ?? null;
    return {
      id: stored?.id ?? null,
      wallet,
      challengeId: trade.challengeId,
      tradeRef: trade.tradeRef,
      symbol: trade.symbol,
      side: trade.side,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      size: trade.size,
      realizedPnl: trade.realizedPnl,
      openedAt: trade.openedAt,
      closedAt: trade.closedAt,
      thesis,
      setupTags,
      mistakeTags,
      autoFlags: flags,
      note,
      tagged: Boolean(stored && (stored.thesis || stored.note || stored.setupTags.length || stored.mistakeTags.length)),
    };
  }

  async list(wallet: string, filters: JournalFilters = {}): Promise<JournalList> {
    const challenges = await this.ownedChallenges(wallet);
    const stored = await this.opts.store.listByWallet(wallet);
    const storedBy = new Map(stored.map((r) => [`${r.challengeId}\0${r.tradeRef}`, r]));
    const pending = await this.opts.store.listPending(wallet);
    const pendingBy = new Map(pending.map((p) => [`${p.challengeId}\0${p.symbol}`, p.thesis]));
    const entries: JournalEntry[] = [];
    for (const c of challenges) {
      if (c.wallet !== wallet) continue;
      if (filters.challengeId && c.id !== filters.challengeId) continue;
      const trades = closedTradesOf(c);
      const flags = autoFlagsFor(trades);
      const newestBySymbol = new Map<string, ClosedTrade>();
      for (const t of trades) {
        const prev = newestBySymbol.get(t.symbol);
        if (!prev || t.closedAt >= prev.closedAt) newestBySymbol.set(t.symbol, t);
      }
      for (const trade of trades) {
        const row = storedBy.get(`${trade.challengeId}\0${trade.tradeRef}`);
        const newest = newestBySymbol.get(trade.symbol);
        const pendingThesis = !row?.thesis && newest?.tradeRef === trade.tradeRef ? pendingBy.get(`${trade.challengeId}\0${trade.symbol}`) ?? null : null;
        if (pendingThesis) {
          await this.opts.store.clearPending(wallet, trade.challengeId, trade.symbol);
        }
        const merged = this.merge(wallet, trade, flags.get(trade.tradeRef) ?? [], row, pendingThesis);
        if (pendingThesis && !row) {
          const saved = await this.persist(wallet, trade, flags.get(trade.tradeRef) ?? [], { thesis: pendingThesis });
          merged.id = saved.id;
          merged.thesis = saved.thesis;
          merged.tagged = true;
        } else if (pendingThesis && row && !row.thesis) {
          const saved = await this.persist(wallet, trade, flags.get(trade.tradeRef) ?? [], { thesis: pendingThesis }, row);
          merged.id = saved.id;
          merged.thesis = saved.thesis;
        }
        entries.push(merged);
      }
    }
    entries.sort((a, b) => b.closedAt - a.closedAt);
    const filtered = entries.filter((e) => {
      if (filters.symbol && e.symbol !== filters.symbol.toUpperCase()) return false;
      if (filters.tag && !e.setupTags.includes(filters.tag) && !e.mistakeTags.includes(filters.tag)) return false;
      if (filters.flag && !e.autoFlags.includes(filters.flag as AutoFlag)) return false;
      if (filters.result === "win" && !(e.realizedPnl > 0)) return false;
      if (filters.result === "loss" && !(e.realizedPnl < 0)) return false;
      return true;
    });
    const stats = summarizeJournal(filtered);
    return { entries: filtered, ...stats };
  }

  private async findOwnedTrade(wallet: string, challengeId: string, tradeRef: string): Promise<{ trade: ClosedTrade; flags: AutoFlag[] }> {
    const c = await this.opts.challenges.get(challengeId);
    if (!c) throw new ServiceError(404, "not_found", "Closed trade not found");
    if (c.wallet !== wallet) throw new ServiceError(403, "not_owner", "This journal belongs to another wallet");
    const trades = closedTradesOf(c);
    const trade = trades.find((t) => t.tradeRef === tradeRef);
    if (!trade) throw new ServiceError(404, "not_found", "Closed trade not found");
    return { trade, flags: autoFlagsFor(trades).get(tradeRef) ?? [] };
  }

  private async persist(
    wallet: string,
    trade: ClosedTrade,
    flags: AutoFlag[],
    patch: { thesis?: string | null; setupTags?: string[]; mistakeTags?: string[]; note?: string | null },
    existing?: JournalRow,
  ): Promise<JournalRow> {
    const now = this.now();
    const row: JournalRow = {
      id: existing?.id ?? `jnl_${randomUUID()}`,
      wallet,
      challengeId: trade.challengeId,
      tradeRef: trade.tradeRef,
      symbol: trade.symbol,
      side: trade.side,
      entryPrice: trade.entryPrice,
      exitPrice: trade.exitPrice,
      size: trade.size,
      realizedPnl: trade.realizedPnl,
      openedAt: trade.openedAt,
      closedAt: trade.closedAt,
      thesis: patch.thesis !== undefined ? patch.thesis : (existing?.thesis ?? null),
      setupTags: patch.setupTags ?? existing?.setupTags ?? [],
      mistakeTags: patch.mistakeTags ?? existing?.mistakeTags ?? [],
      autoFlags: flags,
      note: patch.note !== undefined ? patch.note : (existing?.note ?? null),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    return this.opts.store.upsert(row);
  }

  async upsert(
    wallet: string,
    tradeRef: string,
    body: { challengeId: string; thesis?: string | null; setupTags?: string[]; mistakeTags?: string[]; note?: string | null },
  ): Promise<JournalEntry> {
    if (!body.challengeId) throw new ServiceError(400, "invalid_request", "challengeId is required");
    const { trade, flags } = await this.findOwnedTrade(wallet, body.challengeId, tradeRef);
    const existing = await this.opts.store.get(body.challengeId, tradeRef);
    const thesis = body.thesis !== undefined ? cleanText(body.thesis, THESIS_MAX, "thesis") : undefined;
    const note = body.note !== undefined ? cleanText(body.note, NOTE_MAX, "note") : undefined;
    const setupTags = cleanTags(body.setupTags, "setup_tags");
    const mistakeTags = cleanTags(body.mistakeTags, "mistake_tags");
    if (thesis === undefined && note === undefined && setupTags === undefined && mistakeTags === undefined) {
      throw new ServiceError(400, "invalid_request", "Provide thesis, setup_tags, mistake_tags, or note");
    }
    const saved = await this.persist(wallet, trade, flags, { thesis, setupTags, mistakeTags, note }, existing);
    return this.merge(wallet, trade, flags, saved, null);
  }

  async putPending(wallet: string, challengeId: string, symbol: string, thesis: string | null) {
    const c = await this.opts.challenges.get(challengeId);
    if (!c) throw new ServiceError(404, "challenge_not_found", "Challenge not found");
    if (c.wallet !== wallet) throw new ServiceError(403, "not_owner", "This challenge belongs to another wallet");
    const sym = symbol.trim().toUpperCase();
    if (!sym) throw new ServiceError(400, "invalid_request", "symbol is required");
    const cleaned = cleanText(thesis, THESIS_MAX, "thesis");
    if (!cleaned) {
      await this.opts.store.clearPending(wallet, challengeId, sym);
      return { ok: true as const, thesis: null };
    }
    await this.opts.store.putPending({ wallet, challengeId, symbol: sym, thesis: cleaned, updatedAt: this.now() });
    return { ok: true as const, thesis: cleaned };
  }
}

export { AUTO_FLAGS, SETUP_TAGS };
