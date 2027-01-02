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
  /** True while the 3% daily floor lock (or an admin lock) is still in force. */
  dailyLocked: boolean;
  /** Unlock timestamp while daily-locked; otherwise null. */
  dailyLockedUntil: number | null;
  /** End of the current 24h window, or the unlock time while locked. */
  nextDailyResetAt: number;
  /** Start of the current rolling window. Null until the first trade. */
  windowStartedAt: number | null;
  /** True while an admin lock-on-flat is armed and the 24h lock has not started yet. */
  lockOnFlatArmed: boolean;
  breach?: Extract<RiskEvent, { type: "breach" }>;
}

export const EPS = 1e-9;
/** Rolling daily-loss window and lock length. */
export const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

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
  /**
   * Load-time migration for state written before the rolling window.
   * `hitAt` is the daily_lock event timestamp when the ledger has one.
   * `traded` is true when the account already has a fill.
   */
  migrate?: { hitAt?: number; traded?: boolean };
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
  /** UTC day key this account was daily-locked for under rules v1.8. Null when unlocked. Kept so old rows still load. */
  dailyLockedDayKey: string | null;
  /** Start of the current 24h loss window. Null until the first trade. */
  windowStartedAt: number | null;
  /** Hit timestamp of the active lock. */
  dailyLockedAt: number | null;
  /** Unlock timestamp. The lock lasts until this instant. */
  dailyLockedUntil: number | null;
  /** Admin armed a lock that starts when the account next goes flat. */
  lockOnFlatArmed: boolean;
  breach?: Extract<RiskEvent, { type: "breach" }>;
}

/**
 * Pure rule evaluator. Feed it (balance, equity, now) every time either changes; it returns the
 * events produced. It does not know about orders, markets or time sources.
 *
 * Rules (Garuda rulebook v1.9):
 *  - daily floor  = window-start BALANCE x (1 - dailyLossPct); the window is a rolling 24h that
 *    begins at the first trade; measured against EQUITY.
 *  - static floor = starting balance x (1 - maxDrawdownPct); never moves.
 *  - max drawdown: equity <= static floor => hard breach (`wounded`). Checked first, even if daily loss also hit.
 *  - daily loss: equity <= daily floor => soft lock for 24h from the hit. Status stays `active`.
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
      windowStartedAt: null,
      dailyLockedAt: null,
      dailyLockedUntil: null,
      lockOnFlatArmed: false,
      ...init.restore,
    };
    if (this.s.dailyLockedDayKey === undefined) this.s.dailyLockedDayKey = null;
    if (this.s.windowStartedAt === undefined) this.s.windowStartedAt = null;
    if (this.s.dailyLockedAt === undefined) this.s.dailyLockedAt = null;
    if (this.s.dailyLockedUntil === undefined) this.s.dailyLockedUntil = null;
    if (this.s.lockOnFlatArmed === undefined) this.s.lockOnFlatArmed = false;
    if (init.restore) this.migrateLegacy(init.migrate);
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
    return this.lockedAt(this.s.lastTs);
  }

  get lockOnFlatArmed(): boolean {
    return this.s.status === "active" && this.s.lockOnFlatArmed && !this.lockedAt(this.s.lastTs);
  }

  /** True while new opens and increases must be refused: a 24h lock, or an armed lock-on-flat. */
  get opensPaused(): boolean {
    return this.dailyLocked || this.lockOnFlatArmed;
  }

  dailyLockedUntil(now: number = this.s.lastTs): number | null {
    return this.lockedAt(now) ? this.s.dailyLockedUntil : null;
  }

  nextDailyResetAt(now: number = this.s.lastTs): number {
    if (this.lockedAt(now) && this.s.dailyLockedUntil != null) return this.s.dailyLockedUntil;
    if (this.s.windowStartedAt != null) {
      const end = this.s.windowStartedAt + DAILY_WINDOW_MS;
      if (now < end) return end;
      const periods = Math.floor((now - this.s.windowStartedAt) / DAILY_WINDOW_MS);
      return this.s.windowStartedAt + (periods + 1) * DAILY_WINDOW_MS;
    }
    return now + DAILY_WINDOW_MS;
  }

  /**
   * Start the loss window at the first trade. The baseline stays the balance from before that trade,
   * so the opening fee still counts. Later calls do nothing.
   */
  startWindow(ts: number): void {
    if (this.s.status !== "active") return;
    if (this.s.windowStartedAt != null) return;
    if (this.lockedAt(ts)) return;
    this.s.windowStartedAt = ts;
    this.s.dayKey = utcDayKey(ts);
  }

  /**
   * Lift an expired lock, or roll a finished window, even before the next risk tick.
   * Does not evaluate floors. Callers that persist should save afterwards.
   */
  syncDay(now: number): RiskEvent[] {
    const out: RiskEvent[] = [];
    if (this.s.status !== "active") return out;
    this.rollWindow(now, out);
    return out;
  }

  /**
   * Arm lock-on-flat. Does not close positions. If the account is already flat, the 24h lock starts at `now`.
   * Returns the daily_lock event when the lock starts immediately.
   */
  armLockOnFlat(now: number, flat: boolean): RiskEvent[] {
    if (this.s.status !== "active") return [];
    this.rollWindow(now, []);
    if (this.lockedAt(now)) return [];
    this.s.lockOnFlatArmed = true;
    this.s.lastTs = now;
    return flat ? this.beginLock(now, this.s.lastEquity, this.dailyFloor) : [];
  }

  /** If lock-on-flat is armed and the book is flat, start the 24h lock at `now`. */
  lockIfFlat(now: number, flat: boolean, equity: number): RiskEvent[] {
    if (!this.s.lockOnFlatArmed || !flat || this.s.status !== "active") return [];
    this.rollWindow(now, []);
    if (this.lockedAt(now)) {
      this.s.lockOnFlatArmed = false;
      return [];
    }
    return this.beginLock(now, equity, this.dailyFloor);
  }

  get target(): number | null {
    return this.limits.profitTargetPct === null
      ? null
      : targetEquity(this.limits.startingBalance, this.limits.profitTargetPct);
  }

  /** True when `ts` falls inside the window that is current at `now`, after any roll. */
  inCurrentWindow(ts: number, now: number): boolean {
    this.rollWindow(now, []);
    const start = this.s.windowStartedAt;
    if (start == null) return true;
    return ts >= start && ts < start + DAILY_WINDOW_MS;
  }

  private lockedAt(now: number): boolean {
    return this.s.status === "active" && this.s.dailyLockedUntil != null && now < this.s.dailyLockedUntil;
  }

  private clearLock(): void {
    this.s.dailyLockedDayKey = null;
    this.s.dailyLockedAt = null;
    this.s.dailyLockedUntil = null;
    this.s.lockOnFlatArmed = false;
  }

  private beginLock(now: number, equity: number, floor: number): RiskEvent[] {
    this.s.dailyLockedAt = now;
    this.s.dailyLockedUntil = now + DAILY_WINDOW_MS;
    this.s.dailyLockedDayKey = this.s.dayKey;
    this.s.lockOnFlatArmed = false;
    this.s.lastTs = now;
    return [{
      type: "daily_lock",
      ts: now,
      dayKey: this.s.dayKey,
      equity,
      floor,
      unlockAt: this.s.dailyLockedUntil,
    }];
  }

  private openWindow(start: number, balance: number): void {
    this.s.windowStartedAt = start;
    this.s.dayKey = utcDayKey(start);
    this.s.startOfDayBalance = balance;
    this.s.warned.daily_loss = 0;
  }

  /**
   * Old rows stored a UTC day key and no lock-until.
   * Known hit time: lock until hit + 24h. Unknown hit time: unlock at the next 00:00 UTC, as before.
   * An unlocked account that has traded keeps its baseline, and the window starts at the last evaluation.
   */
  private migrateLegacy(migrate?: { hitAt?: number; traded?: boolean }): void {
    if (this.s.dailyLockedUntil == null && this.s.dailyLockedDayKey) {
      const hit = migrate?.hitAt ?? this.s.dailyLockedAt ?? undefined;
      if (hit != null && Number.isFinite(hit)) {
        this.s.dailyLockedAt = hit;
        this.s.dailyLockedUntil = hit + DAILY_WINDOW_MS;
      } else {
        this.s.dailyLockedAt = this.s.lastTs;
        this.s.dailyLockedUntil = nextUtcMidnightMs(this.s.lastTs);
      }
    }
    if (this.s.windowStartedAt == null && migrate?.traded && this.s.dailyLockedUntil == null) {
      this.s.windowStartedAt = this.s.lastTs;
    }
  }

  /** Roll the window or lift an expired lock. Uses the last evaluated balance. */
  private rollWindow(ts: number, out: RiskEvent[]): void {
    if (this.lockedAt(ts)) return;

    let wasDailyLocked = false;
    if (this.s.dailyLockedUntil != null && ts >= this.s.dailyLockedUntil) {
      wasDailyLocked = true;
      const unlockAt = this.s.dailyLockedUntil;
      this.clearLock();
      this.openWindow(unlockAt, this.s.lastBalance);
      out.push(this.resetEvent(ts, true));
    }

    if (this.s.windowStartedAt == null) return;
    if (ts < this.s.windowStartedAt + DAILY_WINDOW_MS) return;

    const periods = Math.floor((ts - this.s.windowStartedAt) / DAILY_WINDOW_MS);
    const nextStart = this.s.windowStartedAt + periods * DAILY_WINDOW_MS;
    this.openWindow(nextStart, this.s.lastBalance);
    // Unlock already emitted a reset. A later window roll in the same call still needs its own baseline,
    // but one event is enough for the combat log.
    if (!wasDailyLocked) out.push(this.resetEvent(ts, false));
  }

  private resetEvent(ts: number, wasDailyLocked: boolean): RiskEvent {
    return {
      type: "day_reset",
      ts,
      dayKey: this.s.dayKey,
      startOfDayBalance: this.s.startOfDayBalance,
      dailyLossLimit: this.dailyLossLimit,
      dailyFloor: this.dailyFloor,
      wasDailyLocked,
    };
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

    this.rollWindow(now, out);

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
    if (dailyHit && !this.lockedAt(now)) {
      this.record(balance, equity, now);
      out.push(...this.beginLock(now, equity, this.dailyFloor));
      return out;
    }

    // --- pass (not while daily-locked: opens stay paused until the lock ends)
    const target = this.target;
    const flat = input.flat ?? Math.abs(equity - balance) < 1e-6;
    if (!this.lockedAt(now) && target !== null && balance >= target - EPS && flat && (input.gatesMet ?? true)) {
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
   * sweep is not a trading loss, and it must not change this window's allowance either way:
   * - a loss already taken in the window stays counted: the baseline drops by the swept amount, not to the post-payout balance
   *   (that would forgive the loss);
   * - profit made in the window and then paid out is gone, so it is no longer a cushion: the baseline is never below the
   *   post-payout balance (otherwise the trader could lose the paid-out profit again, out of the firm's money).
   * So: max(window baseline - sweep, post-payout balance). The static drawdown floor never moves. On a flat book.
   */
  rebaseAfterPayout(balance: number, equity: number, now: number, sweepUsd: number): void {
    this.rollWindow(now, []);
    this.s.startOfDayBalance = cents(Math.max(this.s.startOfDayBalance - sweepUsd, balance));
    this.s.warned = { daily_loss: 0, max_drawdown: 0 };
    this.record(balance, equity, now);
  }

  /**
   * Funded scaling: the account moved to a new level size. The 6% static floor and the 3% daily limit are measured
   * from the NEW size from now on: the starting balance becomes `newSize` and the window baseline moves by the size step
   * (the level-up adds the size step to the balance, so it is newSize plus any unswept profit).
   * Warnings re-arm. Call on a flat book.
   */
  rescale(newSize: number, balance: number, equity: number, now: number): void {
    this.rollWindow(now, []);
    // the level-up adds the size step to the balance; the baseline moves by the same step, so a loss already taken
    // in this window still counts (resetting it to the balance would forgive it)
    const step = newSize - this.limits.startingBalance;
    this.limits = { ...this.limits, startingBalance: newSize };
    this.s.startOfDayBalance = cents(this.s.startOfDayBalance + step);
    this.s.warned = { daily_loss: 0, max_drawdown: 0 };
    this.record(balance, equity, now);
  }

  /**
   * A payout was declined and its sweep returned to the balance. When the sweep happened in the current window the
   * baseline moved down with it, so it moves back up by the same amount; a sweep from an earlier window is already
   * part of this window's baseline.
   */
  restoreAfterReversal(balance: number, equity: number, now: number, sweepUsd: number, sweptAt: number): void {
    this.rollWindow(now, []);
    const start = this.s.windowStartedAt;
    const sameWindow = start == null || (sweptAt >= start && sweptAt < start + DAILY_WINDOW_MS);
    if (sameWindow) this.s.startOfDayBalance = cents(this.s.startOfDayBalance + sweepUsd);
    this.record(balance, equity, now);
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
    const locked = this.lockedAt(now);
    const resetAt = this.nextDailyResetAt(now);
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
      msUntilReset: Math.max(0, resetAt - now),
      dailyLocked: locked,
      dailyLockedUntil: locked ? this.s.dailyLockedUntil : null,
      nextDailyResetAt: resetAt,
      windowStartedAt: this.s.windowStartedAt,
      lockOnFlatArmed: this.lockOnFlatArmed,
      breach: this.s.breach,
    };
  }
}
