import { RateLimiter, type RateDecision } from "../rate-limit.js";

export interface TradingLimits {
  readsPerMin: number;
  candlesPerMin: number;
  sandboxWritesPerMin: number;
  connectedWritesPerMin: number;
  backtestsPerMin: number;
  /** Rejected writes inside the window that pause further writes. */
  rejectStorm: number;
  rejectWindowMs: number;
  rejectPauseMs: number;
}

export const DEFAULT_TRADING_LIMITS: TradingLimits = {
  readsPerMin: 120,
  candlesPerMin: 30,
  sandboxWritesPerMin: 60,
  connectedWritesPerMin: 20,
  backtestsPerMin: 8,
  rejectStorm: 30,
  rejectWindowMs: 10 * 60_000,
  rejectPauseMs: 15 * 60_000,
};

export type Budget = "read" | "candle" | "write" | "backtest";

/**
 * Per-key fixed windows, plus a reject storm. In-process, same as the rest of the API:
 * several replicas each keep their own counters.
 */
export class KeyGovernor {
  private readonly reads: RateLimiter;
  private readonly candles: RateLimiter;
  private readonly sandboxWrites: RateLimiter;
  private readonly connectedWrites: RateLimiter;
  private readonly backtests: RateLimiter;
  private readonly rejects = new Map<string, { start: number; count: number; pausedUntil: number }>();

  constructor(
    private readonly cfg: TradingLimits = DEFAULT_TRADING_LIMITS,
    private readonly now: () => number = Date.now,
  ) {
    const min = 60_000;
    this.reads = new RateLimiter({ limit: cfg.readsPerMin, windowMs: min }, now);
    this.candles = new RateLimiter({ limit: cfg.candlesPerMin, windowMs: min }, now);
    this.sandboxWrites = new RateLimiter({ limit: cfg.sandboxWritesPerMin, windowMs: min }, now);
    this.connectedWrites = new RateLimiter({ limit: cfg.connectedWritesPerMin, windowMs: min }, now);
    this.backtests = new RateLimiter({ limit: cfg.backtestsPerMin, windowMs: min }, now);
  }

  check(key: string, budget: Budget, mode: "sandbox" | "connected" = "sandbox"): RateDecision {
    if (budget === "read") return this.reads.check(key);
    if (budget === "candle") {
      const read = this.reads.check(key);
      if (!read.allowed) return read;
      return this.candles.check(key);
    }
    if (budget === "backtest") return this.backtests.check(key);
    return (mode === "connected" ? this.connectedWrites : this.sandboxWrites).check(key);
  }

  paused(key: string): { paused: boolean; retryAfterMs: number } {
    const row = this.rejects.get(key);
    if (!row) return { paused: false, retryAfterMs: 0 };
    const left = row.pausedUntil - this.now();
    if (left > 0) return { paused: true, retryAfterMs: left };
    return { paused: false, retryAfterMs: 0 };
  }

  /** Count a rejected write. Returns true when this reject starts the pause. */
  recordReject(key: string): boolean {
    const t = this.now();
    let row = this.rejects.get(key);
    if (!row || t - row.start >= this.cfg.rejectWindowMs) {
      row = { start: t, count: 0, pausedUntil: 0 };
      this.rejects.set(key, row);
    }
    if (row.pausedUntil > t) return true;
    row.count += 1;
    if (row.count >= this.cfg.rejectStorm) {
      row.pausedUntil = t + this.cfg.rejectPauseMs;
      return true;
    }
    return false;
  }

  recordSuccess(key: string): void {
    const row = this.rejects.get(key);
    if (!row) return;
    if (row.pausedUntil > this.now()) return;
    row.count = 0;
    row.start = this.now();
  }
}

export function rateHeaders(d: RateDecision): Record<string, string> {
  return {
    "X-RateLimit-Limit": String(d.limit),
    "X-RateLimit-Remaining": String(d.remaining),
    "X-RateLimit-Reset": String(Math.max(1, Math.ceil(d.resetMs / 1000))),
  };
}
