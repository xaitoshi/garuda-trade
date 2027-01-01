import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import { challengeCounts } from "../src/transparency.js";
import { breach, makeRig, passEvaluation } from "./helpers.js";

const ADMIN = "a".repeat(24);

describe("admin active challenge counts", () => {
  it("counts evaluation, non-demo, active, not archived accounts as active challenges", () => {
    const rows = [
      { tier: "squire", stage: "evaluation", status: "active", lifecycle: "active" },
      { tier: "knight", stage: "evaluation", status: "active", lifecycle: "active" },
      { tier: "squire", stage: "evaluation", status: "active", lifecycle: "archived" },
      { tier: "squire", stage: "evaluation", status: "passed", lifecycle: "active" },
      { tier: "knight", stage: "evaluation", status: "wounded", lifecycle: "active" },
      { tier: "squire", stage: "funded", status: "active", lifecycle: "active" },
      { tier: "squire", stage: "funded", status: "active", lifecycle: "dormant" },
      { tier: "squire", stage: "funded", status: "active", lifecycle: "archived" },
      { tier: "demo", stage: "evaluation", status: "active", lifecycle: "active" },
      { tier: "demo", stage: "evaluation", status: "wounded", lifecycle: "active" },
    ] as const;
    expect(challengeCounts([...rows])).toEqual({
      active: 2,
      activeByTier: { pixel_knight: 0, squire: 1, knight: 1, paladin: 0, ascended: 0 },
      passed: 1,
      failed: 1,
      fundedActive: 2,
      demoActive: 1,
    });
    expect(challengeCounts([])).toEqual({ active: 0, activeByTier: { pixel_knight: 0, squire: 0, knight: 0, paladin: 0, ascended: 0 }, passed: 0, failed: 0, fundedActive: 0, demoActive: 0 });
  });

  it("GET /admin/overview returns the challenge counts and needs admin auth", async () => {
    const rig = makeRig();
    await rig.svc.create({ tier: "squire", wallet: "wallet-a", knight: "A" });
    await rig.svc.create({ tier: "knight", wallet: "wallet-b", knight: "B" });
    await rig.svc.create({ tier: "demo", knight: "D" });
    const failed = await rig.svc.create({ tier: "squire", wallet: "wallet-c", knight: "C" });
    await breach(rig, failed.id);
    const passed = await rig.svc.create({ tier: "squire", wallet: "wallet-d", knight: "E" });
    await passEvaluation(rig, passed.id);

    const app = buildApp({ service: rig.svc, adminToken: ADMIN, rateLimits: false });
    expect((await app.inject({ method: "GET", url: "/admin/overview" })).statusCode).toBe(401);
    const res = await app.inject({ method: "GET", url: "/admin/overview", headers: { authorization: `Bearer ${ADMIN}` } });
    expect(res.statusCode).toBe(200);
    expect(res.json().challenges).toEqual({
      active: 2,
      activeByTier: { pixel_knight: 0, squire: 1, knight: 1, paladin: 0, ascended: 0 },
      passed: 1,
      failed: 1,
      fundedActive: 0,
      demoActive: 1,
    });
  });
});
