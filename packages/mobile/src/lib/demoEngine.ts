import { bestDayRequired } from "./path";
import type { ChallengeState, PathToFunded, PlaceOrderBody, PlaceOrderResult, Position, TierId } from "./types";

const FEE = 0.00035;

function emptyPath(start: number, tier: TierId): PathToFunded {
  const targetProfit = start * 0.1;
  const maxShare = tier === "pixel_knight" ? 1 : 0.5;
  return {
    targetBalance: start + targetProfit,
    closedProfit: 0,
    targetProfit,
    targetMet: false,
    openPositions: 0,
    flat: true,
    tradingDays: 0,
    minTradingDays: 3,
    daysMet: false,
    bestDay: { bestDay: 0, profitableTotal: 0, share: null, maxShare, ok: maxShare >= 1 },
    eligible: false,
    next: "trade",
  };
}

function riskOf(start: number, balance: number, equity: number, sod: number) {
  const dailyLossLimit = sod * 0.03;
  const dailyFloor = sod - dailyLossLimit;
  const drawdownFloor = start * 0.94;
  const dailyUsed = Math.max(0, sod - equity);
  const ddUsed = Math.max(0, start - equity);
  return {
    status: "active" as const,
    startingBalance: start,
    startOfDayBalance: sod,
    balance,
    equity,
    dailyLossLimit,
    dailyFloor,
    drawdownFloor,
    dailyUsedPct: dailyLossLimit > 0 ? dailyUsed / dailyLossLimit : 0,
    drawdownUsedPct: start * 0.06 > 0 ? ddUsed / (start * 0.06) : 0,
    dailyRemaining: Math.max(0, equity - dailyFloor),
    drawdownRemaining: Math.max(0, equity - drawdownFloor),
    bufferRemaining: Math.max(0, equity - Math.max(dailyFloor, drawdownFloor)),
    targetEquity: start * 1.1,
    targetProgressPct: Math.max(0, (balance - start) / (start * 0.1)),
    profitLoss: equity - start,
  };
}

function refresh(state: ChallengeState): ChallengeState {
  const unrealized = state.positions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const equity = state.account.balance + unrealized;
  const gross = state.positions.reduce((s, p) => s + p.notional, 0);
  const path = state.pathToFunded
    ? {
        ...state.pathToFunded,
        closedProfit: state.account.balance - state.account.startingBalance,
        targetMet: state.account.balance >= state.pathToFunded.targetBalance,
        openPositions: state.positions.length,
        flat: state.positions.length === 0,
        eligible:
          state.account.balance >= state.pathToFunded.targetBalance &&
          state.positions.length === 0 &&
          state.pathToFunded.daysMet &&
          (!bestDayRequired(state.pathToFunded, state.tier) || state.pathToFunded.bestDay.ok),
      }
    : null;
  return {
    ...state,
    pathToFunded: path,
    account: {
      ...state.account,
      equity,
      unrealizedPnl: unrealized,
      grossNotional: gross,
      requiredMargin: gross / 10,
      effectiveLeverage: equity > 0 ? gross / equity : 0,
    },
    risk: riskOf(state.account.startingBalance, state.account.balance, equity, state.risk.startOfDayBalance),
  };
}

export function createDemoAccount(tier: TierId = "demo", id?: string): ChallengeState {
  const start = tier === "pixel_knight" ? 1_000 : tier === "demo" ? 5_000 : 5_000;
  const now = Date.now();
  return refresh({
    id: id ?? `demo-${tier}-${now}`,
    simulated: true,
    tier,
    stage: "evaluation",
    knight: tier === "pixel_knight" ? "Pixel Knight" : "Demo Knight",
    demo: tier === "demo",
    status: "active",
    pathToFunded: emptyPath(start, tier),
    account: {
      startingBalance: start,
      balance: start,
      equity: start,
      unrealizedPnl: 0,
      realizedPnl: 0,
      feesPaid: 0,
      fundingPaid: 0,
      grossNotional: 0,
      requiredMargin: 0,
      effectiveLeverage: 0,
    },
    risk: riskOf(start, start, start, start),
    positions: [],
    openOrders: [],
  });
}

export function seedDemoAccounts(): ChallengeState[] {
  return [createDemoAccount("demo", "demo-local"), createDemoAccount("pixel_knight", "pixel-local")];
}

export function markDemo(state: ChallengeState, marks: Record<string, number>): ChallengeState {
  const positions = state.positions.map((p) => {
    const mark = marks[p.symbol] ?? p.markPrice;
    const dir = p.side === "long" ? 1 : -1;
    const unrealizedPnl = (mark - p.entryPrice) * p.size * dir;
    return { ...p, markPrice: mark, notional: mark * p.size, unrealizedPnl };
  });
  return refresh({ ...state, positions });
}

function signedSize(p: Position | undefined): number {
  if (!p) return 0;
  return p.side === "long" ? p.size : -p.size;
}

export function placeDemoOrder(state: ChallengeState, order: PlaceOrderBody, mark: number): PlaceOrderResult {
  if (!(mark > 0) || !(order.size > 0)) {
    return { accepted: false, reason: "invalid_order", state };
  }
  const fee = mark * order.size * FEE;
  const existing = state.positions.find((p) => p.symbol === order.symbol);
  let signed = signedSize(existing);
  const delta = order.side === "buy" ? order.size : -order.size;
  if (order.reduceOnly) {
    if (signed === 0 || Math.sign(signed) === Math.sign(delta)) {
      return { accepted: false, reason: "reduce_only", state };
    }
  }
  const nextSigned = signed + delta;
  let balance = state.account.balance - fee;
  let realized = state.account.realizedPnl;
  let feesPaid = state.account.feesPaid + fee;

  if (existing && Math.sign(signed) !== 0 && Math.sign(delta) !== Math.sign(signed)) {
    const closed = Math.min(Math.abs(signed), Math.abs(delta));
    const dir = existing.side === "long" ? 1 : -1;
    const pnl = (mark - existing.entryPrice) * closed * dir;
    balance += pnl;
    realized += pnl;
  }

  let positions = state.positions.filter((p) => p.symbol !== order.symbol);
  if (Math.abs(nextSigned) > 1e-12) {
    const side = nextSigned > 0 ? "long" : "short";
    const size = Math.abs(nextSigned);
    const flipped = existing && existing.side !== side;
    const entry = !existing || flipped ? mark : existing.entryPrice;
    const dir = side === "long" ? 1 : -1;
    positions = [
      ...positions,
      {
        symbol: order.symbol,
        side,
        size,
        entryPrice: entry,
        markPrice: mark,
        notional: mark * size,
        unrealizedPnl: (mark - entry) * size * dir,
      },
    ];
  }

  const days = (state.pathToFunded?.tradingDays ?? 0) + (state.pathToFunded?.tradingDays ? 0 : 1);
  const next = refresh({
    ...state,
    positions,
    pathToFunded: state.pathToFunded
      ? { ...state.pathToFunded, tradingDays: Math.max(state.pathToFunded.tradingDays, days), daysMet: Math.max(state.pathToFunded.tradingDays, days) >= state.pathToFunded.minTradingDays }
      : state.pathToFunded,
    account: { ...state.account, balance, realizedPnl: realized, feesPaid },
  });
  return { accepted: true, avgPrice: mark, state: next };
}

export function closeDemoPosition(state: ChallengeState, symbol: string, mark: number): PlaceOrderResult {
  const pos = state.positions.find((p) => p.symbol === symbol);
  if (!pos) return { accepted: false, reason: "no_position", state };
  return placeDemoOrder(
    state,
    { symbol, side: pos.side === "long" ? "sell" : "buy", size: pos.size, type: "market", reduceOnly: true },
    mark,
  );
}
