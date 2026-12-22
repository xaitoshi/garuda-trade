import { seedCombat } from "./battle";
import { utcDayKey } from "./format";
import { bestDayRequired } from "./path";
import type { ChallengeState, CombatEntry, PathToFunded, PlaceOrderBody, PlaceOrderResult, Position, TierId } from "./types";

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

function nextUtcReset(now = Date.now()): number {
  const d = new Date(now);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
}

function riskOf(start: number, balance: number, equity: number, sod: number, locked: boolean) {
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
    dailyLocked: locked,
    dailyLockedUntil: locked ? nextUtcReset() : null,
    nextDailyResetAt: nextUtcReset(),
  };
}

function pushLog(state: ChallengeState, entry: CombatEntry): CombatEntry[] {
  return [...(state.combatLog ?? []), entry].slice(-24);
}

function refresh(state: ChallengeState, now = Date.now()): ChallengeState {
  const day = utcDayKey(now);
  const prevDay = utcDayKey(typeof state.risk.nextDailyResetAt === "number" ? state.risk.nextDailyResetAt - 1 : now);
  let sod = state.risk.startOfDayBalance;
  let locked = Boolean(state.dailyLocked || state.risk.dailyLocked);
  let combatLog = state.combatLog ?? seedCombat(state.knight, now);
  if (day !== prevDay && locked) {
    locked = false;
    sod = state.account.balance;
    combatLog = pushLog({ ...state, combatLog }, { ts: now, kind: "dawn", text: `${state.knight} · daily lock lifted at 00:00 UTC` });
  } else if (day !== utcDayKey(now - 1) && !locked) {
    sod = state.risk.startOfDayBalance;
  }

  const unrealized = state.positions.reduce((s, p) => s + p.unrealizedPnl, 0);
  const equity = state.account.balance + unrealized;
  const gross = state.positions.reduce((s, p) => s + p.notional, 0);
  const dailyFloor = sod * 0.97;
  const ddFloor = state.account.startingBalance * 0.94;
  let positions = state.positions;
  let status = state.status;
  if (equity <= ddFloor) {
    status = "wounded";
    locked = false;
    positions = [];
    combatLog = pushLog({ ...state, combatLog }, { ts: now, kind: "breach", text: `${state.knight} hit the 6% max drawdown · wounded` });
  } else if (!locked && equity <= dailyFloor) {
    locked = true;
    positions = [];
    combatLog = pushLog({ ...state, combatLog }, { ts: now, kind: "lock", text: `${state.knight} hit the 3% daily floor · locked until 00:00 UTC` });
  }

  const path = state.pathToFunded
    ? {
        ...state.pathToFunded,
        closedProfit: state.account.balance - state.account.startingBalance,
        targetMet: state.account.balance >= state.pathToFunded.targetBalance,
        openPositions: positions.length,
        flat: positions.length === 0,
        eligible:
          state.account.balance >= state.pathToFunded.targetBalance &&
          positions.length === 0 &&
          state.pathToFunded.daysMet &&
          (!bestDayRequired(state.pathToFunded, state.tier) || state.pathToFunded.bestDay.ok),
      }
    : null;
  return {
    ...state,
    status,
    dailyLocked: locked,
    dailyLockedUntil: locked ? new Date(nextUtcReset(now)).toISOString() : null,
    nextDailyResetAt: new Date(nextUtcReset(now)).toISOString(),
    lifecycle: state.lifecycle ?? "active",
    combatLog,
    pathToFunded: path,
    positions,
    account: {
      ...state.account,
      equity: positions.length ? equity : state.account.balance,
      unrealizedPnl: positions.length ? unrealized : 0,
      grossNotional: positions.length ? gross : 0,
      requiredMargin: positions.length ? gross / 10 : 0,
      effectiveLeverage: positions.length && equity > 0 ? gross / equity : 0,
    },
    risk: {
      ...riskOf(state.account.startingBalance, state.account.balance, positions.length ? equity : state.account.balance, sod, locked),
      status,
    },
  };
}

export function createDemoAccount(tier: TierId = "demo", id?: string): ChallengeState {
  const start = tier === "pixel_knight" ? 1_000 : 5_000;
  const now = Date.now();
  const knight = tier === "pixel_knight" ? "Pixel Knight" : "Demo Knight";
  return refresh({
    id: id ?? `demo-${tier}-${now}`,
    simulated: true,
    tier,
    stage: "evaluation",
    knight,
    demo: tier === "demo",
    status: "active",
    dailyLocked: false,
    dailyLockedUntil: null,
    nextDailyResetAt: new Date(nextUtcReset(now)).toISOString(),
    lifecycle: "active",
    pathToFunded: emptyPath(start, tier),
    combatLog: seedCombat(knight, now),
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
    risk: riskOf(start, start, start, start, false),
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
  if (state.status !== "active") return { accepted: false, reason: "challenge_not_live", state };
  if ((state.dailyLocked || state.risk.dailyLocked) && !order.reduceOnly) {
    return { accepted: false, reason: "daily_loss_locked", state };
  }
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
  let closedPnl = 0;

  if (existing && Math.sign(signed) !== 0 && Math.sign(delta) !== Math.sign(signed)) {
    const closed = Math.min(Math.abs(signed), Math.abs(delta));
    const dir = existing.side === "long" ? 1 : -1;
    closedPnl = (mark - existing.entryPrice) * closed * dir;
    balance += closedPnl;
    realized += closedPnl;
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
  const now = Date.now();
  const log: CombatEntry =
    closedPnl !== 0
      ? {
          ts: now,
          kind: closedPnl > 0 ? "strike" : "scorch",
          text:
            closedPnl > 0
              ? `${state.knight} strikes for +$${Math.abs(closedPnl).toFixed(0)} (${order.symbol} closed)`
              : `Phoenix scorches ${state.knight} for -$${Math.abs(closedPnl).toFixed(0)} (${order.symbol} closed)`,
          amount: closedPnl,
        }
      : {
          ts: now,
          kind: "advance",
          text: `${state.knight} ${order.side === "buy" ? "longs" : "shorts"} ${order.symbol} · arena engaged`,
        };
  const next = refresh({
    ...state,
    positions,
    combatLog: pushLog(state, log),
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
