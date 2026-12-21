import type { Fill, Order } from "@garuda/sim-engine";
import type { Challenge } from "../store.js";

export const AUTO_FLAGS = ["no_sl", "revenge_10m", "sized_up_after_loss"] as const;
export type AutoFlag = (typeof AUTO_FLAGS)[number];

export const SETUP_TAGS = ["Breakout", "Reversal", "Trend", "Scalp", "Revenge", "Impulse"] as const;

const EPS = 1e-12;
const REVENGE_MS = 10 * 60_000;
const SIZE_UP_MS = 30 * 60_000;
const SIZE_UP_MULT = 1.5;

export interface ClosedTrade {
  challengeId: string;
  tradeRef: string;
  symbol: string;
  side: "long" | "short";
  entryPrice: number;
  exitPrice: number;
  size: number;
  notional: number;
  realizedPnl: number;
  openedAt: number;
  closedAt: number;
  hadStop: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;
const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

function netPnl(fill: Fill): number {
  if (!(fill.size > 0) || !(fill.closedSize > 0)) return 0;
  return fill.realizedPnl - fill.fee * (fill.closedSize / fill.size);
}

function orderById(orders: Map<string, Order>, id: string): Order | undefined {
  return orders.get(id);
}

function stopAttached(orders: Iterable<Order>, symbol: string, openedAt: number, closedAt: number, fills: Fill[]): boolean {
  for (const o of orders) {
    if (o.symbol !== symbol) continue;
    if (o.createdAt + 1 < openedAt - 1000 || o.createdAt > closedAt + 1000) continue;
    if (o.type === "stop" && o.reduceOnly) return true;
    if (o.stopLoss !== undefined && o.stopLoss > 0) return true;
  }
  for (const f of fills) {
    if (f.symbol !== symbol || f.ts < openedAt || f.ts > closedAt) continue;
    const o = [...orders].find((x) => x.id === f.orderId);
    if (o && o.type === "stop" && o.reduceOnly) return true;
  }
  return false;
}

interface OpenLeg {
  symbol: string;
  side: "long" | "short";
  openedAt: number;
  peakSize: number;
  entryQty: number;
  entryNotional: number;
  exitQty: number;
  exitNotional: number;
  pnl: number;
  hadStop: boolean;
}

/**
 * Reconstruct closed round-trips from a challenge ledger. A trade starts when a symbol leaves flat and ends
 * when it is flat again or flips. `tradeRef` is the fill that flattened (or flipped) the position.
 */
export function closedTradesOf(c: Challenge): ClosedTrade[] {
  const orders = c.account.orders;
  const fills = c.account.fills;
  const open = new Map<string, OpenLeg>();
  const prev = new Map<string, number>();
  const out: ClosedTrade[] = [];

  const finish = (leg: OpenLeg, fill: Fill) => {
    const size = leg.peakSize > 0 ? leg.peakSize : leg.exitQty;
    const entryPrice = leg.entryQty > 0 ? leg.entryNotional / leg.entryQty : fill.price;
    const exitPrice = leg.exitQty > 0 ? leg.exitNotional / leg.exitQty : fill.price;
    const hadStop = leg.hadStop || stopAttached(orders.values(), leg.symbol, leg.openedAt, fill.ts, fills);
    out.push({
      challengeId: c.id,
      tradeRef: fill.id,
      symbol: leg.symbol,
      side: leg.side,
      entryPrice: round6(entryPrice),
      exitPrice: round6(exitPrice),
      size: round6(size),
      notional: round2(size * entryPrice),
      realizedPnl: round2(leg.pnl),
      openedAt: leg.openedAt,
      closedAt: fill.ts,
      hadStop,
    });
  };

  for (const fill of fills) {
    const before = prev.get(fill.symbol) ?? 0;
    const after = fill.positionAfter;
    prev.set(fill.symbol, after);

    let leg = open.get(fill.symbol);
    const wasFlat = Math.abs(before) <= EPS;
    const nowFlat = Math.abs(after) <= EPS;
    const flipped = !wasFlat && !nowFlat && Math.sign(before) !== Math.sign(after);

    if (wasFlat && !nowFlat) {
      const side: "long" | "short" = after > 0 ? "long" : "short";
      const o = orderById(orders, fill.orderId);
      leg = {
        symbol: fill.symbol,
        side,
        openedAt: fill.ts,
        peakSize: Math.abs(after),
        entryQty: fill.size,
        entryNotional: fill.size * fill.price,
        exitQty: 0,
        exitNotional: 0,
        pnl: 0,
        hadStop: Boolean(o?.stopLoss && o.stopLoss > 0),
      };
      open.set(fill.symbol, leg);
      continue;
    }

    if (!leg) continue;

    if (fill.closedSize > 0) {
      leg.exitQty += fill.closedSize;
      leg.exitNotional += fill.closedSize * fill.price;
      leg.pnl += netPnl(fill);
    } else if (Math.sign(after) === Math.sign(before) && Math.abs(after) > Math.abs(before)) {
      const added = Math.abs(after) - Math.abs(before);
      leg.entryQty += added;
      leg.entryNotional += added * fill.price;
    }
    leg.peakSize = Math.max(leg.peakSize, Math.abs(before), Math.abs(after));
    const o = orderById(orders, fill.orderId);
    if (o?.stopLoss && o.stopLoss > 0) leg.hadStop = true;
    if (o?.type === "stop" && o.reduceOnly) leg.hadStop = true;

    if (nowFlat || flipped) {
      finish(leg, fill);
      open.delete(fill.symbol);
      if (flipped) {
        const side: "long" | "short" = after > 0 ? "long" : "short";
        const opened = Math.abs(after);
        open.set(fill.symbol, {
          symbol: fill.symbol,
          side,
          openedAt: fill.ts,
          peakSize: opened,
          entryQty: opened,
          entryNotional: opened * fill.price,
          exitQty: 0,
          exitNotional: 0,
          pnl: 0,
          hadStop: Boolean(o?.stopLoss && o.stopLoss > 0),
        });
      }
    }
  }
  return out;
}

/** Deterministic auto-flags for every closed trade on one challenge, in close order. */
export function autoFlagsFor(trades: ClosedTrade[]): Map<string, AutoFlag[]> {
  const sorted = [...trades].sort((a, b) => a.closedAt - b.closedAt || a.openedAt - b.openedAt);
  const flags = new Map<string, AutoFlag[]>();
  for (const trade of sorted) {
    const list: AutoFlag[] = [];
    if (!trade.hadStop) list.push("no_sl");
    const priorLoss = [...sorted]
      .filter((t) => t.closedAt <= trade.openedAt && t.realizedPnl < 0 && t.tradeRef !== trade.tradeRef)
      .sort((a, b) => b.closedAt - a.closedAt)[0];
    if (priorLoss && trade.openedAt - priorLoss.closedAt <= REVENGE_MS) list.push("revenge_10m");
    if (priorLoss && trade.openedAt - priorLoss.closedAt <= SIZE_UP_MS && priorLoss.notional > 0 && trade.notional > SIZE_UP_MULT * priorLoss.notional) {
      list.push("sized_up_after_loss");
    }
    flags.set(trade.tradeRef, list);
  }
  return flags;
}

export function flagLabel(flag: string): string {
  if (flag === "no_sl") return "No SL";
  if (flag === "revenge_10m") return "Revenge";
  if (flag === "sized_up_after_loss") return "Sized up";
  return flag;
}
