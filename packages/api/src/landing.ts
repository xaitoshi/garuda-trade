import { createHash } from "node:crypto";
import { z } from "zod";
import type { Db } from "@garuda/db";
import { TRAFFIC_RANGES, normalizePath, peopleBySession, type PageView, type TrafficRange } from "./traffic.js";

/**
 * How far people get on the home page (docs/prd/visitor-journeys.md): one row per page view of it, sent again with higher
 * totals while the person is there. Arrives through POST /track/journey and is stored by the journey store.
 */

/** The blocks of the home page, in page order. A phone has its own order and one more block. */
export const LANDING_BLOCKS = {
  pc: ["top", "prices", "how", "knights", "boss", "payouts", "faq", "go"],
  phone: ["top", "how", "steps", "prices", "knights", "boss", "payouts", "faq", "go"],
} as const;
export type LandingLayout = keyof typeof LANDING_BLOCKS;
export const LANDING_LAYOUTS = ["all", "pc", "phone"] as const;
export type LandingFilter = (typeof LANDING_LAYOUTS)[number];
export const LANDING_LABELS: Record<string, string> = {
  top: "Start", prices: "Markets", how: "How it works", steps: "Steps", knights: "Knights", boss: "The boss", payouts: "Payouts", faq: "FAQ", go: "Begin",
};
const labelOf = (block: string) => LANDING_LABELS[block] ?? block;

export interface LandingVisit {
  id: string;
  sessionId: string;
  startedAt: number;
  updatedAt: number;
  /** Grows with every send of one visit: an older copy that arrives late changes nothing. */
  seq: number;
  layout: LandingLayout;
  /** Block and seconds on it, in the order of the page that person saw. */
  blocks: [string, number][];
  /** Index in blocks of the deepest one reached. */
  deep: number;
  /** The block on screen at the last report. */
  last: string;
  /** The tab was hidden or closed at the last report. */
  gone: boolean;
  /** The page of ours they went on to. */
  next: string | null;
  /** The button they pressed to leave. */
  via: string | null;
  /** Times they came back to the tab. */
  returns: number;
}

// ------------------------------------------------------------------ input

const MAX_SECONDS = 14_400;
const MAX_LAG_MS = 4 * 3_600_000;
const blockName = z.enum(LANDING_BLOCKS.phone);
const landingBody = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
    seq: z.number().int().min(1).max(100_000),
    at: z.number().finite(),
    layout: z.enum(["pc", "phone"]),
    blocks: z.array(z.tuple([blockName, z.number().int().min(0).max(MAX_SECONDS)])).min(1).max(LANDING_BLOCKS.phone.length),
    deep: z.number().int().min(0),
    last: blockName,
    gone: z.boolean(),
    next: z.string().max(200).optional(),
    via: z.string().max(400).optional(),
    returns: z.number().int().min(0).max(999),
  })
  .refine((v) => new Set(v.blocks.map((b) => b[0])).size === v.blocks.length && v.blocks.findIndex((b) => b[0] === v.last) >= 0 && v.blocks.findIndex((b) => b[0] === v.last) <= v.deep && v.deep < v.blocks.length);

/** The `landing` part of a journey beacon. Null when it is absent or anything in it is off. */
export function parseLanding(raw: unknown, sessionId: string, sentAt: number, now: number, clean: (v: unknown, max: number) => string | null): LandingVisit | null {
  const r = landingBody.safeParse(raw);
  if (!r.success) return null;
  const v = r.data, next = v.next === undefined ? null : normalizePath(v.next);
  return {
    id: v.id, sessionId, startedAt: now - Math.round(Math.min(MAX_LAG_MS, Math.max(0, sentAt - v.at))), updatedAt: now, seq: v.seq, layout: v.layout,
    blocks: v.blocks, deep: v.deep, last: v.last, gone: v.gone, next: next === "/" ? null : next, via: clean(v.via, 40), returns: v.returns,
  };
}

// ------------------------------------------------------------------ storage

/** Saving the same visit again replaces its totals, only for the same session and only with a newer copy. */
export async function pgSaveLanding(db: Db, v: LandingVisit): Promise<void> {
  await db.query(
    `INSERT INTO landing_visits AS l (id, session_id, started_at, updated_at, seq, layout, blocks, deep, last_block, gone, next_path, via, returns)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (id) DO UPDATE SET updated_at = EXCLUDED.updated_at, seq = EXCLUDED.seq, layout = EXCLUDED.layout, blocks = EXCLUDED.blocks, deep = EXCLUDED.deep,
       last_block = EXCLUDED.last_block, gone = EXCLUDED.gone, next_path = EXCLUDED.next_path, via = EXCLUDED.via, returns = EXCLUDED.returns
     WHERE l.session_id = EXCLUDED.session_id AND l.seq < EXCLUDED.seq`,
    [v.id, v.sessionId, v.startedAt, v.updatedAt, v.seq, v.layout, JSON.stringify(v.blocks), v.deep, v.last, v.gone, v.next, v.via, v.returns],
  );
}

export async function pgLandings(db: Db, sinceMs: number, limit: number): Promise<LandingVisit[]> {
  const r = await db.query<Record<string, unknown>>(`SELECT * FROM landing_visits WHERE started_at >= $1 ORDER BY started_at DESC LIMIT ${limit}`, [sinceMs]);
  const s = (x: unknown) => (x === null || x === undefined ? null : String(x));
  return r.rows.reverse().map((row) => ({
    id: String(row.id), sessionId: String(row.session_id), startedAt: Number(row.started_at), updatedAt: Number(row.updated_at), seq: Number(row.seq),
    layout: row.layout === "phone" ? "phone" : "pc", blocks: JSON.parse(String(row.blocks)) as [string, number][], deep: Number(row.deep), last: String(row.last_block),
    gone: row.gone === true, next: s(row.next_path), via: s(row.via), returns: Number(row.returns),
  }));
}

// ------------------------------------------------------------------ report

/** No word from an open tab for this long: the browser was killed, or the person walked away. */
const QUIET_MS = 150_000;
/** A page of ours opened by a full load, not inside the app, this soon after the last report is where they went. */
const HANDOVER_MS = 60_000;
const MAX_PEOPLE = 300;
/** The id the admin bot gives a trader: the first 8 hex digits of sha256(wallet). */
const traderKey = (wallet: string) => createHash("sha256").update(wallet).digest("hex").slice(0, 8);

/** left: closed or hid the tab. next: went on to another page of ours. here: still on the page. */
export interface LandingExit {
  kind: "left" | "next" | "here";
  /** The block on screen at that moment. */
  block: string;
  label: string;
  path?: string;
  via?: string;
}

export interface LandingProgress {
  /** Deepest block, and which one it is out of how many. */
  deepest: string;
  reached: number;
  of: number;
  seconds: number;
  layout: LandingLayout;
  /** Times they came back to the tab. */
  returns: number;
  exit: LandingExit;
}

export interface LandingReport {
  generatedAt: number;
  range: TrafficRange;
  days: number;
  layout: LandingFilter;
  totals: { people: number; visits: number; medianSeconds: number; left: number; wentOn: number; here: number };
  /** People, each counted once. Reached: scrolled at least this far. Left and went on: on their latest visit. */
  blocks: { key: string; label: string; reached: number; reachedPct: number; left: number; wentOn: number; medianSeconds: number }[];
  next: { path: string; people: number }[];
  people: (LandingProgress & {
    /** A short label of the latest session. */
    id: string;
    /** Bot ids of the wallets this person signed in with. */
    traders: string[];
    source: string;
    visits: number;
    lastAt: number;
    /** Seconds on each block over all their visits, in page order. */
    blocks: { label: string; seconds: number }[];
  })[];
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
};
const totalSeconds = (v: LandingVisit) => v.blocks.reduce((s, b) => s + b[1], 0);

/** later: page views of the same session, oldest first. */
function exitOf(v: LandingVisit, later: PageView[], now: number): LandingExit {
  const at = { block: v.last, label: labelOf(v.last), ...(v.via ? { via: v.via } : {}) };
  const loaded = v.next ? undefined : later.find((p) => p.event === "view" && p.path !== "/" && p.ts >= v.updatedAt - 5_000 && p.ts <= v.updatedAt + HANDOVER_MS);
  const path = v.next ?? loaded?.path;
  if (path) return { kind: "next", ...at, path };
  return { kind: !v.gone && now - v.updatedAt < QUIET_MS ? "here" : "left", ...at };
}

function viewsBySession(views: PageView[]): Map<string, PageView[]> {
  const out = new Map<string, PageView[]>();
  for (const v of views) {
    const l = out.get(v.sessionId);
    if (l) l.push(v);
    else out.set(v.sessionId, [v]);
  }
  return out;
}

/** One or more visits as one line: the deepest of them, the time of all, the end of the latest. Visits are oldest first. */
function progressOf(visits: LandingVisit[], later: PageView[], now: number): LandingProgress {
  const last = visits[visits.length - 1]!;
  const best = visits.reduce((a, b) => ((b.deep + 1) / b.blocks.length >= (a.deep + 1) / a.blocks.length ? b : a));
  return {
    deepest: labelOf(best.blocks[best.deep]![0]), reached: best.deep + 1, of: best.blocks.length, seconds: visits.reduce((s, v) => s + totalSeconds(v), 0),
    layout: last.layout, returns: visits.reduce((s, v) => s + v.returns, 0), exit: exitOf(last, later, now),
  };
}

/** For the list of single sessions in the journey report. */
export function landingBySession(visits: LandingVisit[], views: PageView[], now: number): Map<string, LandingProgress> {
  const bySession = new Map<string, LandingVisit[]>(), later = viewsBySession(views);
  for (const v of visits) bySession.set(v.sessionId, [...(bySession.get(v.sessionId) ?? []), v]);
  return new Map([...bySession].map(([id, list]) => [id, progressOf(list, later.get(id) ?? [], now)]));
}

/** PC order, with the blocks only a phone has put after the one they follow there. */
function blockOrder(layout: LandingFilter): string[] {
  if (layout !== "all") return [...LANDING_BLOCKS[layout]];
  const out: string[] = [...LANDING_BLOCKS.pc];
  LANDING_BLOCKS.phone.forEach((b, i) => {
    if (!out.includes(b)) out.splice(out.indexOf(LANDING_BLOCKS.phone[i - 1]!) + 1, 0, b);
  });
  return out;
}

/** trader: only the person who signed in with that wallet. */
export function buildLanding(i: { now: number; range: TrafficRange; layout: LandingFilter; visits: LandingVisit[]; views: PageView[]; trader?: string }): LandingReport {
  const who = peopleBySession(i.views), later = viewsBySession(i.views);
  const traders = new Map<string, Set<string>>();
  for (const v of i.views) {
    if (!v.wallet) continue;
    const person = who.get(v.sessionId)!;
    traders.set(person, (traders.get(person) ?? new Set()).add(traderKey(v.wallet)));
  }
  const byPerson = new Map<string, LandingVisit[]>();
  for (const v of [...i.visits].sort((a, b) => a.startedAt - b.startedAt)) {
    if (i.layout !== "all" && v.layout !== i.layout) continue;
    const person = who.get(v.sessionId) ?? `s:${v.sessionId}`;
    if (i.trader && !traders.get(person)?.has(i.trader)) continue;
    const l = byPerson.get(person);
    if (l) l.push(v);
    else byPerson.set(person, [v]);
  }

  const order = blockOrder(i.layout);
  const stat = new Map(order.map((k) => [k, { reached: 0, left: 0, wentOn: 0, seconds: [] as number[] }]));
  const next = new Map<string, number>();
  const ends = { left: 0, next: 0, here: 0 };
  const people: LandingReport["people"] = [];
  let visitCount = 0;
  for (const [person, visits] of byPerson) {
    const last = visits[visits.length - 1]!, entry = later.get(visits[0]!.sessionId)?.[0];
    const p = progressOf(visits, later.get(last.sessionId) ?? [], i.now);
    const seconds = new Map<string, number>(), reached = new Set<string>();
    for (const v of visits) {
      v.blocks.forEach(([b, s], k) => {
        seconds.set(b, (seconds.get(b) ?? 0) + s);
        if (k <= v.deep) reached.add(b);
      });
    }
    for (const b of reached) {
      const s = stat.get(b);
      if (!s) continue;
      s.reached++;
      s.seconds.push(seconds.get(b) ?? 0);
    }
    const end = stat.get(p.exit.block);
    if (end && p.exit.kind === "left") end.left++;
    if (end && p.exit.kind === "next") end.wentOn++;
    ends[p.exit.kind]++;
    if (p.exit.path) next.set(p.exit.path, (next.get(p.exit.path) ?? 0) + 1);
    visitCount += visits.length;
    people.push({
      ...p, id: last.sessionId.slice(-6), traders: [...(traders.get(person) ?? [])], source: entry?.utmSource ? `utm ${entry.utmSource}` : entry?.referrerHost ?? "direct",
      visits: visits.length, lastAt: last.updatedAt, blocks: order.filter((b) => reached.has(b)).map((b) => ({ label: labelOf(b), seconds: seconds.get(b) ?? 0 })),
    });
  }
  people.sort((a, b) => b.lastAt - a.lastAt);
  return {
    generatedAt: i.now, range: i.range, days: TRAFFIC_RANGES[i.range], layout: i.layout,
    totals: { people: people.length, visits: visitCount, medianSeconds: median(people.map((p) => p.seconds)), left: ends.left, wentOn: ends.next, here: ends.here },
    blocks: order.map((key) => {
      const s = stat.get(key)!;
      const phoneOnly = i.layout === "all" && !(LANDING_BLOCKS.pc as readonly string[]).includes(key);
      return { key, label: phoneOnly ? `${labelOf(key)} (phone)` : labelOf(key), reached: s.reached, reachedPct: people.length ? Math.round((s.reached / people.length) * 100) : 0, left: s.left, wentOn: s.wentOn, medianSeconds: median(s.seconds) };
    }),
    next: [...next].map(([path, n]) => ({ path, people: n })).sort((a, b) => b.people - a.people || a.path.localeCompare(b.path)).slice(0, 10),
    people: people.slice(0, MAX_PEOPLE),
  };
}
