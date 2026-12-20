import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import type { TierId } from "@garuda/risk-engine";
import type { AuthService } from "../auth.js";
import { ServiceError } from "../service.js";
import { TIMEFRAMES } from "./backtest.js";
import { backtestBody, limitRefine, orderFields, tierEnum } from "./schemas.js";
import { allows, type KeyMode, type KeyScope } from "./keys.js";
import { KeyGovernor, rateHeaders, type TradingLimits } from "./limits.js";
import { handleMcp } from "./mcp.js";
import type { TradingActor, TradingService } from "./service.js";
import type { ChatService } from "./chat.js";

const scopeEnum = z.enum(["read", "trade"]);
const capsSchema = z.object({
  maxOrderNotionalUsd: z.number().positive().max(1_000_000).optional(),
  maxOrdersPerMin: z.number().int().positive().max(600).optional(),
  dailyLossUsd: z.number().positive().max(1_000_000).optional(),
}).strict().optional();

const keyBody = z.object({
  wallet: z.string().min(32).max(44),
  name: z.string().min(1).max(40),
  mode: z.enum(["sandbox", "connected"]),
  scopes: z.array(scopeEnum).min(1).max(2),
  accountId: z.string().min(1).max(64),
  timestamp: z.number().int(),
  signature: z.string().min(64).max(128),
  caps: capsSchema,
}).strict();

const orderSchema = z.object({ symbol: z.string().min(1).max(20), ...orderFields }).strict().refine(limitRefine, { message: "limitPrice is required for a limit order" });

const chatBody = z.object({ message: z.string().max(4000), threadId: z.string().min(1).max(64).optional() }).strict();

const paperBody = z.object({ tier: tierEnum, reset: z.boolean().optional() }).strict();

export interface TradingRouteOptions {
  trading: TradingService;
  auth?: AuthService;
  limits?: TradingLimits;
  now?: () => number;
  /** The sandbox strategy chat. Absent: the chat routes do not exist. */
  chat?: ChatService;
}

export function registerTradingRoutes(app: FastifyInstance, opts: TradingRouteOptions): void {
  const trading = opts.trading;
  const governor = new KeyGovernor(opts.limits, opts.now);
  const prefixes = ["/v1", "/api/v1"];

  const tokenOf = (req: FastifyRequest) => {
    const header = req.headers.authorization;
    return header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
  };

  const actorOf = async (req: FastifyRequest): Promise<TradingActor | undefined> => {
    const account = headerOne(req.headers["x-garuda-account"]);
    const token = tokenOf(req);
    if (token?.startsWith("gks_")) {
      const key = await trading.authenticate(token);
      if (!key) throw new ServiceError(401, "invalid_key", "Unknown or revoked API key");
      await trading.touch(key, req.ip);
      return { key, account };
    }
    if (opts.auth && token) {
      const session = await opts.auth.authenticate(token);
      if (session) return { wallet: session.wallet, account };
    }
    return undefined;
  };

  const budget = (reply: FastifyReply, id: string, kind: "read" | "candle" | "write" | "backtest", mode?: KeyMode) => {
    if (kind === "write") {
      const pause = governor.paused(id);
      if (pause.paused) {
        const retry = Math.max(1, Math.ceil(pause.retryAfterMs / 1000));
        reply.header("Retry-After", retry);
        throw new ServiceError(429, "too_many_failed_requests", "Order placement is paused after a burst of rejects", { retryAfterSeconds: retry });
      }
    }
    const d = governor.check(id, kind, mode === "connected" ? "connected" : "sandbox");
    for (const [k, v] of Object.entries(rateHeaders(d))) reply.header(k, v);
    if (!d.allowed) {
      const retry = Math.max(1, Math.ceil(d.resetMs / 1000));
      reply.header("Retry-After", retry);
      throw new ServiceError(429, "rate_limited", "Too many requests", { retryAfterSeconds: retry });
    }
  };

  const requireActor = async (req: FastifyRequest, reply: FastifyReply, kind: "read" | "write" | "backtest" | "candle", scope?: KeyScope) => {
    const actor = await actorOf(req);
    const mode: KeyMode = actor?.key?.mode ?? "sandbox";
    const id = actor?.key?.id ?? actor?.wallet ?? `ip:${req.ip}`;
    if (scope && actor?.key && !allows(actor.key.scopes, scope)) throw new ServiceError(403, "insufficient_scope", `This key needs the ${scope} scope`);
    if (scope && !actor && opts.auth) throw new ServiceError(401, "unauthorized", "Sign in, or send Authorization: Bearer gks_…");
    budget(reply, id, kind, mode);
    return { actor: actor ?? (opts.auth ? undefined : { wallet: undefined }), id, mode };
  };

  for (const prefix of prefixes) {
    app.get(`${prefix}/rules`, async (_req, reply) => {
      budget(reply, "public", "read");
      return trading.rules();
    });
    app.get(`${prefix}/markets`, async (_req, reply) => {
      budget(reply, "public", "read");
      return trading.markets();
    });
    app.get<{ Querystring: { symbol?: string; timeframe?: string; startTime?: string; endTime?: string } }>(`${prefix}/candles`, async (req, reply) => {
      const symbol = req.query.symbol ?? "";
      const timeframe = req.query.timeframe ?? "";
      const start = Number(req.query.startTime);
      const end = Number(req.query.endTime);
      if (!symbol || !TIMEFRAMES.includes(timeframe as never) || !Number.isFinite(start) || !Number.isFinite(end)) {
        throw new ServiceError(400, "bad_request", "symbol, timeframe, startTime and endTime are required");
      }
      const actor = await actorOf(req);
      budget(reply, actor?.key?.id ?? `ip:${req.ip}`, "candle", actor?.key?.mode);
      return trading.history(symbol, timeframe as never, start, end);
    });

    app.post(`${prefix}/keys`, async (req) => {
      const body = keyBody.parse(req.body);
      if (opts.auth) {
        const token = tokenOf(req);
        const session = token && !token.startsWith("gks_") ? await opts.auth.authenticate(token) : undefined;
        if (!session) throw new ServiceError(401, "unauthorized", "Sign in before creating a key");
        if (session.wallet !== body.wallet) throw new ServiceError(403, "wallet_mismatch", "The signed wallet does not match the session");
      }
      const made = await trading.createKey(body);
      return { ...made, secretShownOnce: true };
    });

    app.get(`${prefix}/keys`, async (req, reply) => {
      const gate = await requireActor(req, reply, "read");
      const wallet = gate.actor?.wallet ?? gate.actor?.key?.wallet;
      if (!wallet) throw new ServiceError(401, "unauthorized", "Sign in to list keys");
      return { keys: await trading.listKeys(wallet) };
    });

    app.delete<{ Params: { id: string } }>(`${prefix}/keys/:id`, async (req, reply) => {
      const gate = await requireActor(req, reply, "write");
      const wallet = gate.actor?.wallet ?? gate.actor?.key?.wallet;
      if (!wallet) throw new ServiceError(401, "unauthorized", "Sign in to revoke a key");
      return trading.revokeKey(req.params.id, wallet);
    });

    app.get(`${prefix}/keys/self`, async (req, reply) => {
      const actor = await actorOf(req);
      if (!actor?.key) throw new ServiceError(401, "invalid_key", "Send the API key");
      budget(reply, actor.key.id, "read", actor.key.mode);
      return { id: actor.key.id, mode: actor.key.mode, scopes: actor.key.scopes, accountId: actor.key.accountId, name: actor.key.name, caps: actor.key.caps };
    });

    app.post(`${prefix}/sandbox/accounts`, async (req, reply) => {
      const body = paperBody.parse(req.body ?? {});
      const gate = await requireActor(req, reply, "write");
      const wallet = gate.actor?.wallet ?? gate.actor?.key?.wallet;
      if (!wallet) throw new ServiceError(400, "wallet_required", "Sign in to open a sandbox account");
      if (gate.actor?.key && gate.actor.key.mode !== "sandbox") throw new ServiceError(403, "wrong_mode", "A connected key cannot open a sandbox account");
      await trading.ensurePaper(wallet, body.tier as TierId, body.reset);
      reply.status(201);
      return { account: await trading.account({ wallet }) };
    });

    app.get(`${prefix}/account`, async (req, reply) => {
      const gate = await requireActor(req, reply, "read", "read");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      return { account: await trading.account(gate.actor) };
    });
    app.get(`${prefix}/positions`, async (req, reply) => {
      const gate = await requireActor(req, reply, "read", "read");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      return trading.positions(gate.actor);
    });
    app.get(`${prefix}/orders`, async (req, reply) => {
      const gate = await requireActor(req, reply, "read", "read");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      return trading.orders(gate.actor);
    });
    app.get(`${prefix}/fills`, async (req, reply) => {
      const gate = await requireActor(req, reply, "read", "read");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      return trading.fills(gate.actor);
    });

    app.post(`${prefix}/orders`, async (req, reply) => {
      const body = orderSchema.parse(req.body);
      const gate = await requireActor(req, reply, "write", "trade");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      const idem = headerOne(req.headers["idempotency-key"]);
      if (idem && gate.actor.key) {
        const hit = await trading.store.getIdem(gate.actor.key.id, idem);
        if (hit) return reply.status(hit.status).send(JSON.parse(hit.body));
      }
      try {
        const out = await trading.place(gate.actor, body, idem);
        governor.recordSuccess(gate.id);
        if (idem && gate.actor.key) await trading.store.saveIdem({ keyId: gate.actor.key.id, idemKey: idem, status: 201, body: JSON.stringify(out), createdAt: Date.now() });
        return reply.status(201).send(out);
      } catch (e) {
        if (e instanceof ServiceError && (e.status === 422 || e.status === 403)) governor.recordReject(gate.id);
        throw e;
      }
    });

    app.delete<{ Params: { id: string } }>(`${prefix}/orders/:id`, async (req, reply) => {
      const gate = await requireActor(req, reply, "write", "trade");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      return trading.cancel(gate.actor, req.params.id);
    });

    app.post(`${prefix}/positions/flatten`, async (req, reply) => {
      const gate = await requireActor(req, reply, "write", "trade");
      if (!gate.actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      governor.recordSuccess(gate.id);
      return trading.flatten(gate.actor);
    });


    if (opts.chat) {
      const chat = opts.chat;
      chat.backtestGate = (owner: string) => {
        const d = governor.check(owner, "backtest");
        if (!d.allowed) throw new ServiceError(429, "rate_limited", "Too many backtests this minute. Wait a moment.", { retryAfterSeconds: Math.max(1, Math.ceil(d.resetMs / 1000)) });
      };
      const chatActor = async (req: FastifyRequest, reply: FastifyReply) => {
        const actor = await actorOf(req);
        if (opts.auth && !actor) throw new ServiceError(401, "unauthorized", "Sign in to use chat backtesting");
        if (actor?.key && !allows(actor.key.scopes, "read")) throw new ServiceError(403, "insufficient_scope", "This key needs the read scope");
        const owner = actor?.wallet ?? actor?.key?.wallet ?? `ip:${req.ip}`;
        void reply;
        return { actor, owner };
      };
      const retryHeader = (reply: FastifyReply, e: unknown) => {
        if (e instanceof ServiceError && e.status === 429) {
          const secs = (e.detail as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
          if (secs) reply.header("Retry-After", secs);
        }
      };

      app.get(`${prefix}/sandbox/chat/status`, async (_req, reply) => {
        budget(reply, "public", "read");
        return chat.status();
      });

      app.get(`${prefix}/sandbox/chat/thread`, async (req, reply) => {
        const { actor, owner } = await chatActor(req, reply);
        budget(reply, owner, "read", actor?.key?.mode);
        if (!chat.enabled()) return { enabled: false, thread: null };
        return { enabled: true, thread: await chat.latest(owner, actor) };
      });

      app.get(`${prefix}/sandbox/chat/threads`, async (req, reply) => {
        const { actor, owner } = await chatActor(req, reply);
        budget(reply, owner, "read", actor?.key?.mode);
        if (!chat.enabled()) return { enabled: false, threads: [] };
        return { enabled: true, ...(await chat.list(owner)) };
      });

      app.get<{ Params: { id: string } }>(`${prefix}/sandbox/chat/threads/:id`, async (req, reply) => {
        const { actor, owner } = await chatActor(req, reply);
        budget(reply, owner, "read", actor?.key?.mode);
        return { thread: await chat.thread(owner, actor, req.params.id) };
      });

      app.patch<{ Params: { id: string } }>(`${prefix}/sandbox/chat/threads/:id`, async (req, reply) => {
        const { owner } = await chatActor(req, reply);
        const title = String((req.body as { title?: string } | undefined)?.title ?? "");
        return chat.rename(owner, req.params.id, title);
      });

      app.delete<{ Params: { id: string } }>(`${prefix}/sandbox/chat/threads/:id`, async (req, reply) => {
        const { owner } = await chatActor(req, reply);
        return chat.remove(owner, req.params.id);
      });

      app.post(`${prefix}/sandbox/chat`, async (req, reply) => {
        const body = chatBody.parse(req.body);
        try {
          chat.checkIp(req.ip);
          const { actor, owner } = await chatActor(req, reply);
          return await chat.send(owner, actor, body);
        } catch (e) {
          retryHeader(reply, e);
          throw e;
        }
      });
    }

    app.get(`${prefix}/sandbox/backtests`, async (req, reply) => {
      const actor = await actorOf(req);
      if (opts.auth && !actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      budget(reply, actor?.key?.id ?? actor?.wallet ?? `ip:${req.ip}`, "read", actor?.key?.mode);
      return trading.listBacktests(actor);
    });

    app.post(`${prefix}/sandbox/backtests`, async (req, reply) => {
      const body = backtestBody.parse(req.body);
      const actor = await actorOf(req);
      if (opts.auth && !actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      if (actor?.key && !allows(actor.key.scopes, "read")) throw new ServiceError(403, "insufficient_scope", "This key needs the read scope");
      budget(reply, actor?.key?.id ?? actor?.wallet ?? `ip:${req.ip}`, "backtest", actor?.key?.mode);
      const out = await trading.backtest(actor, body);
      return reply.status(201).send(out);
    });

    app.get<{ Params: { id: string } }>(`${prefix}/sandbox/backtests/:id`, async (req, reply) => {
      const actor = await actorOf(req);
      if (opts.auth && !actor) throw new ServiceError(401, "unauthorized", "Sign in or send an API key");
      budget(reply, actor?.key?.id ?? actor?.wallet ?? `ip:${req.ip}`, "read", actor?.key?.mode);
      return trading.getBacktest(actor, req.params.id);
    });
  }

  const mcp = async (req: FastifyRequest, reply: FastifyReply) => {
    const body = (req.body ?? {}) as { jsonrpc?: string; id?: unknown; method?: string; params?: { name?: string; arguments?: Record<string, unknown> } };
    if (body.jsonrpc !== "2.0" || typeof body.method !== "string") {
      return reply.status(400).send({ jsonrpc: "2.0", id: body.id ?? null, error: { code: -32600, message: "Invalid Request" } });
    }
    if (body.id === undefined || body.id === null) return reply.status(202).send();
    try {
      const token = tokenOf(req);
      let actor: TradingActor | undefined;
      if (token?.startsWith("gks_")) {
        const key = await trading.authenticate(token);
        if (!key) throw new ServiceError(401, "invalid_key", "Unknown or revoked API key");
        await trading.touch(key, req.ip);
        actor = { key, account: headerOne(req.headers["x-garuda-account"]) };
      }
      const result = await handleMcp(trading, actor, body, reply);
      return reply.type("application/json").send({ jsonrpc: "2.0", id: body.id, result });
    } catch (e) {
      const message = e instanceof ServiceError ? e.message : "Internal error";
      const code = e instanceof ServiceError && e.status === 401 ? -32001 : -32603;
      return reply.status(e instanceof ServiceError ? e.status : 500).send({ jsonrpc: "2.0", id: body.id, error: { code, message } });
    }
  };
  app.post("/mcp", mcp);
  app.post("/api/mcp", mcp);
  app.get("/mcp", async () => ({ name: "garuda", protocol: "mcp", transport: "streamable-http", post: "/api/mcp" }));
  app.get("/api/mcp", async () => ({ name: "garuda", protocol: "mcp", transport: "streamable-http", post: "/api/mcp" }));
}

function headerOne(v: string | string[] | undefined): string | undefined {
  const s = Array.isArray(v) ? v[0] : v;
  const t = s?.trim();
  return t ? t.slice(0, 128) : undefined;
}
