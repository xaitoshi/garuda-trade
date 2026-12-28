/**
 * Hedging and multi-account monitoring (rulebook, Anti-Farming and Detection). Nothing here bans anyone: a finding sends
 * the payout to a person instead of approving it by itself, and shows up in the admin bot.
 *
 * What it can see: positions held on Garuda, and wallets that used the same browser. A hedge on another venue is not
 * visible from here.
 */
import type { Db } from "@garuda/db";

const MIN = 60_000;
export const INTEGRITY_WINDOW_MS = 45 * 86_400_000;
/** Shorter overlaps are a normal exit from one account and entry on another. */
const MIN_OVERLAP_MS = 2 * MIN;
/** Two unrelated people taking opposite sides within a minute happens by chance. This often does not. */
const MIRROR_WITHIN_MS = MIN;
const MIRROR_MIN = 4;
const COPY_WITHIN_MS = 20_000;
const COPY_MIN = 6;
const PAIR_SHARE = 0.6;

export type FindingType = "opposite" | "opposite_related" | "mirror" | "copy" | "linked";
export interface Finding {
  /** Stable while the finding lasts, so an alert is sent once. */
  key: string;
  type: FindingType;
  severity: "high" | "medium" | "low";
  accounts: string[];
  wallets: string[];
  symbol?: string;
  count: number;
  overlapMs?: number;
  lastAt: number;
  text: string;
}
export interface IntegrityAccount { id: string; wallet: string; tier: string; stage: string }
export interface IntegrityFill { challengeId: string; symbol: string; price: number; positionAfter: number; ts: number; seq: number }
/** One browser tab (`session`) or one network and browser (`visitor`) that a wallet used. */
export interface IntegrityLink { wallet: string; session: string; visitor: string }

interface Hold { account: string; symbol: string; side: 1 | -1; from: number; to: number; notional: number }

/** Markets that move together: long one and short the other is still a hedge. */
const RELATED: string[][] = [["BTC", "ETH", "SOL"], ["SPY", "QQQ"], ["GOLD", "SILVER"]];
const related = (a: string, b: string) => a !== b && RELATED.some((g) => g.includes(a) && g.includes(b));

/** Turns fills into the stretches of time a position was held in one direction. An open one lasts until `now`. */
export function holds(fills: IntegrityFill[], now: number): Hold[] {
  const by = new Map<string, IntegrityFill[]>();
  for (const f of fills) {
    const k = `${f.challengeId}|${f.symbol}`;
    const l = by.get(k);
    if (l) l.push(f);
    else by.set(k, [f]);
  }
  const out: Hold[] = [];
  for (const list of by.values()) {
    list.sort((a, b) => a.ts - b.ts || a.seq - b.seq);
    let cur: Hold | null = null;
    for (const f of list) {
      const side = f.positionAfter > 1e-9 ? 1 : f.positionAfter < -1e-9 ? -1 : 0;
      if (cur && cur.side !== side) {
        cur.to = f.ts;
        out.push(cur);
        cur = null;
      }
      if (side && !cur) cur = { account: f.challengeId, symbol: f.symbol, side, from: f.ts, to: now, notional: 0 };
      if (cur) cur.notional = Math.max(cur.notional, Math.abs(f.positionAfter) * f.price);
    }
    if (cur) out.push(cur);
  }
  return out.sort((a, b) => a.from - b.from);
}

const similar = (a: number, b: number) => Math.min(a, b) / Math.max(a, b, 1e-9) >= 0.33;
const short = (w: string) => (w.length < 10 ? w : `${w.slice(0, 4)}…${w.slice(-4)}`);
const span = (ms: number) => (ms < 90 * MIN ? `${Math.max(1, Math.round(ms / MIN))} min` : `${Math.round(ms / (60 * MIN))} h`);

export function findIntegrity(i: { accounts: IntegrityAccount[]; fills: IntegrityFill[]; links: IntegrityLink[]; now: number }): Finding[] {
  const acct = new Map(i.accounts.map((a) => [a.id, a]));
  const out: Finding[] = [];

  // Wallets that share a browser tab are one person. Sharing a network and browser is only a hint.
  const tabs = new Map<string, Set<string>>(), nets = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, w: string) => (m.get(k) ?? m.set(k, new Set()).get(k)!).add(w);
  const known = new Set(i.accounts.map((a) => a.wallet));
  for (const l of i.links) {
    if (!known.has(l.wallet)) continue;
    add(tabs, l.session, l.wallet);
    add(nets, l.visitor, l.wallet);
  }
  const pairs = (m: Map<string, Set<string>>) => {
    const p = new Set<string>();
    for (const set of m.values()) {
      const l = [...set].sort();
      for (let a = 0; a < l.length; a++) for (let b = a + 1; b < l.length; b++) p.add(`${l[a]}|${l[b]}`);
    }
    return p;
  };
  const sameTab = pairs(tabs), sameNet = pairs(nets);
  const pairKey = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`);
  const samePerson = (a: string, b: string) => a === b || sameTab.has(pairKey(a, b));

  const all = holds(i.fills.filter((f) => acct.has(f.challengeId)), i.now);
  interface Pair { a: string; b: string; opposite: Map<string, { n: number; ms: number; last: number }>; cross: { n: number; ms: number; last: number; names: string }; mirror: number; copy: number; last: number }
  const seen = new Map<string, Pair>();
  const opens = new Map<string, number>();
  for (const h of all) opens.set(h.account, (opens.get(h.account) ?? 0) + 1);

  // `all` is sorted by start, so each hold only meets the ones still open when it began.
  let open: Hold[] = [];
  for (const h of all) {
    open = open.filter((o) => o.to > h.from);
    for (const o of open) {
      if (o.account === h.account) continue;
      const same = o.symbol === h.symbol, rel = !same && related(o.symbol, h.symbol);
      if (!same && !rel) continue;
      const ms = Math.min(o.to, h.to) - h.from, gap = h.from - o.from;
      const [a, b] = o.account < h.account ? [o.account, h.account] : [h.account, o.account];
      const k = `${a}|${b}`;
      const p = seen.get(k) ?? seen.set(k, { a, b, opposite: new Map(), cross: { n: 0, ms: 0, last: 0, names: "" }, mirror: 0, copy: 0, last: 0 }).get(k)!;
      const against = o.side !== h.side, size = similar(o.notional, h.notional);
      if (same && against && ms >= MIN_OVERLAP_MS) {
        const s = p.opposite.get(h.symbol) ?? { n: 0, ms: 0, last: 0 };
        p.opposite.set(h.symbol, { n: s.n + 1, ms: s.ms + ms, last: h.from });
      }
      if (rel && against && size && gap <= 10 * MIN && ms >= MIN_OVERLAP_MS) p.cross = { n: p.cross.n + 1, ms: p.cross.ms + ms, last: h.from, names: `${o.symbol} and ${h.symbol}` };
      if (same && against && size && gap <= MIRROR_WITHIN_MS) { p.mirror++; p.last = h.from; }
      if (same && !against && gap <= COPY_WITHIN_MS) { p.copy++; p.last = h.from; }
    }
    open.push(h);
  }

  for (const p of seen.values()) {
    const A = acct.get(p.a)!, B = acct.get(p.b)!, one = samePerson(A.wallet, B.wallet);
    const base = { accounts: [p.a, p.b], wallets: [...new Set([A.wallet, B.wallet])] };
    const who = A.wallet === B.wallet ? "Two accounts of one wallet" : one ? "Two wallets used in one browser" : `${short(A.wallet)} and ${short(B.wallet)}`;
    const fewest = Math.min(opens.get(p.a)!, opens.get(p.b)!);
    if (one) {
      for (const [symbol, s] of p.opposite) out.push({ ...base, key: `opposite:${p.a}:${p.b}:${symbol}`, type: "opposite", severity: "high", symbol, count: s.n, overlapMs: s.ms, lastAt: s.last, text: `${who} held long and short ${symbol} at the same time, ${s.n}×, ${span(s.ms)} in total` });
      if (p.cross.n >= 2) out.push({ ...base, key: `related:${p.a}:${p.b}`, type: "opposite_related", severity: "medium", count: p.cross.n, overlapMs: p.cross.ms, lastAt: p.cross.last, text: `${who} took opposite sides on ${p.cross.names}, ${p.cross.n}×` });
    } else {
      if (p.mirror >= MIRROR_MIN && p.mirror / fewest >= PAIR_SHARE) out.push({ ...base, key: `mirror:${p.a}:${p.b}`, type: "mirror", severity: "high", count: p.mirror, lastAt: p.last, text: `${who} opened opposite positions within a minute of each other, ${p.mirror}×` });
      if (p.copy >= COPY_MIN && p.copy / fewest >= PAIR_SHARE) out.push({ ...base, key: `copy:${p.a}:${p.b}`, type: "copy", severity: "medium", count: p.copy, lastAt: p.last, text: `${who} opened the same trades within 20 seconds, ${p.copy}×` });
    }
  }

  const ofWallet = (w: string) => i.accounts.filter((a) => a.wallet === w).map((a) => a.id);
  for (const k of new Set([...sameTab, ...sameNet])) {
    const [a, b] = k.split("|") as [string, string], strong = sameTab.has(k);
    out.push({ key: `linked:${k}`, type: "linked", severity: strong ? "medium" : "low", accounts: [...ofWallet(a), ...ofWallet(b)], wallets: [a, b], count: 1, lastAt: i.now, text: strong ? `${short(a)} and ${short(b)} signed in from the same browser tab` : `${short(a)} and ${short(b)} share a network and browser type` });
  }
  const rank = { high: 0, medium: 1, low: 2 };
  return out.sort((x, y) => rank[x.severity] - rank[y.severity] || y.lastAt - x.lastAt);
}

/** Reads the last 45 days of paid accounts. Cached for a minute: the bot polls it. */
export class IntegrityService {
  private cache?: { at: number; v: Finding[] };
  constructor(private readonly db: Db, private readonly now: () => number = Date.now) {}

  async findings(fresh = false): Promise<Finding[]> {
    const now = this.now();
    if (!fresh && this.cache && now - this.cache.at < MIN) return this.cache.v;
    const since = now - INTEGRITY_WINDOW_MS;
    const accounts = (await this.db.query<{ id: string; wallet: string; tier: string; stage: string }>("SELECT id, wallet, tier, stage FROM challenges WHERE wallet IS NOT NULL AND tier <> 'demo'")).rows;
    const fills = (await this.db.query<Record<string, unknown>>(
      "SELECT f.challenge_id, f.symbol, f.price, f.position_after, f.ts, f.seq FROM fills f JOIN challenges c ON c.id = f.challenge_id WHERE c.wallet IS NOT NULL AND c.tier <> 'demo' AND f.ts >= $1", [since],
    )).rows.map((r) => ({ challengeId: String(r.challenge_id), symbol: String(r.symbol), price: Number(r.price), positionAfter: Number(r.position_after), ts: Number(r.ts), seq: Number(r.seq) }));
    const links = (await this.db.query<{ wallet: string; session_id: string; visitor_hash: string }>("SELECT DISTINCT wallet, session_id, visitor_hash FROM page_views WHERE wallet IS NOT NULL AND ts >= $1", [since])).rows
      .map((r) => ({ wallet: r.wallet, session: r.session_id, visitor: r.visitor_hash }));
    const v = findIntegrity({ accounts, fills, links, now });
    this.cache = { at: now, v };
    return v;
  }

  /** Why a payout of this account needs a person: findings about it or about its wallet. A shared network alone is not a reason. */
  async reasons(accountId: string, wallet?: string): Promise<string[]> {
    return (await this.findings(true)).filter((f) => f.severity !== "low" && (f.accounts.includes(accountId) || (wallet !== undefined && f.wallets.includes(wallet)))).map((f) => f.text);
  }
}
