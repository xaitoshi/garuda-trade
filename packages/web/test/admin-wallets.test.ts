import { describe, expect, it } from "vitest";
import { DEFAULT_WALLET_FILTERS, bpsToPct, codeProblem, pctLabel, pctToBps, rateProblem, renameProblem, suggestedRatePct, walletsQuery } from "../src/lib/adminWallets";

describe("admin wallet directory helpers", () => {
  it("builds the query: trimmed search, optional filter, sort and paging", () => {
    const q = new URLSearchParams(walletsQuery(DEFAULT_WALLET_FILTERS));
    expect(q.get("q")).toBeNull();
    expect(q.get("affiliate")).toBeNull();
    expect(q.get("sort")).toBe("lastSeen");
    expect(q.get("dir")).toBe("desc");
    expect(q.get("pageSize")).toBe("25");
    const f = new URLSearchParams(walletsQuery({ q: "  AbC1 ", affiliate: "yes", sort: "sessions", dir: "asc", page: 3 }));
    expect(f.get("q")).toBe("AbC1");
    expect(f.get("affiliate")).toBe("yes");
    expect(f.get("page")).toBe("3");
  });

  it("converts percent to basis points and back", () => {
    expect(pctToBps("15")).toBe(1500);
    expect(pctToBps(" 12.5% ")).toBe(1250);
    expect(pctToBps("0.07")).toBe(7);
    expect(pctToBps("")).toBeUndefined();
    expect(pctToBps("abc")).toBeUndefined();
    expect(pctToBps("1.234")).toBeUndefined();
    expect(pctToBps("-5")).toBeUndefined();
    expect(bpsToPct(1250)).toBe("12.5");
    expect(pctLabel(2000)).toBe("20%");
  });

  it("checks a rate against the standard rate before the request", () => {
    expect(rateProblem("15", 1000)).toBeUndefined();
    expect(rateProblem("10", 1000)).toMatch(/above the standard 10%/);
    expect(rateProblem("5", 1000)).toMatch(/above the standard/);
    expect(rateProblem("51", 1000)).toMatch(/50%/);
    expect(rateProblem("fifteen", 1000)).toMatch(/Enter a rate/);
    expect(rateProblem("15", 1500)).toMatch(/above the standard 15%/);
  });

  it("allows an empty custom code and otherwise 4 to 16 letters or numbers", () => {
    expect(codeProblem("")).toBeUndefined();
    expect(codeProblem("  ")).toBeUndefined();
    expect(codeProblem("VIP2026")).toBeUndefined();
    expect(codeProblem("abc")).toMatch(/4 to 16/);
    expect(codeProblem("no spaces")).toMatch(/4 to 16/);
    expect(codeProblem("x".repeat(17))).toMatch(/4 to 16/);
  });

  it("checks a rename: 4 to 16 letters or numbers, and not the code they already have", () => {
    expect(renameProblem("", "ALPHA1")).toMatch(/Enter a code/);
    expect(renameProblem("  ", "ALPHA1")).toMatch(/Enter a code/);
    expect(renameProblem("ab", "ALPHA1")).toMatch(/4 to 16/);
    expect(renameProblem("no spaces", "ALPHA1")).toMatch(/4 to 16/);
    expect(renameProblem("x".repeat(17), "ALPHA1")).toMatch(/4 to 16/);
    expect(renameProblem("alpha1", "ALPHA1")).toMatch(/already their code/);
    expect(renameProblem("  Phoenix  ", "ALPHA1")).toBeUndefined();
  });

  it("suggests five points above the standard rate, capped at 50%", () => {
    expect(suggestedRatePct(1000)).toBe("15");
    expect(suggestedRatePct(4800)).toBe("50");
  });
});
