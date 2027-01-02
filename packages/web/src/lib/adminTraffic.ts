import { count, shortDate } from "./adminStats";

export type TrafficRange = "7d" | "30d";

/** GET /admin/traffic. Aggregates only: the server never sends a wallet, email, IP or visitor id. */
export type AdminTraffic = {
  generatedAt: number;
  tz: "Asia/Singapore";
  range: TrafficRange;
  days: number;
  totals: { views: number; visitors: number; sessions: number };
  daily: { date: string; views: number; visitors: number; sessions: number }[];
  topPages: { path: string; views: number; visitors: number }[];
  topReferrers: { host: string; sessions: number }[];
  directSessions: number;
  topUtmSources: { source: string; sessions: number }[];
  devices: { device: string; sessions: number; sharePct: number }[];
  conversion: { anonVisitors: number; connectedVisitors: number; ratePct: number | null; alreadySignedInSessions: number };
  newWallets: number | null;
  /** Estimated daily traffic from the server logs before tracking went live. Absent on an older API. */
  history?: TrafficHistory;
};

export type TrafficLogEstimate = { day: string; appVisitors: number; pageLoads: number; pageLoadIps: number; source: string; note: string | null };
export type TrafficHistory = { days: TrafficLogEstimate[]; from: string | null; to: string | null; source: string };

export interface HistoryBar { day: string; label: string; appVisitors: number; x: number; w: number; h: number }

/** Bar geometry for the estimated-history chart (app visitors per day). */
export function historyBars(days: TrafficLogEstimate[], width: number, height: number, gap = 4): { bars: HistoryBar[]; max: number } {
  const max = Math.max(1, ...days.map((d) => d.appVisitors));
  const w = days.length ? Math.max(1, (width - gap * (days.length - 1)) / days.length) : 0;
  return {
    max,
    bars: days.map((d, i) => ({ day: d.day, label: shortDate(d.day), appVisitors: d.appVisitors, x: i * (w + gap), w, h: (d.appVisitors / max) * height })),
  };
}

export const pctText = (n: number | null | undefined): string => (n === null || n === undefined ? "n/a" : `${Number.isInteger(n) ? n : n.toFixed(1)}%`);

export interface Bar { date: string; label: string; views: number; visitors: number; x: number; w: number; h: number; hv: number }

/** Bar geometry for the daily chart: views as bars with the visitors in front. Heights are 0 when a day has no views. */
export function chartBars(daily: AdminTraffic["daily"], width: number, height: number, gap = 3): { bars: Bar[]; max: number } {
  const max = Math.max(1, ...daily.map((d) => d.views));
  const w = daily.length ? Math.max(1, (width - gap * (daily.length - 1)) / daily.length) : 0;
  const bars = daily.map((d, i) => ({
    date: d.date,
    label: shortDate(d.date),
    views: d.views,
    visitors: d.visitors,
    x: i * (w + gap),
    w,
    h: (d.views / max) * height,
    hv: (Math.min(d.visitors, d.views) / max) * height,
  }));
  return { bars, max };
}

export interface TrafficTile { label: string; value: string; sub?: string }

export function trafficTiles(t: AdminTraffic): TrafficTile[] {
  const c = t.conversion;
  return [
    { label: "Page views", value: count(t.totals.views) },
    { label: "Unique visitors", value: count(t.totals.visitors), sub: "per day, so a returning visitor counts once a day" },
    { label: "Sessions", value: count(t.totals.sessions) },
    { label: "Visitors who signed in", value: pctText(c.ratePct), sub: `${count(c.connectedVisitors)} of ${count(c.anonVisitors)} signed-out visitors` },
    { label: "New wallets", value: count(t.newWallets), sub: "first sign-in in this range" },
  ];
}

export const deviceLabel = (d: string): string => (d === "unknown" ? "Unknown" : d.charAt(0).toUpperCase() + d.slice(1));

export type LandingLayout = "all" | "pc" | "phone";

/** GET /admin/landing: how far people get on the home page. Every number counts people, not visits. */
export type AdminLanding = {
  days: number;
  totals: { people: number; visits: number; medianSeconds: number; left: number; wentOn: number; here: number };
  blocks: { key: string; label: string; reached: number; reachedPct: number; left: number; wentOn: number; medianSeconds: number }[];
  next: { path: string; people: number }[];
  people: {
    id: string; source: string; visits: number; lastAt: number; layout: "pc" | "phone"; seconds: number; deepest: string; reached: number; of: number; returns: number;
    exit: { kind: "left" | "next" | "here"; label: string; path?: string; via?: string };
  }[];
};

export const spentText = (s: number): string => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);

/** Where one person left the home page, in words. */
export function exitText(e: AdminLanding["people"][number]["exit"]): string {
  if (e.kind === "here") return `On the page now, at ${e.label}`;
  const by = e.via ? `, pressed "${e.via}"` : "";
  return e.kind === "next" ? `Went on to ${e.path} from ${e.label}${by}` : `Left the site at ${e.label}${by}`;
}

export const landingRows = (l: AdminLanding): string[][] =>
  l.blocks.map((b) => [b.label, `${count(b.reached)} · ${b.reachedPct}%`, count(b.left), count(b.wentOn), spentText(b.medianSeconds)]);

export const landingPeopleRows = (l: AdminLanding, when: (ts: number) => string): string[][] =>
  l.people.map((p) => [when(p.lastAt), p.source, p.layout === "phone" ? "Phone" : "PC", count(p.visits), `${p.deepest} (${p.reached} of ${p.of})`, spentText(p.seconds), exitText(p.exit)]);
