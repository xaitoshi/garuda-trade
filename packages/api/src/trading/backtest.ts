import { PHOENIX_FEES, type FeeSchedule } from "@garuda/sim-engine";
import {
  COMMON_RULES,
  RiskMonitor,
  assetClassOf,
  cents,
  checkOrderLeverage,
  dailyLedger,
  fundedProgress,
  limitsForTier,
  type LedgerFill,
  type LedgerFunding,
  type RiskEvent,
  type TierId,
} from "@garuda/risk-engine";
import { FILL_CAVEAT } from "./terms.js";

export const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1d"] as const;
export type Timeframe = (typeof TIMEFRAMES)[number];
export const TF_MS: Record<Timeframe, number> = {
  "1m": 60_000,
  "5m": 300_000,
  "15m": 900_000,
  "30m": 1_800_000,
  "1h": 3_600_000,
  "4h": 14_400_000,
  "1d": 86_400_000,
};

export interface CandleBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
  markOpen?: number;
  markHigh?: number;
  markLow?: number;
  markClose?: number;
  /** Fraction per hour. Absent means this bar did not carry a funding rate. */
  fundingRateHourly?: number;
}

export interface SimOrder {
  ts: number;
  side: "buy" | "sell";
  size: number;
  type: "market" | "limit";
  limitPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  reduceOnly?: boolean;
}

export interface CostModel {
  spreadBps: number;
  slippageBps: number;
  fees: FeeSchedule;
  barMs: number;
}

export function defaultSpreadBps(symbol: string): number {
  const klass = assetClassOf(symbol);
  if (klass === "fx") return 1;
  if (klass === "major_crypto") return 2;
  return 3;
}

export interface BacktestTrade {
  ts: number;
  side: "buy" | "sell";
  size: number;
  price: number;
  fee: number;
  liquidity: "taker" | "maker";
  realizedPnl: number;
  positionAfter: number;
  reason: "market" | "limit" | "stop" | "target" | "breach";
}

export interface RuleVerdict {
  id: "profit_target" | "flat_book" | "min_trading_days" | "best_day" | "daily_loss" | "max_drawdown";
  label: string;
  passed: boolean;
  at?: number;
  detail: string;
}

export interface BacktestResult {
  symbol: string;
  tier: TierId;
  startingBalance: number;
  endingBalance: number;
  endingEquity: number;
  passed: boolean;
  status: "active" | "passed" | "wounded";
  rules: RuleVerdict[];
  equityCurve: { time: number; equity: number; balance: number }[];
  trades: BacktestTrade[];
  unfilled: number;
  rejected: { ts: number; reason: string }[];
  funding: "applied" | "unavailable";
  fillModel: {
    spreadBps: number;
    slippageBps: number;
    takerFeeRate: number;
    makerFeeRate: number;
    caveat: string;
  };
  summary: string;
}

interface Position {
  size: number;
  entry: number;
  stop?: number;
  target?: number;
}

const EPS = 1e-9;
const flat = (n: number) => Math.abs(n) < 1e-12;

function takerBuy(mid: number, cost: CostModel): number {
  return mid * (1 + (cost.spreadBps / 2 + cost.slippageBps) / 10_000);
}
function takerSell(mid: number, cost: CostModel): number {
  return mid * (1 - (cost.spreadBps / 2 + cost.slippageBps) / 10_000);
}

function applyFill(
  pos: Position,
  side: "buy" | "sell",
  size: number,
  price: number,
): { pos: Position; realized: number; closed: number; positionAfter: number } {
  const signed = side === "buy" ? size : -size;
  const cur = pos.size;
  const entry = pos.entry;
  let realized = 0;
  let newSize = cur + signed;
  let newEntry = entry;
  if (flat(cur) || Math.sign(cur) === Math.sign(signed)) {
    const absNew = Math.abs(newSize);
    newEntry = absNew <= EPS ? price : (Math.abs(cur) * entry + Math.abs(signed) * price) / absNew;
  } else if (Math.abs(signed) <= Math.abs(cur) + EPS) {
    const closed = Math.abs(signed);
    realized = (price - entry) * closed * Math.sign(cur);
    newEntry = flat(newSize) ? 0 : entry;
  } else {
    const closed = Math.abs(cur);
    realized = (price - entry) * closed * Math.sign(cur);
    newEntry = price;
  }
  if (flat(newSize)) newSize = 0;
  const keepStop = !flat(newSize) && Math.sign(newSize) === Math.sign(cur);
  return {
    pos: { size: newSize, entry: newEntry, stop: keepStop ? pos.stop : undefined, target: keepStop ? pos.target : undefined },
    realized,
    closed: Math.abs(cur) - (flat(newSize) || Math.sign(newSize) !== Math.sign(cur) ? 0 : Math.abs(newSize)),
    positionAfter: newSize,
  };
}

interface Working {
  balance: number;
  pos: Position;
  trades: BacktestTrade[];
  fills: LedgerFill[];
  fundingPays: LedgerFunding[];
  fundingApplied: boolean;
  rejected: { ts: number; reason: string }[];
  curve: { time: number; equity: number; balance: number }[];
  lastMark: number;
  targetAt?: number;
  thirdDayAt?: number;
  risk: RiskMonitor;
  symbol: string;
  cost: CostModel;
  stopped: boolean;
}

function markOf(bar: CandleBar, which: "open" | "high" | "low" | "close"): number {
  if (which === "open") return bar.markOpen ?? bar.open;
  if (which === "high") return bar.markHigh ?? bar.high;
  if (which === "low") return bar.markLow ?? bar.low;
  return bar.markClose ?? bar.close;
}

function equityAt(w: Working, price: number): number {
  if (flat(w.pos.size)) return w.balance;
  return w.balance + (price - w.pos.entry) * w.pos.size;
}

function pushTrade(w: Working, t: Omit<BacktestTrade, "positionAfter"> & { positionAfter: number }, realizedGross: number): void {
  w.balance = cents(w.balance + realizedGross - t.fee);
  w.trades.push(t);
  w.fills.push({
    ts: t.ts,
    side: t.side,
    size: t.size,
    realizedPnl: realizedGross,
    fee: t.fee,
    positionAfter: t.positionAfter,
  });
}

function fillAt(
  w: Working,
  ts: number,
  side: "buy" | "sell",
  size: number,
  price: number,
  liquidity: "taker" | "maker",
  reason: BacktestTrade["reason"],
  attach?: { stop?: number; target?: number },
): boolean {
  if (!(size > 0) || !Number.isFinite(price) || price <= 0) return false;
  let qty = size;
  if (side === "sell" && w.pos.size > 0 && qty > w.pos.size) {
    /* a close may be exact */
  }
  const feeRate = liquidity === "taker" ? w.cost.fees.takerFeeRate : w.cost.fees.makerFeeRate;
  const fee = Math.abs(qty) * price * feeRate;
  const before = w.pos.size;
  const applied = applyFill(w.pos, side, qty, price);
  if (attach && !flat(applied.pos.size) && (flat(before) || Math.sign(before) !== Math.sign(applied.pos.size) || Math.abs(applied.pos.size) > Math.abs(before))) {
    applied.pos.stop = attach.stop;
    applied.pos.target = attach.target;
  }
  w.pos = applied.pos;
  pushTrade(
    w,
    { ts, side, size: qty, price, fee, liquidity, realizedPnl: applied.realized - fee, positionAfter: applied.positionAfter, reason },
    applied.realized,
  );
  return true;
}

function consider(w: Working, ts: number, price: number): "ok" | "breach" | "pass" {
  if (w.stopped) return w.risk.status === "wounded" ? "breach" : "pass";
  const ledger = dailyLedger(w.fills, w.fundingPays);
  const progress = fundedProgress({
    startingBalance: w.risk.limits.startingBalance,
    balance: w.balance,
    openPositions: flat(w.pos.size) ? 0 : 1,
    ledger,
  });
  if (!w.targetAt && progress.targetMet) w.targetAt = ts;
  if (!w.thirdDayAt && progress.daysMet) w.thirdDayAt = ts;
  const events = w.risk.evaluate({
    balance: w.balance,
    equity: equityAt(w, price),
    now: ts,
    flat: flat(w.pos.size),
    gatesMet: progress.daysMet && progress.bestDay.ok,
  });
  if (events.some((e) => e.type === "breach")) {
    w.stopped = true;
    return "breach";
  }
  if (events.some((e) => e.type === "pass")) {
    w.stopped = true;
    return "pass";
  }
  return "ok";
}

function breachPrice(w: Working): number | undefined {
  if (flat(w.pos.size)) return undefined;
  const floor = w.risk.effectiveFloor;
  return w.pos.entry + (floor - w.balance) / w.pos.size;
}

/**
 * Walk candles. Market orders fill on the first bar that opens after `ts`.
 * Limits rest until price trades through them. Stops and targets on a position
 * are resolved adverse-first inside the bar.
 */
export function runBacktest(input: {
  symbol: string;
  tier: TierId;
  candles: CandleBar[];
  orders: SimOrder[];
  spreadBps?: number;
  slippageBps?: number;
  fees?: FeeSchedule;
  barMs: number;
}): BacktestResult {
  const candles = [...input.candles].filter((c) => Number.isFinite(c.time) && c.high >= c.low).sort((a, b) => a.time - b.time);
  const start = candles[0]?.time ?? 0;
  const limits = limitsForTier(input.tier, "evaluation");
  const cost: CostModel = {
    spreadBps: input.spreadBps ?? defaultSpreadBps(input.symbol),
    slippageBps: input.slippageBps ?? 1,
    fees: input.fees ?? PHOENIX_FEES,
    barMs: input.barMs,
  };
  const w: Working = {
    balance: limits.startingBalance,
    pos: { size: 0, entry: 0 },
    trades: [],
    fills: [],
    fundingPays: [],
    fundingApplied: false,
    rejected: [],
    curve: [],
    lastMark: candles[0]?.close ?? limits.startingBalance,
    risk: new RiskMonitor({ limits, createdAt: start }),
    symbol: input.symbol,
    cost,
    stopped: false,
  };
  const pending = input.orders
    .map((o, i) => ({ ...o, i }))
    .filter((o) => o.size > 0 && (o.type === "market" || (o.type === "limit" && (o.limitPrice ?? 0) > 0)))
    .sort((a, b) => a.ts - b.ts || a.i - b.i);
  const resting: (SimOrder & { i: number })[] = [];
  let cursor = 0;

  const tryEnter = (order: SimOrder & { i: number }, ts: number, sidePrice: number, liquidity: "taker" | "maker"): boolean => {
    let size = order.size;
    const reducing =
      order.reduceOnly ||
      (order.side === "sell" && w.pos.size > 0) ||
      (order.side === "buy" && w.pos.size < 0);
    if (order.reduceOnly) {
      const open = order.side === "sell" ? Math.max(0, w.pos.size) : Math.max(0, -w.pos.size);
      size = Math.min(size, open);
      if (size <= EPS) return false;
    }
    const mark = sidePrice;
    const lev = checkOrderLeverage({
      equity: equityAt(w, mark),
      positions: flat(w.pos.size) ? [] : [{ symbol: input.symbol, size: w.pos.size, markPrice: mark }],
      order: { symbol: input.symbol, side: order.side, size, markPrice: mark, reduceOnly: reducing },
    });
    if (!lev.allowed) {
      w.rejected.push({ ts, reason: lev.reason ?? "rejected" });
      return false;
    }
    const price = liquidity === "taker" ? (order.side === "buy" ? takerBuy(sidePrice, cost) : takerSell(sidePrice, cost)) : order.limitPrice!;
    fillAt(w, ts, order.side, size, price, liquidity, liquidity === "taker" ? "market" : "limit", {
      stop: order.stopLoss,
      target: order.takeProfit,
    });
    return true;
  };

  for (const bar of candles) {
    if (w.stopped) break;
    const hours = cost.barMs / 3_600_000;
    if (bar.fundingRateHourly !== undefined && !flat(w.pos.size)) {
      w.fundingApplied = true;
      const mark = markOf(bar, "open");
      const amount = w.pos.size * mark * bar.fundingRateHourly * hours;
      w.balance = cents(w.balance - amount);
      w.fundingPays.push({ ts: bar.time, amount });
    } else if (bar.fundingRateHourly !== undefined) {
      w.fundingApplied = true;
    }

    while (cursor < pending.length && pending[cursor]!.ts < bar.time) {
      const order = pending[cursor]!;
      cursor += 1;
      if (w.stopped) break;
      if (order.type === "market") tryEnter(order, bar.time, bar.open, "taker");
      else resting.push(order);
    }

    // Resting limits: trade-through only. A touch (low == buy limit) does not fill.
    if (!w.stopped) {
      const still: typeof resting = [];
      for (const order of resting) {
        const through = order.side === "buy" ? bar.low < (order.limitPrice ?? 0) : bar.high > (order.limitPrice ?? 0);
        if (!through) {
          still.push(order);
          continue;
        }
        tryEnter(order, bar.time, order.limitPrice!, "maker");
        if (w.stopped) break;
      }
      resting.length = 0;
      resting.push(...still);
    }

    if (!w.stopped && !flat(w.pos.size)) {
      const long = w.pos.size > 0;
      const stop = w.pos.stop;
      const target = w.pos.target;
      const stopHit = stop !== undefined && (long ? bar.low <= stop : bar.high >= stop);
      const targetHit = target !== undefined && (long ? bar.high > target : bar.low < target);
      // Adverse extreme first. A stop wins when both are inside the bar.
      if (stopHit) {
        const gapped = long ? bar.open <= stop : bar.open >= stop;
        const raw = gapped ? bar.open : stop;
        const price = long ? takerSell(raw, cost) : takerBuy(raw, cost);
        const side = long ? "sell" : "buy";
        fillAt(w, bar.time, side, Math.abs(w.pos.size), price, "taker", "stop");
      } else if (targetHit && target !== undefined) {
        const side = long ? "sell" : "buy";
        fillAt(w, bar.time, side, Math.abs(w.pos.size), target, "maker", "target");
      }
    }

    if (!w.stopped && !flat(w.pos.size)) {
      consider(w, bar.time, longMarkOpen(bar, w));
      const bpx = breachPrice(w);
      const adverse = w.pos.size > 0 ? bar.low : bar.high;
      const hit = bpx !== undefined && (w.pos.size > 0 ? adverse <= bpx + EPS : adverse >= bpx - EPS);
      if (hit && bpx !== undefined) {
        const raw = w.pos.size > 0 ? Math.min(bar.open, bpx) : Math.max(bar.open, bpx);
        const price = w.pos.size > 0 ? takerSell(raw, cost) : takerBuy(raw, cost);
        const side = w.pos.size > 0 ? "sell" : "buy";
        fillAt(w, bar.time, side, Math.abs(w.pos.size), price, "taker", "breach");
        consider(w, bar.time, price);
      }
    }

    const closePx = markOf(bar, "close");
    w.lastMark = closePx;
    consider(w, bar.time + cost.barMs - 1, closePx);
    w.curve.push({ time: bar.time, equity: cents(equityAt(w, closePx)), balance: cents(w.balance) });
  }

  const unfilled = pending.length - cursor + resting.length;
  return finish(w, input, cost, unfilled);
}

function longMarkOpen(bar: CandleBar, w: Working): number {
  return w.pos.size >= 0 ? markOf(bar, "open") : markOf(bar, "open");
}

function finish(w: Working, input: { symbol: string; tier: TierId }, cost: CostModel, unfilled: number): BacktestResult {
  const ledger = dailyLedger(w.fills, w.fundingPays);
  const progress = fundedProgress({
    startingBalance: w.risk.limits.startingBalance,
    balance: w.balance,
    openPositions: flat(w.pos.size) ? 0 : 1,
    ledger,
  });
  const breach = w.risk.state.breach;
  const dailyFailed = breach?.rule === "daily_loss" || breach?.alsoBreached === "daily_loss";
  const ddFailed = breach?.rule === "max_drawdown" || breach?.alsoBreached === "max_drawdown";
  const end = w.curve.at(-1)?.time ?? w.risk.state.lastTs;
  const share = progress.bestDay.share;
  const rules: RuleVerdict[] = [
    {
      id: "profit_target",
      label: "10% closed-balance target",
      passed: progress.targetMet,
      at: w.targetAt,
      detail: `Closed balance ${cents(w.balance)} versus ${cents(progress.targetBalance)}.`,
    },
    {
      id: "flat_book",
      label: "Flat book",
      passed: progress.flat,
      at: progress.flat ? end : undefined,
      detail: progress.flat ? "No open position." : "A position is still open. A pass does not flatten it.",
    },
    {
      id: "min_trading_days",
      label: "Minimum 3 UTC trading days",
      passed: progress.daysMet,
      at: w.thirdDayAt,
      detail: `${progress.tradingDays} of ${progress.minTradingDays} UTC days with an open or a close.`,
    },
    {
      id: "best_day",
      label: "Best day at most 50% of profitable days",
      passed: progress.bestDay.ok,
      at: progress.bestDay.bestDayKey ? Date.parse(`${progress.bestDay.bestDayKey}T00:00:00.000Z`) : undefined,
      detail:
        share === null
          ? "No profitable day yet."
          : `Best day ${cents(progress.bestDay.bestDay)} is ${Math.round(share * 1000) / 10}% of ${cents(progress.bestDay.profitableTotal)} (max ${Math.round(COMMON_RULES.bestDayMaxShare * 100)}%).`,
    },
    {
      id: "daily_loss",
      label: "3% daily loss",
      passed: !dailyFailed,
      at: dailyFailed ? breach?.ts : undefined,
      detail: dailyFailed ? `Equity touched the daily floor at ${breach?.equity}.` : "Equity stayed above the daily floor.",
    },
    {
      id: "max_drawdown",
      label: "6% static max drawdown",
      passed: !ddFailed,
      at: ddFailed ? breach?.ts : undefined,
      detail: ddFailed ? `Equity touched the static floor at ${breach?.equity}.` : "Equity stayed above the static floor.",
    },
  ];
  const passed = w.risk.status === "passed" || (progress.eligible && !breach);
  const failedRule = rules.filter((r) => !r.passed).map((r) => r.label);
  const summary = passed
    ? "Would have passed. Every Path to Funded rule held, and neither equity floor was touched."
    : breach
      ? `Would have failed. ${breach.rule === "daily_loss" ? "Daily loss" : "Max drawdown"} was hit${breach.ts ? ` at ${new Date(breach.ts).toISOString()}` : ""}.`
      : `Would not have passed. Still open: ${failedRule.join(", ")}.`;
  return {
    symbol: input.symbol,
    tier: input.tier,
    startingBalance: w.risk.limits.startingBalance,
    endingBalance: cents(w.balance),
    endingEquity: cents(equityAt(w, w.lastMark)),
    passed,
    status: w.risk.status,
    rules,
    equityCurve: w.curve,
    trades: w.trades,
    unfilled,
    rejected: w.rejected,
    funding: w.fundingApplied ? "applied" : "unavailable",
    fillModel: {
      spreadBps: cost.spreadBps,
      slippageBps: cost.slippageBps,
      takerFeeRate: cost.fees.takerFeeRate,
      makerFeeRate: cost.fees.makerFeeRate,
      caveat: FILL_CAVEAT,
    },
    summary,
  };
}

export function signalsFromTemplate(
  name: "ma_cross" | "breakout",
  params: { fast?: number; slow?: number; lookback?: number; notionalUsd?: number },
  bars: CandleBar[],
  startingBalance: number,
): SimOrder[] {
  const notional = params.notionalUsd && params.notionalUsd > 0 ? params.notionalUsd : cents(startingBalance * 0.1);
  const orders: SimOrder[] = [];
  let pos: "long" | "flat" = "flat";
  if (name === "ma_cross") {
    const fastN = Math.max(2, Math.floor(params.fast ?? 10));
    const slowN = Math.max(fastN + 1, Math.floor(params.slow ?? 30));
    const sma = (i: number, n: number) => {
      if (i < n - 1) return undefined;
      let s = 0;
      for (let k = 0; k < n; k++) s += bars[i - k]!.close;
      return s / n;
    };
    for (let i = 1; i < bars.length; i++) {
      const f0 = sma(i - 1, fastN);
      const s0 = sma(i - 1, slowN);
      const f1 = sma(i, fastN);
      const s1 = sma(i, slowN);
      if (f0 === undefined || s0 === undefined || f1 === undefined || s1 === undefined) continue;
      const px = bars[i]!.close;
      if (!(px > 0)) continue;
      if (f0 <= s0 && f1 > s1 && pos === "flat") {
        orders.push({ ts: bars[i]!.time, side: "buy", size: notional / px, type: "market" });
        pos = "long";
      } else if (f0 >= s0 && f1 < s1 && pos === "long") {
        orders.push({ ts: bars[i]!.time, side: "sell", size: notional / px, type: "market", reduceOnly: true });
        pos = "flat";
      }
    }
    return orders;
  }
  const n = Math.max(2, Math.floor(params.lookback ?? 20));
  for (let i = n; i < bars.length; i++) {
    let hi = -Infinity;
    let lo = Infinity;
    for (let k = i - n; k < i; k++) {
      hi = Math.max(hi, bars[k]!.high);
      lo = Math.min(lo, bars[k]!.low);
    }
    const px = bars[i]!.close;
    if (pos === "flat" && px > hi) {
      orders.push({ ts: bars[i]!.time, side: "buy", size: notional / px, type: "market" });
      pos = "long";
    } else if (pos === "long" && px < lo) {
      orders.push({ ts: bars[i]!.time, side: "sell", size: notional / px, type: "market", reduceOnly: true });
      pos = "flat";
    }
  }
  return orders;
}

/** Re-export so callers can name a risk event without importing the engine twice. */
export type { RiskEvent };
