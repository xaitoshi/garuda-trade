import type { BacktestResult } from "./backtest.js";

export interface BacktestStats {
  startingBalance: number;
  endingBalance: number;
  /** Closed balance change, net of fees and funding. */
  pnl: number;
  pnlPct: number;
  /** Closed round trips (flat to flat). A position still open at the end is not counted. */
  roundTrips: number;
  wins: number;
  losses: number;
  /** Wins over round trips, 0 to 1. Null when no round trip closed. */
  winRate: number | null;
  /** Fills, entries and exits. */
  fills: number;
  fees: number;
  /** Largest peak-to-trough fall of equity on the curve, in dollars and as a share of the peak. */
  maxDrawdown: number;
  maxDrawdownPct: number;
  funding: "applied" | "unavailable";
  openPosition: boolean;
}

const r2 = (n: number) => Math.round(n * 100) / 100;

/** Pure summary of a finished backtest. It adds no fill logic: every number comes from the result. */
export function summarizeBacktest(result: Pick<BacktestResult, "startingBalance" | "endingBalance" | "trades" | "equityCurve" | "funding">): BacktestStats {
  let trips = 0;
  let wins = 0;
  let cycle = 0;
  let fees = 0;
  let prev = 0;
  for (const t of result.trades) {
    fees += t.fee;
    cycle += t.realizedPnl;
    const flipped = prev !== 0 && Math.sign(prev) !== Math.sign(t.positionAfter) && t.positionAfter !== 0;
    if (Math.abs(t.positionAfter) < 1e-12 || flipped) {
      trips += 1;
      if (cycle > 0) wins += 1;
      cycle = 0;
    }
    prev = Math.abs(t.positionAfter) < 1e-12 ? 0 : t.positionAfter;
  }
  let peak = -Infinity;
  let dd = 0;
  let ddPct = 0;
  for (const p of result.equityCurve) {
    if (p.equity > peak) peak = p.equity;
    const d = peak - p.equity;
    if (d > dd) {
      dd = d;
      ddPct = peak > 0 ? d / peak : 0;
    }
  }
  const pnl = result.endingBalance - result.startingBalance;
  return {
    startingBalance: result.startingBalance,
    endingBalance: result.endingBalance,
    pnl: r2(pnl),
    pnlPct: result.startingBalance > 0 ? Math.round((pnl / result.startingBalance) * 10_000) / 100 : 0,
    roundTrips: trips,
    wins,
    losses: trips - wins,
    winRate: trips > 0 ? Math.round((wins / trips) * 1000) / 1000 : null,
    fills: result.trades.length,
    fees: r2(fees),
    maxDrawdown: r2(dd),
    maxDrawdownPct: Math.round(ddPct * 10_000) / 100,
    funding: result.funding,
    openPosition: prev !== 0,
  };
}
