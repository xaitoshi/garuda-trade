import { SimAccount } from "./account.js";
import { checkBook, warnBookMismatch, type FillContext } from "./book-guard.js";
import {
  PHOENIX_FEES,
  type FeeSchedule,
  type Fill,
  type FundingPayment,
  type L2Book,
  type Liquidity,
  type Order,
  type OrderRequest,
  type OrderResult,
  type Side,
} from "./types.js";

/**
 * Pre-fill gate for RESTING limit orders. Called just before a resting order would fill `size` at `price`.
 * Return the size that may fill (0 cancels the order); a smaller size trims the fill and cancels the rest.
 * Used by the API to re-check the leverage cap at fill time (a resting order was only checked at placement).
 */
export type RestingFillGate = (order: Order, size: number, price: number) => { size: number; reason?: string };

export interface EngineOptions {
  fees?: FeeSchedule;
  /**
   * Extra adverse price shift applied to taker (market / crossing) fills, in bps.
   * Models the latency gap between the quote the trader saw and our fill. Default 0.
   */
  latencyPenaltyBps?: number;
  /**
   * Fraction of resting-limit-order size we allow to fill per book update when the book crosses.
   * 1 = optimistic (fill everything that crosses). Default 1.
   */
  makerFillRatio?: number;
  /** Adverse haircut (bps vs mark) used for any force-close remainder the book cannot absorb. Default 100. */
  forceCloseHaircutBps?: number;
}

const EPS = 1e-12;

function mid(book: L2Book): number | undefined {
  const b = book.bids[0]?.[0];
  const a = book.asks[0]?.[0];
  if (b === undefined || a === undefined) return undefined;
  return (a + b) / 2;
}

/**
 * Deterministic simulated matching engine. It never talks to the network: callers pass in the
 * live L2 book (Phoenix) so the engine is trivially testable and replayable.
 *
 *  - Market orders walk the book level by level (taker fee).
 *  - Limit orders fill immediately as taker for the crossing part, the remainder rests (maker fee).
 *  - Resting orders fill when a later book update crosses them (maker fee, at the limit price).
 *  - Funding accrues pro-rata from the hourly rate.
 */
export class SimEngine {
  readonly fees: FeeSchedule;
  private readonly latencyBps: number;
  private readonly makerFillRatio: number;
  private readonly forceHaircutBps: number;
  /**
   * Liquidity an account already took from a book snapshot, per price level. One snapshot's depth can be used once:
   * splitting a big order into many small ones, or several resting orders on one side, cannot each fill against the
   * full untouched book. A new snapshot (a new L2Book object) starts fresh.
   */
  private readonly taken = new WeakMap<SimAccount, Map<string, { book: L2Book; used: Map<number, number> }>>();

  private usedOf(account: SimAccount, book: L2Book): Map<number, number> {
    let bySym = this.taken.get(account);
    if (!bySym) this.taken.set(account, (bySym = new Map()));
    const cur = bySym.get(book.symbol);
    if (cur && cur.book === book) return cur.used;
    const used = new Map<number, number>();
    bySym.set(book.symbol, { book, used });
    return used;
  }

  constructor(opts: EngineOptions = {}) {
    this.fees = opts.fees ?? PHOENIX_FEES;
    this.latencyBps = opts.latencyPenaltyBps ?? 0;
    this.makerFillRatio = opts.makerFillRatio ?? 1;
    this.forceHaircutBps = opts.forceCloseHaircutBps ?? 100;
  }

  // ---------------------------------------------------------------- orders

  submit(account: SimAccount, req: OrderRequest, book: L2Book, now: number, ctx?: FillContext): OrderResult {
    const order: Order = {
      id: account.nextId("ord"),
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      size: req.size,
      remaining: req.size,
      limitPrice: req.limitPrice,
      triggerPrice: req.type === "stop" ? req.triggerPrice : undefined,
      reduceOnly: req.reduceOnly ?? false,
      postOnly: req.postOnly ?? false,
      stopLoss: req.stopLoss,
      status: "open",
      createdAt: now,
      updatedAt: now,
    };
    account.orders.set(order.id, order);

    const reject = (reason: string): OrderResult => {
      order.status = "rejected";
      order.rejectReason = reason;
      order.remaining = 0;
      return { order, fills: [] };
    };

    if (req.symbol !== book.symbol) return reject("book_symbol_mismatch");
    if (!(req.size > 0) || !Number.isFinite(req.size)) return reject("invalid_size");
    if (req.type === "limit" && !(req.limitPrice! > 0)) return reject("invalid_limit_price");
    if (req.type === "market" && req.postOnly) return reject("post_only_market");
    if (req.type === "stop" && !(req.triggerPrice! > 0)) return reject("invalid_trigger_price");
    if (req.type === "stop" && req.postOnly) return reject("post_only_stop");

    const m = mid(book);
    const mark = ctx?.markPrice !== undefined && ctx.markPrice > 0 ? ctx.markPrice : m;
    if (mark !== undefined) account.setMark(req.symbol, mark);

    // A stop rests until the mark reaches its trigger. One that would trigger at once is refused: that is a market order.
    if (req.type === "stop") {
      if (!(mark !== undefined && mark > 0)) return reject("no_liquidity");
      if (req.side === "buy" ? mark >= req.triggerPrice! : mark <= req.triggerPrice!) return reject("stop_would_trigger");
      if (order.reduceOnly) {
        const pos = account.positionSize(order.symbol);
        const reducible = req.side === "buy" ? Math.max(0, -pos) : Math.max(0, pos);
        if (reducible <= EPS) return reject("reduce_only_no_position");
        order.remaining = Math.min(order.remaining, reducible);
      }
      order.updatedAt = now;
      return { order, fills: [] };
    }

    // reduce-only: clamp to the opposite-direction position.
    if (order.reduceOnly) {
      const pos = account.positionSize(order.symbol);
      const reducible = req.side === "buy" ? Math.max(0, -pos) : Math.max(0, pos);
      if (reducible <= EPS) return reject("reduce_only_no_position");
      order.remaining = Math.min(order.remaining, reducible);
    }

    const levels = req.side === "buy" ? book.asks : book.bids;
    const crosses = (price: number) =>
      req.type === "market" ||
      (req.side === "buy" ? price <= req.limitPrice! + EPS : price >= req.limitPrice! - EPS);

    // A supplied mark is the price of record. A book that disagrees with it, or is too old, is not walked.
    if (ctx?.markPrice !== undefined && ctx.markPrice > 0 && (req.type === "market" || req.type === "limit")) {
      const verdict = checkBook(book, ctx.markPrice, now, ctx);
      if (!verdict.ok) {
        warnBookMismatch({ symbol: book.symbol, mid: verdict.mid, mark: verdict.mark, ageMs: verdict.ageMs, reason: verdict.reason ?? "book_mark_divergence" }, now);
        if (req.type === "market") return reject(verdict.reason ?? "book_mark_divergence");
        order.updatedAt = now;
        return { order, fills: [] };
      }
    }

    if (req.type === "limit" && req.postOnly) {
      const best = levels[0]?.[0];
      if (best !== undefined && crosses(best)) return reject("post_only_would_cross");
    }

    // Walk the book (net of liquidity this account already took from this snapshot).
    const used = this.usedOf(account, book);
    const fills: Fill[] = [];
    let remaining = order.remaining;
    for (const [price, size] of levels) {
      if (remaining <= EPS) break;
      if (!crosses(price)) break;
      const take = Math.min(remaining, Math.max(0, size - (used.get(price) ?? 0)));
      if (take <= EPS) continue;
      const slipped = this.applyLatency(price, req.side);
      // A limit order never fills worse than its limit even with the latency penalty.
      const px =
        req.type === "limit"
          ? req.side === "buy"
            ? Math.min(slipped, req.limitPrice!)
            : Math.max(slipped, req.limitPrice!)
          : slipped;
      fills.push(this.applyFill(account, order, take, px, "taker", now, false));
      used.set(price, (used.get(price) ?? 0) + take);
      remaining -= take;
    }
    order.remaining = remaining;
    this.settleOrderStatus(order, fills.length > 0, req.type, remaining, now);
    this.resizeFullStops(account, fills, now);

    return { order, fills, ...this.execStats(fills, req.side, mark) };
  }

  /**
   * Park a limit or a stop without matching it. Live funded brackets use this so a
   * protective order cannot fill in the simulator ahead of the venue.
   */
  rest(account: SimAccount, req: OrderRequest, now: number): OrderResult {
    const order: Order = {
      id: account.nextId("ord"),
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      size: req.size,
      remaining: req.size,
      limitPrice: req.limitPrice,
      triggerPrice: req.type === "stop" ? req.triggerPrice : undefined,
      reduceOnly: req.reduceOnly ?? false,
      postOnly: req.postOnly ?? false,
      status: "open",
      createdAt: now,
      updatedAt: now,
    };
    account.orders.set(order.id, order);
    const reject = (reason: string): OrderResult => {
      order.status = "rejected";
      order.rejectReason = reason;
      order.remaining = 0;
      return { order, fills: [] };
    };
    if (req.type === "market") return reject("rest_market");
    if (!(req.size > 0) || !Number.isFinite(req.size)) return reject("invalid_size");
    if (req.type === "limit" && !(req.limitPrice! > 0)) return reject("invalid_limit_price");
    if (req.type === "stop" && !(req.triggerPrice! > 0)) return reject("invalid_trigger_price");
    if (order.reduceOnly) {
      const pos = account.positionSize(order.symbol);
      const reducible = req.side === "buy" ? Math.max(0, -pos) : Math.max(0, pos);
      if (reducible <= EPS) return reject("reduce_only_no_position");
      order.remaining = Math.min(order.remaining, reducible);
      order.size = order.remaining;
    }
    return { order, fills: [] };
  }

  cancel(account: SimAccount, orderId: string, now: number): Order | undefined {
    const o = account.orders.get(orderId);
    if (!o) return undefined;
    if (o.status === "open" || o.status === "partially_filled") {
      o.status = "cancelled";
      o.updatedAt = now;
    }
    return o;
  }

  /**
   * Feed a fresh book for a symbol: updates the mark (mid) and fills any resting limit orders
   * that the book now crosses. Fills execute at the order's limit price (maker fee).
   */
  onBook(account: SimAccount, book: L2Book, now: number, gate?: RestingFillGate, ctx?: FillContext): Fill[] {
    const m = mid(book);
    const mark = ctx?.markPrice !== undefined && ctx.markPrice > 0 ? ctx.markPrice : m;
    if (mark !== undefined) account.setMark(book.symbol, mark);
    const guarded = ctx?.markPrice !== undefined && ctx.markPrice > 0 ? checkBook(book, ctx.markPrice, now, ctx) : undefined;
    if (guarded && !guarded.ok) {
      warnBookMismatch({ symbol: book.symbol, mid: guarded.mid, mark: guarded.mark, ageMs: guarded.ageMs, reason: guarded.reason ?? "book_mark_divergence" }, now);
    }
    const out: Fill[] = [];
    const used = this.usedOf(account, book);
    // With no position left, reduce-only orders have nothing to reduce: a TP that filled takes its SL with it.
    if (Math.abs(account.positionSize(book.symbol)) <= EPS) {
      for (const o of account.openOrders(book.symbol)) {
        if (!o.reduceOnly) continue;
        o.status = "cancelled";
        o.rejectReason = "reduce_only_no_position";
        o.remaining = 0;
        o.updatedAt = now;
      }
    }
    if (mark !== undefined && !(guarded && !guarded.ok)) {
      for (const order of account.openOrders(book.symbol)) {
        if (order.type !== "stop" || order.triggerPrice === undefined) continue;
        const hit = order.side === "buy" ? mark >= order.triggerPrice : mark <= order.triggerPrice;
        if (hit) out.push(...this.triggerStop(account, order, book, used, now, gate));
      }
    }
    if (guarded && !guarded.ok) return out;
    for (const order of account.openOrders(book.symbol)) {
      if (order.type !== "limit" || order.limitPrice === undefined) continue;
      const lp = order.limitPrice;
      // A reduce-only limit is a take-profit: it triggers on the mark, then fills only if this book also trades there.
      if (ctx?.markPrice !== undefined && ctx.markPrice > 0 && order.reduceOnly) {
        const reached = order.side === "buy" ? ctx.markPrice <= lp : ctx.markPrice >= lp;
        if (!reached) continue;
      }
      const levels = order.side === "buy" ? book.asks : book.bids;
      let avail = 0;
      for (const [price, size] of levels) {
        const ok = order.side === "buy" ? price <= lp + EPS : price >= lp - EPS;
        if (!ok) break;
        avail += Math.max(0, size - (used.get(price) ?? 0));
      }
      if (avail <= EPS) continue;

      let cap = order.remaining;
      if (order.reduceOnly) {
        const pos = account.positionSize(order.symbol);
        const reducible = order.side === "buy" ? Math.max(0, -pos) : Math.max(0, pos);
        cap = Math.min(cap, reducible);
        if (cap <= EPS) {
          order.status = "cancelled";
          order.rejectReason = "reduce_only_no_position";
          order.remaining = 0;
          order.updatedAt = now;
          continue;
        }
      }
      let take = Math.min(cap, avail * this.makerFillRatio);
      if (take <= EPS) continue;
      let trimmedReason: string | undefined;
      if (gate) {
        const g = gate(order, take, lp);
        if (g.size < take - EPS) trimmedReason = g.reason ?? "gate";
        take = Math.max(0, Math.min(take, g.size));
      }
      if (take > EPS) {
        out.push(this.applyFill(account, order, take, lp, "maker", now, false));
        order.remaining -= take;
        // consume the crossed levels, best first, so the next resting order sees what is left
        let left = take / (this.makerFillRatio || 1);
        for (const [price, size] of levels) {
          if (left <= EPS) break;
          if (order.side === "buy" ? price > lp + EPS : price < lp - EPS) break;
          const free = Math.max(0, size - (used.get(price) ?? 0));
          const t = Math.min(free, left);
          if (t > 0) used.set(price, (used.get(price) ?? 0) + t);
          left -= t;
        }
      }
      if (trimmedReason) {
        // Fill-time rule hit: whatever the gate refused is cancelled, the order does not keep resting.
        order.status = "cancelled";
        order.rejectReason = trimmedReason;
        order.remaining = 0;
      } else if (order.remaining <= EPS) {
        order.remaining = 0;
        order.status = "filled";
      } else {
        order.status = "partially_filled";
      }
      order.updatedAt = now;
    }
    this.resizeFullStops(account, out, now);
    return out;
  }

  // --------------------------------------------------------------- funding

  /**
   * Accrue funding for one symbol from the last accrual time to `now`.
   * `rateHourly` is a FRACTION per hour (0.0001 = 1 bp/h). Positive = longs pay shorts.
   * Payment = size * mark * rate * hours, so a long pays when the rate is positive.
   */
  accrueFunding(
    account: SimAccount,
    symbol: string,
    markPrice: number,
    rateHourly: number,
    now: number,
  ): FundingPayment | undefined {
    const from = account.fundingAccruedTo.get(symbol);
    account.fundingAccruedTo.set(symbol, now);
    if (from === undefined || now <= from) return undefined;
    const size = account.positionSize(symbol);
    const open = account.pendingFunding.get(symbol);
    if (Math.abs(size) <= EPS) {
      if (open) account.flushFunding(symbol);
      return undefined;
    }
    const hours = (now - from) / 3_600_000;
    const amount = size * markPrice * rateHourly * hours;
    account.balance -= amount;
    account.fundingPaid += amount;
    const payment: FundingPayment = { symbol, amount, rateHourly, markPrice, positionSize: size, ts: now };
    // One ledger entry per symbol per UTC hour: keep adding to the open entry while the accrual is contiguous, in the
    // same hour, for the same position. Otherwise close it into the ledger and open a new one.
    const HOUR = 3_600_000;
    if (open && open.ts === from && Math.floor(open.ts / HOUR) === Math.floor(now / HOUR) && Math.abs(open.positionSize - size) <= EPS) {
      account.pendingFunding.set(symbol, { ...payment, amount: open.amount + amount });
    } else {
      if (open) account.flushFunding(symbol);
      account.pendingFunding.set(symbol, payment);
    }
    return payment;
  }

  /**
   * Start the funding clock for a symbol (called whenever a position opens from flat). Always restarts it: a clock left
   * over from an earlier position would bill the new position for the hours the book was flat.
   */
  startFundingClock(account: SimAccount, symbol: string, now: number): void {
    account.fundingAccruedTo.set(symbol, now);
  }

  // --------------------------------------------------------------- close-out

  /**
   * Flatten every position (breach / pass / end of challenge) and cancel resting orders.
   * Walks the supplied books; any size the book cannot absorb is closed at mark minus a haircut.
   */
  closeAll(account: SimAccount, books: Map<string, L2Book>, now: number): Fill[] {
    for (const o of account.openOrders()) this.cancel(account, o.id, now);
    const out: Fill[] = [];
    for (const pos of [...account.positions.values()]) {
      const side: Side = pos.size > 0 ? "sell" : "buy";
      const book = books.get(pos.symbol);
      const order: Order = {
        id: account.nextId("ord"),
        symbol: pos.symbol,
        side,
        type: "market",
        size: Math.abs(pos.size),
        remaining: Math.abs(pos.size),
        reduceOnly: true,
        postOnly: false,
        status: "open",
        createdAt: now,
        updatedAt: now,
      };
      account.orders.set(order.id, order);
      let remaining = order.remaining;
      if (book) {
        const levels = side === "buy" ? book.asks : book.bids;
        for (const [price, size] of levels) {
          if (remaining <= EPS) break;
          const take = Math.min(remaining, size);
          out.push(this.applyFill(account, order, take, this.applyLatency(price, side), "taker", now, true));
          remaining -= take;
        }
      }
      if (remaining > EPS) {
        const mark = account.markOf(pos.symbol) ?? pos.entryPrice;
        const h = this.forceHaircutBps / 10_000;
        const px = side === "buy" ? mark * (1 + h) : mark * (1 - h);
        out.push(this.applyFill(account, order, remaining, px, "taker", now, true));
        remaining = 0;
      }
      order.remaining = 0;
      order.status = "filled";
      order.updatedAt = now;
    }
    return out;
  }

  // ---------------------------------------------------------------- internals

  /** A triggered stop: a market order for what is left, walking the book net of what this account already took. */
  private triggerStop(account: SimAccount, order: Order, book: L2Book, used: Map<number, number>, now: number, gate?: RestingFillGate): Fill[] {
    let cap = order.remaining;
    if (order.reduceOnly) {
      const pos = account.positionSize(order.symbol);
      cap = Math.min(cap, order.side === "buy" ? Math.max(0, -pos) : Math.max(0, pos));
    }
    let trimmedReason: string | undefined;
    if (gate && !order.reduceOnly && cap > EPS) {
      const ref = order.side === "buy" ? book.asks[0]?.[0] : book.bids[0]?.[0];
      if (ref !== undefined) {
        const g = gate(order, cap, ref);
        if (g.size < cap - EPS) trimmedReason = g.reason ?? "gate";
        cap = Math.max(0, Math.min(cap, g.size));
      }
    }
    const fills: Fill[] = [];
    let left = cap;
    for (const [price, size] of order.side === "buy" ? book.asks : book.bids) {
      if (left <= EPS) break;
      const take = Math.min(left, Math.max(0, size - (used.get(price) ?? 0)));
      if (take <= EPS) continue;
      fills.push(this.applyFill(account, order, take, this.applyLatency(price, order.side), "taker", now, false));
      used.set(price, (used.get(price) ?? 0) + take);
      left -= take;
    }
    const filled = cap - left;
    order.remaining = 0; // a triggered stop never rests again: what the book could not take is dropped
    order.updatedAt = now;
    if (filled >= order.size - EPS) order.status = "filled";
    else {
      order.status = fills.length ? "partially_filled" : "cancelled";
      order.rejectReason = trimmedReason ?? (cap <= EPS ? "reduce_only_no_position" : "no_liquidity");
    }
    return fills;
  }

  private applyLatency(price: number, side: Side): number {
    if (this.latencyBps === 0) return price;
    const f = this.latencyBps / 10_000;
    return side === "buy" ? price * (1 + f) : price * (1 - f);
  }

  private settleOrderStatus(
    order: Order,
    anyFill: boolean,
    type: "market" | "limit" | "stop",
    remaining: number,
    now: number,
  ): void {
    order.updatedAt = now;
    if (remaining <= EPS) {
      order.remaining = 0;
      order.status = "filled";
    } else if (type === "market") {
      // Market orders never rest: unfilled remainder (thin book) is dropped.
      order.status = anyFill ? "partially_filled" : "rejected";
      if (!anyFill) order.rejectReason = "no_liquidity";
      order.remaining = 0;
    } else {
      order.status = anyFill ? "partially_filled" : "open";
    }
  }

  private execStats(fills: Fill[], side: Side, arrivalMid: number | undefined) {
    if (fills.length === 0) return {};
    let n = 0;
    let q = 0;
    for (const f of fills) {
      n += f.price * f.size;
      q += f.size;
    }
    const avgPrice = n / q;
    if (arrivalMid === undefined) return { avgPrice };
    const adverse = side === "buy" ? avgPrice - arrivalMid : arrivalMid - avgPrice;
    return { avgPrice, slippageBps: (adverse / arrivalMid) * 10_000 };
  }

  /**
   * Record a fill that already happened on a venue, at that price and size.
   * The book is not walked. The order is stored filled for the venue size so a later book update cannot fill it again.
   */
  applyExternalFill(
    account: SimAccount,
    req: OrderRequest,
    exec: { price: number; size: number; now: number; forced?: boolean },
  ): OrderResult {
    const now = exec.now;
    const size = exec.size;
    const order: Order = {
      id: account.nextId("ord"),
      symbol: req.symbol,
      side: req.side,
      type: req.type,
      size,
      remaining: 0,
      limitPrice: req.limitPrice,
      triggerPrice: req.triggerPrice,
      reduceOnly: req.reduceOnly ?? false,
      postOnly: false,
      stopLoss: req.stopLoss,
      status: size > 0 ? "filled" : "rejected",
      ...(size > 0 ? {} : { rejectReason: "venue_no_fill" }),
      createdAt: now,
      updatedAt: now,
    };
    account.orders.set(order.id, order);
    if (!(size > 0) || !(exec.price > 0)) return { order, fills: [] };
    const fill = this.applyFill(account, order, size, exec.price, "taker", now, exec.forced ?? false);
    this.resizeFullStops(account, [fill], now);
    return { order, fills: [fill], ...this.execStats([fill], req.side, exec.price) };
  }

  /**
   * Fill an order that already rests, at a venue price and size. The book is not walked.
   * The caller updates `remaining` and status. A later book update must not fill this size again.
   */
  fillResting(
    account: SimAccount,
    order: Order,
    exec: { price: number; size: number; now: number; forced?: boolean },
  ): Fill | undefined {
    if (!(exec.size > 0) || !(exec.price > 0)) return undefined;
    if (exec.size > order.remaining + EPS) return undefined;
    const fill = this.applyFill(account, order, exec.size, exec.price, "taker", exec.now, exec.forced ?? false);
    this.resizeFullStops(account, [fill], exec.now);
    return fill;
  }

  /**
   * Adding to a position grows a single full-size stop with it.
   * A partial stop, several staggered stops, or an add that carries its own stopLoss are left alone.
   */
  private resizeFullStops(account: SimAccount, fills: Fill[], now: number): void {
    for (const fill of fills) {
      if (fill.forced || fill.closedSize > EPS) continue;
      const order = account.orders.get(fill.orderId);
      if (!order || order.reduceOnly || order.stopLoss !== undefined) continue;
      const signed = fill.side === "buy" ? fill.size : -fill.size;
      const prev = fill.positionAfter - signed;
      const prevSize = Math.abs(prev);
      const newSize = Math.abs(fill.positionAfter);
      if (!(prevSize > EPS) || !(newSize > prevSize + EPS)) continue;
      if (Math.sign(prev) !== Math.sign(fill.positionAfter)) continue;
      const exit = fill.positionAfter > 0 ? "sell" : "buy";
      const stops = account.openOrders(fill.symbol).filter((o) => o.type === "stop" && o.reduceOnly && o.side === exit);
      if (stops.length !== 1) continue;
      const sl = stops[0]!;
      if (sl.remaining < prevSize - 1e-8) continue;
      sl.size = newSize;
      sl.remaining = newSize;
      sl.updatedAt = now;
    }
  }

  /** Apply one execution to the position + ledger. Average-entry accounting, supports flips. */
  private applyFill(
    account: SimAccount,
    order: Order,
    size: number,
    price: number,
    liquidity: Liquidity,
    now: number,
    forced: boolean,
  ): Fill {
    const signed = order.side === "buy" ? size : -size;
    const pos = account.positions.get(order.symbol);
    const cur = pos?.size ?? 0;
    const entry = pos?.entryPrice ?? price;

    let realized = 0;
    let closedSize = 0;
    let closedDirection: "long" | "short" | undefined;
    let newSize = cur + signed;
    let newEntry = entry;

    if (Math.abs(cur) <= EPS || Math.sign(cur) === Math.sign(signed)) {
      // opening or adding: blend entry
      const total = Math.abs(cur) + size;
      newEntry = (Math.abs(cur) * entry + size * price) / total;
    } else {
      // reducing / closing / flipping
      closedSize = Math.min(Math.abs(cur), size);
      closedDirection = cur > 0 ? "long" : "short";
      realized = (price - entry) * closedSize * Math.sign(cur);
      if (size > Math.abs(cur) + EPS) {
        newEntry = price; // flipped: remainder opens at fill price
      } else if (Math.abs(newSize) <= EPS) {
        newSize = 0;
      }
    }

    const notional = size * price;
    const rate = liquidity === "taker" ? this.fees.takerFeeRate : this.fees.makerFeeRate;
    const fee = notional * rate;

    account.balance += realized - fee;
    account.realizedPnl += realized;
    account.feesPaid += fee;

    if (Math.abs(newSize) <= EPS) account.positions.delete(order.symbol);
    else account.positions.set(order.symbol, { symbol: order.symbol, size: newSize, entryPrice: newEntry });

    if (Math.abs(cur) <= EPS && Math.abs(newSize) > EPS) this.startFundingClock(account, order.symbol, now);

    const fill: Fill = {
      id: account.nextId("fill"),
      orderId: order.id,
      symbol: order.symbol,
      side: order.side,
      price,
      size,
      notional,
      fee,
      liquidity,
      realizedPnl: realized,
      closedSize,
      closedDirection,
      positionAfter: Math.abs(newSize) <= EPS ? 0 : newSize,
      forced,
      ts: now,
    };
    account.fills.push(fill);
    return fill;
  }
}
