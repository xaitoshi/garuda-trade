import { cents, drawdownFloor, targetEquity, type RiskLimits } from "./rules.js";

export type RuleId = "daily_loss" | "max_drawdown";
export type ChallengeStatus = "active" | "passed" | "wounded";

export type RiskEvent =
  | { type: "day_reset"; ts: number; dayKey: string; startOfDayBalance: number; dailyLossLimit: number; dailyFloor: number; wasDailyLocked?: boolean }
  | {
      type: "warning";
      ts: number;
      rule: RuleId;
      /** 0.5 or 0.8 */
      level: number;
      usedPct: number;
      equity: number;
      floor: number;
      remaining: number;
    }
  | {
      type: "breach";
      ts: number;
      /** Hard breach is always max drawdown. Daily loss is a soft lock, not a breach. */
      rule: RuleId;
      alsoBreached?: RuleId;
      equity: number;
      floor: number;
      dailyFloor: number;
      drawdownFloor: number;
    }
  | {
      type: "daily_lock";
      ts: number;
      dayKey: string;
      equity: number;
      floor: number;
      unlockAt: number;
    }
  | { type: "pass"; ts: number; equity: number; targetEquity: number; balance?: number };

export interface RiskSnapshot {
  status: ChallengeStatus;
  ts: number;
  dayKey: string;
  startingBalance: number;
  startOfDayBalance: number;
  balance: number;
  equity: number;
  dailyLossLimit: number;
  dailyFloor: number;
  drawdownFloor: number;
  /** max(dailyFloor, drawdownFloor): the nearer of the two floors. Daily loss locks; max drawdown wounds. */
  effectiveFloor: number;
  /** 0..1+ share of the daily buffer consumed (knight HP bar = 1 - this). */
  dailyUsedPct: number;
  /** 0..1+ share of the static drawdown buffer consumed (armor bar = 1 - this). */
  drawdownUsedPct: number;
  dailyRemaining: number;
  drawdownRemaining: number;
  /** Equity room above the effective floor. */
  bufferRemaining: number;
  /** Target CLOSED balance (Path to Funded rule 1); null in the funded stage. Name kept for API compatibility. */
  targetEquity: number | null;
  /** 0..1 progress of the CLOSED balance to the profit target (boss HP = 1 - this); null in the funded stage. */
  targetProgressPct: number | null;
  profitLoss: number;
  msUntilReset: number;
  /** True while this UTC day's 3% daily floor has been hit. Cleared at the next 00:00 UTC. */
  dailyLocked: boolean;
  /** Next 00:00 UTC while daily-locked; otherwise null. */
  dailyLockedUntil: number | null;
  /** Next 00:00 UTC. Always present. */
  nextDailyResetAt: number;
  breach?: Extract<RiskEvent, { type: "breach" }>;
}

export const EPS = 1e-9;

export function utcDayKey(ts: number): string {
  return new Date(ts).toISOString().slice(0, 10);
}

export function msUntilNextReset(ts: number): number {
  const d = new Date(ts);
  const next = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1);
  return next - ts;
}

/** Millisecond timestamp of the next 00:00 UTC after `ts` (or the following midnight if `ts` is already midnight). */
export function nextUtcMidnightMs(ts: number): number {
  return ts + msUntilNextReset(ts);
}

export interface RiskMonitorInit {
  limits: RiskLimits;
  createdAt: number;
  /** Restore support for persisted state. */
  restore?: Partial<RiskMonitorState>;
}

export interface RiskMonitorState {
  status: ChallengeStatus;
  dayKey: string;
  startOfDayBalance: number;
  lastBalance: number;
  lastEquity: number;
  lastTs: number;
  /** Highest warning level already emitted per rule for the current "armed" cycle. */
  warned: Record<RuleId, number>;
  /** UTC day key this account is daily-locked for. Null when unlocked. Survives restarts inside persisted monitor JSON. */
  dailyLockedDayKey: string | null;
  breach?: Extract<RiskEvent, { type: "breach" }>;
}

/**
 * Pure rule evaluator. Feed it (balance, equity, now) every time either changes; it returns the
 * events produced. It does not know about orders, markets or time sources.
 *
 * Rules (Garuda rulebook):
 *  - daily floor  = start-of-day BALANCE x (1 - dailyLossPct); snapshot at 00:00 UTC from the last
 *    evaluated balance; measured against EQUITY.
 *  - static floor = starting balance x (1 - maxDrawdownPct); never moves.
 *  - max drawdown: equity <= static floor => hard breach (`wounded`). Checked first, even if daily loss also hit.
 *  - daily loss: equity <= daily floor => soft lock for the rest of the UTC day. Status stays `active`.
 *  - pass (evaluation only), Path to Funded: CLOSED balance >= target AND flat book AND the caller's soft gates
 *    (minimum trading days, best-day rule) are met. Open profit never passes. Hard breach is checked first.
 *  - warnings at 50% / 80% of either buffer; re-armed once the buffer recovers below the level.
 */
export class RiskMonitor {
  limits: RiskLimits;
  private s: RiskMonitorState;

  constructor(init: RiskMonitorInit) {
    this.limits = init.limits;
    const start = init.limits.startingBalance;
    this.s = {
      status: "active",
      dayKey: utcDayKey(init.createdAt),
      startOfDayBalance: start,
      lastBalance: start,
      lastEquity: start,
      lastTs: init.createdAt,
      warned: { daily_loss: 0, max_drawdown: 0 },
      dailyLockedDayKey: null,
      ...init.restore,
    };
    if (this.s.dailyLockedDayKey === undefined) this.s.dailyLockedDayKey = null;
  }

  get status(): ChallengeStatus {
    return this.s.status;
  }

  get state(): Readonly<RiskMonitorState> {
    return this.s;
  }

  get ddFloor(): number {
    return drawdownFloor(this.limits.startingBalance, this.limits.maxDrawdownPct);
  }

  get dailyLossLimit(): number {
    return cents(this.s.startOfDayBalance * this.limits.dailyLossPct);
  }

  get dailyFloor(): number {
    // whole cents, like the drawdown floor and the target: fees leave fractions of a cent in the balance
    return cents(this.s.startOfDayBalance - this.dailyLossLimit);
  }

  get effectiveFloor(): number {
    return Math.max(this.dailyFloor, this.ddFloor);
  }

  get dailyLocked(): boolean {
    return this.s.status === "active" && this.s.dailyLockedDayKey === this.s.dayKey;
  }

  dailyLockedUntil(now: number = this.s.lastTs): number | null {
    return this.dailyLocked ? nextUtcMidnightMs(now) : null;
  }

  nextDailyResetAt(now: number = this.s.lastTs): number {
    return nextUtcMidnightMs(now);
  }

  /**
   * Roll the UTC day if needed so a lock expires at 00:00 UTC even before the next risk tick.
   * Does not evaluate floors. Callers that persist should save afterwards.
   */
  syncDay(now: number): RiskEvent[] {
    const out: RiskEvent[] = [];
    if (this.s.status !== "active") return out;
    this.rollDay(now, out);
    return out;
  }

  get target(): number | null {
    return this.limits.profitTargetPct === null
      ? null
      : targetEquity(this.limits.startingBalance, this.limits.profitTargetPct);
  }

  /** Roll the daily snapshot if `ts` is on a new UTC day. Uses the last evaluated balance. */
  private rollDay(ts: number, out: RiskEvent[]): void {
    const key = utcDayKey(ts);
    if (key === this.s.dayKey) return;
    const wasDailyLocked = this.s.dailyLockedDayKey === this.s.dayKey;
    this.s.dayKey = key;
    this.s.startOfDayBalance = this.s.lastBalance;
    this.s.dailyLockedDayKey = null;
    // New day = fresh daily buffer: re-arm daily warnings and lift yesterday's lock.
    this.s.warned.daily_loss = 0;
    out.push({
      type: "day_reset",
      ts,
      dayKey: key,
      startOfDayBalance: this.s.startOfDayBalance,
      dailyLossLimit: this.dailyLossLimit,
      dailyFloor: this.dailyFloor,
      wasDailyLocked,
    });
  }

  usedPct(equity: number): { daily: number; drawdown: number } {
    const dBuf = this.dailyLossLimit;
    const ddBuf = this.limits.startingBalance - this.ddFloor;
    return {
      daily: dBuf > 0 ? (this.s.startOfDayBalance - equity) / dBuf : 0,
      drawdown: ddBuf > 0 ? (this.limits.startingBalance - equity) / ddBuf : 0,
    };
  }

  evaluate(input: {
    balance: number;
    equity: number;
    now: number;
    /** No open positions. Default: equity equals balance. */
    flat?: boolean;
    /** Path to Funded soft gates computed from the ledger (minimum trading days and best-day rule). Default true. */
    gatesMet?: boolean;
  }): RiskEvent[] {
    const { balance, equity, now } = input;
    const out: RiskEvent[] = [];
    if (this.s.status !== "active") return out; // terminal

    this.rollDay(now, out);

    // --- max drawdown hard breach first (wins even if daily loss is also hit on this tick)
    const dailyHit = equity <= this.dailyFloor + EPS;
    const ddHit = equity <= this.ddFloor + EPS;
    if (ddHit) {
      const ev: Extract<RiskEvent, { type: "breach" }> = {
        type: "breach",
        ts: now,
        rule: "max_drawdown",
        alsoBreached: dailyHit ? "daily_loss" : undefined,
        equity,
        floor: this.ddFloor,
        dailyFloor: this.dailyFloor,
        drawdownFloor: this.ddFloor,
      };
      this.s.status = "wounded";
      this.s.breach = ev;
      this.record(balance, equity, now);
      out.push(ev);
      return out;
    }

    // --- daily loss soft lock: flatten happens in the service; the account stays active
    if (dailyHit && this.s.dailyLockedDayKey !== this.s.dayKey) {
      this.s.dailyLockedDayKey = this.s.dayKey;
      this.record(balance, equity, now);
      out.push({
        type: "daily_lock",
        ts: now,
        dayKey: this.s.dayKey,
        equity,
        floor: this.dailyFloor,
        unlockAt: nextUtcMidnightMs(now),
      });
      return out;
    }

    // --- pass (not while daily-locked: opens are paused until 00:00 UTC)
    const target = this.target;
    const flat = input.flat ?? Math.abs(equity - balance) < 1e-6;
    if (!this.dailyLocked && target !== null && balance >= target - EPS && flat && (input.gatesMet ?? true)) {
      this.s.status = "passed";
      this.record(balance, equity, now);
      out.push({ type: "pass", ts: now, equity, targetEquity: target, balance });
      return out;
    }

    // --- warnings with hysteresis
    const used = this.usedPct(equity);
    const buffers: [RuleId, number, number, number][] = [
      ["daily_loss", used.daily, this.dailyFloor, equity - this.dailyFloor],
      ["max_drawdown", used.drawdown, this.ddFloor, equity - this.ddFloor],
    ];
    const levels = [...this.limits.warningLevels].sort((a, b) => a - b);
    for (const [rule, used01, floor, remaining] of buffers) {
      let top = 0;
      for (const l of levels) if (used01 >= l - EPS) top = l;
      const already = this.s.warned[rule];
      if (top > already) {
        // Emit each newly crossed level (a gap straight to 80% still reports 50% then 80%).
        for (const l of levels) {
          if (l > already && l <= top) out.push({ type: "warning", ts: now, rule, level: l, usedPct: used01, equity, floor, remaining });
        }
        this.s.warned[rule] = top;
      } else if (top < already) {
        this.s.warned[rule] = top; // buffer recovered: re-arm
      }
    }

    this.record(balance, equity, now);
    return out;
  }

  /**
   * A payout swept profit out of the balance (rulebook section 11: the balance resets to the starting balance). The
   * sweep is not a trading loss, and it must not change today's allowance either way:
   * - a loss already taken today stays counted: the baseline drops by the swept amount, not to the post-payout balance
   *   (that would forgive the loss);
   * - profit made today and then paid out is gone, so it is no longer a cushion: the baseline is never below the
   *   post-payout balance (otherwise the trader could lose the paid-out profit again, out of the firm's money).
   * So: max(start of day - sweep, post-payout balance). The static drawdown floor never moves. On a flat book.
   */
  rebaseAfterPayout(balance: number, equity: number, now: number, sweepUsd: number): void {
    this.rollDayQuiet(now);
    this.s.startOfDayBalance = cents(Math.max(this.s.startOfDayBalance - sweepUsd, balance));
    this.s.warned = { daily_loss: 0, max_drawdown: 0 };
    this.record(balance, equity, now);
  }

  /**
   * Funded scaling: the account moved to a new level size. The 6% static floor and the 3% daily limit are measured
   * from the NEW size from now on: the starting balance becomes `newSize` and today's start-of-day balance resets to
   * the current balance (the level-up adds the size step to the balance, so it is newSize plus any unswept profit).
   * Warnings re-arm. Call on a flat book.
   */
  rescale(newSize: number, balance: number, equity: number, now: number): void {
    this.rollDayQuiet(now);
    // the level-up adds the size step to the balance; the baseline moves by the same step, so a loss already taken
    // today still counts (resetting it to the balance would forgive it)
    const step = newSize - this.limits.startingBalance;
    this.limits = { ...this.limits, startingBalance: newSize };
    this.s.startOfDayBalance = cents(this.s.startOfDayBalance + step);
    this.s.warned = { daily_loss: 0, max_drawdown: 0 };
    this.record(balance, equity, now);
  }

  /**
   * A payout was declined and its sweep returned to the balance. When the sweep happened today the baseline moved down
   * with it, so it moves back up by the same amount (on a day that was up this can end slightly above the original
   * baseline: stricter, never looser); a sweep from an earlier day is already part of today's baseline.
   */
  restoreAfterReversal(balance: number, equity: number, now: number, sweepUsd: number, sweptAt: number): void {
    this.rollDayQuiet(now);
    if (utcDayKey(sweptAt) === this.s.dayKey) this.s.startOfDayBalance = cents(this.s.startOfDayBalance + sweepUsd);
    this.record(balance, equity, now);
  }

  /** Roll the day if needed without emitting events (used by ledger adjustments that land on a new day). */
  private rollDayQuiet(ts: number): void {
    this.rollDay(ts, []);
  }

  /** Record the latest balance/equity without evaluating rules (used after forced close-outs). Works in any state. */
  syncFinal(balance: number, equity: number, now: number): void {
    this.record(balance, equity, now);
  }

  private record(balance: number, equity: number, now: number): void {
    this.s.lastBalance = balance;
    this.s.lastEquity = equity;
    this.s.lastTs = now;
  }

  snapshot(now: number = this.s.lastTs): RiskSnapshot {
    const equity = this.s.lastEquity;
    const used = this.usedPct(equity);
    const target = this.target;
    const start = this.limits.startingBalance;
    return {
      status: this.s.status,
      ts: now,
      dayKey: this.s.dayKey,
      startingBalance: start,
      startOfDayBalance: this.s.startOfDayBalance,
      balance: this.s.lastBalance,
      equity,
      dailyLossLimit: this.dailyLossLimit,
      dailyFloor: this.dailyFloor,
      drawdownFloor: this.ddFloor,
      effectiveFloor: this.effectiveFloor,
      dailyUsedPct: used.daily,
      drawdownUsedPct: used.drawdown,
      dailyRemaining: equity - this.dailyFloor,
      drawdownRemaining: equity - this.ddFloor,
      bufferRemaining: equity - this.effectiveFloor,
      targetEquity: target,
      targetProgressPct: target === null ? null : Math.max(0, Math.min(1, (this.s.lastBalance - start) / (target - start))),
      profitLoss: equity - start,
      msUntilReset: msUntilNextReset(now),
      dailyLocked: this.dailyLocked,
      dailyLockedUntil: this.dailyLockedUntil(now),
      nextDailyResetAt: this.nextDailyResetAt(now),
      breach: this.s.breach,
    };
  }
}
