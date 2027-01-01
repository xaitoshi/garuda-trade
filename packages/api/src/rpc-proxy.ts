import { RateLimiter, type Limit } from "./rate-limit.js";

/** JSON-RPC methods browser checkout uses. Everything else is refused. */
export const RPC_PROXY_METHODS = [
  "getLatestBlockhash",
  "getBlockHeight",
  "isBlockhashValid",
  "getBalance",
  "getTokenAccountBalance",
  "getAccountInfo",
  "getMultipleAccounts",
  "getSignatureStatuses",
  "getFeeForMessage",
  "getMinimumBalanceForRentExemption",
  "sendTransaction",
  "simulateTransaction",
] as const;

const ALLOWED = new Set<string>(RPC_PROXY_METHODS);
const WRITE_METHODS = new Set(["sendTransaction"]);

export const RPC_PROXY_MAX_BATCH = 4;
export const RPC_PROXY_MAX_BODY_BYTES = 8 * 1024;
export const RPC_PROXY_MAX_RESPONSE_BYTES = 1024 * 1024;
export const RPC_PROXY_UPSTREAM_TIMEOUT_MS = 8000;
/** A transaction is at most 1232 bytes: 1644 base64 chars. */
const MAX_TX_CHARS = 1700;
const MAX_PARAMS = 3;
const MAX_SIGNATURES = 20;
const MAX_ACCOUNTS = 10;

export const RPC_PROXY_LIMITS: { all: Limit; send: Limit } = {
  all: { limit: 120, windowMs: 60_000 },
  send: { limit: 10, windowMs: 60_000 },
};

interface RpcCall {
  jsonrpc: "2.0";
  id: number | string | null;
  method: string;
  params?: unknown[];
}

export interface ProxyReply {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

const err = (status: number, code: number, message: string, id: unknown = null, headers?: Record<string, string>): ProxyReply => ({
  status,
  body: { jsonrpc: "2.0", id: typeof id === "number" || typeof id === "string" ? id : null, error: { code, message } },
  ...(headers ? { headers } : {}),
});

/** null when the call is fine, otherwise the reason. */
export function checkRpcCall(c: unknown): { ok: true; call: RpcCall } | { ok: false; reply: ProxyReply } {
  if (!c || typeof c !== "object" || Array.isArray(c)) return { ok: false, reply: err(400, -32600, "Invalid request") };
  const o = c as Record<string, unknown>;
  const id = o.id;
  if (o.jsonrpc !== "2.0" || typeof o.method !== "string" || !(id === null || typeof id === "number" || typeof id === "string")) {
    return { ok: false, reply: err(400, -32600, "Invalid request", id) };
  }
  if (!ALLOWED.has(o.method)) return { ok: false, reply: err(403, -32601, "Method not allowed", id) };
  const params = o.params ?? [];
  if (!Array.isArray(params) || params.length > MAX_PARAMS) return { ok: false, reply: err(400, -32602, "Invalid params", id) };
  const first = params[0];
  if (o.method === "sendTransaction" || o.method === "simulateTransaction") {
    if (typeof first !== "string" || first.length === 0 || first.length > MAX_TX_CHARS) return { ok: false, reply: err(400, -32602, "Invalid transaction", id) };
    const enc = (params[1] as { encoding?: unknown } | undefined)?.encoding;
    if (enc !== undefined && enc !== "base64") return { ok: false, reply: err(400, -32602, "Only base64 transactions are accepted", id) };
  }
  if (o.method === "getSignatureStatuses" && (!Array.isArray(first) || first.length === 0 || first.length > MAX_SIGNATURES)) {
    return { ok: false, reply: err(400, -32602, "Invalid params", id) };
  }
  if (o.method === "getMultipleAccounts" && (!Array.isArray(first) || first.length === 0 || first.length > MAX_ACCOUNTS)) {
    return { ok: false, reply: err(400, -32602, "Invalid params", id) };
  }
  return { ok: true, call: { jsonrpc: "2.0", id: id as RpcCall["id"], method: o.method, params: params as unknown[] } };
}

export interface RpcProxyOptions {
  /** The upstream RPC (holds the key). Never returned, never logged. */
  url: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  now?: () => number;
  limits?: { all: Limit; send: Limit };
}

export class RpcProxy {
  private readonly url: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private readonly all: RateLimiter;
  private readonly send: RateLimiter;

  constructor(o: RpcProxyOptions) {
    this.url = o.url;
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.timeoutMs = o.timeoutMs ?? RPC_PROXY_UPSTREAM_TIMEOUT_MS;
    const limits = o.limits ?? RPC_PROXY_LIMITS;
    this.all = new RateLimiter(limits.all, o.now);
    this.send = new RateLimiter(limits.send, o.now);
  }

  /** Validate, rate limit and forward one request or a small batch. */
  async handle(body: unknown, ip: string): Promise<ProxyReply> {
    const isBatch = Array.isArray(body);
    const calls: unknown[] = isBatch ? body : [body];
    if (calls.length === 0) return err(400, -32600, "Invalid request");
    if (calls.length > RPC_PROXY_MAX_BATCH) return err(400, -32600, `Batch too large (max ${RPC_PROXY_MAX_BATCH})`);
    const checked: RpcCall[] = [];
    for (const c of calls) {
      const r = checkRpcCall(c);
      if (!r.ok) return r.reply;
      checked.push(r.call);
    }
    const decision = this.all.check(ip);
    const sends = checked.filter((c) => WRITE_METHODS.has(c.method)).length;
    const sendDecision = sends > 0 ? this.send.check(ip) : undefined;
    const blocked = !decision.allowed ? decision : sendDecision && !sendDecision.allowed ? sendDecision : undefined;
    if (blocked) {
      const retry = Math.max(1, Math.ceil(blocked.resetMs / 1000));
      return err(429, -32005, "Too many requests", null, { "Retry-After": String(retry) });
    }
    return this.forward(isBatch ? checked : checked[0]!, checked[0]!.id);
  }

  private async forward(payload: unknown, id: unknown): Promise<ProxyReply> {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(this.url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload), signal: ctl.signal });
      const text = await readCapped(res, RPC_PROXY_MAX_RESPONSE_BYTES);
      if (text === null) return err(502, -32003, "Upstream response too large", id);
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        return err(502, -32003, "Upstream error", id);
      }
      if (!res.ok && !(json && typeof json === "object" && ("error" in json || Array.isArray(json)))) return err(502, -32003, "Upstream error", id);
      return { status: 200, body: json };
    } catch {
      // Deliberately no error text: undici messages can carry the upstream host.
      return ctl.signal.aborted ? err(504, -32004, "Upstream timeout", id) : err(502, -32003, "Upstream error", id);
    } finally {
      clearTimeout(timer);
    }
  }
}

async function readCapped(res: Response, max: number): Promise<string | null> {
  const len = Number(res.headers.get("content-length") ?? 0);
  if (len > max) return null;
  const reader = res.body?.getReader();
  if (!reader) return await res.text();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}
