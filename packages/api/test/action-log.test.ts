import { describe, expect, it } from "vitest";
import { InMemoryActionStore, buildApp, pickDetail } from "../src/index.js";
import { makeRig } from "./helpers.js";

describe("action log", () => {
  it("keeps orders, accepted and refused, with the reason", async () => {
    const rig = makeRig(), store = new InMemoryActionStore();
    const app = buildApp({ service: rig.svc, actions: store });
    const ch = await rig.svc.create({ tier: "squire" });
    const send = (body: object) => app.inject({ method: "POST", url: `/challenges/${ch.id}/orders`, payload: body });
    await send({ symbol: "SOL", side: "buy", size: 1, type: "market" });
    await send({ symbol: "NOPE", side: "buy", size: 1, type: "market" });
    await app.inject({ url: `/challenges/${ch.id}` });
    await app.inject({ method: "POST", url: "/challenges/missing/orders", payload: { symbol: "SOL", side: "buy", size: 1, type: "market" } });
    expect(store.rows.map((r) => [r.action, r.target === ch.id, r.ok])).toEqual([["POST /challenges/:id/orders", true, true], ["POST /challenges/:id/orders", true, false], ["POST /challenges/:id/orders", false, false]]);
    expect(store.rows[0]!.detail).toEqual({ symbol: "SOL", side: "buy", type: "market", size: 1 });
    expect(store.rows[1]!.reason).toBeTruthy();
    expect(store.rows[2]!.status).toBe(404);
    await app.close();
  });
  it("never keeps a field that is not on the list", () => {
    expect(pickDetail({ symbol: "SOL", signature: "abc", accessToken: "t", email: "a@b.c", text: "hello", nested: { size: 1 } })).toEqual({ symbol: "SOL" });
    expect(pickDetail({ email: "a@b.c" })).toBeNull();
    expect(pickDetail("raw")).toBeNull();
  });
  it("a store that fails does not fail the request", async () => {
    const rig = makeRig(), errors: unknown[] = [];
    const app = buildApp({ service: rig.svc, actions: { insert: async () => { throw new Error("db down"); }, prune: async () => 0 }, onActionLogError: (e) => errors.push(e) });
    expect((await app.inject({ method: "POST", url: "/challenges", payload: { tier: "demo" } })).statusCode).toBeLessThan(300);
    expect(errors).toHaveLength(1);
    await app.close();
  });
});
