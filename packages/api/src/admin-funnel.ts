import type { WalletActivity } from "./auth.js";
import { SGT_OFFSET_MS, STATS_TZ } from "./admin-stats.js";
import type { PaymentOrder } from "./purchases.js";
import type { ChallengeSummary } from "./store.js";
import { peopleBySession, sgtDay, type Device, type PageView, type TrafficLogEstimate } from "./traffic.js";

/** Trader funnel board (docs/prd/trader-funnel-stat-board.md). Aggregates only: no wallets or emails in the output. */

const DAY_MS = 86_400_000;
export const FUNNEL_RANGES = { "7d": 7, "30d": 30, "90d": 90 } as const;
export type FunnelRange = keyof typeof FUNNEL_RANGES;
export const FUNNEL_DEVICES = ["all", "desktop", "phone"] as const;
export type FunnelDevice = (typeof FUNNEL_DEVICES)[number];
export const FUNNEL_CACHE_MS = 30_000;
export const REVENUE_GOAL_USD = 100_000;
/** 1 Dec 2026 00:00 SGT. */
export const GOAL_FROM_MS = Date.UTC(2026, 10, 30, 16, 0, 0);
/** 31 Mar 2027 23:59:59.999 SGT. */
export const GOAL_TO_MS = Date.UTC(2027, 2, 31, 15, 59, 59, 999);
const HEAT_DAYS = 84;
const TOP_SOURCES = 8;

export type FunnelStageId = "traffic" | "wallet" | "demo" | "free" | "paid";

export interface FunnelStage {
  id: FunnelStageId;
  label: string;
  unit: "visitors" | "wallets" | "accounts";
  count: number | null;
  tracked: boolean;
  ofFirstPct: number | null;
  note: string | null;
}

export interface FunnelStep {
  from: FunnelStageId;
  to: FunnelStageId;
  dropPct: number | null;
  keptPct: number | null;
}

export interface AdminFunnel {
  generatedAt: number;
  tz: typeof STATS_TZ;
  range: FunnelRange;
  days: number;
  device: FunnelDevice;
  stages: FunnelStage[];
  steps: FunnelStep[];
  finishPct: number | null;
  dropOff: { stage: FunnelStageId; label: string; dropPct: number } | null;
  daily: { date: string; visitors: number; connected: number; demo: number; free: number; paid: number; revenueUsd: number; estimated: boolean }[];
  revenue: {
    goalUsd: number;
    windowFrom: string;
    windowTo: string;
    netUsd: number | null;
    paceUsd: number | null;
    shortUsd: number | null;
    tracked: boolean;
    daily: { date: string; netUsd: number; cumulativeUsd: number }[];
    monthly: { month: string; netUsd: number; cumulativeUsd: number }[];
  };
  sources: { host: string; sessions: number; sharePct: number }[];
  directSessions: number;
  activity: { date: string; views: number; visitors: number; estimated: boolean }[];
  /** Sum of stored daily app-visitor estimates included in Traffic. Zero when none were used. */
  estimatedVisitors: number;
  newWallets: number | null;
  notes: string[];
}

export interface FunnelInput {
  now: number;
  range: FunnelRange;
  device: FunnelDevice;
  /** Null when visit tracking is not configured. */
  views: PageView[] | null;
  summaries: Pick<ChallengeSummary, "tier" | "wallet" | "createdAt">[];
  /** Null when claim codes are not configured. */
  freeClaims: { wallet: string; createdAt: number }[] | null;
  /** Null when checkout is not configured. */
  orders: Pick<PaymentOrder, "kind" | "status" | "amountUsd" | "quantity" | "wallet" | "updatedAt" | "createdAt">[] | null;
  sessions: WalletActivity[] | null;
  /** Pre-tracking daily server-log estimates (migration 027). Absent or empty: nothing to merge. */
  estimates?: TrafficLogEstimate[] | null;
}

const dateOf = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const cents = (n: number) => Math.round(n * 100) / 100;
const pct = (n: number, d: number) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);

export function funnelSince(now: number, range: FunnelRange): number {
  return (sgtDay(now) - (FUNNEL_RANGES[range] - 1)) * DAY_MS - SGT_OFFSET_MS;
}

function matchesDevice(device: Device, filter: FunnelDevice): boolean {
  if (filter === "all") return true;
  if (filter === "phone") return device === "mobile";
  return device === "desktop";
}

/** Wallet → device of its latest visit in the loaded rows. Used only to filter later stages; never returned. */
function walletDevices(rows: PageView[]): Map<string, Device> {
  const out = new Map<string, Device>();
  for (const r of rows) if (r.wallet) out.set(r.wallet, r.device);
  return out;
}

function walletOk(wallet: string | undefined, filter: FunnelDevice, devices: Map<string, Device>, viewsOn: boolean): boolean {
  if (filter === "all") return true;
  if (!viewsOn) return false;
  if (!wallet) return false;
  const d = devices.get(wallet);
  return d !== undefined && matchesDevice(d, filter);
}

function paidAccounts(o: Pick<PaymentOrder, "kind" | "status" | "quantity">): number {
  if (o.kind !== "challenge" || o.status !== "fulfilled") return 0;
  return o.quantity && o.quantity > 0 ? o.quantity : 1;
}

function orderTime(o: Pick<PaymentOrder, "updatedAt" | "createdAt">): number {
  return o.updatedAt || o.createdAt;
}

/** Pure: turn store reads into the funnel document. */
export function buildAdminFunnel(i: FunnelInput): AdminFunnel {
  const days = FUNNEL_RANGES[i.range];
  const start = funnelSince(i.now, i.range);
  const firstDay = sgtDay(start);
  const notes: string[] = [];
  const viewsOn = i.views !== null;
  const rows = (i.views ?? []).filter((r) => r.ts >= start && r.ts <= i.now);
  const devices = walletDevices(i.views ?? []);

  const daily = Array.from({ length: days }, (_, k) => ({
    date: dateOf(firstDay + k),
    visitors: new Set<string>(),
    connected: new Set<string>(),
    demo: 0,
    free: 0,
    paid: 0,
    revenueUsd: 0,
  }));
  const dayAt = (ts: number) => daily[sgtDay(ts) - firstDay];

  let trafficCount: number | null = null;
  let walletCount: number | null = null;
  const sources = new Map<string, number>();
  let directSessions = 0;

  if (viewsOn) {
    const filtered = rows.filter((r) => matchesDevice(r.device, i.device));
    const people = peopleBySession(filtered);
    const visitors = new Set<string>();
    const connected = new Set<string>();
    const sessionWallet = new Set<string>();
    for (const r of filtered) {
      if (r.wallet || r.event === "connect") sessionWallet.add(r.sessionId);
    }
    for (const r of filtered) {
      const person = people.get(r.sessionId)!;
      visitors.add(person);
      dayAt(r.ts)?.visitors.add(person);
      if (sessionWallet.has(r.sessionId)) {
        connected.add(person);
        dayAt(r.ts)?.connected.add(person);
      }
    }
    trafficCount = visitors.size;
    const seenSession = new Set<string>();
    for (const r of rows) {
      if (!matchesDevice(r.device, i.device) || seenSession.has(r.sessionId)) continue;
      seenSession.add(r.sessionId);
      if (r.referrerHost) sources.set(r.referrerHost, (sources.get(r.referrerHost) ?? 0) + 1);
      else directSessions++;
    }
  } else {
    notes.push("Visit tracking is not configured on this server, so Traffic is untracked.");
  }

  const viewDays = new Set((i.views ?? []).map((r) => dateOf(sgtDay(r.ts))));
  const trackingStart = viewDays.size ? [...viewDays].sort()[0]! : null;
  const estimateRows = i.estimates ?? [];
  let estimatedVisitors = 0;
  const estimatedDates = new Set<string>();
  if (viewsOn && estimateRows.length) {
    if (i.device !== "all") {
      const inRange = estimateRows.some((e) => e.day >= dateOf(firstDay) && e.day <= dateOf(sgtDay(i.now)) && (!trackingStart || e.day < trackingStart) && !viewDays.has(e.day));
      if (inRange) notes.push("Server-log estimates have no device split, so Desktop and Phone leave them out.");
    } else {
      for (const e of estimateRows) {
        if (e.day < dateOf(firstDay) || e.day > dateOf(sgtDay(i.now))) continue;
        if (viewDays.has(e.day)) continue;
        if (trackingStart && e.day >= trackingStart) continue;
        estimatedDates.add(e.day);
        estimatedVisitors += e.appVisitors;
        const slot = daily.find((d) => d.date === e.day);
        if (slot) {
          slot.visitors = new Set(Array.from({ length: e.appVisitors }, (_, n) => `est:${e.day}:${n}`));
        }
      }
      if (estimatedVisitors > 0 && trafficCount !== null) {
        trafficCount += estimatedVisitors;
        const before = trackingStart ? trackingStart : "tracking";
        notes.push(`incl. ~${estimatedVisitors.toLocaleString("en-US")} est. visitors from server logs before ${before}. Daily estimate counts are summed; they are not de-duplicated across days.`);
        notes.push("Finish and step rates that use Traffic mix tracked unique visitors with those summed daily estimates. Wallet connect and later stages stay on real records.");
        notes.push("Visits by source uses first-party sessions only: the server logs have no referrer.");
      }
    }
  }

  if (i.device !== "all") {
    notes.push("Desktop and Phone filter visits by the recorded device. Demo, free and paid accounts count only when that wallet visited on the same device in this range.");
  }

  let demoCount = 0;
  for (const a of i.summaries) {
    if (a.tier !== "demo" || a.createdAt < start || a.createdAt > i.now) continue;
    if (!walletOk(a.wallet, i.device, devices, viewsOn)) continue;
    demoCount++;
    const d = dayAt(a.createdAt);
    if (d) d.demo++;
  }

  let freeCount: number | null = null;
  if (i.freeClaims) {
    freeCount = 0;
    for (const c of i.freeClaims) {
      if (c.createdAt < start || c.createdAt > i.now) continue;
      if (!walletOk(c.wallet, i.device, devices, viewsOn)) continue;
      freeCount++;
      const d = dayAt(c.createdAt);
      if (d) d.free++;
    }
  } else {
    notes.push("Claim codes are not configured, so Free accounts are untracked.");
  }

  let paidCount: number | null = null;
  if (i.orders) {
    paidCount = 0;
    for (const o of i.orders) {
      const n = paidAccounts(o);
      const ts = orderTime(o);
      if (n && ts >= start && ts <= i.now && walletOk(o.wallet, i.device, devices, viewsOn)) {
        paidCount += n;
        const d = dayAt(ts);
        if (d) d.paid += n;
      }
      if (i.device === "all" && ts >= start && ts <= i.now) {
        const d = dayAt(ts);
        if (!d) continue;
        if (o.status === "fulfilled") d.revenueUsd += o.amountUsd;
        if (o.status === "refunded") d.revenueUsd -= o.amountUsd;
      }
    }
    for (const d of daily) d.revenueUsd = cents(d.revenueUsd);
  } else {
    notes.push("Checkout is not configured, so Paid accounts and revenue are untracked.");
  }

  const walletOn = i.sessions !== null || viewsOn;
  const connectedWallets = new Set<string>();
  if (walletOn) {
    if (i.sessions) {
      for (const w of i.sessions) {
        if (w.lastSeen >= start && w.lastSeen <= i.now) connectedWallets.add(w.wallet);
      }
    }
    for (const r of rows) {
      if (r.wallet && matchesDevice(r.device, i.device)) connectedWallets.add(r.wallet);
    }
    for (const a of i.summaries) {
      if (a.tier === "demo" && a.wallet && a.createdAt >= start && a.createdAt <= i.now) connectedWallets.add(a.wallet);
    }
    if (i.freeClaims) {
      for (const c of i.freeClaims) {
        if (c.createdAt >= start && c.createdAt <= i.now) connectedWallets.add(c.wallet);
      }
    }
    if (i.orders) {
      for (const o of i.orders) {
        const ts = orderTime(o);
        if (paidAccounts(o) && ts >= start && ts <= i.now) connectedWallets.add(o.wallet);
      }
    }
    if (i.device !== "all") {
      for (const wallet of [...connectedWallets]) {
        if (!walletOk(wallet, i.device, devices, viewsOn)) connectedWallets.delete(wallet);
      }
    }
    walletCount = connectedWallets.size;
    for (const d of daily) d.connected.clear();
    if (i.sessions) {
      for (const w of i.sessions) {
        if (w.lastSeen >= start && w.lastSeen <= i.now && connectedWallets.has(w.wallet)) dayAt(w.lastSeen)?.connected.add(w.wallet);
      }
    }
    notes.push("Wallet connect counts distinct wallets that signed in, appeared signed in on a visit, or opened a demo, free or paid account in this range.");
  } else {
    notes.push("Sign-ins are not recorded on this server, so Wallet connect is untracked.");
  }

  const first = trafficCount;
  const stage = (id: FunnelStageId, label: string, unit: FunnelStage["unit"], count: number | null, tracked: boolean, note: string | null): FunnelStage => ({
    id, label, unit, count, tracked, ofFirstPct: tracked && count !== null && first !== null ? pct(count, first) : null, note,
  });

  const stages: FunnelStage[] = [
    stage("traffic", "Traffic", "visitors", trafficCount, viewsOn, viewsOn ? (estimatedVisitors > 0 ? `incl. ~${estimatedVisitors.toLocaleString("en-US")} est.` : null) : "untracked"),
    stage("wallet", "Wallet connect", "wallets", walletCount, walletOn, walletOn ? null : "untracked"),
    stage("demo", "Demo", "accounts", demoCount, true, null),
    stage("free", "Free", "accounts", freeCount, i.freeClaims !== null, i.freeClaims ? null : "untracked"),
    stage("paid", "Paid", "accounts", paidCount, i.orders !== null, i.orders ? null : "untracked"),
  ];

  const steps: FunnelStep[] = [];
  let dropOff: AdminFunnel["dropOff"] = null;
  for (let k = 0; k < stages.length - 1; k++) {
    const a = stages[k]!;
    const b = stages[k + 1]!;
    const ok = a.tracked && b.tracked && a.count !== null && b.count !== null && a.count > 0;
    const kept = ok ? pct(b.count!, a.count!) : null;
    const drop = kept === null ? null : Math.round((100 - kept) * 10) / 10;
    steps.push({ from: a.id, to: b.id, dropPct: drop, keptPct: kept });
    if (drop !== null && drop > 0 && (!dropOff || drop > dropOff.dropPct)) {
      dropOff = { stage: a.id, label: `${drop}% stop at ${a.label}`, dropPct: drop };
    }
  }

  const paid = stages[4]!;
  const finishPct = paid.tracked && paid.count !== null && first !== null && first > 0 ? pct(paid.count, first) : null;

  const heatStart = (sgtDay(i.now) - (HEAT_DAYS - 1)) * DAY_MS - SGT_OFFSET_MS;
  const heatFirst = sgtDay(heatStart);
  const heat = Array.from({ length: HEAT_DAYS }, (_, k) => ({ date: dateOf(heatFirst + k), views: 0, visitors: 0, estimated: false }));
  if (viewsOn) {
    const heatRows = (i.views ?? []).filter((r) => r.ts >= heatStart && r.ts <= i.now && matchesDevice(r.device, i.device));
    const people = peopleBySession(heatRows);
    const heatVisitors = Array.from({ length: HEAT_DAYS }, () => new Set<string>());
    for (const r of heatRows) {
      const idx = sgtDay(r.ts) - heatFirst;
      const slot = heat[idx];
      if (!slot) continue;
      if (r.event === "view") slot.views++;
      heatVisitors[idx]!.add(people.get(r.sessionId)!);
    }
    heat.forEach((slot, idx) => {
      slot.visitors = heatVisitors[idx]!.size;
    });
    if (i.device === "all") {
      for (const e of estimateRows) {
        if (viewDays.has(e.day)) continue;
        if (trackingStart && e.day >= trackingStart) continue;
        const slot = heat.find((h) => h.date === e.day);
        if (!slot) continue;
        slot.views = e.pageLoads;
        slot.visitors = e.appVisitors;
        slot.estimated = true;
      }
    }
  }

  const revenue = buildRevenue(i);

  const sourceTotal = [...sources.values()].reduce((s, n) => s + n, 0) + directSessions;
  const sourceRows = [...sources.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_SOURCES)
    .map(([host, sessions]) => ({ host, sessions, sharePct: sourceTotal ? Math.round((sessions / sourceTotal) * 1000) / 10 : 0 }));
  if (directSessions > 0) {
    sourceRows.push({ host: "direct", sessions: directSessions, sharePct: sourceTotal ? Math.round((directSessions / sourceTotal) * 1000) / 10 : 0 });
    sourceRows.sort((a, b) => b.sessions - a.sessions || a.host.localeCompare(b.host));
  }

  const newWallets = i.sessions ? i.sessions.filter((w) => w.firstSeen >= start && w.firstSeen <= i.now).length : null;

  return {
    generatedAt: i.now,
    tz: STATS_TZ,
    range: i.range,
    days,
    device: i.device,
    stages,
    steps,
    finishPct,
    dropOff,
    daily: daily.map((d) => ({
      date: d.date,
      visitors: d.visitors.size,
      connected: d.connected.size,
      demo: d.demo,
      free: d.free,
      paid: d.paid,
      revenueUsd: d.revenueUsd,
      estimated: estimatedDates.has(d.date),
    })),
    revenue,
    sources: sourceRows,
    directSessions,
    activity: heat,
    estimatedVisitors,
    newWallets,
    notes,
  };
}

function buildRevenue(i: FunnelInput): AdminFunnel["revenue"] {
  const windowFrom = "2026-12-01";
  const windowTo = "2027-03-31";
  if (!i.orders) {
    return { goalUsd: REVENUE_GOAL_USD, windowFrom, windowTo, netUsd: null, paceUsd: null, shortUsd: null, tracked: false, daily: [], monthly: [] };
  }
  const fromDay = sgtDay(GOAL_FROM_MS);
  const toDay = sgtDay(Math.min(i.now, GOAL_TO_MS));
  const today = sgtDay(i.now);
  const lastDay = Math.max(fromDay, Math.min(toDay, sgtDay(GOAL_TO_MS)));
  const span = Math.max(1, lastDay - fromDay + 1);
  const byDay = new Map<number, number>();
  let net = 0;
  for (const o of i.orders) {
    const ts = orderTime(o);
    if (ts < GOAL_FROM_MS || ts > Math.min(i.now, GOAL_TO_MS)) continue;
    const delta = o.status === "fulfilled" ? o.amountUsd : o.status === "refunded" ? -o.amountUsd : 0;
    if (!delta) continue;
    net += delta;
    const day = sgtDay(ts);
    byDay.set(day, (byDay.get(day) ?? 0) + delta);
  }
  net = cents(net);
  const daily: AdminFunnel["revenue"]["daily"] = [];
  let cum = 0;
  if (today >= fromDay) {
    for (let day = fromDay; day <= lastDay; day++) {
      cum = cents(cum + (byDay.get(day) ?? 0));
      daily.push({ date: dateOf(day), netUsd: cents(byDay.get(day) ?? 0), cumulativeUsd: cum });
    }
  }
  const windowDays = sgtDay(GOAL_TO_MS) - fromDay + 1;
  const elapsed = today < fromDay ? 0 : Math.min(windowDays, today - fromDay + 1);
  const paceUsd = elapsed > 0 ? cents((REVENUE_GOAL_USD * elapsed) / windowDays) : 0;
  const shortUsd = paceUsd > net ? cents(paceUsd - net) : 0;
  const monthlyMap = new Map<string, number>();
  for (const d of daily) {
    const month = d.date.slice(0, 7);
    monthlyMap.set(month, cents((monthlyMap.get(month) ?? 0) + d.netUsd));
  }
  let mCum = 0;
  const monthly = [...monthlyMap.entries()].map(([month, netUsd]) => {
    mCum = cents(mCum + netUsd);
    return { month, netUsd, cumulativeUsd: mCum };
  });
  return { goalUsd: REVENUE_GOAL_USD, windowFrom, windowTo, netUsd: net, paceUsd, shortUsd, tracked: true, daily, monthly };
}

/** Drop a cached funnel document after FUNNEL_CACHE_MS. */
export class FunnelCache {
  private hit: { key: string; at: number; value: AdminFunnel } | null = null;
  get(key: string, now: number): AdminFunnel | null {
    if (this.hit && this.hit.key === key && now - this.hit.at < FUNNEL_CACHE_MS) return this.hit.value;
    return null;
  }
  set(key: string, now: number, value: AdminFunnel) {
    this.hit = { key, at: now, value };
  }
}
