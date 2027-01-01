/**
 * The slice of the funded-live router the API needs. Implemented in `@garuda/router`.
 * Kept here so the API does not depend on the router package.
 */
export interface FundedLiveOrder {
  challengeId: string;
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  size: number;
  reduceOnly: boolean;
  refPrice: number;
  positionSize: number;
  type?: "market" | "limit";
  limitPrice?: number;
  accountSizeUsd?: number;
  /** Market IOC price cap. Triggered limits pass the trader's limit here. */
  priceLimit?: number;
  /** Which path built the order. Logged only. */
  source?: "place" | "trigger" | "breach" | "archive" | "daily_lock" | "flatten" | "correct";
}

export interface FundedSubaccountView {
  challengeId: string;
  subaccountIndex: number;
  traderPdaIndex: number;
  status: string;
  onchain: boolean;
  accountSizeUsd: number;
  collateralUsd: number;
  halted: boolean;
  drift: boolean;
  driftDetail?: string;
  error?: string;
  lastReconcileAt?: number;
  depositAddress?: string;
  activatedAt?: number;
  activatedBy?: string;
  positions: { symbol: string; size: number; price: number }[];
}

export type FundedLiveResult =
  | { ok: true; price: number; size: number; signature?: string; subaccountIndex: number; liquidity: "taker" }
  | { ok: false; reason: string };

export interface FundedLivePort {
  readonly mode: "disabled" | "dry_run" | "live";
  healthLabel(): string;
  halted(): boolean;
  submit(order: FundedLiveOrder): Promise<FundedLiveResult>;
  recordDryRun(order: FundedLiveOrder): Promise<void>;
  notePnl(challengeId: string, realizedNet: number, now?: number): Promise<void>;
  publicFills(challengeId: string): Promise<{ symbol: string; side?: "buy" | "sell"; size: number; price?: number; signature: string; ts: number }[]>;
  status(): Promise<{
    mode: string;
    halted: boolean;
    reason?: string;
    markets: string[];
    dailyPnlUsd: number;
    exposureUsd: number;
    dryRun?: boolean;
    fundingEnabled?: boolean;
    mainnet?: boolean;
    killSwitch?: boolean;
    autoCorrect?: boolean;
    accountMode?: "main" | "subaccount";
    marketConflicts?: { symbol: string; challengeIds: string[] }[];
    cluster?: string;
    caps?: { maxOrderNotionalUsd: number; maxAccountNotionalUsd: number; maxGlobalNotionalUsd: number; maxLeverage: number };
    accounts?: FundedSubaccountView[];
  }>;
  halt(actor: string): Promise<void>;
  resume(actor: string): Promise<void>;
  assign?(input: { challengeId: string; accountSizeUsd: number }): Promise<{ subaccountIndex: number; status: string }>;
  haltAccount?(challengeId: string, actor: string): Promise<void>;
  resumeAccount?(challengeId: string, actor: string): Promise<void>;
  fundAccount?(challengeId: string): Promise<{ ok: boolean; reason?: string; status: string }>;
  account?(challengeId: string): Promise<FundedSubaccountView | undefined>;
  activateAccount?(challengeId: string, actor: string): Promise<FundedSubaccountView>;
  pauseAccount?(challengeId: string, actor: string): Promise<FundedSubaccountView>;
  unpauseAccount?(challengeId: string, actor: string): Promise<FundedSubaccountView>;
  flatten?(actor: string): Promise<{ planned: number; sent: number }>;
  reconcile?(): Promise<{
    drift: { challengeId: string; symbol: string; expected: number; actual: number }[];
    corrected?: { challengeId: string; symbol: string; side?: "buy" | "sell"; size: number; ok: boolean; reason?: string }[];
  }>;
}
