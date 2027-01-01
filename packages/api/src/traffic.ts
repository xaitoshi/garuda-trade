import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import { parseWallet } from "./auth.js";
import { SGT_OFFSET_MS } from "./admin-stats.js";

/** First-party visit tracking (docs/prd/admin-traffic.md). Aggregates only leave this module toward the admin UI. */

const DAY_MS = 86_400_000;
export const TRAFFIC_RETENTION_DAYS = 180;
export const TRACK_LIMIT = { limit: 60, windowMs: 60_000 } as const;
export const TRAFFIC_RANGES = { "7d": 7, "30d": 30 } as const;
export type TrafficRange = keyof typeof TRAFFIC_RANGES;
export const DEVICES = ["mobile", "tablet", "desktop", "unknown"] as const;
export type Device = (typeof DEVICES)[number];
export type TrackEvent = "view" | "connect";

export interface PageView {
  id: string;
  ts: number;
  event: TrackEvent;
  path: string;
  referrerHost: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  device: Device;
  sessionId: string;
  visitorHash: string;
  wallet: string | null;
}

export interface TrafficStore {
  insert(v: PageView): Promise<void>;
  /** Rows with ts >= sinceMs, oldest first. */
  since(sinceMs: number): Promise<PageView[]>;
  /** Delete rows older than beforeMs. Returns how many went. */
  prune(beforeMs: number): Promise<number>;
  /** Pre-tracking daily estimates from the server logs (migration 027), oldest first. Optional: absent means no history. */
  history?(): Promise<TrafficLogEstimate[]>;
}

/** One day of estimated traffic from the nginx logs, before first-party tracking went live. Aggregates only. */
export interface TrafficLogEstimate {
  /** SGT day, YYYY-MM-DD. */
  day: string;
  appVisitors: number;
  pageLoads: number;
  pageLoadIps: number;
  source: string;
  note: string | null;
}

/** A Postgres date as YYYY-MM-DD (pg returns a Date at local midnight; pg-mem may return a string). */
export function dayString(v: unknown): string {
  if (v instanceof Date) {
    const p = (n: number) => String(n).padStart(2, "0");
    return v.getFullYear() + "-" + p(v.getMonth() + 1) + "-" + p(v.getDate());
  }
  return String(v).slice(0, 10);
}

export interface TrafficHistory {
  days: TrafficLogEstimate[];
  from: string | null;
  to: string | null;
  source: string;
}

export class InMemoryTrafficStore implements TrafficStore {
  readonly rows: PageView[] = [];
  async insert(v: PageView) {
    this.rows.push({ ...v });
  }
  async since(sinceMs: number) {
    return this.rows.filter((r) => r.ts >= sinceMs).sort((a, b) => a.ts - b.ts).map((r) => ({ ...r }));
  }
  async prune(beforeMs: number) {
    const keep = this.rows.filter((r) => r.ts >= beforeMs);
    const gone = this.rows.length - keep.length;
    this.rows.length = 0;
    this.rows.push(...keep);
    return gone;
  }
  async history() {
    return this.estimates.map((e) => ({ ...e }));
  }
  /** Test/demo seed for the log estimates. */
  readonly estimates: TrafficLogEstimate[] = [];
}

export class PgTrafficStore implements TrafficStore {
  constructor(private readonly db: Db) {}
  async insert(v: PageView) {
    await this.db.query(
      "INSERT INTO page_views (id, ts, event, path, referrer_host, utm_source, utm_medium, utm_campaign, device, session_id, visitor_hash, wallet) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)",
      [v.id, v.ts, v.event, v.path, v.referrerHost, v.utmSource, v.utmMedium, v.utmCampaign, v.device, v.sessionId, v.visitorHash, v.wallet],
    );
  }
  async since(sinceMs: number) {
    const r = await this.db.query<Record<string, unknown>>("SELECT * FROM page_views WHERE ts >= $1 ORDER BY ts ASC", [sinceMs]);
    const s = (x: unknown) => (x === null || x === undefined ? null : String(x));
    return r.rows.map((row) => ({
      id: String(row.id),
      ts: Number(row.ts),
      event: row.event === "connect" ? ("connect" as const) : ("view" as const),
      path: String(row.path),
      referrerHost: s(row.referrer_host),
      utmSource: s(row.utm_source),
      utmMedium: s(row.utm_medium),
      utmCampaign: s(row.utm_campaign),
      device: (DEVICES as readonly string[]).includes(String(row.device)) ? (String(row.device) as Device) : "unknown",
      sessionId: String(row.session_id),
      visitorHash: String(row.visitor_hash),
      wallet: s(row.wallet),
    }));
  }
  async prune(beforeMs: number) {
    const r = await this.db.query("DELETE FROM page_views WHERE ts < $1", [beforeMs]);
    return r.rowCount ?? 0;
  }
  async history() {
    const r = await this.db.query<Record<string, unknown>>(
      "SELECT day, app_visitors, page_loads, page_load_ips, source, note FROM traffic_log_estimates ORDER BY day ASC",
    );
    return r.rows.map((row) => ({
      day: dayString(row.day),
      appVisitors: Number(row.app_visitors),
      pageLoads: Number(row.page_loads),
      pageLoadIps: Number(row.page_load_ips),
      source: String(row.source ?? "nginx-log"),
      note: row.note === null || row.note === undefined ? null : String(row.note),
    }));
  }
}

// ------------------------------------------------------------------ request hygiene

/** Obvious non-humans: crawlers, headless browsers, link-preview and chat fetchers, HTTP libraries, uptime monitors.
 * TelegramBot, Discordbot and Slackbot match "bot". The Phantom and Telegram in-app browsers are real buyers and must pass. */
const BOT_RE =
  /bot|crawl|spider|slurp|headless|preview|fetch|facebookexternalhit|embedly|whatsapp|skype|lighthouse|pingdom|uptime|monitor|phantomjs|puppeteer|playwright|selenium|scrapy|curl|wget|python|httpclient|http-client|okhttp|java\/|go-http|libwww|axios|postman|insomnia/i;

export function isBotUserAgent(ua: string | undefined | null): boolean {
  const s = (ua ?? "").trim();
  return s.length < 8 || BOT_RE.test(s);
}

const first = (h: string | string[] | undefined): string | undefined => (Array.isArray(h) ? h[0] : h)?.trim() || undefined;

/** The client IP behind nginx: X-Real-IP, else the first X-Forwarded-For hop, else the socket address. */
export function clientIp(headers: Record<string, string | string[] | undefined>, socketIp: string): string {
  const real = first(headers["x-real-ip"]);
  if (real) return real.slice(0, 64);
  const fwd = first(headers["x-forwarded-for"])?.split(",")[0]?.trim();
  if (fwd) return fwd.slice(0, 64);
  return socketIp;
}

/** The SGT day number (days since epoch). Salts rotate at SGT midnight so a visitor never straddles an SGT day. */
export const sgtDay = (ts: number): number => Math.floor((ts + SGT_OFFSET_MS) / DAY_MS);

/**
 * sha256(secret | ip | user agent). Neither input is recoverable from it. It stays the same from day to day, so a person
 * who comes back is one visitor and not one per day (until December 2026 the salt changed daily).
 */
export function visitorHash(secret: string, ip: string, ua: string): string {
  return createHash("sha256").update(`${secret}|visitor|${ip}|${ua}`).digest("hex").slice(0, 32);
}

/**
 * Who is who: sessions that share a visitor hash or a wallet are one person. This joins a phone and a laptop signed in
 * to the same wallet, and a person whose address changed in the middle of a session. Returns a person key per session.
 */
export function peopleBySession(rows: Pick<PageView, "sessionId" | "visitorHash" | "wallet">[]): Map<string, string> {
  const parent = new Map<string, string>();
  const root = (k: string): string => {
    let r = k;
    while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
    for (let c = k; c !== r; ) {
      const next = parent.get(c)!;
      parent.set(c, r);
      c = next;
    }
    return r;
  };
  const join = (a: string, b: string) => {
    if (!parent.has(a)) parent.set(a, a);
    if (!parent.has(b)) parent.set(b, b);
    const x = root(a), y = root(b);
    if (x !== y) parent.set(y, x);
  };
  for (const r of rows) {
    join(`s:${r.sessionId}`, `v:${r.visitorHash}`);
    if (r.wallet) join(`s:${r.sessionId}`, `w:${r.wallet}`);
  }
  return new Map([...new Set(rows.map((r) => r.sessionId))].map((id) => [id, root(`s:${id}`)]));
}

const cap = (v: unknown, n: number): string | null => {
  if (typeof v !== "string") return null;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, n);
  return t || null;
};

/** Route patterns that carry an id: collapsed so top pages stay readable and no account id is stored. */
const DYNAMIC: [RegExp, string][] = [
  [/^\/terminal\/[^/]+$/, "/terminal/:id"],
  [/^\/barracks\/[^/]+$/, "/barracks/:id"],
  [/^\/revive\/[^/]+$/, "/revive/:id"],
  [/^\/a\/[^/]+$/, "/a/:id"],
  [/^\/social\/u\/[^/]+$/, "/social/u/:handle"],
  [/^\/social\/p\/[^/]+$/, "/social/p/:id"],
  [/^\/m\/(trade|payout|challenge|desk)\/[^/]+$/, "/m/$1/:id"],
  [/^\/m\/trader\/[^/]+$/, "/m/trader/:handle"],
];

/** Path only: no query, no hash, no trailing slash, ids collapsed. Null for anything that is not a plain app path. */
export function normalizePath(raw: unknown): string | null {
  const p0 = cap(raw, 200);
  if (!p0 || !p0.startsWith("/") || p0.startsWith("//")) return null;
  let p = p0.split(/[?#]/)[0]!;
  if (p.length > 1) p = p.replace(/\/+$/, "");
  if (p === "/admin" || p.startsWith("/admin/")) return null;
  for (const [re, to] of DYNAMIC) if (re.test(p)) return p.replace(re, to);
  return p || "/";
}

/** A host name only (no scheme, path, port or userinfo). Null when it does not look like one. */
export function normalizeHost(raw: unknown): string | null {
  const s = cap(raw, 100)?.toLowerCase();
  if (!s) return null;
  let h = s;
  try {
    if (s.includes("/") || s.includes(":")) h = new URL(s.includes("//") ? s : `https://${s}`).hostname;
  } catch {
    return null;
  }
  h = h.replace(/^www\./, "");
  return /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(h) && h.includes(".") ? h : null;
}

export interface TrackInput {
  event: TrackEvent;
  path: string;
  referrerHost: string | null;
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  device: Device;
  sessionId: string;
  wallet: string | null;
}

/** Parse the beacon body (a JSON string from sendBeacon/fetch or an already-parsed object). Null when it is unusable. */
export function parseTrackBody(body: unknown): TrackInput | null {
  let o: unknown = body;
  if (typeof body === "string") {
    if (body.length > 2048) return null;
    try {
      o = JSON.parse(body);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const b = o as Record<string, unknown>;
  const path = normalizePath(b.path);
  const sessionId = cap(b.session, 64);
  if (!path || !sessionId || !/^[A-Za-z0-9_-]{8,64}$/.test(sessionId)) return null;
  const walletRaw = cap(b.wallet, 64);
  const device = typeof b.device === "string" && (DEVICES as readonly string[]).includes(b.device) ? (b.device as Device) : "unknown";
  const utm = (v: unknown) => cap(v, 64)?.toLowerCase() ?? null;
  return {
    event: b.event === "connect" ? "connect" : "view",
    path,
    referrerHost: normalizeHost(b.referrer),
    utmSource: utm(b.utm_source),
    utmMedium: utm(b.utm_medium),
    utmCampaign: utm(b.utm_campaign),
    device,
    sessionId,
    wallet: walletRaw && parseWallet(walletRaw) ? walletRaw : null,
  };
}

// ------------------------------------------------------------------ recording

export interface TrafficOptions {
  store: TrafficStore;
  now?: () => number;
  /** Mixed into the daily salt. Absent: random per process (a restart only splits that day's visitors). */
  secret?: string;
}

export class TrafficService {
  readonly store: TrafficStore;
  private readonly now: () => number;
  private readonly secret: string;
  private lastPrune = 0;

  constructor(o: TrafficOptions) {
    this.store = o.store;
    this.now = o.now ?? Date.now;
    this.secret = o.secret || randomBytes(32).toString("hex");
  }

  /** Never throws: tracking must not break a page. Returns whether a row was stored. */
  async record(body: unknown, ip: string, ua: string | undefined): Promise<boolean> {
    try {
      if (isBotUserAgent(ua)) return false;
      const input = parseTrackBody(body);
      if (!input) return false;
      const ts = this.now();
      await this.store.insert({ id: randomUUID(), ts, ...input, visitorHash: visitorHash(this.secret, ip, ua!.slice(0, 400)) });
      void this.maybePrune(ts);
      return true;
    } catch {
      return false;
    }
  }

  private async maybePrune(ts: number) {
    if (ts - this.lastPrune < 6 * 3_600_000) return;
    this.lastPrune = ts;
    try {
      await this.store.prune(ts - TRAFFIC_RETENTION_DAYS * DAY_MS);
    } catch {
      /* retry on the next window */
    }
  }

  async report(range: TrafficRange, newWalletFirstSeen: number[] | null): Promise<TrafficReport> {
    const t = this.now();
    const start = trafficSince(t, range);
    const report = buildTraffic({ now: t, range, rows: await this.store.since(start), newWalletFirstSeen });
    let days: TrafficLogEstimate[] = [];
    try {
      days = this.store.history ? await this.store.history() : [];
    } catch (e) {
      days = []; // table missing (migration 027 not applied yet): the live report still works
    }
    days = [...days].sort((a, b) => a.day.localeCompare(b.day));
    report.history = { days, from: days[0]?.day ?? null, to: days[days.length - 1]?.day ?? null, source: days[0]?.source ?? "nginx-log" };
    return report;
  }
}

// ------------------------------------------------------------------ aggregates

export interface TrafficReport {
  generatedAt: number;
  tz: "Asia/Singapore";
  range: TrafficRange;
  days: number;
  totals: { views: number; visitors: number; sessions: number };
  /** One entry per SGT day, oldest first, always `days` entries. */
  daily: { date: string; views: number; visitors: number; sessions: number }[];
  topPages: { path: string; views: number; visitors: number }[];
  topReferrers: { host: string; sessions: number }[];
  directSessions: number;
  topUtmSources: { source: string; sessions: number }[];
  devices: { device: Device; sessions: number; sharePct: number }[];
  conversion: {
    /** Visitors with at least one session that began signed out. */
    anonVisitors: number;
    /** Of those, visitors whose session later had a wallet signed in. */
    connectedVisitors: number;
    ratePct: number | null;
    /** Sessions that began already signed in (returning users): left out of the rate. */
    alreadySignedInSessions: number;
  };
  /** Wallets whose first sign-in falls inside the range. Null when sign-ins are not recorded. */
  newWallets: number | null;
  /** Estimated daily traffic from the server logs before tracking went live (migration 027). Empty when unavailable. */
  history: TrafficHistory;
}

/** First ms of the first SGT day in the window (today and the days-1 before it). */
export function trafficSince(now: number, range: TrafficRange): number {
  return (sgtDay(now) - (TRAFFIC_RANGES[range] - 1)) * DAY_MS - SGT_OFFSET_MS;
}

const TOP = 10;
const pct = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 10 : 0);
const dateOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const top = <T>(m: Map<string, T>, score: (v: T) => number, n = TOP) => [...m.entries()].sort((a, b) => score(b[1]) - score(a[1]) || a[0].localeCompare(b[0])).slice(0, n);

export function buildTraffic(i: { now: number; range: TrafficRange; rows: PageView[]; newWalletFirstSeen: number[] | null }): TrafficReport & { history: TrafficHistory } {
  const days = TRAFFIC_RANGES[i.range];
  const start = trafficSince(i.now, i.range);
  const rows = i.rows.filter((r) => r.ts >= start && r.ts <= i.now);
  const firstDay = sgtDay(start);

  const daily = Array.from({ length: days }, (_, k) => ({ views: 0, visitors: new Set<string>(), sessions: new Set<string>() }));
  const pages = new Map<string, { views: number; visitors: Set<string> }>();
  const visitors = new Set<string>();
  const sessions = new Set<string>();
  let views = 0;

  interface Sess { visitor: string; first: PageView; walletLater: boolean; walletFirst: boolean; device: Device }
  const bySession = new Map<string, Sess>();

  const people = peopleBySession(rows);
  for (const r of rows) { // oldest first
    const person = people.get(r.sessionId)!;
    visitors.add(person);
    sessions.add(r.sessionId);
    const d = daily[sgtDay(r.ts) - firstDay];
    d?.visitors.add(person);
    d?.sessions.add(r.sessionId);
    if (r.event === "view") {
      views++;
      if (d) d.views++;
      const p = pages.get(r.path) ?? { views: 0, visitors: new Set<string>() };
      p.views++;
      p.visitors.add(person);
      pages.set(r.path, p);
    }
    const s = bySession.get(r.sessionId);
    if (!s) bySession.set(r.sessionId, { visitor: person, first: r, walletFirst: r.wallet !== null, walletLater: false, device: r.device });
    else if (r.wallet !== null && !s.walletFirst) s.walletLater = true;
  }

  const refs = new Map<string, number>();
  const utms = new Map<string, number>();
  const devs = new Map<Device, number>();
  let direct = 0;
  let signedInAtStart = 0;
  const anon = new Set<string>();
  const converted = new Set<string>();
  for (const s of bySession.values()) {
    const f = s.first;
    if (f.referrerHost) refs.set(f.referrerHost, (refs.get(f.referrerHost) ?? 0) + 1);
    else direct++;
    if (f.utmSource) utms.set(f.utmSource, (utms.get(f.utmSource) ?? 0) + 1);
    devs.set(s.device, (devs.get(s.device) ?? 0) + 1);
    if (s.walletFirst) signedInAtStart++;
    else {
      anon.add(s.visitor);
      if (s.walletLater) converted.add(s.visitor);
    }
  }

  return {
    generatedAt: i.now,
    tz: "Asia/Singapore",
    range: i.range,
    days,
    totals: { views, visitors: visitors.size, sessions: sessions.size },
    daily: daily.map((d, k) => ({ date: dateOf(firstDay + k), views: d.views, visitors: d.visitors.size, sessions: d.sessions.size })),
    topPages: top(pages, (p) => p.views).map(([path, p]) => ({ path, views: p.views, visitors: p.visitors.size })),
    topReferrers: top(refs, (n) => n).map(([host, n]) => ({ host, sessions: n })),
    directSessions: direct,
    topUtmSources: top(utms, (n) => n).map(([source, n]) => ({ source, sessions: n })),
    devices: [...devs.entries()].sort((a, b) => b[1] - a[1]).map(([device, n]) => ({ device, sessions: n, sharePct: pct(n, bySession.size) })),
    conversion: {
      anonVisitors: anon.size,
      connectedVisitors: converted.size,
      ratePct: anon.size ? pct(converted.size, anon.size) : null,
      alreadySignedInSessions: signedInAtStart,
    },
    newWallets: i.newWalletFirstSeen ? i.newWalletFirstSeen.filter((t) => t >= start && t <= i.now).length : null,
    history: { days: [], from: null, to: null, source: "nginx-log" },
  };
}
