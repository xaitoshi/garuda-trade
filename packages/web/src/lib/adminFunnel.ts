/** Trader funnel board: GET /admin/funnel types and display helpers. Counts only. */

export type FunnelRange = "7d" | "30d" | "90d";
export type FunnelDevice = "all" | "desktop" | "phone";
export type FunnelStageId = "traffic" | "wallet" | "demo" | "free" | "paid";

export type FunnelStage = {
  id: FunnelStageId;
  label: string;
  unit: "visitors" | "wallets" | "accounts";
  count: number | null;
  tracked: boolean;
  ofFirstPct: number | null;
  note: string | null;
};

export type AdminFunnel = {
  generatedAt: number;
  tz: string;
  range: FunnelRange;
  days: number;
  device: FunnelDevice;
  stages: FunnelStage[];
  steps: { from: FunnelStageId; to: FunnelStageId; dropPct: number | null; keptPct: number | null }[];
  finishPct: number | null;
  dropOff: { stage: FunnelStageId; label: string; dropPct: number } | null;
  daily: { date: string; visitors: number; connected: number; demo: number; free: number; paid: number; revenueUsd: number; estimated?: boolean }[];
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
  activity: { date: string; views: number; visitors: number; estimated?: boolean }[];
  estimatedVisitors?: number;
  newWallets: number | null;
  notes: string[];
};

export const countText = (n: number | null | undefined, tracked = true): string => {
  if (!tracked || n === null || n === undefined) return "untracked";
  return n.toLocaleString("en-US");
};

export const pctText = (n: number | null | undefined): string => (n === null || n === undefined ? "—" : `${n}%`);

export const usdText = (n: number | null | undefined): string => {
  if (n === null || n === undefined) return "untracked";
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(2)}K`;
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
};

export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-");
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1] ?? "";
  return `${Number(d)} ${mon}`;
}

export function rangeSum(daily: AdminFunnel["daily"], from: number, to: number) {
  const a = Math.max(0, Math.min(from, to));
  const b = Math.min(daily.length - 1, Math.max(from, to));
  const slice = daily.slice(a, b + 1);
  return {
    from: slice[0]?.date ?? "",
    to: slice[slice.length - 1]?.date ?? "",
    demo: slice.reduce((s, d) => s + d.demo, 0),
    free: slice.reduce((s, d) => s + d.free, 0),
    paid: slice.reduce((s, d) => s + d.paid, 0),
    visitors: slice.reduce((s, d) => s + d.visitors, 0),
    revenueUsd: Math.round(slice.reduce((s, d) => s + d.revenueUsd, 0) * 100) / 100,
  };
}

export function activityStats(days: AdminFunnel["activity"]) {
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) {
    if ((days[i]?.views ?? 0) > 0) streak++;
    else break;
  }
  let longest = 0;
  let run = 0;
  const byDow = [0, 0, 0, 0, 0, 0, 0];
  let busiestDate = "";
  let busiestViews = 0;
  let total = 0;
  for (const d of days) {
    if (d.views > 0) {
      run++;
      longest = Math.max(longest, run);
    } else run = 0;
    const dow = new Date(`${d.date}T00:00:00Z`).getUTCDay();
    byDow[dow] = (byDow[dow] ?? 0) + d.views;
    total += d.views;
    if (d.views > busiestViews) {
      busiestViews = d.views;
      busiestDate = d.date;
    }
  }
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  let best = 0;
  for (let i = 1; i < 7; i++) if ((byDow[i] ?? 0) > (byDow[best] ?? 0)) best = i;
  return {
    streak,
    longest,
    busiestDow: names[best] ?? "Sunday",
    busiestShare: total ? Math.round((byDow[best]! / total) * 1000) / 10 : 0,
    record: busiestViews,
    recordDate: busiestDate,
  };
}

/** Dash column height 0..1 from a stage count relative to the first tracked count. */
export function stageFill(count: number | null, peak: number): number {
  if (count === null || peak <= 0) return 0;
  return Math.max(0.04, Math.min(1, count / peak));
}
