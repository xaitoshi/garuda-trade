import { describe, expect, it } from "vitest";
import { FUNDED_LIVE_MARKETS, WHITELIST, assetClassOf, leverageCap } from "@garuda/risk-engine";
import { buildApp } from "../src/index.js";
import { makeRig } from "./helpers.js";

const W = "WalletA1111111111111111111111111111111111111";
const COMPUTE = ["H100", "H200", "B200", "B300"] as const;
const PRE_IPO = ["OPENAI", "ANT", "DEEPSEEK", "DATABRICKS", "PERPLEXITY", "COGNITION", "CBRS", "UNITREE"] as const;
const PRE_IPO_CAP: Record<(typeof PRE_IPO)[number], number> = { OPENAI: 10, ANT: 10, DEEPSEEK: 3, DATABRICKS: 3, PERPLEXITY: 3, COGNITION: 3, CBRS: 10, UNITREE: 10 };

describe("Polymarket GPU compute markets", () => {
  it("are whitelisted as class compute at 3x and stay off the funded allowlist", () => {
    for (const s of COMPUTE) {
      expect(WHITELIST).toContain(s);
      expect(assetClassOf(s)).toBe("compute");
      expect(leverageCap(s)).toBe(3);
      expect(FUNDED_LIVE_MARKETS as readonly string[]).not.toContain(s);
    }
    expect([...FUNDED_LIVE_MARKETS]).toEqual(["EURUSD", "GBPUSD", "USDJPY"]);
    for (const s of PRE_IPO) {
      expect(WHITELIST).toContain(s);
      expect(assetClassOf(s)).toBe("pre_ipo");
      expect(leverageCap(s)).toBe(PRE_IPO_CAP[s]);
      expect(FUNDED_LIVE_MARKETS as readonly string[]).not.toContain(s);
    }
  });

  it("are listed by /rules for the picker, with their class", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, rateLimits: false });
    const rules = (await app.inject({ method: "GET", url: "/rules" })).json();
    for (const s of COMPUTE) expect(rules.markets).toContainEqual({ symbol: s, class: "compute", maxLeverage: 3, evalOnly: true });
    for (const s of PRE_IPO) expect(rules.markets).toContainEqual({ symbol: s, class: "pre_ipo", maxLeverage: PRE_IPO_CAP[s], evalOnly: true });
  });

  it("serve a book, mark and candles from the recorded compute books", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, rateLimits: false });
    for (const s of COMPUTE) {
      const b = (await app.inject({ method: "GET", url: `/markets/${s}?depth=5` })).json();
      expect(b).toMatchObject({ symbol: s, display: `${s}-PERP`, class: "compute", maxLeverage: 3, tradable: true });
      expect(b.bestBid).toBeLessThan(b.bestAsk);
      expect(b.mark).toBeGreaterThan(1);
      const c = (await app.inject({ method: "GET", url: `/markets/${s}/candles?tf=1h&limit=20` })).json();
      expect(c.candles).toHaveLength(20);
    }
    const openai = (await app.inject({ method: "GET", url: "/markets/OPENAI-USD?depth=5" })).json();
    expect(openai).toMatchObject({ symbol: "OPENAI", class: "pre_ipo", maxLeverage: 10, tradable: true });
  });

  it("fill on an evaluation account and reject 4x, dust size, and funded opens", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const snap = await rig.market.snapshot("H100");
    const size = 20;
    const ok = await rig.svc.placeOrder(c.id, { symbol: "H100", side: "buy", size, type: "market" });
    expect(ok.accepted, ok.reason).toBe(true);
    expect(ok.state.positions[0]).toMatchObject({ symbol: "H100", side: "long", leverageCap: 3 });

    const over = await rig.svc.placeOrder(c.id, { symbol: "H100", side: "buy", size: Math.ceil((4.2 * c.account.equity) / snap.markPrice), type: "market" });
    expect(over.accepted).toBe(false);
    expect(over.reason).toBe("leverage_cap_exceeded");

    const dust = await rig.svc.placeOrder(c.id, { symbol: "H100", side: "buy", size: 0.001, type: "market" });
    expect(dust).toMatchObject({ accepted: false, reason: "min_notional" });

    const fundedRig = makeRig();
    const funded = await fundedRig.svc.create({ tier: "knight", stage: "funded", wallet: W, knight: "Pip" });
    const blocked = await fundedRig.svc.placeOrder(funded.id, { symbol: "H100", side: "buy", size: 20, type: "market" });
    expect(blocked).toMatchObject({ accepted: false, reason: "eval_only_market" });

    const preRig = makeRig();
    const pre = await preRig.svc.create({ tier: "knight", wallet: W });
    const openAi = await preRig.market.snapshot("OPENAI");
    const filled = await preRig.svc.placeOrder(pre.id, { symbol: "OPENAI", side: "buy", size: 0.02, type: "market" });
    expect(filled.accepted, filled.reason).toBe(true);
    expect(filled.state.positions[0]).toMatchObject({ symbol: "OPENAI", leverageCap: 10 });
    const overPre = await preRig.svc.placeOrder(pre.id, { symbol: "OPENAI", side: "buy", size: Math.ceil((11 * pre.account.equity) / openAi.markPrice), type: "market" });
    expect(overPre.reason).toBe("leverage_cap_exceeded");
    const fundedPre = await fundedRig.svc.placeOrder(funded.id, { symbol: "OPENAI", side: "buy", size: 0.02, type: "market" });
    expect(fundedPre).toMatchObject({ accepted: false, reason: "eval_only_market" });
  });

  it("still fills SOL on the same evaluation account", async () => {
    const rig = makeRig();
    const c = await rig.svc.create({ tier: "knight", wallet: W });
    const ok = await rig.svc.placeOrder(c.id, { symbol: "SOL", side: "buy", size: 10, type: "market" });
    expect(ok.accepted, ok.reason).toBe(true);
  });
});
