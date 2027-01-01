import type { MarketDataProvider, MarketSnapshot } from "./types.js";

/** A provider that can answer from a live stream without any request upstream (PhoenixSdkProvider.streamSnapshot). */
export interface StreamSource {
  streamSnapshot(symbol: string): Promise<MarketSnapshot | undefined>;
}

export interface StreamFirstOptions {
  stream: StreamSource;
  /** Used when the stream has nothing fit to use, and for symbols the stream does not carry. */
  fallback: MarketDataProvider;
  /** Symbols the stream carries (Phoenix markets). Others go straight to the fallback. */
  isStreamSymbol: (symbol: string) => boolean;
}

/**
 * The risk worker's market source: the streamed order book first, the shared cached provider otherwise.
 * The cache exists to keep HTTP callers and the worker inside Phoenix's REST rate limit, but it also served the worker
 * books up to a second or more old. The stream has no rate limit, so the worker reads it directly and can poll often;
 * only a stale or rejected stream book falls back to the cache (and from there to REST).
 */
export class StreamFirstProvider implements MarketDataProvider {
  streamed = 0;
  fallbacks = 0;
  constructor(private readonly o: StreamFirstOptions) {}

  get name(): string {
    return `stream+${this.o.fallback.name}`;
  }

  async snapshot(symbol: string): Promise<MarketSnapshot> {
    if (this.o.isStreamSymbol(symbol)) {
      const s = await this.o.stream.streamSnapshot(symbol).catch(() => undefined);
      if (s) {
        this.streamed++;
        return s;
      }
    }
    this.fallbacks++;
    return this.o.fallback.snapshot(symbol);
  }

  listMarkets() {
    return this.o.fallback.listMarkets();
  }

  ping() {
    return this.o.fallback.ping();
  }

  close() {
    return this.o.fallback.close();
  }

  invalidate(symbol: string): void {
    this.o.fallback.invalidate?.(symbol);
  }
}
