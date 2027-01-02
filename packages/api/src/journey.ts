import { randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import { buildLanding, landingBySession, parseLanding, pgLandings, pgSaveLanding, type LandingFilter, type LandingProgress, type LandingReport, type LandingVisit } from "./landing.js";
import { TRAFFIC_RANGES, isBotUserAgent, normalizePath, peopleBySession, trafficSince, type Device, type PageView, type TrafficRange, type TrafficStore } from "./traffic.js";

/**
 * Visitor journeys (docs/prd/visitor-journeys.md): which pages a visit opened, how far it scrolled, where it stopped, what
 * it clicked and how long each part took. Sessions are the random per-tab ids page views already use. Nothing here holds a
 * wallet, email, IP or typed text, and session ids leave only as a short label.
 */

const DAY_MS = 86_400_000;
export const JOURNEY_RETENTION_DAYS = 90;
export const JOURNEY_MAX_EVENTS = 60;
export const JOURNEY_KINDS = ["page", "stop", "leave", "click", "step"] as const;
export type JourneyKind = (typeof JOURNEY_KINDS)[number];
/** Sign-in and checkout steps the web app reports. Anything else is dropped. */
export const JOURNEY_STEPS = ["signin_open", "signin_window", "signin_done", "pay_usdc", "pay_card", "card_window", "usdc_arrived", "wallet_prompt", "paid", "pay_failed", "page_error", "page_freeze", "page_crash"] as const;
export type JourneyStep = (typeof JOURNEY_STEPS)[number];

export interface JourneyEvent {
  id: string;
  ts: number;
  sessionId: string;
  /** Page visit number inside the session: ties stops, clicks and the leave to their page. */
  visit: number;
  kind: JourneyKind;
  path: string;
  /** stop: section heading. click: button label. step: step name. */
  target: string | null;
  detail: string | null;
  /** stop: seconds there. leave: active seconds on the page so far. */
  seconds: number | null;
  /** leave: deepest scroll, percent. */
  depth: number | null;
}

export interface JourneyStore {
  insert(events: JourneyEvent[]): Promise<void>;
  /** Events with ts >= sinceMs, oldest first. */
  since(sinceMs: number): Promise<JourneyEvent[]>;
  /** One home page visit. The same id again updates it, if the copy is newer. */
  saveLanding(v: LandingVisit): Promise<void>;
  /** Home page visits that began at or after sinceMs, oldest first. */
  landings(sinceMs: number): Promise<LandingVisit[]>;
  /** Delete events and home page visits older than beforeMs. Returns how many events went. */
  prune(beforeMs: number): Promise<number>;
}

export class InMemoryJourneyStore implements JourneyStore {
  rows: JourneyEvent[] = [];
  readonly visits = new Map<string, LandingVisit>();
  async insert(events: JourneyEvent[]) {
    this.rows.push(...events.map((e) => ({ ...e })));
  }
  async since(sinceMs: number) {
    return this.rows.filter((r) => r.ts >= sinceMs).sort((a, b) => a.ts - b.ts).map((r) => ({ ...r }));
  }
  async saveLanding(v: LandingVisit) {
    const was = this.visits.get(v.id);
    if (was && (was.sessionId !== v.sessionId || was.seq >= v.seq)) return;
    this.visits.set(v.id, { ...v, startedAt: was?.startedAt ?? v.startedAt });
  }
  async landings(sinceMs: number) {
    return [...this.visits.values()].filter((v) => v.startedAt >= sinceMs).sort((a, b) => a.startedAt - b.startedAt).map((v) => ({ ...v }));
  }
  async prune(beforeMs: number) {
    for (const v of this.visits.values()) if (v.startedAt < beforeMs) this.visits.delete(v.id);
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => r.ts >= beforeMs);
    return n - this.rows.length;
  }
}

/** A report never loads more than this many rows (the newest win). */
const MAX_REPORT_ROWS = 200_000;

export class PgJourneyStore implements JourneyStore {
  constructor(private readonly db: Db) {}
  async insert(events: JourneyEvent[]) {
    if (!events.length) return;
    const params: unknown[] = [];
    const rows = events.map((e) => {
      const at = params.length;
      params.push(e.id, e.ts, e.sessionId, e.visit, e.kind, e.path, e.target, e.detail, e.seconds, e.depth);
      return `(${Array.from({ length: 10 }, (_, i) => `$${at + i + 1}`).join(",")})`;
    });
    await this.db.query(`INSERT INTO journey_events (id, ts, session_id, visit, kind, path, target, detail, seconds, depth) VALUES ${rows.join(",")}`, params);
  }
  async since(sinceMs: number) {
    const r = await this.db.query<Record<string, unknown>>(`SELECT * FROM journey_events WHERE ts >= $1 ORDER BY ts DESC LIMIT ${MAX_REPORT_ROWS}`, [sinceMs]);
    const s = (x: unknown) => (x === null || x === undefined ? null : String(x));
    const n = (x: unknown) => (x === null || x === undefined ? null : Number(x));
    return r.rows.reverse().map((row) => ({
      id: String(row.id), ts: Number(row.ts), sessionId: String(row.session_id), visit: Number(row.visit), kind: String(row.kind) as JourneyKind,
      path: String(row.path), target: s(row.target), detail: s(row.detail), seconds: n(row.seconds), depth: n(row.depth),
    }));
  }
  saveLanding(v: LandingVisit) {
    return pgSaveLanding(this.db, v);
  }
  landings(sinceMs: number) {
    return pgLandings(this.db, sinceMs, MAX_REPORT_ROWS);
  }
  async prune(beforeMs: number) {
    await this.db.query("DELETE FROM landing_visits WHERE started_at < $1", [beforeMs]);
    return (await this.db.query("DELETE FROM journey_events WHERE ts < $1", [beforeMs])).rowCount ?? 0;
  }
}

// ------------------------------------------------------------------ input

/** Labels come from the page, which can show a wallet or an email. Strip those again here: the browser is not trusted. */
export function cleanLabel(v: unknown, max = 60): string | null {
  if (typeof v !== "string") return null;
  const t = v
    .slice(0, 400)
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\S+@\S+\.\S+/g, "[email]")
    .replace(/@\w{2,}/g, "[handle]")
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{3,8}(?:\.{2,3}|…)[1-9A-HJ-NP-Za-km-z]{3,8}\b/g, "[wallet]")
    .replace(/\b(?=\w*\d)[1-9A-HJ-NP-Za-km-z]{20,}\b/g, "[id]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
  return t || null;
}

const int = (v: unknown, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null);
/** A tab that slept can report late. Older than this is clamped, so a wrong clock cannot rewrite history. */
const MAX_LAG_MS = 30 * 60_000;

/** The checked envelope of a beacon, or null. */
function openBody(body: unknown): { session: string; now: number; events: unknown[]; landing?: unknown } | null {
  let o: unknown = body;
  if (typeof body === "string") {
    try {
      o = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== "object") return null;
  const b = o as { session?: unknown; now?: unknown; events?: unknown; landing?: unknown };
  if (typeof b.session !== "string" || !/^[A-Za-z0-9_-]{8,64}$/.test(b.session) || typeof b.now !== "number" || !Array.isArray(b.events)) return null;
  return b as { session: string; now: number; events: unknown[]; landing?: unknown };
}

/** The home page visit inside a beacon, or null. */
export function parseLandingBody(body: unknown, now: number): LandingVisit | null {
  const b = openBody(body);
  return b && b.landing !== undefined ? parseLanding(b.landing, b.session, b.now, now, cleanLabel) : null;
}

export function parseJourneyBody(body: unknown, now: number): JourneyEvent[] {
  const b = openBody(body);
  if (!b) return [];
  const out: JourneyEvent[] = [];
  for (const raw of b.events.slice(0, JOURNEY_MAX_EVENTS)) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    const kind = e.kind as JourneyKind;
    const path = normalizePath(e.path);
    const visit = int(e.visit, 100_000);
    if (!JOURNEY_KINDS.includes(kind) || !path || visit === null || typeof e.at !== "number") continue;
    const target = cleanLabel(e.target);
    if (kind === "step" ? !(JOURNEY_STEPS as readonly string[]).includes(target ?? "") : (kind === "click" || kind === "stop") && !target) continue;
    const lag = Math.min(MAX_LAG_MS, Math.max(0, b.now - e.at));
    out.push({
      id: randomUUID(), ts: now - (Number.isFinite(lag) ? Math.round(lag) : 0), sessionId: b.session, visit, kind, path, target,
      detail: kind === "step" ? cleanLabel(e.detail, target?.startsWith("page_") ? 90 : 40) : null,
      seconds: kind === "stop" || kind === "leave" ? int(e.seconds, 14_400) : null,
      depth: kind === "leave" ? int(e.depth, 100) : null,
    });
  }
  return out;
}

export class JourneyService {
  private lastPrune = 0;
  constructor(private readonly o: { store: JourneyStore; traffic: TrafficStore; now?: () => number }) {}
  private now() {
    return (this.o.now ?? Date.now)();
  }
  /** Never throws: tracking must not break a page. Returns how many events were kept, a home page visit included. */
  async record(body: unknown, ua: string | undefined): Promise<number> {
    try {
      if (isBotUserAgent(ua)) return 0;
      const ts = this.now();
      const events = parseJourneyBody(body, ts);
      await this.o.store.insert(events);
      const landing = parseLandingBody(body, ts);
      if (landing) await this.o.store.saveLanding(landing);
      if (ts - this.lastPrune > 6 * 3_600_000) {
        this.lastPrune = ts;
        void this.o.store.prune(ts - JOURNEY_RETENTION_DAYS * DAY_MS).catch(() => undefined);
      }
      return events.length + (landing ? 1 : 0);
    } catch {
      return 0;
    }
  }
  async report(range: TrafficRange): Promise<JourneyReport> {
    const now = this.now();
    const start = trafficSince(now, range);
    const [events, views, landings] = await Promise.all([this.o.store.since(start), this.o.traffic.since(start), this.o.store.landings(start).catch(() => [])]);
    return buildJourneys({ now, range, events, views, landings });
  }
  /** How far people got on the home page. With a trader, that one person over all the time that is kept. */
  async landing(range: TrafficRange, layout: LandingFilter, trader?: string): Promise<LandingReport> {
    const now = this.now();
    const start = trader ? now - JOURNEY_RETENTION_DAYS * DAY_MS : trafficSince(now, range);
    const [visits, views] = await Promise.all([this.o.store.landings(start), this.o.traffic.since(start)]);
    return buildLanding({ now, range, layout, visits, views, ...(trader ? { trader } : {}) });
  }
}

// ------------------------------------------------------------------ report

export interface JourneyReport {
  generatedAt: number;
  range: TrafficRange;
  days: number;
  totals: { people: number; sessions: number; medianSeconds: number; medianPages: number; bouncePct: number; paid: number };
  /** Sessions that reached each step, in order. A step counts only when the ones before it were reached. */
  funnel: { key: string; label: string; people: number }[];
  cardFunnel: { key: string; label: string; people: number }[];
  /** Why payments failed, by sessions. */
  failures: { reason: string; people: number }[];
  pages: { path: string; people: number; medianSeconds: number; medianDepth: number; exitPct: number }[];
  stops: { path: string; section: string; people: number; medianSeconds: number }[];
  clicks: { path: string; label: string; clicks: number; people: number }[];
  /** The page broke, froze for over two seconds, or died, by page and message. */
  problems: { kind: string; path: string; detail: string; people: number; times: number; lastAt: number }[];
  journeys: {
    id: string;
    startedAt: number;
    seconds: number;
    device: Device;
    source: string;
    signedIn: boolean;
    paid: boolean;
    lastPath: string;
    /** How far they got on the home page, when they were there. */
    landing?: LandingProgress;
    events: { at: number; kind: JourneyKind; path: string; target?: string; detail?: string; seconds?: number; depth?: number }[];
  }[];
}

const median = (xs: number[]): number => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return Math.round(s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2);
};
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 100) : 0);
const MAX_JOURNEYS = 40;
const MAX_JOURNEY_EVENTS = 80;

export function buildJourneys(i: { now: number; range: TrafficRange; events: JourneyEvent[]; views: PageView[]; landings?: LandingVisit[] }): JourneyReport {
  const landing = landingBySession(i.landings ?? [], i.views, i.now);
  const sessions = new Map<string, JourneyEvent[]>();
  for (const e of i.events) {
    const l = sessions.get(e.sessionId);
    if (l) l.push(e);
    else sessions.set(e.sessionId, [e]);
  }
  const meta = new Map<string, { device: Device; source: string; signedIn: boolean }>();
  for (const v of i.views) {
    const m = meta.get(v.sessionId);
    if (!m) meta.set(v.sessionId, { device: v.device, source: v.utmSource ? `utm ${v.utmSource}` : v.referrerHost ?? "direct", signedIn: v.wallet !== null });
    else if (v.wallet !== null) m.signedIn = true;
  }

  // Counts below are people, not visits: the same person coming back five times is one.
  const people = peopleBySession(i.views);
  const pages = new Map<string, { people: Set<string>; seconds: number[]; depth: number[]; exits: number }>();
  const stops = new Map<string, { path: string; section: string; perSession: Map<string, number>; people: Set<string> }>();
  const clicks = new Map<string, { path: string; label: string; clicks: number; people: Set<string> }>();
  const failures = new Map<string, Set<string>>();
  const problems = new Map<string, { kind: string; path: string; detail: string; people: Set<string>; times: number; lastAt: number }>();
  const set = () => new Set<string>();
  const reached = { visit: set(), challenges: set(), signin: set(), signed: set(), pay: set(), paid: set() };
  const card = { pay_card: set(), card_window: set(), usdc_arrived: set(), paid: set() };
  const lengths: number[] = [];
  const pageCounts: number[] = [];
  let bounced = 0;
  const journeys: JourneyReport["journeys"] = [];

  for (const [sid, list] of sessions) {
    const who = people.get(sid) ?? `s:${sid}`;
    // A page can report its leave more than once (the tab was hidden, then came back): the last totals win.
    const visits = new Map<number, { path: string; seconds: number; depth: number }>();
    const steps = new Set<string>();
    let hasClick = false;
    for (const e of list) {
      const v = visits.get(e.visit) ?? { path: e.path, seconds: 0, depth: 0 };
      if (e.kind === "leave") {
        v.seconds = Math.max(v.seconds, e.seconds ?? 0);
        v.depth = Math.max(v.depth, e.depth ?? 0);
      }
      visits.set(e.visit, v);
      if (e.kind === "step") {
        steps.add(e.target!);
        if (e.target!.startsWith("page_")) {
          const key = `${e.target}\n${e.path}\n${e.detail ?? ""}`;
          const x = problems.get(key) ?? { kind: e.target!, path: e.path, detail: e.detail ?? "", people: new Set(), times: 0, lastAt: 0 };
          x.people.add(who);
          x.times++;
          x.lastAt = Math.max(x.lastAt, e.ts);
          problems.set(key, x);
        }
        if (e.target === "pay_failed") {
          const reason = e.detail ?? "other";
          failures.set(reason, (failures.get(reason) ?? new Set()).add(who));
        }
      }
      if (e.kind === "stop") {
        const key = `${e.path}\n${e.target}`;
        const s = stops.get(key) ?? { path: e.path, section: e.target!, perSession: new Map(), people: new Set() };
        s.perSession.set(sid, (s.perSession.get(sid) ?? 0) + (e.seconds ?? 0));
        s.people.add(who);
        stops.set(key, s);
      }
      if (e.kind === "click") {
        hasClick = true;
        const key = `${e.path}\n${e.target}`;
        const c = clicks.get(key) ?? { path: e.path, label: e.target!, clicks: 0, people: new Set() };
        c.clicks++;
        c.people.add(who);
        clicks.set(key, c);
      }
    }
    const ordered = [...visits.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    const last = ordered[ordered.length - 1]!;
    for (const v of ordered) {
      const p = pages.get(v.path) ?? { people: new Set(), seconds: [], depth: [], exits: 0 };
      p.people.add(who);
      p.seconds.push(v.seconds);
      p.depth.push(v.depth);
      if (v === last) p.exits++;
      pages.set(v.path, p);
    }
    const seconds = ordered.reduce((s, v) => s + v.seconds, 0);
    lengths.push(seconds);
    pageCounts.push(ordered.length);
    if (ordered.length === 1 && !hasClick && steps.size === 0 && seconds < 10) bounced++;

    const m = meta.get(sid) ?? { device: "unknown" as const, source: "direct", signedIn: false };
    const signedIn = m.signedIn || steps.has("signin_done");
    const triedToPay = steps.has("pay_usdc") || steps.has("pay_card");
    const paid = steps.has("paid");
    // Later evidence implies the earlier step (a returning trader is already signed in), so the funnel never widens.
    const f = { paid, pay: triedToPay || paid, signed: false, signin: false, challenges: false };
    const onChallenges = ordered.some((v) => v.path === "/challenges" || v.path.startsWith("/challenges/"));
    f.challenges = onChallenges || f.pay;
    f.signed = f.challenges && (signedIn || f.pay);
    f.signin = f.challenges && (f.signed || steps.has("signin_open") || steps.has("signin_window"));
    reached.visit.add(who);
    if (f.challenges) reached.challenges.add(who);
    if (f.signin) reached.signin.add(who);
    if (f.signed) reached.signed.add(who);
    if (f.pay) reached.pay.add(who);
    if (f.paid) reached.paid.add(who);
    if (steps.has("pay_card")) {
      card.pay_card.add(who);
      if (steps.has("card_window")) card.card_window.add(who);
      if (steps.has("usdc_arrived")) card.usdc_arrived.add(who);
      if (paid) card.paid.add(who);
    }

    const t0 = list[0]!.ts;
    journeys.push({
      id: sid.slice(-6), startedAt: t0, seconds, device: m.device, source: m.source, signedIn, paid, lastPath: last.path,
      ...(landing.has(sid) ? { landing: landing.get(sid)! } : {}),
      // A stop is reported when it ends: show it at the moment it began.
      events: list.slice(0, MAX_JOURNEY_EVENTS).map((e) => ({
        at: Math.max(0, Math.round((e.ts - t0) / 1000) - (e.kind === "stop" ? e.seconds ?? 0 : 0)), kind: e.kind, path: e.path,
        ...(e.target ? { target: e.target } : {}), ...(e.detail ? { detail: e.detail } : {}),
        ...(e.seconds !== null ? { seconds: e.seconds } : {}), ...(e.depth !== null ? { depth: e.depth } : {}),
      })).sort((a, b) => a.at - b.at),
    });
  }

  const n = sessions.size;
  return {
    generatedAt: i.now,
    range: i.range,
    days: TRAFFIC_RANGES[i.range],
    totals: { people: reached.visit.size, sessions: n, medianSeconds: median(lengths), medianPages: median(pageCounts), bouncePct: pct(bounced, n), paid: reached.paid.size },
    funnel: [
      { key: "visit", label: "Visited", people: reached.visit.size },
      { key: "challenges", label: "Opened Challenges", people: reached.challenges.size },
      { key: "signin", label: "Opened sign-in", people: reached.signin.size },
      { key: "signed", label: "Signed in", people: reached.signed.size },
      { key: "pay", label: "Pressed Pay", people: reached.pay.size },
      { key: "paid", label: "Paid", people: reached.paid.size },
    ],
    cardFunnel: [
      { key: "pay_card", label: "Pressed Pay with card", people: card.pay_card.size },
      { key: "card_window", label: "Card window opened", people: card.card_window.size },
      { key: "usdc_arrived", label: "USDC arrived", people: card.usdc_arrived.size },
      { key: "paid", label: "Paid", people: card.paid.size },
    ],
    failures: [...failures].map(([reason, s]) => ({ reason, people: s.size })).sort((a, b) => b.people - a.people),
    problems: [...problems.values()].map((x) => ({ ...x, people: x.people.size })).sort((a, b) => b.lastAt - a.lastAt).slice(0, 25),
    pages: [...pages].map(([path, p]) => ({ path, people: p.people.size, medianSeconds: median(p.seconds), medianDepth: median(p.depth), exitPct: pct(p.exits, p.seconds.length) })).sort((a, b) => b.people - a.people).slice(0, 15),
    stops: [...stops.values()].map((s) => ({ path: s.path, section: s.section, people: s.people.size, medianSeconds: median([...s.perSession.values()]) })).sort((a, b) => b.people * b.medianSeconds - a.people * a.medianSeconds).slice(0, 20),
    clicks: [...clicks.values()].map((c) => ({ path: c.path, label: c.label, clicks: c.clicks, people: c.people.size })).sort((a, b) => b.clicks - a.clicks).slice(0, 25),
    journeys: journeys.sort((a, b) => b.startedAt - a.startedAt).slice(0, MAX_JOURNEYS),
  };
}
