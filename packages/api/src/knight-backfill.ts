import type { PaymentOrder } from "./purchases.js";

/** Paid tiers a manual backfill may mint. Knight, Paladin and Ascended stay off this list. */
const BACKFILL_TIERS = new Set(["squire", "pixel_knight"]);

/**
 * A fulfilled Squire or Pixel Knight order that still needs a mainnet knight: the mint is pending or failed, or the
 * order only has the off-chain `kn_` placeholder from checkout with minting off. An order that already recorded
 * `minted`, or that carries some other asset id, is left alone.
 */
export function needsMainnetKnight(o: Pick<PaymentOrder, "status" | "kind" | "tier" | "knightId" | "knightMint">): boolean {
  if (o.status !== "fulfilled" || o.kind !== "challenge" || !BACKFILL_TIERS.has(o.tier)) return false;
  if (o.knightMint === "minted") return false;
  if (o.knightMint === "pending" || o.knightMint === "failed") return true;
  return !o.knightId || o.knightId.startsWith("kn_");
}

export interface KnightBackfillPlan {
  orderId: string;
  asset: string;
}

export type KnightBackfillResult =
  | { dryRun: true; planned: KnightBackfillPlan[] }
  | { dryRun: false; minted: string[]; failed: { orderId: string; error: string }[] };

/**
 * Mint knights for fulfilled Squire and Pixel Knight orders that lack one. Dry-run does not call `mint`.
 * The caller persists the order and the challenge; this function only decides and invokes.
 */
export async function runKnightBackfill(o: {
  orders: readonly PaymentOrder[];
  dryRun: boolean;
  assetFor: (orderId: string) => string;
  mint?: (order: PaymentOrder) => Promise<{ asset: string }>;
}): Promise<KnightBackfillResult> {
  const todo = o.orders.filter(needsMainnetKnight);
  const planned = todo.map((order) => ({ orderId: order.id, asset: o.assetFor(order.id) }));
  if (o.dryRun) return { dryRun: true, planned };
  if (!o.mint) throw new Error("mint callback is required when dry-run is off");
  const minted: string[] = [];
  const failed: { orderId: string; error: string }[] = [];
  for (const order of todo) {
    try {
      await o.mint(order);
      minted.push(order.id);
    } catch (e) {
      failed.push({ orderId: order.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { dryRun: false, minted, failed };
}
