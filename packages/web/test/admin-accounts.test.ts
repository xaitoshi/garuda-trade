import { describe, expect, it } from "vitest";
import { DEFAULT_FILTERS, accountsQuery, statusClass, used, viaText } from "../src/lib/adminAccounts";

describe("admin accounts table helpers", () => {
  it("default query is the live scope; an explicit filter replaces the scope", () => {
    const q = new URLSearchParams(accountsQuery(DEFAULT_FILTERS));
    expect(q.get("scope")).toBe("live");
    expect(q.get("sort")).toBe("createdAt");
    expect(q.get("pageSize")).toBe("25");
    const f = new URLSearchParams(accountsQuery({ ...DEFAULT_FILTERS, status: "wounded", sort: "equity", dir: "asc", page: 2 }));
    expect(f.get("scope")).toBeNull();
    expect(f.get("status")).toBe("wounded");
    expect(f.get("page")).toBe("2");
    expect(f.get("dir")).toBe("asc");
  });

  it("labels how an account was opened and its status colour", () => {
    expect(viaText({ openedVia: "claim_code", claimCode: "SQABC" })).toBe("Claim code SQABC");
    expect(viaText({ openedVia: "paid" })).toBe("Paid");
    expect(viaText({ openedVia: "graduation" })).toBe("Graduated");
    expect(statusClass("Failed")).toBe("wounded");
    expect(statusClass("Funded")).toBe("funded");
    expect(statusClass("Dormant")).toBe("dormant");
    expect(statusClass("Active")).toBe("active");
  });

  it("shows rule use as a share of its dollar limit", () => {
    expect(used(0.256, 1250)).toBe("26% of $1,250");
  });
});
