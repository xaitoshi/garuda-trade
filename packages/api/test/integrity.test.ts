import { describe, expect, it } from "vitest";
import { findIntegrity, type IntegrityFill } from "../src/index.js";
import { makeRig } from "./helpers.js";
import { WALLET_A, earn, fundedAccount, makePayoutRig } from "./payout-helpers.js";

const T = Date.UTC(2026, 11, 20), M = 60_000;
const fill = (challengeId: string, symbol: string, min: number, positionAfter: number, sec = 0): IntegrityFill => ({ challengeId, symbol, price: 100, positionAfter, ts: T + min * M + sec * 1000, seq: min * 100 + sec });
const accounts = [["a", "WalletAAAAAA"], ["b", "WalletAAAAAA"], ["c", "WalletCCCCCC"]].map(([id, wallet]) => ({ id: id!, wallet: wallet!, tier: "squire", stage: "evaluation" }));
const run = (fills: IntegrityFill[], links: { wallet: string; session: string; visitor: string }[] = []) => findIntegrity({ accounts, fills, links, now: T + 10_000 * M });
const types = (f: ReturnType<typeof run>) => f.map((x) => `${x.type}:${x.severity}`);

describe("integrity findings", () => {
  it("finds one wallet long and short the same market at the same time", () => {
    const f = run([fill("a", "SOL", 0, 10), fill("b", "SOL", 5, -10), fill("a", "SOL", 35, 0), fill("b", "SOL", 50, 0)]);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ type: "opposite", severity: "high", symbol: "SOL", accounts: ["a", "b"], overlapMs: 30 * M });
  });
  it("leaves normal trading alone: same side, one after the other, a brief overlap, other markets", () => {
    expect(run([fill("a", "SOL", 0, 10), fill("b", "SOL", 5, 10)])).toEqual([]);
    expect(run([fill("a", "SOL", 0, 10), fill("a", "SOL", 10, 0), fill("b", "SOL", 11, -10)])).toEqual([]);
    expect(run([fill("a", "SOL", 0, 10), fill("b", "SOL", 5, -10), fill("a", "SOL", 6, 0)])).toEqual([]);
    expect(run([fill("a", "SOL", 0, 10), fill("b", "GOLD", 5, -10)])).toEqual([]);
  });
  it("strangers on opposite sides are fine, unless it keeps happening within a minute", () => {
    expect(run([fill("a", "SOL", 0, 10), fill("c", "SOL", 5, -10)])).toEqual([]);
    const often = [0, 100, 200, 300].flatMap((m) => [fill("a", "SOL", m, 10), fill("c", "SOL", m, -10, 20), fill("a", "SOL", m + 30, 0), fill("c", "SOL", m + 30, 0, 5)]);
    expect(types(run(often))).toEqual(["mirror:high"]);
  });
  it("finds copied trades between strangers, not a trader copying their own accounts", () => {
    const pair = (x: string, y: string) => [0, 1, 2, 3, 4, 5].flatMap((k) => [fill(x, "SOL", k * 60, 10), fill(y, "SOL", k * 60, 5, 8), fill(x, "SOL", k * 60 + 30, 0), fill(y, "SOL", k * 60 + 30, 0, 9)]);
    expect(types(run(pair("a", "c")))).toEqual(["copy:medium"]);
    expect(run(pair("a", "b"))).toEqual([]);
  });
  it("treats two wallets in one browser tab as one person; a shared network is only a hint", () => {
    const hedge = [fill("a", "SOL", 0, 10), fill("c", "SOL", 5, -10)];
    const tab = [{ wallet: "WalletAAAAAA", session: "s1", visitor: "v1" }, { wallet: "WalletCCCCCC", session: "s1", visitor: "v1" }];
    expect(types(run(hedge, tab))).toEqual(["opposite:high", "linked:medium"]);
    expect(types(run(hedge, [tab[0]!, { ...tab[1]!, session: "s2" }]))).toEqual(["linked:low"]);
  });
});

describe("live guard", () => {
  it("refuses the opposite side on another account of the wallet, and lets positions be closed", async () => {
    const { svc } = makeRig();
    const wallet = "7xKpQeWm3nYk1vGd8sLh2bTr5cZa6uJf4pXo9wRi9fQa";
    const [a, b, other] = [await svc.create({ tier: "squire", wallet }), await svc.create({ tier: "squire", wallet }), await svc.create({ tier: "squire" })];
    const order = (id: string, side: "buy" | "sell", x: object = {}) => svc.placeOrder(id, { symbol: "SOL", side, size: 1, type: "market", ...x });
    expect((await order(a.id, "buy")).accepted).toBe(true);
    expect(await order(b.id, "sell")).toMatchObject({ accepted: false, reason: "opposite_on_other_account" });
    expect((await order(b.id, "buy")).accepted).toBe(true);
    expect((await order(b.id, "sell")).accepted).toBe(true); // closes, does not flip
    expect((await order(other.id, "sell")).accepted).toBe(true);
    expect((await order(a.id, "sell", { reduceOnly: true })).accepted).toBe(true);
    expect((await order(b.id, "sell")).accepted).toBe(true);
  });
});

describe("payout review", () => {
  const request = async (review?: (id: string, w: string) => Promise<string[]>) => {
    const rig = makePayoutRig({ payouts: { review } });
    const f = await fundedAccount(rig, WALLET_A, "squire");
    await earn(rig, f.id, { size: 40 });
    const p = await rig.payouts.request(f.id, { actorWallet: WALLET_A });
    return { p, rig };
  };
  it("a clean account is approved by itself, a flagged one waits for a person", async () => {
    expect((await request(async () => [])).p.status).toBe("approved");
    expect((await request(async () => ["Two accounts of one wallet held long and short SOL"])).p).toMatchObject({ status: "pending_approval", needsApproval: true });
  });
  it("waits for a person when the check itself fails", async () => {
    const { p, rig } = await request(async () => { throw new Error("db down"); });
    expect(p.status).toBe("pending_approval");
    expect(rig.errors[0]).toContain("db down");
  });
});
