/**
 * Browser RPC for mainnet checkout: try Garuda's own proxy first (POST /api/rpc, which holds the paid RPC key),
 * and only if the proxy fails (network error, timeout, any non-2xx, or no proxy) send the same request to the public RPC.
 * After a proxy failure the proxy is skipped for `cooldownMs`, so a dead proxy costs one timeout, not one per call.
 */
export const PROXY_TIMEOUT_MS = 6000;
export const PROXY_COOLDOWN_MS = 60_000;

export interface ProxyFirstOptions {
  /** Absolute URL of POST /api/rpc, or null when there is no proxy (SSR, tests). */
  proxyUrl: string | null;
  publicUrl: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  cooldownMs?: number;
  now?: () => number;
}

export function createProxyFirstFetch(o: ProxyFirstOptions): typeof fetch {
  const f = o.fetchImpl ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
  const timeoutMs = o.timeoutMs ?? PROXY_TIMEOUT_MS;
  const cooldownMs = o.cooldownMs ?? PROXY_COOLDOWN_MS;
  const now = o.now ?? Date.now;
  let downUntil = 0;
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (o.proxyUrl && now() >= downUntil) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const outer = init?.signal;
      const onAbort = () => ctl.abort();
      outer?.addEventListener("abort", onAbort, { once: true });
      try {
        const res = await f(o.proxyUrl, { ...init, signal: ctl.signal });
        if (res.ok) return res;
      } catch {
        if (outer?.aborted) throw new DOMException("Aborted", "AbortError");
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener("abort", onAbort);
      }
      downUntil = now() + cooldownMs;
    }
    return f(o.publicUrl, init);
  }) as typeof fetch;
}

type Transport = (config: { payload: unknown; signal?: AbortSignal }) => Promise<unknown>;

/** Same idea for @solana/kit (Privy's embedded wallet RPC): proxy transport first, public transport on failure. */
export function createProxyFirstTransport(proxy: Transport | null, pub: Transport, o: { timeoutMs?: number; cooldownMs?: number; now?: () => number } = {}): Transport {
  const timeoutMs = o.timeoutMs ?? PROXY_TIMEOUT_MS;
  const cooldownMs = o.cooldownMs ?? PROXY_COOLDOWN_MS;
  const now = o.now ?? Date.now;
  let downUntil = 0;
  return async (config) => {
    if (proxy && now() >= downUntil) {
      const ctl = new AbortController();
      const timer = setTimeout(() => ctl.abort(), timeoutMs);
      const outer = config.signal;
      const onAbort = () => ctl.abort();
      outer?.addEventListener("abort", onAbort, { once: true });
      try {
        return await proxy({ ...config, signal: ctl.signal });
      } catch {
        if (outer?.aborted) throw new DOMException("Aborted", "AbortError");
        downUntil = now() + cooldownMs;
      } finally {
        clearTimeout(timer);
        outer?.removeEventListener("abort", onAbort);
      }
    }
    return pub(config);
  };
}
