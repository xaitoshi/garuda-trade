export type TierId = "demo" | "pixel_knight" | "squire" | "knight" | "paladin" | "ascended";
export type Status = "active" | "passed" | "wounded";
export type Side = "buy" | "sell";
export type Lifecycle = "active" | "dormant" | "archived";

export interface Candle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface MarketView {
  symbol: string;
  display: string;
  class: string;
  maxLeverage: number;
  mark: number;
  bestBid?: number;
  bestAsk?: number;
  mid: number;
  fundingRateHourly: number;
  tradable: boolean;
  tradableReason?: string;
  source: string;
  fetchedAt: number;
}

export interface MarketListItem {
  symbol: string;
  class: string;
  maxLeverage: number;
  tradable: boolean;
  mark?: number;
  change24h?: number;
  display?: string;
}

export interface Position {
  symbol: string;
  side: "long" | "short";
  size: number;
  entryPrice: number;
  markPrice: number;
  notional: number;
  unrealizedPnl: number;
  leverageCap?: number;
}

export interface Order {
  id: string;
  symbol: string;
  side: Side;
  type: "market" | "limit" | "stop";
  size: number;
  remaining: number;
  limitPrice?: number;
  triggerPrice?: number;
  stopLoss?: number;
  takeProfit?: number;
  reduceOnly: boolean;
  status: string;
  createdAt: number;
}

export interface CombatEntry {
  ts: number;
  kind: "strike" | "scorch" | "advance" | "warning" | "breach" | "pass" | "dawn" | "tribute" | "lock";
  text: string;
  amount?: number;
}

export interface BestDayCheck {
  bestDay: number;
  bestDayKey?: string;
  profitableTotal: number;
  share: number | null;
  maxShare: number;
  ok: boolean;
}

export interface PathToFunded {
  targetBalance: number;
  closedProfit: number;
  targetProfit: number;
  targetMet: boolean;
  openPositions: number;
  flat: boolean;
  tradingDays: number;
  minTradingDays: number;
  daysMet: boolean;
  bestDay: BestDayCheck;
  eligible: boolean;
  next: "trade" | "claim" | "under_review" | "funded" | "rejected" | "none";
}

export interface Risk {
  status: Status;
  startingBalance: number;
  startOfDayBalance: number;
  balance: number;
  equity: number;
  dailyLossLimit: number;
  dailyFloor: number;
  drawdownFloor: number;
  dailyUsedPct: number;
  drawdownUsedPct: number;
  dailyRemaining: number;
  drawdownRemaining: number;
  bufferRemaining: number;
  targetEquity: number | null;
  targetProgressPct: number | null;
  profitLoss: number;
  dailyLocked?: boolean;
  dailyLockedUntil?: number | string | null;
  nextDailyResetAt?: number | string;
  msUntilReset?: number;
}

export interface ChallengeState {
  id: string;
  simulated: true;
  tier: TierId;
  stage: "evaluation" | "funded";
  knight: string;
  demo: boolean;
  wallet?: string;
  status: Status;
  dailyLocked?: boolean;
  dailyLockedUntil?: string | null;
  nextDailyResetAt?: string;
  lifecycle?: Lifecycle;
  pathToFunded?: PathToFunded | null;
  combatLog?: CombatEntry[];
  account: {
    startingBalance: number;
    balance: number;
    equity: number;
    unrealizedPnl: number;
    realizedPnl: number;
    feesPaid: number;
    fundingPaid: number;
    grossNotional: number;
    requiredMargin: number;
    effectiveLeverage: number;
  };
  risk: Risk;
  positions: Position[];
  openOrders: Order[];
}

export interface PlaceOrderResult {
  accepted: boolean;
  reason?: string;
  order?: Order;
  avgPrice?: number;
  state: ChallengeState;
}

export interface Rules {
  common: {
    profitTargetPct: number;
    dailyLossPct: number;
    maxDrawdownPct: number;
    profitSplit: number;
    minPayoutUsd: number;
    minTradingDays?: number;
    bestDayMaxShare?: number;
  };
  pathToFunded?: {
    minTradingDays: number;
    bestDayMaxShare: number;
    bestDayMaxShareByTier?: Partial<Record<TierId, number>>;
  };
  tiers: Record<string, { id: string; name: string; accountSize: number; fee: number }>;
  markets: { symbol: string; class: string; maxLeverage: number; evalOnly?: boolean }[];
}

export interface Health {
  ok: boolean;
  authRequired: boolean;
  simulated: boolean;
  marketData: string;
  marketDataReachable: boolean;
}

export interface V1Markets {
  markets: { symbol: string; class?: string; maxLeverage?: number; tradable: boolean; status?: string }[];
}

export interface PlaceOrderBody {
  symbol: string;
  side: Side;
  size: number;
  type: "market" | "limit" | "stop";
  limitPrice?: number;
  reduceOnly?: boolean;
  takeProfit?: number;
  stopLoss?: number;
}
