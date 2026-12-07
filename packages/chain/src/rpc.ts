import { assertDevnetUrl } from "./cluster.js";

export interface JsonRpc {
  call(method: string, params?: unknown[]): Promise<unknown>;
}

export class RpcError extends Error {
  constructor(
    readonly method: string,
    readonly code: number | undefined,
    message: string,
  ) {
    super(`${method}: ${message}`);
    this.name = "RpcError";
  }
}

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** global fetch narrowed to JSON-RPC. A wrapper, so callers are not forced through `as unknown as`. */
export const jsonRpcFetch: FetchLike = (url, init) => fetch(url, init);

/**
 * Minimal Solana JSON-RPC client over fetch. Devnet only, unless `allowMainnet` is set.
 * That flag is the mainnet knight-mint path (KNIGHT_MINT_ENABLED). GARUDA_CHAIN never sets it.
 * Mocked in tests by passing `fetch`.
 */
export class HttpRpc implements JsonRpc {
  private id = 0;
  private readonly fetchFn: FetchLike;
  constructor(
    readonly url: string,
    fetchFn?: FetchLike,
    opts?: { allowMainnet?: boolean },
  ) {
    if (!opts?.allowMainnet) assertDevnetUrl(url);
    this.fetchFn = fetchFn ?? jsonRpcFetch;
  }

  async call(method: string, params: unknown[] = []): Promise<unknown> {
    const res = await this.fetchFn(this.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
    });
    if (!res.ok) throw new RpcError(method, res.status, `HTTP ${res.status}`);
    const body = (await res.json()) as { result?: unknown; error?: { code?: number; message?: string } };
    if (body.error) throw new RpcError(method, body.error.code, body.error.message ?? "rpc error");
    return body.result;
  }
}
