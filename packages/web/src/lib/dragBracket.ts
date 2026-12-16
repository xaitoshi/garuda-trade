import { bracketPnl, bracketPnlPct, formatBracketPct, formatBracketUsd, type BracketSide } from "./bracketPnl";

export type BracketKind = "tp" | "sl";

/** Where the dragged price is checked. A position must also rest. An order is checked against its own price. */
export type BracketWhere = "position" | "order";

const positive = (n: number) => Number.isFinite(n) && n > 0;

/**
 * Take profit on the profit side of the entry, stop loss on the loss side.
 * Long: TP above, SL below. Short: the mirror. This is the rule a resting order stores.
 */
export function entryBracketSideOk(side: BracketSide, kind: BracketKind, entry: number, price: number): boolean {
  if (!positive(entry) || !positive(price)) return false;
  if (side === "long") return kind === "tp" ? price > entry : price < entry;
  return kind === "tp" ? price < entry : price > entry;
}

/**
 * A working order dragged off the position has to rest.
 * Long TP is above the entry and above the mark. Long SL is below both.
 * Short is the mirror. A stop on the wrong side of the mark would trigger immediately.
 */
export function positionBracketPriceOk(side: BracketSide, kind: BracketKind, entry: number, mark: number, price: number): boolean {
  if (!positive(mark) || !entryBracketSideOk(side, kind, entry, price)) return false;
  if (side === "long") return kind === "tp" ? price > mark : price < mark;
  return kind === "tp" ? price < mark : price > mark;
}

/** The line the pointer is pulling: "TP +8.03% / +$42.16". Undefined when the numbers are not a real price. */
export function bracketDragPreview(side: BracketSide, kind: BracketKind, entry: number, price: number, size: number): { text: string; pnl: number; pct: number } | undefined {
  const pnl = bracketPnl(side, entry, price, size);
  const pct = bracketPnlPct(side, entry, price);
  if (pnl === undefined || pct === undefined) return undefined;
  const name = kind === "tp" ? "TP" : "SL";
  return { text: `${name} ${formatBracketPct(pct)} / ${formatBracketUsd(pnl)}`, pnl, pct };
}

/** Shown when a release is on the wrong side. Nothing is placed. */
export function bracketRejectMessage(where: BracketWhere, side: BracketSide, kind: BracketKind): string {
  const which = kind === "tp" ? "Take profit" : "Stop loss";
  const above = (kind === "tp") === (side === "long");
  const dir = above ? "above" : "below";
  if (where === "position") return `${which} must be ${dir} the entry and ${dir} the mark.`;
  return `${which} must be ${dir} the order price.`;
}

export interface BracketOrder {
  id: string;
  symbol: string;
  side: "buy" | "sell";
  type: "market" | "limit" | "stop";
  remaining: number;
  reduceOnly: boolean;
  limitPrice?: number;
  triggerPrice?: number;
  takeProfit?: number;
  stopLoss?: number;
}

/** The price a resting entry would fill at. Limit uses the limit. Stop uses the trigger. Market has none. */
export function orderEntryPrice(o: Pick<BracketOrder, "type" | "limitPrice" | "triggerPrice">): number | undefined {
  if (o.type === "limit") return o.limitPrice !== undefined && o.limitPrice > 0 ? o.limitPrice : undefined;
  if (o.type === "stop") return o.triggerPrice !== undefined && o.triggerPrice > 0 ? o.triggerPrice : undefined;
  return undefined;
}

export interface EntryAnchor {
  orderId: string;
  entry: number;
  side: BracketSide;
  size: number;
}

/** A resting entry that can grow a TP/SL by dragging off its tag. Reduce-only orders are already the protection. */
export function entryAnchor(o: BracketOrder, symbol: string): EntryAnchor | undefined {
  if (o.reduceOnly || o.symbol !== symbol || !(o.remaining > 0)) return undefined;
  const entry = orderEntryPrice(o);
  if (entry === undefined) return undefined;
  return { orderId: o.id, entry, side: o.side === "buy" ? "long" : "short", size: o.remaining };
}

export interface PendingLine {
  id: string;
  orderId: string;
  kind: BracketKind;
  price: number;
  entry: number;
  side: BracketSide;
  size: number;
}

/**
 * TP/SL stored on a resting entry and not yet working orders.
 * Ids are `pending:{orderId}:tp` so a drag or cancel can find the parent without a second lookup table.
 */
export function pendingLines(orders: readonly BracketOrder[], symbol: string): PendingLine[] {
  const out: PendingLine[] = [];
  for (const o of orders) {
    const anchor = entryAnchor(o, symbol);
    if (!anchor) continue;
    if (o.takeProfit !== undefined && o.takeProfit > 0) {
      out.push({ id: pendingId(o.id, "tp"), orderId: o.id, kind: "tp", price: o.takeProfit, entry: anchor.entry, side: anchor.side, size: anchor.size });
    }
    if (o.stopLoss !== undefined && o.stopLoss > 0) {
      out.push({ id: pendingId(o.id, "sl"), orderId: o.id, kind: "sl", price: o.stopLoss, entry: anchor.entry, side: anchor.side, size: anchor.size });
    }
  }
  return out;
}

export const pendingId = (orderId: string, kind: BracketKind) => `pending:${orderId}:${kind}`;

/** Parse a pending-line id. Order ids are `ord_{account}_{seq}` and contain no colon. */
export function parsePendingId(id: string): { orderId: string; kind: BracketKind } | undefined {
  const m = /^pending:(.+):(tp|sl)$/.exec(id);
  if (!m) return undefined;
  return { orderId: m[1]!, kind: m[2] as BracketKind };
}
