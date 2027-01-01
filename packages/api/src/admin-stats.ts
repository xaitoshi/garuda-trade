import type { TierId } from "@garuda/risk-engine";
import type { WalletActivity } from "./auth.js";
import type { ChallengeSummary, TradeRollup } from "./store.js";
import { challengeCounts } from "./transparency.js";

/** Singapore time has no daylight saving: always UTC+8. */
export const SGT_OFFSET_MS = 8 * 3_600_000;
export const STATS_TZ = "Asia/Singapore";
export const STATS_DAYS = 30;
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

export type SliceName = "paid" | "demo" | "funded";

/** The one slice an account belongs to. Null for a shape that should not exist (a demo that is funded is still demo). */
export function sliceOf(a: { tier: TierId; stage: string }): SliceName | null {
  if (a.tier === "demo") return "demo";
  if (a.stage === "funded") return "funded";
  if (a.stage === "evaluation") return "paid";
  return null;
}

export interface TradeSlice {
  volumeUsd: number;
  fills: number;
  ordersFilled: number;
  positionsOpened: number;
}

export interface AdminStats {
  generatedAt: number;
  tz: typeof STATS_TZ;
  volume: { paid: TradeSlice; demo: TradeSlice; challenge: TradeSlice; funded: TradeSlice };
  /** Null when sign-ins are not recorded on this server. */
  wallets: { total: number; new24h: number; new7d: number; active24h: number; active7d: number } | null;
  accounts: {
    total: number;
    demo: { total: number; active: number };
    paid: { total: number; active: number; passed: number; failed: number };
    funded: { total: number; active: number };
  };
  /** Null when that source is not configured. */
  squires: { sold: number | null; claimed: number | null };
  topMarkets: { symbol: string; volumeUsd: number; sharePct: number }[];
  /** Always STATS_DAYS entries, oldest first, SGT days. Challenge slice (paid + demo). */
  daily: { date: string; volumeUsd: number; fills: number }[];
}

export interface StatsInput {
  now: number;
  rollup: TradeRollup;
  summaries: Pick<ChallengeSummary, "tier" | "stage" | "status" | "lifecycle">[];
  /** Null when auth is off. */
  sessions: WalletActivity[] | null;
  squiresSold: number | null;
  squiresClaimed: number | null;
}

const cents = (n: number) => Math.round(n * 100) / 100;
const empty = (): TradeSlice => ({ volumeUsd: 0, fills: 0, ordersFilled: 0, positionsOpened: 0 });

/** Start of the window the store should return daily rows for: the first of the last STATS_DAYS SGT days. */
export function dailySince(now: number): number {
  return (Math.floor((now + SGT_OFFSET_MS) / DAY_MS) - (STATS_DAYS - 1)) * DAY_MS - SGT_OFFSET_MS;
}

const sgtDate = (day: number) => new Date(day * DAY_MS).toISOString().slice(0, 10);

/** Pure: turn grouped store reads into the admin stats document. No I/O, no wallets or emails in the output. */
export function buildAdminStats(i: StatsInput): AdminStats {
  const slices: Record<SliceName, TradeSlice> = { paid: empty(), demo: empty(), funded: empty() };
  const markets = new Map<string, number>();
  for (const m of i.rollup.markets) {
    const s = sliceOf(m);
    if (!s) continue;
    slices[s].volumeUsd += m.notional;
    slices[s].fills += m.fills;
    slices[s].positionsOpened += m.positionsOpened;
    if (s !== "funded") markets.set(m.symbol, (markets.get(m.symbol) ?? 0) + m.notional);
  }
  for (const o of i.rollup.orders) {
    const s = sliceOf(o);
    if (s) slices[s].ordersFilled += o.filled;
  }
  const challenge: TradeSlice = {
    volumeUsd: slices.paid.volumeUsd + slices.demo.volumeUsd,
    fills: slices.paid.fills + slices.demo.fills,
    ordersFilled: slices.paid.ordersFilled + slices.demo.ordersFilled,
    positionsOpened: slices.paid.positionsOpened + slices.demo.positionsOpened,
  };
  const round = (s: TradeSlice): TradeSlice => ({ ...s, volumeUsd: cents(s.volumeUsd) });

  const today = Math.floor((i.now + SGT_OFFSET_MS) / DAY_MS);
  const perDay = new Map<number, { volumeUsd: number; fills: number }>();
  for (const d of i.rollup.daily) {
    const s = sliceOf(d);
    if (s !== "paid" && s !== "demo") continue;
    const cur = perDay.get(d.day) ?? { volumeUsd: 0, fills: 0 };
    cur.volumeUsd += d.notional;
    cur.fills += d.fills;
    perDay.set(d.day, cur);
  }
  const daily = Array.from({ length: STATS_DAYS }, (_, k) => {
    const day = today - (STATS_DAYS - 1) + k;
    const v = perDay.get(day);
    return { date: sgtDate(day), volumeUsd: cents(v?.volumeUsd ?? 0), fills: v?.fills ?? 0 };
  });

  const topMarkets = [...markets.entries()]
    .filter(([, v]) => v > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([symbol, v]) => ({ symbol, volumeUsd: cents(v), sharePct: challenge.volumeUsd > 0 ? Math.round((v / challenge.volumeUsd) * 1000) / 10 : 0 }));

  const counts = challengeCounts(i.summaries as Parameters<typeof challengeCounts>[0]);
  const rows = (s: SliceName) => i.summaries.filter((a) => sliceOf(a) === s).length;

  const wallets = i.sessions
    ? {
        total: i.sessions.length,
        new24h: i.sessions.filter((w) => w.firstSeen >= i.now - 24 * HOUR_MS).length,
        new7d: i.sessions.filter((w) => w.firstSeen >= i.now - 7 * 24 * HOUR_MS).length,
        active24h: i.sessions.filter((w) => w.lastSeen >= i.now - 24 * HOUR_MS).length,
        active7d: i.sessions.filter((w) => w.lastSeen >= i.now - 7 * 24 * HOUR_MS).length,
      }
    : null;

  return {
    generatedAt: i.now,
    tz: STATS_TZ,
    volume: { paid: round(slices.paid), demo: round(slices.demo), challenge: round(challenge), funded: round(slices.funded) },
    wallets,
    accounts: {
      total: i.summaries.length,
      demo: { total: rows("demo"), active: counts.demoActive },
      paid: { total: rows("paid"), active: counts.active, passed: counts.passed, failed: counts.failed },
      funded: { total: rows("funded"), active: counts.fundedActive },
    },
    squires: { sold: i.squiresSold, claimed: i.squiresClaimed },
    topMarkets,
    daily,
  };
}
