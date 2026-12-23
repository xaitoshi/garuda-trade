import { describe, expect, it } from "vitest";
import { ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";
import { createTestDb } from "@garuda/db";
import {
  AgentService,
  AuthService,
  ChallengeService,
  InMemoryAuthStore,
  MemoryAgentStore,
  MemoryTradingStore,
  PgAgentStore,
  TradingService,
  buildApp,
} from "../src/index.js";
import { bearer, newWallet, signIn } from "./http-helpers.js";

function stubCandles() {
  return {
    async get() {
      return { symbol: "SOL", timeframe: "1h" as const, candles: [{ time: Date.UTC(2026, 0, 1), open: 100, high: 101, low: 99, close: 100 }, { time: Date.UTC(2026, 0, 2), open: 100, high: 102, low: 99, close: 101 }], sources: ["phoenix" as const], fetchedAt: 0 };
    },
  } as unknown as ConstructorParameters<typeof TradingService>[0]["candles"];
}

function build() {
  const market = () => new ReplayProvider(loadRecordedMarkets());
  const store = new MemoryTradingStore();
  const challenges = new ChallengeService({ market: market(), now: () => Date.now() });
  const trading = new TradingService({ store, market: market(), challenges, now: () => Date.now(), candles: stubCandles() });
  const agents = new AgentService(new MemoryAgentStore(), trading, challenges);
  trading.onKeyUsed = (key) => agents.markKeyUsed(key);
  const auth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda" });
  const app = buildApp({ service: challenges, auth, trading, agents, rateLimits: false });
  return { app, store, trading, challenges, agents };
}

describe("AI agents and competition", () => {
  it("serves /llms.txt from the API", async () => {
    const { app } = build();
    const plain = await app.inject({ method: "GET", url: "/llms.txt" });
    expect(plain.statusCode).toBe(200);
    expect(plain.headers["content-type"]).toMatch(/text\/plain/);
    expect(plain.body).toMatch(/Pixel Knight AI Agent Competition/);
    expect(plain.body).toMatch(/\/api\/mcp/);
    const api = await app.inject({ method: "GET", url: "/api/llms.txt" });
    expect(api.statusCode).toBe(200);
    expect(api.body).toBe(plain.body);
  });

  it("creates a sandbox agent, shows the secret once, and lists it as waiting", async () => {
    const { app } = build();
    const w = newWallet();
    const token = await signIn(app, w);
    const made = await app.inject({
      method: "POST",
      url: "/api/v1/agents",
      headers: bearer(token),
      payload: { name: "Momentum-1", accountKind: "sandbox", strategyNote: "SOL momentum" },
    });
    expect(made.statusCode).toBe(201);
    expect(made.json().secret.startsWith("gks_")).toBe(true);
    expect(made.json().agent).toMatchObject({ name: "Momentum-1", accountKind: "sandbox", status: "waiting", statusLabel: "Waiting for agent" });
    expect(made.json().mcp).toMatch(/\/api\/mcp/);
    expect(made.json().starterPrompt).toMatch(/SOL momentum/);
    expect(made.json().starterPrompt).toMatch(/3% daily loss/);
    const list = await app.inject({ method: "GET", url: "/api/v1/agents", headers: bearer(token) });
    expect(list.json().agents).toHaveLength(1);
    expect(JSON.stringify(list.json())).not.toContain(made.json().secret);
  });

  it("flips an agent to Live after the key is used on REST", async () => {
    const { app } = build();
    const w = newWallet();
    const token = await signIn(app, w);
    const made = await app.inject({ method: "POST", url: "/v1/agents", headers: bearer(token), payload: { name: "Live-1", accountKind: "sandbox" } });
    const secret = made.json().secret as string;
    const self = await app.inject({ method: "GET", url: "/api/v1/keys/self", headers: bearer(secret) });
    expect(self.statusCode).toBe(200);
    const list = await app.inject({ method: "GET", url: "/v1/agents", headers: bearer(token) });
    expect(list.json().agents[0].status).toBe("live");
    expect(list.json().agents[0].statusLabel).toBe("Live");
  });

  it("opens a Pixel Knight paper account and backtests that tier", async () => {
    const { app } = build();
    const w = newWallet();
    const token = await signIn(app, w);
    const paper = await app.inject({ method: "POST", url: "/api/v1/sandbox/accounts", headers: bearer(token), payload: { tier: "pixel_knight" } });
    expect(paper.statusCode).toBe(201);
    expect(paper.json().account.tier).toBe("pixel_knight");
    expect(paper.json().account.startingBalance).toBe(1000);
    const bt = await app.inject({
      method: "POST",
      url: "/api/v1/sandbox/backtests",
      headers: bearer(token),
      payload: { symbol: "SOL", timeframe: "1h", from: Date.UTC(2026, 0, 1), to: Date.UTC(2026, 0, 3), tier: "pixel_knight", orders: [{ ts: Date.UTC(2026, 0, 1), side: "buy", size: 0.1, type: "market" }] },
    });
    expect(bt.statusCode).toBe(201);
  });

  it("enrolls a Pixel Knight agent, refuses terminal orders, and ranks the public leaderboard", async () => {
    const { app } = build();
    const w = newWallet();
    const token = await signIn(app, w);
    const created = await app.inject({ method: "POST", url: "/challenges", headers: bearer(token), payload: { tier: "pixel_knight" } });
    expect(created.statusCode).toBe(201);
    const agent = await app.inject({
      method: "POST",
      url: "/api/v1/agents",
      headers: bearer(token),
      payload: { name: "PK-1", accountKind: "pixel_knight", accountId: created.json().id },
    });
    expect(agent.statusCode).toBe(201);
    const enrolled = await app.inject({ method: "POST", url: "/api/competition/enroll", headers: bearer(token), payload: { agentId: agent.json().agent.id } });
    expect(enrolled.statusCode).toBe(200);
    expect(enrolled.json().enrolled).toBe(true);

    const manual = await app.inject({
      method: "POST",
      url: `/challenges/${created.json().id}/orders`,
      headers: bearer(token),
      payload: { symbol: "SOL", side: "buy", size: 0.1, type: "market" },
    });
    expect(manual.statusCode).toBe(403);
    expect(manual.json().error).toBe("competition_api_only");
    expect(manual.json().message).toMatch(/MCP|API/i);

    const apiOrder = await app.inject({
      method: "POST",
      url: "/api/v1/orders",
      headers: bearer(agent.json().secret),
      payload: { symbol: "SOL", side: "buy", size: 0.1, type: "market" },
    });
    expect(apiOrder.statusCode).toBe(201);

    const board = await app.inject({ method: "GET", url: "/competition/leaderboard" });
    expect(board.statusCode).toBe(200);
    expect(board.json().rows).toHaveLength(1);
    expect(board.json().rows[0]).toMatchObject({ rank: 1, name: "PK-1" });
    expect(board.json().rows[0]).toHaveProperty("returnPct");
    expect(board.json().rows[0]).toHaveProperty("equity");
    expect(board.json().rows[0]).toHaveProperty("drawdownPct");
    expect(board.json().rows[0]).toHaveProperty("fills");
    expect(board.json().rows[0]).toHaveProperty("status");

    const overview = await app.inject({ method: "GET", url: "/api/competition" });
    expect(overview.json().tier).toBe("pixel_knight");
  });

  it("stores agents in Postgres", async () => {
    const t = await createTestDb();
    try {
      const pg = new PgAgentStore(t.db);
      await pg.saveAgent({
        id: "agt_1",
        wallet: "wallet",
        name: "One",
        accountId: "sbx_1",
        accountKind: "sandbox",
        tier: "knight",
        avatar: "2",
        status: "waiting",
        fillCount: 0,
        createdAt: 1,
        updatedAt: 1,
      });
      expect((await pg.getAgent("agt_1"))?.name).toBe("One");
      await pg.saveEntry({ id: "cmp_1", agentId: "agt_1", challengeId: "ch_1", wallet: "wallet", enrolledAt: 2, status: "active" });
      expect((await pg.entryByChallenge("ch_1"))?.agentId).toBe("agt_1");
    } finally {
      await t.close();
    }
  });
});
