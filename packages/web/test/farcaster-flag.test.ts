import { describe, expect, it } from "vitest";
import { FARCASTER_WALLET_ENABLED, farcasterWalletEnabled, usesFarcasterWallet } from "../src/lib/farcasterFlag";

describe("farcaster wallet flag", () => {
  it("stays off unless the web build sets VITE_FARCASTER_WALLET=1", () => {
    expect(FARCASTER_WALLET_ENABLED).toBe(false);
    expect(farcasterWalletEnabled(undefined)).toBe(false);
    expect(farcasterWalletEnabled("0")).toBe(false);
    expect(farcasterWalletEnabled("1")).toBe(true);
  });

  it("mounts the Farcaster Solana provider on /m/start only when the flag is on", () => {
    expect(usesFarcasterWallet("/m/start", { wallet: true, trading: false })).toBe(true);
    expect(usesFarcasterWallet("/m/start?tier=knight", { wallet: true, trading: false })).toBe(true);
    expect(usesFarcasterWallet("/m/start", { wallet: false, trading: false })).toBe(false);
    expect(usesFarcasterWallet("/challenges", { wallet: true, trading: true })).toBe(false);
    expect(usesFarcasterWallet("/m/desk", { wallet: false, trading: true })).toBe(true);
    expect(usesFarcasterWallet("/m/desk/abc", { wallet: true, trading: true })).toBe(true);
    expect(usesFarcasterWallet("/m/start", { wallet: true, trading: true })).toBe(true);
  });

  it("the Farcaster Solana provider module exports the component the flag mounts", async () => {
    const mod = await import("@farcaster/mini-app-solana");
    const provider = mod.FarcasterSolanaProvider;
    expect(provider).toBeTruthy();
    expect(["function", "object"]).toContain(typeof provider);
  });
});
