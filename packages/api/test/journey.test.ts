import { afterAll, describe, expect, it } from "vitest";
import { createTestDb, stopEmbeddedPostgres } from "@garuda/db";
import { InMemoryJourneyStore, InMemoryTrafficStore, JourneyService, PgJourneyStore, buildApp, isBotUserAgent, parseJourneyBody } from "../src/index.js";
import { makeRig } from "./helpers.js";

afterAll(() => stopEmbeddedPostgres());
const NOW = Date.UTC(2026, 11, 28, 6);
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15";
const ADMIN = "journey-admin-token-24-chars";
const ev = (kind: string, visit: number, path: string, ago: number, x: object = {}) => ({ kind, visit, path, at: NOW - ago, ...x });
const body = (session: string, events: object[]) => ({ session, now: NOW, events });

const buyer = [
  ev("page", 1, "/", 60_000), ev("stop", 1, "/", 50_000, { target: "How it works", seconds: 9 }), ev("leave", 1, "/", 45_000, { seconds: 15, depth: 70 }),
  ev("page", 2, "/challenges", 45_000), ev("step", 2, "/challenges", 40_000, { target: "signin_open" }), ev("step", 2, "/challenges", 35_000, { target: "signin_done" }),
  ev("step", 2, "/challenges", 30_000, { target: "pay_card", detail: "squire" }), ev("step", 2, "/challenges", 29_000, { target: "card_window" }),
  ev("step", 2, "/challenges", 10_000, { target: "usdc_arrived" }), ev("step", 2, "/challenges", 5_000, { target: "paid", detail: "squire" }),
  ev("leave", 2, "/challenges", 4_000, { seconds: 20, depth: 40 }), ev("leave", 2, "/challenges", 1_000, { seconds: 40, depth: 60 }),
];

describe("visitor journeys", () => {
  it("drops junk and strips personal data even when the browser sends it", () => {
    const out = parseJourneyBody(body("session01", [
      ev("click", 1, "/barracks/ch_123?x=1", 0, { target: "me@mail.com 5oLx..oWMT Buy" }), ev("step", 1, "/", 0, { target: "made_up" }),
      ev("click", 1, "/admin", 0, { target: "x" }), ev("click", 1, "/", 0), ev("page", 1, "/", 9e9),
    ]), NOW);
    expect(out.map((e) => [e.kind, e.path, e.target])).toEqual([["click", "/barracks/:id", "[email] [wallet] Buy"], ["page", "/", null]]);
    expect(out[1]!.ts).toBe(NOW - 30 * 60_000);
    expect(parseJourneyBody("{bad", NOW)).toEqual([]);
    expect(parseJourneyBody(body("x", []), NOW)).toEqual([]);
  });

  it("builds the funnel, page times, stops, reasons and the full path", async () => {
    const svc = new JourneyService({ store: new InMemoryJourneyStore(), traffic: new InMemoryTrafficStore(), now: () => NOW });
    await svc.record(body("session-buyer", buyer), UA);
    await svc.record(body("session-bounce", [ev("page", 1, "/", 9_000), ev("leave", 1, "/", 5_000, { seconds: 4, depth: 20 })]), UA);
    await svc.record(body("session-failed", [ev("page", 1, "/challenges", 9_000), ev("step", 1, "/challenges", 8_000, { target: "pay_usdc" }), ev("step", 1, "/challenges", 7_000, { target: "pay_failed", detail: "not enough USDC" })]), UA);
    expect(await svc.record(body("session-bot0", buyer), "curl/8.0 something")).toBe(0);
    const r = await svc.report("7d");
    expect(r.funnel.map((f) => f.people)).toEqual([3, 2, 2, 2, 2, 1]);
    expect(r.cardFunnel.map((f) => f.people)).toEqual([1, 1, 1, 1]);
    expect(r.failures).toEqual([{ reason: "not enough USDC", people: 1 }]);
    expect(r.totals).toMatchObject({ people: 3, sessions: 3, bouncePct: 33, paid: 1 });
    expect(r.stops).toEqual([{ path: "/", section: "How it works", people: 1, medianSeconds: 9 }]);
    const j = r.journeys.find((x) => x.paid)!;
    expect(j).toMatchObject({ seconds: 55, lastPath: "/challenges", signedIn: true });
    expect(j.events[0]).toEqual({ at: 0, kind: "page", path: "/" });
    expect(JSON.stringify(r)).not.toContain("session-buyer");
  });

  it("counts a person once, however many times they come back", async () => {
    const traffic = new InMemoryTrafficStore();
    const view = (id: string, sessionId: string, visitorHash: string, wallet: string | null) =>
      traffic.insert({ id, ts: NOW - 60_000, event: "view", path: "/challenges", referrerHost: null, utmSource: null, utmMedium: null, utmCampaign: null, device: "mobile", sessionId, visitorHash, wallet });
    await view("1", "session-a1", "phone", null);
    await view("2", "session-a2", "phone", "WalletA");
    await view("3", "session-a3", "laptop", "WalletA"); // another device, the same wallet
    await view("4", "session-b1", "other", null);
    const svc = new JourneyService({ store: new InMemoryJourneyStore(), traffic, now: () => NOW });
    for (const s of ["session-a1", "session-a2", "session-a3", "session-b1"]) await svc.record(body(s, [ev("page", 1, "/challenges", 9_000), ev("step", 1, "/challenges", 5_000, { target: "pay_usdc" })]), UA);
    const r = await svc.report("7d");
    expect(r.totals).toMatchObject({ people: 2, sessions: 4 });
    expect(r.funnel.map((f) => f.people)).toEqual([2, 2, 2, 2, 2, 0]);
    expect(r.pages[0]).toMatchObject({ path: "/challenges", people: 2 });
  });

  it("round-trips through the database and prunes", async () => {
    const t = await createTestDb();
    try {
      const store = new PgJourneyStore(t.db);
      await store.insert(parseJourneyBody(body("session01", buyer), NOW));
      const rows = await store.since(0);
      expect(rows).toHaveLength(buyer.length);
      expect(rows.at(-1)).toMatchObject({ kind: "leave", seconds: 40, depth: 60, visit: 2 });
      expect(await store.prune(NOW + 1)).toBe(buyer.length);
    } finally {
      await t.close();
    }
  });

  it("accepts the beacon publicly and keeps the report behind the admin token", async () => {
    const rig = makeRig();
    const app = buildApp({ service: rig.svc, adminToken: ADMIN, journeys: new JourneyService({ store: new InMemoryJourneyStore(), traffic: new InMemoryTrafficStore(), now: () => NOW }) });
    const post = await app.inject({ method: "POST", url: "/track/journey", headers: { "content-type": "text/plain;charset=UTF-8", "user-agent": UA }, payload: JSON.stringify(body("session01", buyer)) });
    expect(post.statusCode).toBe(204);
    expect((await app.inject({ url: "/admin/journeys" })).statusCode).toBeGreaterThanOrEqual(401);
    const ok = await app.inject({ url: "/admin/journeys?range=30d", headers: { authorization: `Bearer ${ADMIN}` } });
    expect(ok.json().totals.sessions).toBe(1);
    await app.close();
  });

  it("counts people in the Phantom and Telegram in-app browsers, but not their bots", () => {
    expect(isBotUserAgent("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Phantom/ios/25.1")).toBe(false);
    expect(isBotUserAgent("Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537.36 Telegram-Android/11.4")).toBe(false);
    for (const b of ["TelegramBot (like TwitterBot)", "Mozilla/5.0 (compatible; Discordbot/2.0)", "Slackbot-LinkExpanding 1.0", "Mozilla/5.0 PhantomJS/2.1.1"]) expect(isBotUserAgent(b)).toBe(true);
  });
});
