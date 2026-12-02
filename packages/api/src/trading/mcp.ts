import type { FastifyReply, FastifyRequest } from "fastify";
import { allows, type KeyScope } from "./keys.js";
import type { TradingActor, TradingService } from "./service.js";
import { ServiceError } from "../service.js";
import { backtestBody } from "./schemas.js";

export const MCP_TOOLS = [
  { name: "get_rules", description: "Published Garuda challenge rules, including the pass rules and the API terms.", scope: "read" as const, inputSchema: { type: "object", properties: {} } },
  { name: "get_markets", description: "Markets a Garuda account can trade, with the Garuda leverage cap.", scope: "read" as const, inputSchema: { type: "object", properties: {} } },
  { name: "get_candles", description: "OHLCV for a symbol. Crypto history uses CoinGecko when configured; FX and recent bars use Phoenix.", scope: "read" as const, inputSchema: { type: "object", properties: { symbol: { type: "string" }, timeframe: { type: "string" }, startTime: { type: "number" }, endTime: { type: "number" } }, required: ["symbol", "timeframe", "startTime", "endTime"] } },
  { name: "run_backtest", description: "Run a rules-aware backtest. Sandbox only: it never places an order. Results approximate Phoenix fills.", scope: "read" as const, inputSchema: { type: "object", properties: { symbol: { type: "string" }, timeframe: { type: "string" }, from: { type: "number" }, to: { type: "number" }, tier: { type: "string" }, orders: { type: "array" }, template: { type: "object", description: "name: ma_cross | breakout | rsi. Optional: fast, slow, lookback, period, entryBelow, entryAbove, exitLevel, side (long|short|both), stopLossPct, takeProfitPct, notionalUsd." } }, required: ["symbol", "timeframe", "from", "to", "tier"] } },
  { name: "get_backtest", description: "Fetch a backtest result by id.", scope: "read" as const, inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
  { name: "get_account", description: "The sandbox paper account, or the challenge account bound to a connected key.", scope: "read" as const, inputSchema: { type: "object", properties: {} } },
  { name: "get_positions", description: "Open positions on the bound account.", scope: "read" as const, inputSchema: { type: "object", properties: {} } },
  { name: "get_orders", description: "Resting orders on the bound account.", scope: "read" as const, inputSchema: { type: "object", properties: {} } },
  { name: "get_fills", description: "Recent fills on the bound account.", scope: "read" as const, inputSchema: { type: "object", properties: {} } },
  { name: "place_order", description: "Place a market or limit order. A connected trade key places a real challenge order. A sandbox key paper-trades. Funded accounts are refused.", scope: "trade" as const, inputSchema: { type: "object", properties: { symbol: { type: "string" }, side: { type: "string" }, size: { type: "number" }, type: { type: "string" }, limitPrice: { type: "number" }, reduceOnly: { type: "boolean" } }, required: ["symbol", "side", "size", "type"] } },
  { name: "cancel_order", description: "Cancel a resting order.", scope: "trade" as const, inputSchema: { type: "object", properties: { orderId: { type: "string" } }, required: ["orderId"] } },
  { name: "flatten", description: "Close every open position with a reduce-only market order.", scope: "trade" as const, inputSchema: { type: "object", properties: {} } },
] as const;

export async function callTool(trading: TradingService, actor: TradingActor | undefined, name: string, args: Record<string, unknown>): Promise<unknown> {
  const tool = MCP_TOOLS.find((t) => t.name === name);
  if (!tool) throw new ServiceError(400, "unknown_tool", `Unknown tool ${name}`);
  if (tool.scope === "trade") {
    if (!actor?.key || !allows(actor.key.scopes, "trade" as KeyScope)) throw new ServiceError(403, "insufficient_scope", "This tool needs a key with the trade scope");
  }
  switch (name) {
    case "get_rules":
      return trading.rules();
    case "get_markets":
      return trading.markets();
    case "get_candles":
      return trading.history(String(args.symbol ?? ""), String(args.timeframe ?? "1h") as never, Number(args.startTime), Number(args.endTime));
    case "run_backtest":
    {
      const parsed = backtestBody.safeParse(args);
      if (!parsed.success) throw new ServiceError(400, "bad_request", parsed.error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; "));
      return trading.backtest(actor, parsed.data);
    }
    case "get_backtest":
      return trading.getBacktest(actor, String(args.id ?? ""));
    case "get_account":
      if (!actor) throw new ServiceError(401, "unauthorized", "Send the API key");
      return trading.account(actor);
    case "get_positions":
      if (!actor) throw new ServiceError(401, "unauthorized", "Send the API key");
      return trading.positions(actor);
    case "get_orders":
      if (!actor) throw new ServiceError(401, "unauthorized", "Send the API key");
      return trading.orders(actor);
    case "get_fills":
      if (!actor) throw new ServiceError(401, "unauthorized", "Send the API key");
      return trading.fills(actor);
    case "place_order":
      return trading.place(actor!, args as never);
    case "cancel_order":
      return trading.cancel(actor!, String(args.orderId ?? ""));
    case "flatten":
      return trading.flatten(actor!);
    default:
      throw new ServiceError(400, "unknown_tool", name);
  }
}

export async function handleMcp(trading: TradingService, actor: TradingActor | undefined, msg: { method?: string; id?: unknown; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string; clientInfo?: { name?: string } } }, reply: FastifyReply): Promise<unknown> {
  const id = msg.id ?? null;
  if (msg.method === "initialize") {
    reply.header("Mcp-Session-Id", `mcp_${Date.now().toString(36)}`);
    return { protocolVersion: msg.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: { listChanged: false } }, serverInfo: { name: "garuda", version: "1.0.0" } };
  }
  if (msg.method === "tools/list") {
    return { tools: MCP_TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })) };
  }
  if (msg.method === "ping") return {};
  if (msg.method === "tools/call") {
    try {
      const data = await callTool(trading, actor, String(msg.params?.name ?? ""), msg.params?.arguments ?? {});
      return { content: [{ type: "text", text: JSON.stringify(data) }], isError: false };
    } catch (e) {
      const message = e instanceof ServiceError ? `${e.code}: ${e.message}` : "tool_failed";
      return { content: [{ type: "text", text: message }], isError: true };
    }
  }
  void id;
  throw new ServiceError(400, "unknown_method", `Unsupported MCP method ${msg.method ?? ""}`);
}

export function mcpActorHeader(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  return header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
}
