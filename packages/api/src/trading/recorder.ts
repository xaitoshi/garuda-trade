import { randomUUID } from "node:crypto";
import type { Tick, TradingStore } from "./store.js";

export interface RecorderTickSource {
  /** Subscribe to public trades and top of book. Return an unsubscribe. */
  start(symbols: string[], onTick: (tick: Tick) => void): Promise<() => Promise<void> | void>;
}

/**
 * Phoenix tape. Off unless the caller starts it. Retention is enforced on a timer.
 * The WebSocket client is injected so tests do not open a socket.
 */
export class TickRecorder {
  private stop?: () => Promise<void> | void;
  private timer?: ReturnType<typeof setInterval>;
  private queue: Tick[] = [];
  private flushing = false;

  constructor(
    private readonly opts: {
      store: TradingStore;
      symbols: string[];
      source: RecorderTickSource;
      retentionMs: number;
      maxRows: number;
      now?: () => number;
      flushEveryMs?: number;
    },
  ) {}

  async start(): Promise<void> {
    if (this.stop) return;
    this.stop = await this.opts.source.start(this.opts.symbols, (tick) => {
      this.queue.push(tick);
      if (this.queue.length >= 50) void this.flush().catch(() => undefined);
    });
    const every = this.opts.flushEveryMs ?? 5_000;
    this.timer = setInterval(() => void this.flush().then(() => this.prune()).catch(() => undefined), every);
    this.timer.unref?.();
  }

  async flush(): Promise<void> {
    if (this.flushing || this.queue.length === 0) return;
    this.flushing = true;
    const batch = this.queue.splice(0, 500);
    try {
      await this.opts.store.insertTicks(batch);
    } finally {
      this.flushing = false;
    }
  }

  async prune(): Promise<number> {
    const now = this.opts.now?.() ?? Date.now();
    return this.opts.store.pruneTicks(now - this.opts.retentionMs, this.opts.maxRows);
  }

  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    const stop = this.stop;
    this.stop = undefined;
    await stop?.();
    while (this.flushing) await new Promise((r) => setTimeout(r, 10));
    while (this.queue.length) await this.flush();
  }
}

export function recorderFromEnv(env: NodeJS.ProcessEnv = process.env): { enabled: boolean; symbols: string[]; retentionMs: number; maxRows: number } {
  const enabled = (env.SANDBOX_RECORDER ?? "").trim().toLowerCase() === "true";
  const symbols = (env.SANDBOX_RECORDER_SYMBOLS ?? "BTC,ETH,SOL,EURUSD,GBPUSD,USDJPY").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const hours = Number(env.SANDBOX_TICK_RETENTION_HOURS ?? 72);
  const maxRows = Number(env.SANDBOX_TICK_MAX_ROWS ?? 200_000);
  return {
    enabled,
    symbols,
    retentionMs: (Number.isFinite(hours) && hours > 0 ? hours : 72) * 3_600_000,
    maxRows: Number.isFinite(maxRows) && maxRows > 0 ? maxRows : 200_000,
  };
}

/** Live Phoenix WebSocket: public fills plus top of book. No key. */
export function phoenixTickSource(apiUrl?: string): RecorderTickSource {
  return {
    async start(symbols, onTick) {
      const spec = "@ellipsis-labs/rise";
      const { createPhoenixWsClient, toWebSocketUrl } = await import(spec);
      const { createRequire } = await import("node:module");
      const g = globalThis as { WebSocket?: unknown };
      if (!g.WebSocket) g.WebSocket = createRequire(import.meta.url)("ws");
      const base = apiUrl ?? process.env.PHOENIX_API_URL ?? "https://perp-api.phoenix.trade";
      const ws = createPhoenixWsClient({ url: toWebSocketUrl(base) });
      const abort = new AbortController();
      const tasks: Promise<void>[] = [];
      for (const symbol of symbols) {
        tasks.push((async () => {
          try {
            for await (const m of ws.fills(symbol, abort.signal) as AsyncIterable<{ symbol?: string; fill: { price: string; baseQty: string; timestampMs: number } }>) {
              const price = Number(m.fill.price);
              const size = Math.abs(Number(m.fill.baseQty));
              if (!Number.isFinite(price) || !(size > 0)) continue;
              onTick({ id: `tk_${randomUUID()}`, symbol, kind: "trade", ts: Number(m.fill.timestampMs) || Date.now(), price, size });
            }
          } catch {
            /* socket closed */
          }
        })());
        tasks.push((async () => {
          try {
            for await (const m of ws.l2Book(symbol, abort.signal) as AsyncIterable<{ bids: [number, number][]; asks: [number, number][]; ts?: number }>) {
              const bid = Number(m.bids?.[0]?.[0]);
              const ask = Number(m.asks?.[0]?.[0]);
              if (!Number.isFinite(bid) || !Number.isFinite(ask)) continue;
              onTick({ id: `tk_${randomUUID()}`, symbol, kind: "book", ts: Number(m.ts) || Date.now(), bid, ask, price: (bid + ask) / 2 });
            }
          } catch {
            /* socket closed */
          }
        })());
      }
      return async () => {
        abort.abort();
        ws.close();
        await Promise.allSettled(tasks);
      };
    },
  };
}
