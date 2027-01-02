import type { L2Book, Order, RestingFillGate } from "@garuda/sim-engine";

const EPS = 1e-9;

export function bookMid(book: L2Book): number | undefined {
  const b = book.bids[0]?.[0];
  const a = book.asks[0]?.[0];
  if (b === undefined || a === undefined) return undefined;
  return (a + b) / 2;
}

/** True when the top of book trades through the limit. Books are best-first. */
export function limitCrosses(order: Order, book: L2Book): boolean {
  if (order.type !== "limit" || !(order.limitPrice !== undefined && order.limitPrice > 0)) return false;
  const levels = order.side === "buy" ? book.asks : book.bids;
  const top = levels.find((level) => level[1] > 0);
  if (!top) return false;
  const lp = order.limitPrice;
  return order.side === "buy" ? top[0] <= lp + EPS : top[0] >= lp - EPS;
}

export function stopTriggered(order: Order, mark: number | undefined): boolean {
  if (order.type !== "stop" || !(order.triggerPrice !== undefined && order.triggerPrice > 0) || mark === undefined) return false;
  return order.side === "buy" ? mark >= order.triggerPrice : mark <= order.triggerPrice;
}

export interface TriggerPlan {
  order: Order;
  /** Size to send. Zero means cancel the order and send nothing. */
  size: number;
  /** After a successful send, drop whatever is left (a stop, or a gate trim). */
  dropRemainder: boolean;
  reason?: string;
  refPrice: number;
  /** Set for a triggered limit: the market's price cap. */
  priceLimit?: number;
}

/**
 * The next resting order this book would act on, stops before limits, matching SimEngine.onBook.
 * `skip` holds orders already handled in this snapshot (a failed reduce-only stays open).
 */
export function nextTrigger(
  orders: readonly Order[],
  book: L2Book,
  positionSize: number,
  gate?: RestingFillGate,
  skip?: ReadonlySet<string>,
): TriggerPlan | undefined {
  const mark = bookMid(book);
  const open = orders.filter((o) => o.symbol === book.symbol && !skip?.has(o.id));
  const order = open.find((o) => stopTriggered(o, mark)) ?? open.find((o) => limitCrosses(o, book));
  if (!order) return undefined;
  const top = order.side === "buy" ? book.asks[0]?.[0] : book.bids[0]?.[0];
  const refPrice = order.type === "limit" ? order.limitPrice! : (top ?? mark ?? order.triggerPrice!);
  let cap = order.remaining;
  let dropRemainder = order.type === "stop";
  let reason: string | undefined;
  if (order.reduceOnly) {
    const reducible = order.side === "buy" ? Math.max(0, -positionSize) : Math.max(0, positionSize);
    cap = Math.min(cap, reducible);
    if (cap <= EPS) return { order, size: 0, dropRemainder: true, reason: "reduce_only_no_position", refPrice };
  } else if (gate) {
    const g = gate(order, cap, refPrice);
    if (g.size < cap - EPS) {
      dropRemainder = true;
      reason = g.reason ?? "gate";
    }
    cap = Math.max(0, Math.min(cap, g.size));
  }
  if (cap <= EPS) return { order, size: 0, dropRemainder: true, reason: reason ?? "no_size", refPrice };
  return {
    order,
    size: cap,
    dropRemainder,
    ...(reason ? { reason } : {}),
    refPrice,
    ...(order.type === "limit" && order.limitPrice !== undefined ? { priceLimit: order.limitPrice } : {}),
  };
}

/** Stable for one unfilled trigger. A partial changes `remaining`, so the next send gets a new key. */
export function triggerClientOrderId(orderId: string, remaining: number): string {
  return `trig_${orderId}_${Math.round(remaining * 1e6)}`;
}

/** `at` keeps a later close (the next daily lock, say) from being taken for this one. */
export function closeClientOrderId(source: "breach" | "archive" | "daily_lock", challengeId: string, symbol: string, leg: "a" | "esc", at: number): string {
  return `${source}_${challengeId}_${symbol}_${at.toString(36)}_${leg}`;
}
