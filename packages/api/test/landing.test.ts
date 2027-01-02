import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, stopEmbeddedPostgres } from "@garuda/db";
import { InMemoryJourneyStore, InMemoryTrafficStore, JourneyService, LANDING_BLOCKS, PgJourneyStore, buildApp, parseLandingBody, type JourneyStore, type LandingLayout } from "../src/index.js";
import { makeRig } from "./helpers.js";

afterAll(() => stopEmbeddedPostgres());
const NOW = Date.UTC(2027, 0, 2, 6);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15";
const ADMIN = "landing-admin-token-24-chars";

/** A beacon: times are seconds per block in page order, and the last of them is the deepest block. */
function beacon(session: string, id: string, times: number[], x: { seq?: number; layout?: LandingLayout; last?: string; gone?: boolean; next?: string; via?: string; ago?: number; returns?: number } = {}) {
  const names = LANDING_BLOCKS[x.layout ?? "pc"];
  return {
    session, now: NOW, events: [],
    landing: {
      id, seq: x.seq ?? 1, at: NOW - (x.ago ?? 60_000), layout: x.layout ?? "pc", blocks: names.map((n, i) => [n, times[i] ?? 0]), deep: times.length - 1,
      last: x.last ?? names[times.length - 1], gone: x.gone ?? true, returns: x.returns ?? 0, ...(x.next ? { next: x.next } : {}), ...(x.via ? { via: x.via } : {}),
    },
  };
}
const view = (t: InMemoryTrafficStore, sessionId: string, visitorHash: string, x: { wallet?: string; path?: string; ts?: number; source?: string } = {}) =>
  t.insert({ id: `${sessionId}${x.path ?? "/"}`, ts: x.ts ?? NOW - 61_000, event: "view", path: x.path ?? "/", referrerHost: x.source ?? null, utmSource: null, utmMedium: null, utmCampaign: null, device: "desktop", sessionId, visitorHash, wallet: x.wallet ?? null });
function rig() {
  const traffic = new InMemoryTrafficStore(), store = new InMemoryJourneyStore();
  let now = NOW;
  const svc = new JourneyService({ store, traffic, now: () => now });
  return { traffic, store, svc, send: (b: object) => svc.record(b, UA), at: (t: number) => { now = t; } };
}

describe("landing progress", () => {
  it("knows exactly the blocks of both pages, in their order", () => {
    const src = (f: string) => readFileSync(new URL(`../../web/src/worlds/fusion/${f}.tsx`, import.meta.url), "utf8");
    const ids = (s: string) => [...s.matchAll(/<section[^>]*\sid="(\w+)"/g)].map((m) => m[1]!);
    expect(ids(src("Landing"))).toEqual([...LANDING_BLOCKS.pc]);
    // Trials and Boss are components of their own, placed inside the phone page
    const phone = src("Pocket"), body = phone.slice(0, phone.indexOf("\nfunction ")).replace(/<Trials[^\n]*/, '<section id="knights">').replace(/<Boss[^\n]*/, '<section id="boss">');
    expect(ids(body)).toEqual([...LANDING_BLOCKS.phone]);
  });

  it("refuses anything that is not a visit", () => {
    const ok = beacon("session01", "visit-0001", [5, 3], { via: "me@mail.com Start", next: "/terminal/ch_1?x=2" });
    expect(parseLandingBody(JSON.stringify(ok), NOW)).toMatchObject({ sessionId: "session01", startedAt: NOW - 60_000, deep: 1, last: "prices", next: "/terminal/:id", via: "[email] Start" });
    const bad = (x: object) => parseLandingBody({ ...ok, landing: { ...ok.landing, ...x } }, NOW);
    expect(bad({})).not.toBeNull();
    for (const x of [{ blocks: [["hack", 1]] }, { blocks: [["top", 1], ["top", 2]] }, { blocks: [["top", 1e9], ["prices", 1]] }, { blocks: [] }, { deep: 8 }, { deep: -1 }, { last: "go" }, { last: "x" }, { layout: "tv" }, { seq: 0 }, { seq: 1.5 }, { id: "a b" }, { gone: 1 }, { returns: -1 }, { at: "now" }, { next: "x".repeat(300) }]) expect(bad(x), JSON.stringify(x)).toBeNull();
    expect(parseLandingBody({ ...ok, session: "x" }, NOW)).toBeNull();
    expect(parseLandingBody({ session: "session01", now: NOW, events: [] }, NOW)).toBeNull();
    expect(parseLandingBody("{bad", NOW)).toBeNull();
  });

  const store = async (s: JourneyStore) => {
    const put = (b: object) => s.saveLanding(parseLandingBody(b, NOW)!);
    await put(beacon("session01", "visit-0001", [5], { gone: false }));
    await put(beacon("session01", "visit-0001", [5, 4, 9], { seq: 3, returns: 1, via: "FAQ" }));
    await put(beacon("session01", "visit-0001", [5, 4], { seq: 2 })); // late
    await put(beacon("session01", "visit-0001", [5, 4, 9], { seq: 3 })); // repeated
    await put(beacon("session-xx", "visit-0001", [1, 1, 1, 1, 1], { seq: 9 })); // someone else's id
    await put(beacon("session01", "visit-0002", [2], { ago: 30_000, next: "/challenges" }));
    const rows = await s.landings(0);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ id: "visit-0001", sessionId: "session01", startedAt: NOW - 60_000, seq: 3, layout: "pc", deep: 2, last: "how", gone: true, next: null, via: "FAQ", returns: 1 });
    expect(rows[0]!.blocks.slice(0, 3)).toEqual([["top", 5], ["prices", 4], ["how", 9]]);
    expect(rows[1]).toMatchObject({ id: "visit-0002", next: "/challenges", via: null });
    expect(await s.landings(NOW - 40_000)).toHaveLength(1);
    await s.prune(NOW - 40_000);
    expect((await s.landings(0)).map((v) => v.id)).toEqual(["visit-0002"]);
  };
  it("keeps one row per visit in memory, whatever order the copies come in", () => store(new InMemoryJourneyStore()));
  it("keeps one row per visit in the database, whatever order the copies come in", async () => {
    const t = await createTestDb();
    try {
      await store(new PgJourneyStore(t.db));
    } finally {
      await t.close();
    }
  });

  it("counts people once: reached on any visit, left on the latest", async () => {
    const r = rig();
    await view(r.traffic, "session-a1", "phone-a", { source: "x.com" });
    await view(r.traffic, "session-a2", "laptop-a", { wallet: "WalletA" });
    await view(r.traffic, "session-a3", "phone-a", { wallet: "WalletA" });
    await view(r.traffic, "session-b1", "other");
    await r.send(beacon("session-a1", "visit-a1", [10, 5, 5, 5, 5], { ago: 50_000 }));
    await r.send(beacon("session-a2", "visit-a2", [4, 2], { ago: 40_000 }));
    await r.send(beacon("session-a3", "visit-a3", [6, 8], { ago: 30_000, layout: "phone", next: "/challenges", via: "Start your challenge" }));
    await r.send(beacon("session-b1", "visit-b1", [3], { ago: 20_000 }));
    const d = await r.svc.landing("7d", "all");
    expect(d.totals).toEqual({ people: 2, visits: 4, medianSeconds: 27, left: 1, wentOn: 1, here: 0 });
    const by = Object.fromEntries(d.blocks.map((b) => [b.key, b]));
    expect(d.blocks.map((b) => b.key)).toEqual(["top", "prices", "how", "steps", "knights", "boss", "payouts", "faq", "go"]);
    expect(by.top).toMatchObject({ reached: 2, reachedPct: 100, left: 1, wentOn: 0, medianSeconds: 12 });
    expect(by.how).toMatchObject({ reached: 1, reachedPct: 50, left: 0, wentOn: 1, medianSeconds: 13 });
    expect(by.boss).toMatchObject({ reached: 1, left: 0 });
    expect(by.faq!.reached).toBe(0);
    expect(by.steps!.label).toBe("Steps (phone)");
    expect(d.next).toEqual([{ path: "/challenges", people: 1 }]);
    expect(d.people.map((p) => p.visits)).toEqual([3, 1]);
    expect(d.people[0]).toMatchObject({ deepest: "The boss", reached: 5, of: 8, seconds: 50, source: "x.com", exit: { kind: "next", block: "how", path: "/challenges", via: "Start your challenge" } });

    const phone = await r.svc.landing("7d", "phone");
    expect(phone.totals).toMatchObject({ people: 1, visits: 1 });
    expect(phone.blocks.map((b) => b.key)).toEqual([...LANDING_BLOCKS.phone]);

    const key = createHash("sha256").update("WalletA").digest("hex").slice(0, 8);
    expect((await r.svc.landing("7d", "all", key)).people).toMatchObject([{ visits: 3, traders: [key] }]);
    expect((await r.svc.landing("7d", "all", "00000000")).people).toEqual([]);
    expect(JSON.stringify(d)).not.toMatch(/WalletA|session-a|phone-a/);
  });

  it("tells left, went on and still here apart", async () => {
    const r = rig();
    const exit = async () => (await r.svc.landing("7d", "all")).people[0]!.exit;
    await view(r.traffic, "session01", "me");
    await r.send(beacon("session01", "visit-0001", [5, 5], { gone: false }));
    expect(await exit()).toMatchObject({ kind: "here", label: "Markets" });
    r.at(NOW + 10 * 60_000); // the tab was killed without a word
    expect(await exit()).toMatchObject({ kind: "left", label: "Markets" });
    r.at(NOW);
    await r.send(beacon("session01", "visit-0001", [5, 9], { seq: 2 }));
    expect(await exit()).toMatchObject({ kind: "left" });
    await r.send(beacon("session01", "visit-0001", [5, 9, 1], { seq: 3, gone: false, returns: 1 })); // came back
    expect(await exit()).toMatchObject({ kind: "here", label: "How it works" });
    await r.send(beacon("session01", "visit-0001", [5, 9, 2], { seq: 4, returns: 1 }));
    await view(r.traffic, "session01", "me", { path: "/terminal", ts: NOW + 2_000 }); // a full page load
    r.at(NOW + 5_000);
    expect(await exit()).toMatchObject({ kind: "next", path: "/terminal", label: "How it works" });
    const j = await r.svc.record({ session: "session01", now: NOW, events: [{ kind: "page", visit: 1, path: "/", at: NOW }] }, UA);
    expect(j).toBe(1);
    expect((await r.svc.report("7d")).journeys[0]!.landing).toMatchObject({ deepest: "How it works", reached: 3, of: 8, seconds: 16, returns: 1, exit: { kind: "next" } });
  });

  it("takes beacons publicly without ever failing, drops bots, and shows the report only to the admin", async () => {
    const r = rig(), app = buildApp({ service: makeRig().svc, adminToken: ADMIN, journeys: r.svc });
    const post = async (payload: unknown, ua = UA) => (await app.inject({ method: "POST", url: "/track/journey", headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": ua }, payload: JSON.stringify(payload) })).statusCode;
    expect(await post(beacon("session01", "visit-0001", [5, 5]))).toBe(204);
    expect(await post(beacon("session01", "visit-0001", [5, 5, 5], { seq: 2 }))).toBe(204);
    expect(await post(beacon("session02", "visit-0002", [5]), "HeadlessChrome/120 something")).toBe(204);
    expect(await post({ session: "session03", now: NOW, events: [], landing: { id: 5 } })).toBe(204);
    expect((await app.inject({ url: "/admin/landing" })).statusCode).toBeGreaterThanOrEqual(401);
    const get = (q: string) => app.inject({ url: `/admin/landing${q}`, headers: { authorization: `Bearer ${ADMIN}` } });
    expect((await get("?range=30d&layout=pc")).json()).toMatchObject({ layout: "pc", days: 30, totals: { people: 1, visits: 1 } });
    for (const q of ["?range=1y", "?layout=tv", "?trader=WalletA"]) expect((await get(q)).statusCode).toBe(400);
    await app.close();
  });
});
