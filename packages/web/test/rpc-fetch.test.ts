import { describe, expect, it, vi } from "vitest";
import { createProxyFirstFetch, createProxyFirstTransport } from "../src/lib/rpcFetch";

const PROXY = "https://garuda.markets/api/rpc";
const PUBLIC = "https://api.mainnet-beta.solana.com";
const init = { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [] }) };
const res = (status = 200) => new Response("{}", { status });

describe("proxy-first fetch", () => {
  it("uses the proxy and does not touch the public RPC when the proxy answers", async () => {
    const f = vi.fn(async () => res());
    const fetchP = createProxyFirstFetch({ proxyUrl: PROXY, publicUrl: PUBLIC, fetchImpl: f as unknown as typeof fetch });
    await fetchP(PROXY, init);
    expect(f.mock.calls.map((c) => (c as unknown[])[0])).toEqual([PROXY]);
  });

  it.each([404, 403, 429, 502, 504])("falls back to the public RPC with the same body on a %i from the proxy", async (status) => {
    const f = vi.fn(async (u: unknown) => (u === PROXY ? res(status) : res(200)));
    const fetchP = createProxyFirstFetch({ proxyUrl: PROXY, publicUrl: PUBLIC, fetchImpl: f as unknown as typeof fetch });
    const r = await fetchP(PROXY, init);
    expect(r.status).toBe(200);
    expect(f.mock.calls.map((c) => (c as unknown[])[0])).toEqual([PROXY, PUBLIC]);
    expect((f.mock.calls[1] as unknown as [string, RequestInit])[1].body).toBe(init.body);
  });

  it("falls back when the proxy throws, and when it hangs past the timeout", async () => {
    const boom = vi.fn(async (u: unknown) => {
      if (u === PROXY) throw new TypeError("network");
      return res();
    });
    expect((await createProxyFirstFetch({ proxyUrl: PROXY, publicUrl: PUBLIC, fetchImpl: boom as unknown as typeof fetch })(PROXY, init)).status).toBe(200);

    vi.useFakeTimers();
    try {
      const hang = vi.fn((u: unknown, i?: RequestInit) =>
        u === PROXY ? new Promise<Response>((_, rej) => i?.signal?.addEventListener("abort", () => rej(new DOMException("a", "AbortError")))) : Promise.resolve(res()),
      );
      const p = createProxyFirstFetch({ proxyUrl: PROXY, publicUrl: PUBLIC, fetchImpl: hang as unknown as typeof fetch, timeoutMs: 6000 })(PROXY, init);
      await vi.advanceTimersByTimeAsync(6001);
      expect((await p).status).toBe(200);
      expect(hang.mock.calls.map((c) => (c as unknown[])[0])).toEqual([PROXY, PUBLIC]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("skips the proxy for the cooldown after a failure, then tries it again", async () => {
    let t = 0;
    let proxyUp = false;
    const f = vi.fn(async (u: unknown) => (u === PROXY ? (proxyUp ? res() : res(502)) : res()));
    const fetchP = createProxyFirstFetch({ proxyUrl: PROXY, publicUrl: PUBLIC, fetchImpl: f as unknown as typeof fetch, now: () => t, cooldownMs: 60_000 });
    await fetchP(PROXY, init); // proxy 502 -> public
    await fetchP(PROXY, init); // cooldown: public only
    expect(f.mock.calls.map((c) => (c as unknown[])[0])).toEqual([PROXY, PUBLIC, PUBLIC]);
    t = 61_000;
    proxyUp = true;
    await fetchP(PROXY, init);
    expect((f.mock.calls.at(-1) as unknown[])[0]).toBe(PROXY);
  });

  it("goes straight to the public RPC when there is no proxy url", async () => {
    const f = vi.fn(async () => res());
    await createProxyFirstFetch({ proxyUrl: null, publicUrl: PUBLIC, fetchImpl: f as unknown as typeof fetch })(PUBLIC, init);
    expect((f.mock.calls[0] as unknown[])[0]).toBe(PUBLIC);
  });
});

describe("proxy-first transport (Privy / kit)", () => {
  it("falls back to the public transport on a proxy error and then cools down", async () => {
    let t = 0;
    const proxy = vi.fn(async () => {
      throw new Error("down");
    });
    const pub = vi.fn(async () => ({ ok: true }));
    const tr = createProxyFirstTransport(proxy, pub, { now: () => t, cooldownMs: 1000 });
    expect(await tr({ payload: {} })).toEqual({ ok: true });
    await tr({ payload: {} });
    expect(proxy).toHaveBeenCalledTimes(1);
    expect(pub).toHaveBeenCalledTimes(2);
    t = 1500;
    await tr({ payload: {} });
    expect(proxy).toHaveBeenCalledTimes(2);
  });

  it("returns the proxy answer when it works", async () => {
    const proxy = vi.fn(async () => ({ via: "proxy" }));
    const pub = vi.fn(async () => ({ via: "public" }));
    expect(await createProxyFirstTransport(proxy, pub)({ payload: {} })).toEqual({ via: "proxy" });
    expect(pub).not.toHaveBeenCalled();
  });
});
