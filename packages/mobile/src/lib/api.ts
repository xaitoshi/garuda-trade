import { API_URL } from "./config";
import { normalizeCandles } from "./fallbackCandles";
import type {
  ChallengeState,
  Health,
  MarketView,
  PlaceOrderBody,
  PlaceOrderResult,
  Rules,
  V1Markets,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

let token: string | undefined;
export const setApiToken = (t: string | undefined) => {
  token = t;
};
export const getApiToken = () => token;

export const READ_TIMEOUT_MS = 10_000;

export function joinApi(base: string, path: string): string {
  const b = base.replace(/\/$/, "");
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${b}${p}`;
}

async function call<T>(
  path: string,
  init: { method?: string; body?: unknown; auth?: boolean; okStatuses?: number[]; timeoutMs?: number; baseUrl?: string } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.auth !== false && token) headers.authorization = `Bearer ${token}`;
  const method = init.method ?? "GET";
  const timeoutMs = init.timeoutMs ?? (method === "GET" ? READ_TIMEOUT_MS : undefined);
  const ctl = timeoutMs ? new AbortController() : undefined;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : undefined;
  let res: Response;
  let text: string;
  try {
    res = await fetch(joinApi(init.baseUrl ?? API_URL, path), {
      method,
      headers,
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: ctl?.signal,
    });
    text = await res.text();
  } catch {
    if (ctl?.signal.aborted) throw new ApiError(0, "timeout", `The Garuda API did not answer within ${Math.round((timeoutMs ?? 0) / 1000)}s`);
    throw new ApiError(0, "network", "Cannot reach the Garuda API");
  } finally {
    if (timer) clearTimeout(timer);
  }
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (res.ok || init.okStatuses?.includes(res.status)) return data as T;
  const d = (data ?? {}) as { error?: string; message?: string };
  throw new ApiError(res.status, d.error ?? `http_${res.status}`, d.message ?? d.error ?? `Request failed (${res.status})`);
}

export async function mapPool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      out[idx] = await fn(items[idx]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export const api = {
  health: () => call<Health>("/health", { auth: false }),
  rules: () => call<Rules>("/rules", { auth: false }),
  v1Markets: () => call<V1Markets>("/v1/markets", { auth: false }),
  market: (symbol: string) => call<MarketView>(`/markets/${encodeURIComponent(symbol)}?depth=8`, { auth: false }),
  candles: async (symbol: string, tf: string, limit = 80) => {
    const raw = await call<unknown>(`/markets/${encodeURIComponent(symbol)}/candles?tf=${encodeURIComponent(tf)}&limit=${limit}`, { auth: false });
    const candles = normalizeCandles(raw);
    const source = raw && typeof raw === "object" && "source" in raw ? String((raw as { source?: string }).source ?? "live") : "live";
    return { candles, source };
  },
  challenges: () => call<{ challenges: ChallengeState[] }>("/challenges").then((r) => r.challenges),
  challenge: (id: string) => call<ChallengeState>(`/challenges/${id}`),
  createDemo: () => call<ChallengeState>("/challenges", { method: "POST", body: { tier: "demo" } }),
  placeOrder: (id: string, o: PlaceOrderBody) =>
    call<PlaceOrderResult>(`/challenges/${id}/orders`, { method: "POST", body: o, okStatuses: [422] }),
  cancelOrder: (id: string, orderId: string) => call<unknown>(`/challenges/${id}/orders/${orderId}`, { method: "DELETE" }),
  accountEmail: () => call<{ email: string | null; promptDismissed: boolean; emailUpdatedAt: number | null }>("/account/email"),
  me: () => call<{ wallet: string | null }>("/auth/me"),
};

export function errorText(e: unknown): string {
  if (e instanceof ApiError) return e.message;
  if (e instanceof Error) return e.message;
  return "Something went wrong";
}
