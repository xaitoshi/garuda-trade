import { describe, expect, it, vi } from "vitest";
import { ChallengeService, RPC_PROXY_METHODS, RPC_PROXY_MAX_BATCH, RpcProxy, buildApp } from "../src/index.js";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";

const SECRET_URL = "https://mainnet.helius-rpc.com/?api-key=SECRET-KEY-123";
const call = (method: string, params: unknown[] = [], id: number | string = 1) => ({ jsonrpc: "2.0", id, method, params });
const ok = (result: unknown = { value: 1 }) => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result }), { status: 200, headers: { "content-type": "application/json" } });
const B64 = "A".repeat(400);

function rig(fetchImpl: typeof fetch, extra: Partial<ConstructorParameters<typeof RpcProxy>[0]> = {}) {
  const proxy = new RpcProxy({ url: SECRET_URL, fetchImpl, ...extra });
  const svc = new ChallengeService({ market: new ReplayProvider(loadRecordedMarkets()), enforceGating: false });
  const app = buildApp({ service: svc, rateLimits: false, rpcProxy: proxy });
  return { proxy, app };
}
const post = (app: ReturnType<typeof buildApp>, payload: unknown, raw?: string) =>
  app.inject({ method: "POST", url: "/rpc", headers: { "content-type": "application/json" }, payload: raw ?? JSON.stringify(payload) });

describe("rpc proxy: allowlist", () => {
  it("forwards every allowlisted method and returns the upstream body", async () => {
    const f = vi.fn(async () => ok({ context: { slot: 9 }, value: 5 }));
    const { app } = rig(f as unknown as typeof fetch);
    for (const m of RPC_PROXY_METHODS) {
      const params = m === "sendTransaction" || m === "simulateTransaction" ? [B64, { encoding: "base64" }] : m === "getSignatureStatuses" ? [["s"]] : m === "getMultipleAccounts" ? [["a"]] : [];
      const r = await post(app, call(m, params));
      expect(r.statusCode, m).toBe(200);
      expect(r.json().result.value).toBe(5);
    }
    expect(f).toHaveBeenCalledTimes(RPC_PROXY_METHODS.length);
    const init = (f.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(JSON.parse(init.body as string).method).toBe(RPC_PROXY_METHODS[0]);
  });

  it("lists exactly the methods checkout needs", () => {
    expect([...RPC_PROXY_METHODS].sort()).toEqual(
      ["getAccountInfo", "getBalance", "getBlockHeight", "getFeeForMessage", "getLatestBlockhash", "getMinimumBalanceForRentExemption", "getMultipleAccounts", "getSignatureStatuses", "getTokenAccountBalance", "isBlockhashValid", "sendTransaction", "simulateTransaction"].sort(),
    );
  });

  it.each(["getProgramAccounts", "requestAirdrop", "getTokenLargestAccounts", "getBlock", "getTransaction", "sendRawTransaction", "signatureSubscribe", "__proto__", ""])("refuses %s with 403 and never calls upstream", async (m) => {
    const f = vi.fn(async () => ok());
    const { app } = rig(f as unknown as typeof fetch);
    const r = await post(app, call(m));
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe(-32601);
    expect(f).not.toHaveBeenCalled();
  });

  it("rejects a batch if any call is not allowed", async () => {
    const f = vi.fn(async () => ok());
    const { app } = rig(f as unknown as typeof fetch);
    const r = await post(app, [call("getBalance"), call("getProgramAccounts")]);
    expect(r.statusCode).toBe(403);
    expect(f).not.toHaveBeenCalled();
  });
});

describe("rpc proxy: guards and limits", () => {
  const f = () => vi.fn(async () => ok());
  it("caps the batch size", async () => {
    const fn = f();
    const { app } = rig(fn as unknown as typeof fetch);
    const big = Array.from({ length: RPC_PROXY_MAX_BATCH + 1 }, (_, i) => call("getBalance", [], i));
    expect((await post(app, big)).statusCode).toBe(400);
    expect((await post(app, [])).statusCode).toBe(400);
    expect(fn).not.toHaveBeenCalled();
    const okBatch = Array.from({ length: RPC_PROXY_MAX_BATCH }, (_, i) => call("getBalance", [], i));
    expect((await post(app, okBatch)).statusCode).toBe(200);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("caps the body at 8 KiB", async () => {
    const fn = f();
    const { app } = rig(fn as unknown as typeof fetch);
    const r = await post(app, call("sendTransaction", ["A".repeat(9000)]));
    expect(r.statusCode).toBe(413);
    expect(fn).not.toHaveBeenCalled();
  });

  it("guards params: transaction size/encoding, signature and account counts, malformed json and shapes", async () => {
    const fn = f();
    const { app } = rig(fn as unknown as typeof fetch);
    expect((await post(app, call("sendTransaction", ["A".repeat(1800)]))).statusCode).toBe(400);
    expect((await post(app, call("sendTransaction", [B64, { encoding: "base58" }]))).statusCode).toBe(400);
    expect((await post(app, call("sendTransaction", []))).statusCode).toBe(400);
    expect((await post(app, call("getSignatureStatuses", [Array.from({ length: 21 }, () => "s")]))).statusCode).toBe(400);
    expect((await post(app, call("getMultipleAccounts", [Array.from({ length: 11 }, () => "a")]))).statusCode).toBe(400);
    expect((await post(app, call("getBalance", [1, 2, 3, 4]))).statusCode).toBe(400);
    expect((await post(app, { jsonrpc: "1.0", id: 1, method: "getBalance" })).statusCode).toBe(400);
    expect((await post(app, null, "{not json")).statusCode).toBe(400);
    expect((await post(app, "just a string")).statusCode).toBe(400);
    expect(fn).not.toHaveBeenCalled();
  });

  it("rate limits per IP, with a tighter cap on sendTransaction, and Retry-After", async () => {
    let t = 0;
    const fn = f();
    const { app } = rig(fn as unknown as typeof fetch, { now: () => t, limits: { all: { limit: 5, windowMs: 60_000 }, send: { limit: 2, windowMs: 60_000 } } });
    const send = call("sendTransaction", [B64, { encoding: "base64" }]);
    expect((await post(app, send)).statusCode).toBe(200);
    expect((await post(app, send)).statusCode).toBe(200);
    const third = await post(app, send);
    expect(third.statusCode).toBe(429);
    expect(Number(third.headers["retry-after"])).toBeGreaterThan(0);
    // reads still pass (the send block does not eat the read budget beyond the shared 5)
    expect((await post(app, call("getBalance"))).statusCode).toBe(200);
    expect((await post(app, call("getBalance"))).statusCode).toBe(200);
    expect((await post(app, call("getBalance"))).statusCode).toBe(429);
    t += 61_000;
    expect((await post(app, call("getBalance"))).statusCode).toBe(200);
  });
});

describe("rpc proxy: upstream", () => {
  it("times out after the configured time with a generic error", async () => {
    const hang = ((_u: string, init: RequestInit) => new Promise((_, rej) => init.signal?.addEventListener("abort", () => rej(new Error(`aborted ${SECRET_URL}`))))) as unknown as typeof fetch;
    const { app } = rig(hang, { timeoutMs: 30 });
    const r = await post(app, call("getLatestBlockhash"));
    expect(r.statusCode).toBe(504);
    expect(r.body).not.toContain("SECRET");
    expect(r.body).not.toContain("helius");
  });

  it("never echoes the upstream url or key on network errors, bad json, http errors or oversized bodies", async () => {
    const cases: Array<() => Promise<Response>> = [
      async () => {
        throw new Error(`connect ECONNREFUSED ${SECRET_URL}`);
      },
      async () => new Response("<html>nope SECRET-KEY-123</html>", { status: 200 }),
      async () => new Response("denied SECRET-KEY-123", { status: 403 }),
      async () => new Response("x".repeat(1024 * 1024 + 10), { status: 200 }),
    ];
    for (const c of cases) {
      const { app } = rig(vi.fn(c) as unknown as typeof fetch);
      const r = await post(app, call("getLatestBlockhash"));
      expect(r.statusCode).toBe(502);
      expect(r.body).not.toContain("SECRET");
      expect(r.body).not.toContain("helius");
      expect(r.json().error.code).toBe(-32003);
    }
  });

  it("passes through an upstream JSON-RPC error (e.g. preflight failure) with 200", async () => {
    const f = vi.fn(async () => new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32002, message: "Transaction simulation failed" } }), { status: 200 }));
    const { app } = rig(f as unknown as typeof fetch);
    const r = await post(app, call("sendTransaction", [B64, { encoding: "base64" }]));
    expect(r.statusCode).toBe(200);
    expect(r.json().error.code).toBe(-32002);
  });

  it("sends the upstream request only to the configured url, with just the validated call", async () => {
    const f = vi.fn(async () => ok());
    const { app } = rig(f as unknown as typeof fetch);
    await post(app, { ...call("getBalance", ["addr"]), extra: "ignored", url: "https://evil.example" });
    const [url, init] = f.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SECRET_URL);
    expect(JSON.parse(init.body as string)).toEqual(call("getBalance", ["addr"]));
  });

  it("the route does not exist unless a proxy is configured", async () => {
    const svc = new ChallengeService({ market: new ReplayProvider(loadRecordedMarkets()), enforceGating: false });
    const app = buildApp({ service: svc, rateLimits: false });
    const r = await post(app, call("getBalance"));
    expect(r.statusCode).toBe(404);
  });
});
