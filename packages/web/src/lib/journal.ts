import { apiCall } from "./api";

export const SETUP_TAGS = ["Breakout", "Reversal", "Trend", "Scalp", "Revenge", "Impulse"] as const;
export type SetupTag = (typeof SETUP_TAGS)[number];

export const FLAG_LABEL: Record<string, string> = {
  no_sl: "No SL",
  revenge_10m: "Revenge",
  sized_up_after_loss: "Sized up",
};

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
  autoFlags: string[];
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

export function journalQuery(f: { challengeId?: string; symbol?: string; tag?: string; flag?: string; result?: "win" | "loss" } = {}) {
  const q = new URLSearchParams();
  if (f.challengeId) q.set("challengeId", f.challengeId);
  if (f.symbol) q.set("symbol", f.symbol);
  if (f.tag) q.set("tag", f.tag);
  if (f.flag) q.set("flag", f.flag);
  if (f.result) q.set("result", f.result);
  const s = q.toString();
  return s ? `/journal?${s}` : "/journal";
}

export const journal = {
  list: (f?: Parameters<typeof journalQuery>[0]) => apiCall<JournalList>(journalQuery(f)),
  save: (tradeRef: string, body: { challengeId: string; thesis?: string | null; setup_tags?: string[]; mistake_tags?: string[]; note?: string | null }) =>
    apiCall<JournalEntry>(`/journal/${encodeURIComponent(tradeRef)}`, { method: "PUT", body }),
  pendingThesis: (challengeId: string, symbol: string, thesis: string | null) =>
    apiCall<{ ok: true; thesis: string | null }>("/journal/pending-thesis", { method: "PUT", body: { challengeId, symbol, thesis } }),
};

export function flagLabel(flag: string) {
  return FLAG_LABEL[flag] ?? flag;
}

export function recapText(e: JournalEntry) {
  const pnl = `${e.realizedPnl >= 0 ? "+" : "-"}$${Math.abs(e.realizedPnl).toFixed(2)}`;
  const bits = [`${e.symbol} ${e.side === "long" ? "Long" : "Short"} ${pnl}`];
  if (e.thesis) bits.push(e.thesis);
  if (e.note) bits.push(e.note);
  return bits.join(" · ");
}

export function shareHref(e: JournalEntry) {
  const recap = encodeURIComponent(recapText(e));
  return `/social?compose=1&attach=${encodeURIComponent(`trade:${e.challengeId}:${e.tradeRef}`)}&recap=${recap}`;
}
