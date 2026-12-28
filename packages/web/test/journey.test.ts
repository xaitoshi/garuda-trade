import { describe, expect, it } from "vitest";
import { IDLE_MS, MAX_ITEMS, cleanLabel, createJourney, depthPct, failReason, sectionInView, type JourneyItem } from "../src/lib/journey";
import { NOT_ENOUGH_SOL_MESSAGE, UNCLEAR_PAYMENT_MESSAGE, WOULD_FAIL_MESSAGE, notEnoughUsdcMessage } from "../src/lib/pay";

function rig(storage = new Map<string, string>([["garuda.sid", "session01"]])) {
  let t = 1_000_000;
  const sent: { session: string; events: JourneyItem[] }[] = [];
  const j = createJourney({ url: "/t", now: () => t, storage: { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => void storage.set(k, v) }, send: (_u, b) => void sent.push(JSON.parse(b)) });
  const wait = (s: number, section: string | null = null, depth = 10, act = true) => { for (let i = 0; i < s; i++) { t += 1000; if (act) j.activity(); j.tick(section, depth); } };
  return { j, sent, storage, wait, events: () => sent.flatMap((s) => s.events), skip: (ms: number) => { t += ms; } };
}

describe("visitor journey", () => {
  it("records the page, where they stopped, the depth and the time, then the next page", () => {
    const r = rig();
    r.j.page("/");
    r.wait(2, "Hero", 20);
    r.wait(8, "How it works", 55);
    r.j.click("View challenge");
    r.j.page("/challenges");
    r.j.hide();
    const e = r.events().map(({ at: _at, ...x }) => x);
    expect(e).toEqual([
      { kind: "page", visit: 1, path: "/" },
      { kind: "click", visit: 1, path: "/", target: "View challenge" },
      { kind: "stop", visit: 1, path: "/", target: "How it works", seconds: 8 },
      { kind: "leave", visit: 1, path: "/", seconds: 10, depth: 55 },
      { kind: "page", visit: 2, path: "/challenges" },
      { kind: "leave", visit: 2, path: "/challenges", seconds: 0, depth: 0 },
    ]);
  });
  it("does not count a hidden tab, an idle person or a sleeping laptop as time on the page", () => {
    const r = rig();
    r.j.page("/");
    r.wait(5);
    r.wait(IDLE_MS / 1000 + 100, null, 10, false);
    r.j.hide();
    r.wait(50);
    r.j.show();
    r.skip(3_600_000);
    r.j.activity();
    r.j.tick(null, 10);
    r.j.hide();
    const leaves = r.events().filter((x) => x.kind === "leave").map((x) => x.seconds);
    expect(leaves).toEqual([65, 67]);
  });
  it("counts a sign-in only after the sign-in window, also across the Google redirect", () => {
    const back = rig();
    back.j.page("/");
    back.j.step("signin_done", "wallet");
    expect(back.events().some((e) => e.kind === "step")).toBe(false);
    back.j.step("signin_window");
    const after = rig(back.storage);
    after.j.page("/");
    after.j.step("signin_done", "Privy");
    after.j.step("signin_done", "Privy");
    expect(after.events().filter((e) => e.target === "signin_done")).toHaveLength(1);
  });
  it("skips admin, waits for a session id and stops at the cap", () => {
    const r = rig(new Map());
    r.j.page("/admin");
    r.j.click("Approve payout");
    r.j.page("/");
    r.j.flush();
    expect(r.sent).toHaveLength(0);
    r.storage.set("garuda.sid", "session01");
    for (let i = 0; i < MAX_ITEMS + 50; i++) r.j.click("x");
    r.j.hide();
    expect(r.events()).toHaveLength(MAX_ITEMS);
    expect(r.events().some((e) => e.path.startsWith("/admin"))).toBe(false);
  });
  it("removes personal data from labels and keeps useful text", () => {
    expect(cleanLabel("5oLx..oWMT")).toBe("[wallet]");
    expect(cleanLabel("Embedded wallet · me@mail.com @trader1")).toBe("Embedded wallet · [email] [handle]");
    expect(cleanLabel("DKdx6qsE5P1EyjDJ3EM3FiGKdVZoEezPCWbSJ1d1SkHN")).toBe("[id]");
    expect(cleanLabel("  Pay $39\n with card ")).toBe("Pay $39 with card");
  });
  it("turns payment errors into reasons without the message", () => {
    expect(failReason(notEnoughUsdcMessage(39))).toBe("not enough USDC");
    expect(failReason(NOT_ENOUGH_SOL_MESSAGE)).toBe("no SOL for the fee");
    expect(failReason("You declined the transfer in your wallet.")).toBe("declined in wallet");
    expect(failReason(UNCLEAR_PAYMENT_MESSAGE)).toBe("unclear, still processing");
    expect(failReason(WOULD_FAIL_MESSAGE)).toBe("Solana rejected it");
    expect(failReason("User must be authenticated to deposit funds")).toBe("not signed in");
    expect(failReason("5oLx weird")).toBe("other");
  });
  it("finds the section being read and the depth", () => {
    const h = [{ top: -300, text: "A" }, { top: 200, text: "B" }, { top: 700, text: "C" }];
    expect(sectionInView(h, 800)).toBe("B");
    expect(sectionInView([{ top: 700, text: "C" }], 800)).toBeNull();
    expect(depthPct(500, 500, 2000)).toBe(50);
  });
});
