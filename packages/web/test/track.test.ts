import { describe, expect, it } from "vitest";
import { createTracker, deviceBucket, isTracked, referrerHost, type Beacon, type TrackerEnv } from "../src/lib/track";

function rig(o: { referrer?: string; width?: number; storage?: "ok" | "throws" | "none"; sendThrows?: boolean } = {}) {
  const sent: { url: string; body: Beacon }[] = [];
  const mem = new Map<string, string>();
  let t = 1_000_000;
  const storage: TrackerEnv["storage"] =
    o.storage === "none"
      ? undefined
      : { getItem: (k) => (o.storage === "throws" ? (() => { throw new Error("denied"); })() : (mem.get(k) ?? null)), setItem: (k, v) => (o.storage === "throws" ? (() => { throw new Error("denied"); })() : void mem.set(k, v)) };
  let n = 0;
  const env: TrackerEnv = {
    url: "/api/track/pageview",
    width: () => o.width ?? 1440,
    referrer: () => o.referrer ?? "",
    host: () => "garuda.markets",
    storage,
    randomId: () => `sid${String(++n).padStart(8, "0")}`,
    send: (url, body) => {
      if (o.sendThrows) throw new Error("offline");
      sent.push({ url, body: JSON.parse(body) });
    },
    now: () => t,
  };
  return { sent, mem, tick: (ms: number) => void (t += ms), tracker: createTracker(env) };
}

describe("web beacon", () => {
  it("buckets the screen width", () => {
    expect([300, 639, 640, 1023, 1024, 2560].map(deviceBucket)).toEqual(["mobile", "mobile", "tablet", "tablet", "desktop", "desktop"]);
  });

  it("sends the path without a query string, the device and a session id", () => {
    const { sent, tracker } = rig({ width: 390 });
    tracker.view({ pathname: "/challenges", search: "?ref=ABC123&secret=1", wallet: null });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.url).toBe("/api/track/pageview");
    expect(sent[0]!.body).toEqual({ event: "view", path: "/challenges", session: "sid00000001", device: "mobile" });
    expect(JSON.stringify(sent[0]!.body)).not.toContain("secret");
    expect(JSON.stringify(sent[0]!.body)).not.toContain("ABC123");
  });

  it("carries utm values and the referrer host (only) on the entry view of a session", () => {
    const { sent, tracker, tick } = rig({ referrer: "https://www.t.co/abc?x=1" });
    tracker.view({ pathname: "/", search: "?utm_source=x&utm_medium=social&utm_campaign=launch&other=1", wallet: null });
    tick(5000);
    tracker.view({ pathname: "/challenges", search: "", wallet: null });
    expect(sent[0]!.body).toMatchObject({ referrer: "t.co", utm_source: "x", utm_medium: "social", utm_campaign: "launch" });
    expect(sent[1]!.body.referrer).toBeUndefined();
    expect(sent[1]!.body.utm_source).toBeUndefined();
    expect(sent[0]!.body.session).toBe(sent[1]!.body.session);
  });

  it("never sends our own site as the referrer", () => {
    expect(referrerHost("https://garuda.markets/x", "garuda.markets")).toBeUndefined();
    expect(referrerHost("https://www.garuda.markets/x", "garuda.markets")).toBeUndefined();
    expect(referrerHost("", "garuda.markets")).toBeUndefined();
    expect(referrerHost("not a url", "garuda.markets")).toBeUndefined();
    expect(referrerHost("https://news.ycombinator.com/item?id=1", "garuda.markets")).toBe("news.ycombinator.com");
  });

  it("counts every route change but not the same path twice in a second (strict mode)", () => {
    const { sent, tracker, tick } = rig();
    tracker.view({ pathname: "/", search: "", wallet: null });
    tracker.view({ pathname: "/", search: "", wallet: null });
    tick(100);
    tracker.view({ pathname: "/terminal", search: "", wallet: null });
    tick(2000);
    tracker.view({ pathname: "/", search: "", wallet: null });
    expect(sent.map((s) => s.body.path)).toEqual(["/", "/terminal", "/"]);
  });

  it("never tracks /admin", () => {
    const { sent, tracker } = rig();
    tracker.view({ pathname: "/admin", search: "", wallet: null });
    tracker.view({ pathname: "/admin/accounts/x", search: "", wallet: null });
    expect(sent).toHaveLength(0);
    expect(isTracked("/administrator")).toBe(true);
  });

  it("sends the wallet only when signed in; a later sign-in is one connect event, not a second view", () => {
    const { sent, tracker, tick } = rig();
    tracker.view({ pathname: "/", search: "", wallet: null });
    expect(sent[0]!.body.wallet).toBeUndefined();
    tick(3000);
    tracker.connect({ pathname: "/", search: "", wallet: "W1" });
    tracker.connect({ pathname: "/", search: "", wallet: "W1" });
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toMatchObject({ event: "connect", wallet: "W1", path: "/" });
    tracker.connect({ pathname: "/", search: "", wallet: null });
    expect(sent).toHaveLength(2);
  });

  it("a view that already carries the wallet needs no connect event", () => {
    const { sent, tracker } = rig();
    tracker.view({ pathname: "/", search: "", wallet: "W1" });
    tracker.connect({ pathname: "/", search: "", wallet: "W1" });
    expect(sent).toHaveLength(1);
    expect(sent[0]!.body.wallet).toBe("W1");
  });

  it("uses sessionStorage only: no cookie, no localStorage id", () => {
    const { mem, tracker } = rig();
    tracker.view({ pathname: "/", search: "", wallet: null });
    expect([...mem.keys()].sort()).toEqual(["garuda.sid", "garuda.sid.entry"]);
  });

  it("survives blocked storage and a failing send", () => {
    const blocked = rig({ storage: "throws" });
    blocked.tracker.view({ pathname: "/", search: "?utm_source=x", wallet: null });
    blocked.tick(2000);
    blocked.tracker.view({ pathname: "/stats", search: "", wallet: null });
    expect(blocked.sent[0]!.body.session).toBe(blocked.sent[1]!.body.session);
    expect(blocked.sent[1]!.body.utm_source).toBeUndefined();
    const none = rig({ storage: "none" });
    none.tracker.view({ pathname: "/", search: "", wallet: null });
    expect(none.sent).toHaveLength(1);
    const offline = rig({ sendThrows: true });
    expect(() => offline.tracker.view({ pathname: "/", search: "", wallet: null })).not.toThrow();
  });
});
