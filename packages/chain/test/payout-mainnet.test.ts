import { describe, expect, it } from "vitest";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import {
  MAINNET_PAYOUT_AUTO_MAX_USD,
  MAINNET_USDC_MINT,
  MainnetRefusedError,
  SolanaTreasuryPayout,
  mainnetPayoutConfig,
  type JsonRpc,
} from "../src/index.js";

const ADMIN = "admin-token-for-tests-0123456789abcdef";
const KEY = ".keys/payout-treasury.json";
const RPC = "https://rpc.example/mainnet";
const on = {
  GARUDA_PAYOUT_MAINNET: "true",
  GARUDA_ADMIN_TOKEN: ADMIN,
  GARUDA_PAYOUT_KEYPAIR_PATH: KEY,
  GARUDA_PAYOUT_RPC_URL: RPC,
};

describe("mainnet payout config", () => {
  it("stays off unless GARUDA_PAYOUT_MAINNET is exactly true", () => {
    expect(mainnetPayoutConfig({}).on).toBe(false);
    expect(mainnetPayoutConfig({ GARUDA_PAYOUT_MAINNET: "1" }).on).toBe(false);
    expect(mainnetPayoutConfig({ GARUDA_PAYOUT_MAINNET: "TRUE" }).on).toBe(false);
    expect(mainnetPayoutConfig({ GARUDA_CHAIN: "off" }).on).toBe(false);
  });

  it("defaults the mint to Circle mainnet USDC and falls back to CHECKOUT_RPC_URL", () => {
    expect(mainnetPayoutConfig(on)).toEqual({ on: true, rpcUrl: RPC, mint: MAINNET_USDC_MINT, keypairPath: KEY });
    const { GARUDA_PAYOUT_RPC_URL: _drop, ...rest } = on;
    expect(mainnetPayoutConfig({ ...rest, CHECKOUT_RPC_URL: "https://rpc.example/checkout" })).toMatchObject({
      on: true,
      rpcUrl: "https://rpc.example/checkout",
      mint: MAINNET_USDC_MINT,
    });
    expect(mainnetPayoutConfig({ ...on, GARUDA_PAYOUT_USDC_MINT: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" }).on).toBe(true);
  });

  it("refuses to enable without an admin token, keypair, or RPC", () => {
    expect(() => mainnetPayoutConfig({ ...on, GARUDA_ADMIN_TOKEN: "" })).toThrow(/GARUDA_ADMIN_TOKEN is required/);
    expect(() => mainnetPayoutConfig({ ...on, GARUDA_ADMIN_TOKEN: "short" })).toThrow(/at least 24/);
    expect(() => mainnetPayoutConfig({ ...on, GARUDA_PAYOUT_KEYPAIR_PATH: "" })).toThrow(/KEYPAIR_PATH/);
    const { GARUDA_PAYOUT_RPC_URL: _drop, ...noRpc } = on;
    expect(() => mainnetPayoutConfig(noRpc)).toThrow(/RPC_URL/);
  });

  it("refuses to mix with GARUDA_CHAIN=devnet", () => {
    expect(() => mainnetPayoutConfig({ ...on, GARUDA_CHAIN: "devnet" })).toThrow(/GARUDA_CHAIN/);
    expect(() => mainnetPayoutConfig({ ...on, GARUDA_CHAIN: "off" })).not.toThrow();
  });

  it("forces auto-approve off", () => {
    expect(MAINNET_PAYOUT_AUTO_MAX_USD).toBe(0);
  });
});

describe("SolanaTreasuryPayout mainnet flag", () => {
  const treasury = createUmi("http://127.0.0.1:1").eddsa.generateKeypair();
  const rpc: JsonRpc = { call: async () => null };

  it("still refuses a mainnet URL unless allowMainnet is set", () => {
    expect(() => new SolanaTreasuryPayout({ rpcUrl: "https://api.mainnet-beta.solana.com", rpc, mint: MAINNET_USDC_MINT, treasury })).toThrow(MainnetRefusedError);
    expect(() => new SolanaTreasuryPayout({ rpcUrl: "https://api.mainnet-beta.solana.com", rpc, mint: MAINNET_USDC_MINT, treasury, allowMainnet: true })).not.toThrow();
  });
});
