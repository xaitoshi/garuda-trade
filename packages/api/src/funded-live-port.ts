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
  status(): Promise<{ mode: string; halted: boolean; reason?: string; markets: string[]; dailyPnlUsd: number; exposureUsd: number }>;
  halt(actor: string): Promise<void>;
  resume(actor: string): Promise<void>;
}
