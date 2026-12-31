import { describe, expect, it } from "vitest";
import { TREASURY, TREASURY_VAULT } from "../src/lib/treasury";

describe("treasury constant", () => {
  it("publishes the vault address once, and the Solscan URL from that address", () => {
    expect(TREASURY.address).toBe(TREASURY_VAULT);
    expect(TREASURY.address).toBe("7QKjTW92diaNkjLmrUmMsZfrQJdxsoTEUUg6DYvXqZYd");
    expect(TREASURY.explorerUrl).toBe(`https://solscan.io/account/${TREASURY.address}`);
    expect(TREASURY.label).toBe("Garuda treasury");
    expect(TREASURY.kind).toMatch(/2-of-3 Squads multisig/);
  });
});
