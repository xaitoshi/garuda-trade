import { z } from "zod";
import { TIMEFRAMES } from "./backtest.js";

export const tierEnum = z.enum(["pixel_knight", "squire", "knight", "paladin", "ascended"]);

export const orderFields = {
  side: z.enum(["buy", "sell"]),
  size: z.number().positive().finite(),
  type: z.enum(["market", "limit"]),
  limitPrice: z.number().positive().finite().optional(),
  reduceOnly: z.boolean().optional(),
  stopLoss: z.number().positive().finite().optional(),
  takeProfit: z.number().positive().finite().optional(),
};
export const limitRefine = (b: { type: string; limitPrice?: number }) => b.type !== "limit" || b.limitPrice !== undefined;

export const backtestOrder = z.object({ ts: z.number(), ...orderFields }).strict().refine(limitRefine, { message: "limitPrice is required for a limit order" });

const pct = z.number().positive().max(50);
const level = z.number().min(1).max(99);

export const templateSchema = z.object({
  name: z.enum(["ma_cross", "breakout", "rsi"]),
  fast: z.number().int().min(2).max(500).optional(),
  slow: z.number().int().min(3).max(500).optional(),
  lookback: z.number().int().min(2).max(500).optional(),
  notionalUsd: z.number().positive().optional(),
  period: z.number().int().min(2).max(200).optional(),
  entryBelow: level.optional(),
  entryAbove: level.optional(),
  exitLevel: level.optional(),
  side: z.enum(["long", "short", "both"]).optional(),
  stopLossPct: pct.optional(),
  takeProfitPct: pct.optional(),
}).strict();

export const backtestBody = z.object({
  symbol: z.string().min(1).max(20),
  timeframe: z.enum(TIMEFRAMES),
  from: z.number().int(),
  to: z.number().int(),
  tier: tierEnum,
  orders: z.array(backtestOrder).max(5000).optional(),
  template: templateSchema.optional(),
  spreadBps: z.number().min(0).max(100).optional(),
  slippageBps: z.number().min(0).max(100).optional(),
}).strict();

export type BacktestBody = z.infer<typeof backtestBody>;
