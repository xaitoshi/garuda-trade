import { describe, expect, it, vi } from "vitest";
import { createWalletWithRetry, linkedSolanaAddresses, startsWithin } from "../src/lib/privyWallet";

describe("wallet for a new Privy account", () => {
  it("counts only Solana wallets linked to the account", () => {
    const accounts = [{ type: "google_oauth" }, { type: "wallet", chainType: "ethereum", address: "0x1" }, { type: "wallet", chainType: "solana", address: "Sol1" }];
    expect(linkedSolanaAddresses(accounts)).toEqual(["Sol1"]);
    expect(linkedSolanaAddresses([{ type: "google_oauth" }])).toEqual([]);
    expect(linkedSolanaAddresses(undefined)).toEqual([]);
  });
  it("keeps trying while Privy is loading, then stops as soon as the wallet exists", async () => {
    let made = false;
    const create = vi.fn(async () => { if (create.mock.calls.length < 3) throw new Error("iframe not ready"); made = true; });
    await expect(createWalletWithRetry({ create, refresh: async () => made, waitMs: 1 })).resolves.toBe(true);
    expect(create).toHaveBeenCalledTimes(3);
  });
  it("does not create a second wallet when the first call failed late, and survives a call that never answers", async () => {
    const late = vi.fn(async () => { throw new Error("network"); });
    await expect(createWalletWithRetry({ create: late, refresh: async () => true, waitMs: 1 })).resolves.toBe(true);
    expect(late).toHaveBeenCalledTimes(1);
    const hang = vi.fn(() => new Promise(() => undefined));
    await expect(createWalletWithRetry({ create: hang, refresh: async () => false, tries: 2, waitMs: 1, timeoutMs: 5 })).resolves.toBe(false);
    expect(hang).toHaveBeenCalledTimes(2);
  });
  it("notices when the Google page never opens or refuses to", async () => {
    await expect(startsWithin(Promise.resolve(), 20)).resolves.toBe(true);
    await expect(startsWithin(Promise.reject(new Error("captcha")), 20)).resolves.toBe(false);
    await expect(startsWithin(new Promise(() => undefined), 5)).resolves.toBe(false);
  });
});
