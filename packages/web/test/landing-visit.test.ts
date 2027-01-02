import { describe, expect, it } from "vitest";
import { landingPeopleRows, landingRows, type AdminLanding } from "../src/lib/adminTraffic";
import { IDLE_MS } from "../src/lib/journey";
import { TICK_MS, createLandingVisit } from "../src/lib/landingVisit";

const PC = ["top", "prices", "how", "knights"];
function rig(visible = true) {
  let t = 1_000_000, active = t, session: string | null = "session01", click: { label: string; at: number; out: boolean } | null = null;
  const sent: { session: string; events: unknown[]; landing: Record<string, unknown> }[] = [];
  const v = createLandingVisit({ url: "/t", id: "visit-0001", now: () => t, session: () => session, send: (_u, b) => void sent.push(JSON.parse(b)), lastActivity: () => active, lastClick: () => click }, visible);
  v.page("pc", PC);
  const wait = (s: number, act = true) => { for (let i = 0; i < s * 1000; i += TICK_MS) { t += TICK_MS; if (act) active = t; v.tick(); } };
  return { v, sent, wait, last: () => sent.at(-1)!.landing, skip: (ms: number) => { t += ms; }, press: (label: string, out = false) => { click = { label, at: t, out }; }, noSession: () => { session = null; } };
}

describe("landing visit", () => {
  it("adds time to the block on screen and remembers the deepest one", () => {
    const r = rig();
    r.v.at("top");
    r.wait(10);
    r.v.at("how"); // jumped over a block
    r.wait(20);
    r.v.at("prices");
    r.wait(5);
    r.v.hide();
    expect(r.last()).toMatchObject({ id: "visit-0001", layout: "pc", blocks: [["top", 10], ["prices", 5], ["how", 20], ["knights", 0]], deep: 2, last: "prices", gone: true, returns: 0 });
    expect(r.sent[0]).toMatchObject({ session: "session01", events: [] });
  });
  it("saves early, then now and then, and never the same thing twice", () => {
    const r = rig();
    r.v.at("top");
    r.wait(5);
    expect(r.sent).toHaveLength(1);
    expect(r.last()).toMatchObject({ gone: false });
    r.wait(30);
    expect(r.sent).toHaveLength(3);
    r.wait(600, false); // walked away with the tab open
    const n = r.sent.length;
    r.wait(600, false);
    expect(r.sent).toHaveLength(n);
    expect((r.last().blocks as [string, number][])[0]![1]).toBe(35 + IDLE_MS / 1000);
    r.v.hide();
    r.v.hide(); // visibilitychange and pagehide
    expect(r.sent).toHaveLength(n + 1);
    expect(r.sent.map((s) => s.landing.seq)).toEqual(r.sent.map((_, i) => i + 1));
  });
  it("does not count a hidden tab or a sleeping laptop, and notes that they came back", () => {
    const r = rig();
    r.v.at("top");
    r.wait(10);
    r.v.hide();
    r.wait(100);
    r.v.show();
    r.wait(5);
    r.v.hide();
    expect(r.last()).toMatchObject({ blocks: [["top", 15], ["prices", 0], ["how", 0], ["knights", 0]], returns: 1, gone: true });
    r.v.show();
    r.skip(3_600_000);
    r.v.tick();
    r.v.hide();
    expect((r.last().blocks as [string, number][])[0]![1]).toBeLessThanOrEqual(25);
  });
  it("names the next page and the button, but only a fresh press", () => {
    const r = rig();
    r.v.at("top");
    r.press("Start your challenge");
    r.skip(300);
    r.v.leave("/challenges");
    expect(r.last()).toMatchObject({ next: "/challenges", via: "Start your challenge", gone: true });
    const away = rig();
    away.v.at("top");
    away.press("FAQ");
    away.v.hide();
    expect(away.last().via).toBeUndefined(); // stayed on the page, so not why they left
    away.v.show();
    away.press("Garuda on X", true);
    away.v.hide();
    expect(away.last().via).toBe("Garuda on X");
    away.v.show();
    away.skip(60_000);
    away.v.hide();
    expect(away.last().via).toBeUndefined();
  });
  it("keeps the page order of the layout when a phone is turned", () => {
    const r = rig();
    r.v.at("top");
    r.v.at("prices");
    r.v.page("phone", ["top", "how", "steps", "prices"]);
    r.v.hide();
    expect(r.last()).toMatchObject({ layout: "phone", deep: 3, last: "prices" });
  });
  it("is silent without a session, and for a tab nobody looked at", () => {
    const r = rig();
    r.noSession();
    r.v.at("top");
    r.v.hide();
    expect(r.sent).toEqual([]);
    const back = rig(false);
    back.v.at("top");
    back.wait(60);
    back.v.leave("/challenges");
    expect(back.sent).toEqual([]);
  });
});

describe("admin landing rows", () => {
  it("writes blocks and visitors in words", () => {
    const d: AdminLanding = {
      days: 7, totals: { people: 2, visits: 3, medianSeconds: 70, left: 1, wentOn: 1, here: 0 }, next: [],
      blocks: [{ key: "top", label: "Start", reached: 2, reachedPct: 100, left: 1, wentOn: 0, medianSeconds: 70 }],
      people: [{ id: "abc123", source: "x.com", visits: 2, lastAt: 5, layout: "phone", seconds: 70, deepest: "FAQ", reached: 8, of: 9, returns: 0, exit: { kind: "next", label: "FAQ", path: "/challenges", via: "Free demo" } }],
    };
    expect(landingRows(d)).toEqual([["Start", "2 · 100%", "1", "0", "1m 10s"]]);
    expect(landingPeopleRows(d, String)).toEqual([["5", "x.com", "Phone", "2", "FAQ (8 of 9)", "1m 10s", 'Went on to /challenges from FAQ, pressed "Free demo"']]);
  });
});
