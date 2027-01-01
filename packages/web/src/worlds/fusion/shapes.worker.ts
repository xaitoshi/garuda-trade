import { build, type Facts } from "./shapes";
import type { Candle } from "../../lib/types";

/** Pictures are turned into dots here, so that reading one never stops the page. */
const port = self as unknown as { onmessage: (e: MessageEvent<{ id: number; key: string; n: number; candles: Candle[] | null; facts: Facts }>) => void; postMessage: (m: unknown, t?: Transferable[]) => void };
port.onmessage = async ({ data: q }) => {
  try {
    const s = await build(q.key, q.n, q.candles, q.facts);
    port.postMessage({ id: q.id, shape: s }, [s.data.buffer]);
  } catch { port.postMessage({ id: q.id }); }
};
