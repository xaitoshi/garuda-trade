/**
 * What happened to one signed transaction. Only `dropped` may be signed and sent again: every other answer either landed
 * or may still land, and a second send would be a second order.
 */
export type SendOutcome =
  | { kind: "landed"; slot?: number }
  /** Rejected by the program, in preflight or on chain. Nothing changed. */
  | { kind: "failed"; code?: number; detail: string }
  /** Never broadcast, or its blockhash expired without it landing. */
  | { kind: "dropped"; detail: string }
  | { kind: "unknown"; detail: string };

export interface TxStatus {
  err: unknown;
  slot: number;
  confirmed: boolean;
}

/** Phoenix: an immediate order that matched nothing. Confirmed by simulation on mainnet, 2027-01-02. */
export const PHOENIX_IOC_NO_FILL = 24_578;
/** Phoenix: a reduce-only order with nothing to reduce. */
export const PHOENIX_REDUCE_ONLY_NO_POSITION = 24_588;

/** `{"InstructionError":[2,{"Custom":24578}]}` to 24578. Also reads `{ context: { code } }` from a Solana error cause. */
export function customErrorCode(err: unknown, depth = 0): number | undefined {
  if (!err || typeof err !== "object" || depth > 6) return undefined;
  const o = err as Record<string, unknown>;
  if (o.Custom !== undefined) return Number(o.Custom);
  const ctx = o.context as Record<string, unknown> | undefined;
  if (ctx && typeof ctx === "object" && typeof ctx.code === "number" && ctx.index !== undefined) return ctx.code;
  for (const v of [o.InstructionError, o.cause, o.err, ctx, ...(Array.isArray(err) ? err : [])]) {
    const code = customErrorCode(v, depth + 1);
    if (code !== undefined) return code;
  }
  return undefined;
}

const text = (v: unknown) =>
  v instanceof Error ? v.message : (JSON.stringify(v, (_, x) => (typeof x === "bigint" ? Number(x) : x)) ?? String(v));

export async function sendOnce(d: {
  /** Broadcast and wait for confirmation. Throws on anything else. */
  send: () => Promise<void>;
  /** True when this error means the RPC refused the transaction before broadcasting it. */
  isPreflight: (e: unknown) => boolean;
  /** Undefined when the chain does not know the signature. Throws when the RPC cannot answer. */
  status: () => Promise<TxStatus | undefined>;
  blockHeight: () => Promise<number>;
  lastValidBlockHeight: number;
  timeoutMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<SendOutcome> {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let detail: string;
  try {
    await d.send();
    const st = await d.status().catch(() => undefined);
    return { kind: "landed", ...(st ? { slot: st.slot } : {}) };
  } catch (e) {
    detail = text(e);
    if (d.isPreflight(e)) {
      const code = customErrorCode(e);
      return code === undefined ? { kind: "dropped", detail } : { kind: "failed", code, detail };
    }
  }
  // The socket, the RPC or the confirmation failed. The transaction itself may have landed, so ask the chain.
  const until = now() + (d.timeoutMs ?? 30_000);
  for (;;) {
    try {
      // Height first: a transaction cannot land after its last valid block, so a miss read after that is final.
      const expired = (await d.blockHeight()) > d.lastValidBlockHeight;
      const st = await d.status();
      if (st?.confirmed) {
        if (!st.err) return { kind: "landed", slot: st.slot };
        const code = customErrorCode(st.err);
        return { kind: "failed", ...(code !== undefined ? { code } : {}), detail: text(st.err) };
      }
      if (!st && expired) return { kind: "dropped", detail };
    } catch {
      // The RPC did not answer. That says nothing about the transaction.
    }
    if (now() >= until) return { kind: "unknown", detail };
    await sleep(d.pollMs ?? 1_000);
  }
}

const COMPUTE_BUDGET = "ComputeBudget111111111111111111111111111111";

/** One market order on mainnet uses about 180,000 units. The default limit for one instruction is 200,000. */
export const ORDER_COMPUTE_UNITS = 400_000;

/** SetComputeUnitLimit, plus SetComputeUnitPrice when a priority fee is set. */
export function computeBudgetIxs(units: number, microLamports: number): { programAddress: string; data: Uint8Array }[] {
  const limit = new Uint8Array(5);
  limit[0] = 2;
  new DataView(limit.buffer).setUint32(1, units, true);
  const out = [{ programAddress: COMPUTE_BUDGET, data: limit }];
  if (microLamports > 0) {
    const price = new Uint8Array(9);
    price[0] = 3;
    new DataView(price.buffer).setBigUint64(1, BigInt(Math.floor(microLamports)), true);
    out.push({ programAddress: COMPUTE_BUDGET, data: price });
  }
  return out;
}
