import { describe, expect, it } from "vitest";
import { SECTIONS, pageOf } from "../src/lib/nav";

describe("site map", () => {
  const at = (p: string) => { const h = pageOf(p); return h && `${h.section.id} ${h.path}`; };
  it("puts a path in its section and tab", () => {
    expect(at("/challenges")).toBe("challenges /challenges");
    expect(at("/challenges/rules/")).toBe("challenges /challenges/rules");
    expect(at("/terminal/ch_1")).toBe("trade /terminal");
    expect(at("/sandbox/docs")).toBe("agents /sandbox/docs");
    expect(at("/social/p/9")).toBe("community /social");
    expect(at("/verify")).toBe("payouts /verify");
  });
  it("leaves the pages with a Back link out", () => {
    for (const p of ["/", "/wallet", "/settings", "/invite", "/claim", "/a/1", "/payoutsx"]) expect(pageOf(p)).toBeUndefined();
  });
  it("lists no page twice", () => {
    const all = SECTIONS.flatMap((s) => s.pages.map(([p]) => p));
    expect(new Set(all).size).toBe(all.length);
  });
});
