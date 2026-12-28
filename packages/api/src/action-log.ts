import { randomUUID } from "node:crypto";
import type { Db } from "@garuda/db";
import type { FastifyInstance, FastifyRequest } from "fastify";

export const ACTION_RETENTION_DAYS = 180;
const DAY = 86_400_000;

export interface ActionEntry {
  id: string;
  ts: number;
  wallet: string | null;
  /** Method and route, e.g. "POST /challenges/:id/orders". The bot turns it into words. */
  action: string;
  /** The :id of the route: an account, an order or a payout. */
  target: string | null;
  ok: boolean;
  status: number;
  /** Why it was refused. */
  reason: string | null;
  detail: Record<string, string | number | boolean> | null;
}
export interface ActionStore {
  insert(e: ActionEntry): Promise<void>;
  prune(beforeMs: number): Promise<number>;
}
export class InMemoryActionStore implements ActionStore {
  rows: ActionEntry[] = [];
  async insert(e: ActionEntry) {
    this.rows.push(e);
  }
  async prune(beforeMs: number) {
    const n = this.rows.length;
    this.rows = this.rows.filter((r) => r.ts >= beforeMs);
    return n - this.rows.length;
  }
}
export class PgActionStore implements ActionStore {
  constructor(private readonly db: Db) {}
  async insert(e: ActionEntry) {
    await this.db.query("INSERT INTO action_log (id, ts, wallet, action, target, ok, status, reason, detail) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)", [e.id, e.ts, e.wallet, e.action, e.target, e.ok, e.status, e.reason, e.detail ? JSON.stringify(e.detail) : null]);
  }
  async prune(beforeMs: number) {
    return (await this.db.query("DELETE FROM action_log WHERE ts < $1", [beforeMs])).rowCount ?? 0;
  }
}

/** Not a person's action: beacons, polling, the RPC proxy, the first half of a wallet sign-in. */
const SKIP = new Set(["/track/pageview", "/track/journey", "/rpc", "/auth/nonce", "/referrals/click", "/social/posts/views", "/challenges/:id/tick", "/claim/check", "/claim/confirm", "/purchases/:id/confirm", "/challenges/:id/ceremonies/:ceremonyId/seen"]);
/** The only request fields that are kept. Everything else, known or new, stays out. */
const KEEP = ["symbol", "side", "type", "size", "limitPrice", "triggerPrice", "takeProfit", "stopLoss", "reduceOnly", "tier", "quantity", "optedOut", "showWallet", "stage"] as const;

export function pickDetail(body: unknown): ActionEntry["detail"] {
  if (!body || typeof body !== "object") return null;
  const out: Record<string, string | number | boolean> = {};
  for (const k of KEEP) {
    const v = (body as Record<string, unknown>)[k];
    if (typeof v === "number" ? Number.isFinite(v) : typeof v === "boolean") out[k] = v as number | boolean;
    else if (typeof v === "string") out[k] = v.slice(0, 40);
  }
  return Object.keys(out).length ? out : null;
}

/** Writes a line after each action, whether it worked or not. Never slows or breaks the request. */
export function registerActionLog(app: FastifyInstance, o: { store: ActionStore; walletOf: (req: FastifyRequest) => string | undefined; now?: () => number; onError?: (e: unknown) => void }): void {
  const now = o.now ?? Date.now;
  const answers = new WeakMap<FastifyRequest, { reason?: string; refused?: boolean; wallet?: string }>();
  let prunedAt = 0;
  app.addHook("preSerialization", async (req, _reply, payload) => {
    if (req.method !== "GET" && payload && typeof payload === "object") {
      const p = payload as Record<string, unknown>;
      const reason = [p.reason, p.error, p.code].find((x): x is string => typeof x === "string");
      answers.set(req, { reason: reason?.slice(0, 120), refused: p.accepted === false, ...(typeof p.wallet === "string" && req.url.startsWith("/auth/") ? { wallet: p.wallet } : {}) });
    }
    return payload;
  });
  app.addHook("onResponse", async (req, reply) => {
    const route = req.routeOptions?.url;
    if (!route || req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || SKIP.has(route)) return;
    const a = answers.get(req), ok = reply.statusCode < 400 && !a?.refused, params = (req.params ?? {}) as Record<string, string>;
    const t = now();
    void o.store
      .insert({
        id: randomUUID(), ts: t, wallet: o.walletOf(req) ?? a?.wallet ?? null, action: `${req.method} ${route}`,
        target: (params.id ?? params.market ?? null)?.slice(0, 80) ?? null, ok, status: reply.statusCode, reason: ok ? null : a?.reason ?? null, detail: pickDetail(req.body),
      })
      .catch((e) => o.onError?.(e));
    if (t - prunedAt > DAY) {
      prunedAt = t;
      void o.store.prune(t - ACTION_RETENTION_DAYS * DAY).catch((e) => o.onError?.(e));
    }
  });
}
