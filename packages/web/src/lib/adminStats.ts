/** Share stats: the /admin/stats document, number formatting, and the model the card is drawn from. */

export type TradeSlice = { volumeUsd: number; fills: number; ordersFilled: number; positionsOpened: number };

export type AdminStats = {
  generatedAt: number;
  tz: string;
  volume: { paid: TradeSlice; demo: TradeSlice; challenge: TradeSlice; funded: TradeSlice };
  wallets: { total: number; new24h: number; new7d: number; active24h: number; active7d: number } | null;
  accounts: {
    total: number;
    demo: { total: number; active: number };
    paid: { total: number; active: number; passed: number; failed: number };
    funded: { total: number; active: number };
  };
  squires: { sold: number | null; claimed: number | null };
  topMarkets: { symbol: string; volumeUsd: number; sharePct: number }[];
  daily: { date: string; volumeUsd: number; fills: number }[];
};

export type Ratio = "16:9" | "1:1";
export type Range = 7 | 30;

/** Pixel size of the card at 1x. The PNG is drawn at 2x. */
export const CARD_SIZE: Record<Ratio, { w: number; h: number }> = { "16:9": { w: 1600, h: 900 }, "1:1": { w: 1200, h: 1200 } };

export const NA = "n/a";

/** $1.24M, $12.3K, $1.23K, $842. Never rounds a non-zero amount up to look bigger than it is by more than a display digit. */
export function compactUsd(n: number): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  if (a >= 1e3) return `${sign}$${(a / 1e3).toFixed(2)}K`;
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}

export const count = (n: number | null | undefined): string => (n === null || n === undefined ? NA : n.toLocaleString("en-US"));

/** "14 Dec 2026, 10:20 PM SGT". Singapore time, whatever the viewer's zone is. */
export function sgtStamp(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Singapore", day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true }).formatToParts(ms);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("day")} ${get("month")} ${get("year")}, ${get("hour")}:${get("minute")} ${get("dayPeriod").toUpperCase()} SGT`;
}

/** "7 Dec" from a YYYY-MM-DD SGT date. */
export function shortDate(iso: string): string {
  const [, m, d] = iso.split("-");
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1] ?? "";
  return `${Number(d)} ${mon}`;
}

export type Tile = { label: string; value: string; sub?: string };

export type CardModel = {
  ratio: Ratio;
  heroLabel: string;
  heroValue: string;
  heroSub: string;
  trades: Tile[];
  /** Only when funded accounts have fills. Labelled as ledger fills, not live venue fills. */
  fundedLine: string | null;
  chartTitle: string;
  bars: { date: string; value: number }[];
  chartPeak: string;
  chartFrom: string;
  chartTo: string;
  markets: { symbol: string; volume: string; pct: string; rel: number }[];
  tiles: Tile[];
  stamp: string;
};

export function cardModel(s: AdminStats, ratio: Ratio, range: Range): CardModel {
  const v = s.volume;
  const days = s.daily.slice(-range);
  const peak = days.reduce((m, d) => Math.max(m, d.volumeUsd), 0);
  const topVol = s.topMarkets[0]?.volumeUsd ?? 0;
  const sq = s.squires;
  const squiresOut = sq.sold === null && sq.claimed === null ? null : (sq.sold ?? 0) + (sq.claimed ?? 0);
  const w = s.wallets;
  return {
    ratio,
    heroLabel: "SIMULATED TRADING VOLUME · CHALLENGE ACCOUNTS",
    heroValue: compactUsd(v.challenge.volumeUsd),
    heroSub: `Paid ${compactUsd(v.paid.volumeUsd)}  ·  Demo ${compactUsd(v.demo.volumeUsd)}`,
    trades: [
      { label: "FILLS", value: count(v.challenge.fills) },
      { label: "ORDERS FILLED", value: count(v.challenge.ordersFilled) },
      { label: "POSITIONS OPENED", value: count(v.challenge.positionsOpened) },
    ],
    fundedLine: v.funded.fills > 0 ? `Funded accounts (ledger fills, shown apart): ${compactUsd(v.funded.volumeUsd)} · ${count(v.funded.fills)} fills` : null,
    chartTitle: `DAILY VOLUME · LAST ${range} DAYS (SGT)`,
    bars: days.map((d) => ({ date: d.date, value: d.volumeUsd })),
    chartPeak: peak > 0 ? `peak ${compactUsd(peak)}` : "no volume yet",
    chartFrom: days[0] ? shortDate(days[0].date) : "",
    chartTo: days.length ? shortDate(days[days.length - 1]!.date) : "",
    markets: s.topMarkets.map((m) => ({ symbol: m.symbol, volume: compactUsd(m.volumeUsd), pct: `${m.sharePct.toFixed(1)}%`, rel: topVol > 0 ? m.volumeUsd / topVol : 0 })),
    tiles: [
      { label: "WALLETS CONNECTED", value: count(w?.total), sub: w ? `+${count(w.new24h)} in 24h  ·  +${count(w.new7d)} in 7d` : undefined },
      { label: "ACTIVE WALLETS · 24H", value: count(w?.active24h), sub: w ? `${count(w.active7d)} in 7d` : undefined },
      { label: "ACTIVE CHALLENGES", value: count(s.accounts.paid.active), sub: `${count(s.accounts.total)} accounts  ·  ${count(s.accounts.demo.total)} demo` },
      { label: "PASSED / FAILED", value: `${count(s.accounts.paid.passed)} / ${count(s.accounts.paid.failed)}`, sub: "paid challenges" },
      { label: "FUNDED", value: count(s.accounts.funded.total), sub: `${count(s.accounts.funded.active)} active` },
      { label: "SQUIRES", value: count(squiresOut), sub: squiresOut === null ? undefined : `${count(sq.sold)} sold  ·  ${count(sq.claimed)} claimed` },
    ],
    stamp: sgtStamp(s.generatedAt),
  };
}

export const statsFileName = (generatedAt: number, ratio: Ratio): string => {
  const d = new Date(generatedAt + 8 * 3_600_000).toISOString().slice(0, 10);
  return `garuda-stats-${d}-${ratio === "16:9" ? "16x9" : "1x1"}.png`;
};
