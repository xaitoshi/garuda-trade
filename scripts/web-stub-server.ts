/**
 * Stub Garuda server for the web app and its screenshots: the real API, real risk engine and real purchase flow, but
 * with in-memory fakes where devnet would be (FakeKnights, FakeUsdc) and recorded Phoenix books that drift a little
 * so charts and PnL move. No network, no keys, no money.
 *
 *   pnpm web:stub            serves on :3000 (PORT to change); the web dev server proxies /api to it
 *
 * Extra routes that exist ONLY here (they bypass payment and move the market, so the real server never has them):
 *   POST /dev/stub-pay  { orderId }                       registers a simulated USDC transfer for the quote
 *   POST /dev/seed      { wallet, scenario }              wounded | progress | passed | funded accounts for that wallet
 *   POST /dev/seed      { challengeId, scenario: "history" }  a few closed trades, for a fuller combat log
 *   POST /dev/level     { symbol, move }                    set one stub price offset (screens)
 */
import { randomBytes } from "node:crypto";
import {
  AuthService,
  ChallengeService,
  ClaimCodeService,
  InMemoryAuthStore,
  InMemoryChallengeStore,
  InMemoryClaimStore,
  InMemorySlotStore,
  InMemoryWaitlistStore,
  MemoryReferralStore,
  MemoryTradingStore,
  MemoryJournalStore,
  closedTradesOf,
  autoFlagsFor,
  MemoryAgentStore,
  AgentService,
  PayoutService,
  InMemoryPointsStore,
  PaymentRequiredProvider,
  PointsService,
  PurchaseService,
  ReferralService,
  SquireSale,
  TierWaitlist,
  TradingService,
  ChatService,
  MemoryChatStore,
  HeuristicChatLlm,
  chatConfigFromEnv,
  buildApp,
  pixelKnightSaleConfig,
  saleConfigFromEnv,
} from "@garuda/api";
import { FakeKnights, FakePayoutExecutor, FakeUsdc } from "@garuda/chain";
import { PollingFeed, ReplayProvider, loadRecordedMarkets } from "@garuda/market-data";
import { RiskWorker } from "@garuda/worker";

const port = Number(process.env.PORT ?? 3000);
/** Stub clock: a wounded seed jumps it forward a day so the revive cooldown has passed (lets the screens revive for real). */
let skewMs = 0;
const market = new ReplayProvider(loadRecordedMarkets());
const knights = new FakeKnights();
const usdc = new FakeUsdc();
const points = new PointsService(new InMemoryPointsStore(), () => Date.now() + skewMs);
const service = new ChallengeService({
  onMilestone: (m) => points.creditMilestone(m).then(() => undefined),
  market,
  store: new InMemoryChallengeStore(),
  now: () => Date.now() + skewMs,
  requireWalletForDemo: true,
  knights,
  requirePayment: true,
  payments: new PaymentRequiredProvider(),
  // STUB_CLAIM=manual leaves the claim under review; the default opens the funded account on claim.
  ...(process.env.STUB_CLAIM === "manual" ? { fundedReview: "manual" as const } : {}),
});
const referrals = new ReferralService({ store: new MemoryReferralStore() });
const purchases = new PurchaseService({
  service,
  usdc,
  points,
  onFulfilled: async (o) => {
    await referrals.recordPurchase({ orderId: o.id, wallet: o.wallet, kind: o.kind, amountUsd: o.amountUsd });
  },
});
const trading = new TradingService({ store: new MemoryTradingStore(), market, challenges: service });
const journalStore = new MemoryJournalStore();
const agents = new AgentService(new MemoryAgentStore(), trading, service);
trading.onKeyUsed = (key) => agents.markKeyUsed(key);
const chat = new ChatService({
  trading,
  store: new MemoryChatStore(),
  config: { ...chatConfigFromEnv({}), enabled: true },
  llm: new HeuristicChatLlm(),
});
const launchOn = process.env.STUB_LAUNCH === "1";
const launch = launchOn
  ? (() => {
      const config = saleConfigFromEnv(process.env);
      const slots = new InMemorySlotStore();
      const checkout = process.env.STUB_CHECKOUT === "1";
      return {
        sale: new SquireSale(config, slots, checkout),
        pixelKnight: new SquireSale(pixelKnightSaleConfig(config), slots, checkout),
        waitlist: new TierWaitlist(new InMemoryWaitlistStore(), config.waitlistTiers),
      };
    })()
  : undefined;
const claimCodes = new ClaimCodeService(new InMemoryClaimStore(), service, () => Date.now() + skewMs);
const stubAuth = new AuthService({ store: new InMemoryAuthStore(), domain: "garuda", allowedOrigins: "*" });
// Payouts run for real through the service and ledger; only the USDC transfer is a fake (instant, no chain).
// Same skewed clock as the service, so a payout requested now counts toward the funded level up (rulebook 10A).
const payouts = new PayoutService({ service, executor: new FakePayoutExecutor({ name: "stub-treasury" }), now: () => Date.now() + skewMs });

const feed = new PollingFeed({ provider: market, intervalMs: 1000 });
const worker = new RiskWorker({ service, feed, onError: (e, ctx) => console.error(`[stub-worker] ${ctx}:`, e instanceof Error ? e.message : e) });
await worker.start();

const app = buildApp({
  service,
  purchases,
  payouts,
  trading,
  agents,
  chat,
  referrals,
  launch,
  claimCodes,
  points,
  logger: false,
  corsOrigins: process.env.GARUDA_CORS_ORIGIN ? process.env.GARUDA_CORS_ORIGIN.split(",") : undefined,
  // any origin: wallets (Phantom, Solflare) refuse a sign-in message whose domain is not the page's host, and the stub
  // is opened from localhost, a LAN address or a tunnel
  auth: stubAuth,
  journal: { store: journalStore },
  adminToken: process.env.GARUDA_ADMIN_TOKEN,
  health: () => ({
    storage: "memory",
    worker: worker.metrics().running,
    market: market.name,
    chain: process.env.STUB_CHAIN === "devnet"
      ? { cluster: "devnet", collection: "DevnetKnightCollection11111111111111111111", usdcMint: "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", treasury: "Treasury11111111111111111111111111111111111", solFaucet: "https://faucet.solana.com", usdcFaucet: "https://faucet.circle.com" }
      : "stub",
  }),
  metrics: () => worker.metrics(),
});

// ------------------------------------------------------------------ a little price motion
const SYMS = ["BTC", "ETH", "SOL"];
const level = new Map(SYMS.map((s) => [s, 0]));
if (process.env.STUB_STATIC !== "1") {
  setInterval(() => {
    for (const s of SYMS) {
      const cur = level.get(s)!;
      const next = cur * 0.96 + (Math.random() - 0.5) * 0.0014; // mean-reverting walk around the recording
      level.set(s, next);
      market.setMove(s, next);
    }
  }, 1500).unref();
}
const setLevel = (s: string, v: number) => {
  level.set(s, v);
  market.setMove(s, v);
};

// ------------------------------------------------------------------ stub-only routes
app.post<{ Body: { orderId?: string } }>("/dev/stub-pay", async (req, reply) => {
  const order = await purchases.get(String(req.body?.orderId ?? ""));
  const signature = randomBytes(64).toString("hex").slice(0, 88);
  usdc.addPayment({ signature, wallet: order.wallet, reference: order.reference, amountBaseUnits: BigInt(order.amountBaseUnits), at: Date.now() });
  return reply.send({ signature });
});

const paid = () => ({ orderId: `seed-${randomBytes(6).toString("hex")}`, ref: `seed-${randomBytes(4).toString("hex")}` });
const notional = async (symbol: string, usd: number) => Number((usd / (await market.snapshot(symbol)).markPrice).toFixed(3));

async function openLong(id: string, usd: number) {
  const r = await service.placeOrder(id, { symbol: "SOL", side: "buy", size: await notional("SOL", usd), type: "market" });
  if (!r.accepted) throw new Error(`seed order rejected: ${r.reason}`);
}

/** Localhost social: give the signed-in wallet one open SOL long so Attach live trade has something to pick. */
async function ensureOpenTrade(wallet: string) {
  const held = await service.store.list({ wallet });
  if (held.some((c) => c.tier !== "demo" && [...c.account.positions.values()].some((p) => Math.abs(p.size) > 0))) return;
  const existing = held.find((c) => c.tier !== "demo" && c.risk.status === "active");
  const account = existing ?? (await service.create({ tier: "knight", wallet, knight: "Lady Ember" }, { paid: paid() }));
  await openLong(account.id, 2500);
}

/** Stub journal: realistic closed trades so every journal surface can be previewed without a live book. */
async function ensureJournal(wallet: string) {
  const held = await service.store.list({ wallet });
  if (held.some((c) => c.account.fills.some((f) => f.closedSize > 0))) return;
  const existing = held.find((c) => c.tier !== "demo" && c.risk.status === "active");
  const account = existing ?? (await service.create({ tier: "knight", wallet, knight: "Lady Ember" }, { paid: paid() }));
  const trade = async (symbol: string, usd: number, move: number, side: "buy" | "sell", stop: boolean) => {
    const size = await notional(symbol, usd);
    const mark = (await market.snapshot(symbol)).markPrice;
    const stopLoss = stop ? +(side === "buy" ? mark * 0.985 : mark * 1.015).toFixed(symbol === "BTC" ? 1 : 2) : undefined;
    const opened = await service.placeOrder(account.id, { symbol, side, size, type: "market", ...(stopLoss ? { stopLoss } : {}) });
    if (!opened.accepted) throw new Error(`journal seed open rejected: ${opened.reason}`);
    setLevel(symbol, (level.get(symbol) ?? 0) + move);
    await service.tick(account.id);
    const closed = await service.placeOrder(account.id, { symbol, side: side === "buy" ? "sell" : "buy", size, type: "market", reduceOnly: true });
    if (!closed.accepted) throw new Error(`journal seed close rejected: ${closed.reason}`);
    setLevel(symbol, 0);
  };
  await trade("SOL", 1800, 0.014, "buy", true);
  skewMs += 24 * 3_600_000;
  await trade("ETH", 2200, -0.012, "buy", false);
  skewMs += 4 * 60_000;
  await trade("SOL", 3600, -0.008, "buy", false);
  skewMs += 24 * 3_600_000;
  await trade("BTC", 2800, 0.006, "sell", true);
  skewMs += 24 * 3_600_000;
  await trade("SOL", 1500, 0.009, "buy", true);
  skewMs += 24 * 3_600_000;
  await trade("ETH", 1600, -0.007, "sell", true);
  for (const s of SYMS) setLevel(s, 0);
  const ch = (await service.store.get(account.id))!;
  const trades = closedTradesOf(ch);
  const flags = autoFlagsFor(trades);
  const tag = async (i: number, setup: string[], thesis: string, note: string) => {
    const t = trades[i];
    if (!t) return;
    const now = Date.now() + skewMs;
    await journalStore.upsert({
      id: `jnl_stub_${i}`,
      wallet,
      challengeId: t.challengeId,
      tradeRef: t.tradeRef,
      symbol: t.symbol,
      side: t.side,
      entryPrice: t.entryPrice,
      exitPrice: t.exitPrice,
      size: t.size,
      realizedPnl: t.realizedPnl,
      openedAt: t.openedAt,
      closedAt: t.closedAt,
      thesis,
      setupTags: setup,
      mistakeTags: [],
      autoFlags: flags.get(t.tradeRef) ?? [],
      note,
      createdAt: now,
      updatedAt: now,
    });
  };
  await tag(0, ["Breakout"], "SOL reclaimed the open.", "Held to the first target.");
  await tag(1, ["Impulse"], "Chased ETH without a stop.", "No SL. Cut it late.");
  await tag(3, ["Trend"], "BTC fade with a stop.", "Trend held.");
}

app.addHook("preHandler", async (req) => {
  const path = req.url.split("?")[0] ?? "";
  const socialHit = req.method === "GET" && (path === "/social/me/attachable" || path === "/social/me" || path.startsWith("/social/profiles/"));
  const journalHit = path === "/journal" || path.startsWith("/journal/");
  if (!socialHit && !journalHit) return;
  const header = req.headers.authorization;
  const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
  const session = token ? await stubAuth.authenticate(token).catch(() => undefined) : undefined;
  if (!session?.wallet) return;
  if (socialHit) await ensureOpenTrade(session.wallet);
  if (journalHit) await ensureJournal(session.wallet);
});

// Move one symbol's stub price (fraction of the recording, e.g. 0.01 = +1%). Screens only; the stub has no real market.
app.post<{ Body: { symbol?: string; move?: number } }>("/dev/level", async (req, reply) => {
  const { symbol, move } = req.body ?? {};
  if (!symbol || !SYMS.includes(symbol) || typeof move !== "number") return reply.code(400).send({ error: "symbol and move required" });
  setLevel(symbol, move);
  return reply.send({ ok: true });
});

app.post<{ Body: { wallet?: string; challengeId?: string; scenario?: string } }>("/dev/seed", async (req, reply) => {
  const { wallet, challengeId, scenario } = req.body ?? {};
  if (scenario === "journal" && wallet) {
    await ensureJournal(wallet);
    return reply.send({ ok: true });
  }
  if (scenario === "history" && challengeId) {
    const trade = async (symbol: string, usd: number, move: number, side: "buy" | "sell") => {
      const size = await notional(symbol, usd);
      await service.placeOrder(challengeId, { symbol, side, size, type: "market" });
      setLevel(symbol, level.get(symbol)! + move);
      await service.tick(challengeId);
      await service.placeOrder(challengeId, { symbol, side: side === "buy" ? "sell" : "buy", size, type: "market", reduceOnly: true });
    };
    // One trade per UTC day of similar size, so the best-day rule holds for payouts on a funded account.
    await trade("SOL", 1500, 0.012, "buy");
    skewMs += 24 * 3_600_000;
    await trade("ETH", 2600, 0.006, "buy");
    skewMs += 24 * 3_600_000;
    await trade("BTC", 3600, -0.004, "sell");
    for (const s of SYMS) setLevel(s, 0);
    return reply.send({ ok: true });
  }
  if (scenario === "backtests") {
    if (!wallet) return reply.code(400).send({ error: "wallet required" });
    await trading.ensurePaper(wallet, "squire");
    const save = (id: string, symbol: string, kind: string, pnl: number, ago: number) => trading.store.saveBacktest({
      id,
      owner: wallet,
      createdAt: Date.now() - ago,
      request: JSON.stringify({ symbol, timeframe: "1h", tier: "squire", template: { name: kind, stopLossPct: 2, takeProfitPct: 4 } }),
      result: JSON.stringify({
        passed: pnl > 0,
        status: pnl > 0 ? "passed" : "failed",
        summary: pnl > 0 ? "The closed profit cleared 10% with a flat book." : "The drawdown rule failed before the target.",
        endingBalance: 5000 + pnl,
        startingBalance: 5000,
        funding: "unavailable",
        fillModel: { caveat: "Results approximate real Phoenix fills.", spreadBps: 2, slippageBps: 1, takerFeeRate: 0.00035, makerFeeRate: 0.00005 },
        rules: [{ id: "profit_target", label: "10% closed profit", passed: pnl > 0, detail: "Shown from the saved backtest." }],
        equityCurve: [0, 1, 2, 3, 4, 5].map((i) => ({ time: Date.now() - (6 - i) * 3_600_000, equity: 5000 + pnl * (i / 5), balance: 5000 })),
        trades: [{ ts: Date.now() - ago, side: "buy", size: 0.25, price: 100, fee: 1.2, realizedPnl: pnl, reason: "signal" }],
        stats: { startingBalance: 5000, endingBalance: 5000 + pnl, pnl, pnlPct: Math.round((pnl / 5000) * 10000) / 100, roundTrips: 3, wins: pnl > 0 ? 2 : 1, losses: 1, winRate: pnl > 0 ? 0.667 : 0.333, fills: 6, fees: 12, maxDrawdown: 40, maxDrawdownPct: 0.8, funding: "unavailable", openPosition: false },
      }),
    });
    await save("bt_screen_btc", "BTC", "rsi", 320.5, 86_400_000);
    await save("bt_screen_eth", "ETH", "ma_cross", -48.2, 3_600_000);
    return reply.send({ ok: true });
  }
  if (!wallet) return reply.code(400).send({ error: "wallet required" });
  if (scenario === "points") {
    // Screens only: a points balance without buying (a stub adjustment row).
    const pts = Number((req.body as { points?: number }).points ?? 1240);
    await points.credit({ wallet, reason: "admin", points: pts, ref: "stub", key: "stub:" + wallet + ":" + Date.now() });
    return reply.send({ ok: true, balance: (await points.balance(wallet)).balance });
  }
  if (scenario === "points-bonus") {
    await points.credit({ wallet, reason: "pass", points: 975, ref: "stub", key: "stub-pass:" + wallet + ":" + Date.now() });
    return reply.send({ ok: true });
  }
  if (scenario === "wounded") {
    const c = await service.create({ tier: "squire", wallet, knight: "Sir Pudding" }, { paid: paid() });
    await openLong(c.id, 9000);
    setLevel("SOL", -0.1);
    const st = await service.tick(c.id);
    setLevel("SOL", 0);
    skewMs += 25 * 3_600_000; // revive has a 24h cooldown after the breach
    return reply.send({ id: c.id, status: st.status });
  }
  if (scenario === "progress" || scenario === "passed" || scenario === "funded" || scenario === "review") {
    // Path to Funded: one closed winning SOL trade per UTC day (the stub clock jumps a day between them).
    const c = await service.create({ tier: "knight", wallet, knight: "Lady Ember" }, { paid: paid() });
    const days = scenario === "progress" ? 2 : 10;
    let st = await service.getState(c.id, { refresh: false });
    for (let d = 0; d < days && st.status === "active"; d++) {
      if (d > 0) skewMs += 24 * 3_600_000;
      const size = await notional("SOL", 40000);
      await service.placeOrder(c.id, { symbol: "SOL", side: "buy", size, type: "market" });
      setLevel("SOL", 0.0072);
      st = (await service.placeOrder(c.id, { symbol: "SOL", side: "sell", size, type: "market", reduceOnly: true })).state;
      setLevel("SOL", 0);
    }
    if (scenario === "progress") await openLong(c.id, 6000); // an open position: shows the "flat" requirement unmet
    if ((scenario === "funded" || scenario === "review") && st.status === "passed") st = await service.claimFunded(c.id, { actorWallet: wallet });
    return reply.send({ id: c.id, status: st.status, fundedId: st.pathToFunded?.claim?.fundedId });
  }
  return reply.code(400).send({ error: "unknown scenario" });
});

await app.listen({ port, host: "0.0.0.0" });
console.log(`[garuda-stub] http://localhost:${port}  (fake knights + fake USDC, recorded Phoenix books)`);
