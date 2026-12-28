import { describe, expect, it } from "vitest";
import { MAINNET_PAYOUT_AUTO_MAX_USD, MAINNET_USDC_MINT, mainnetPayoutConfig } from "@garuda/chain";
import { payoutPolicyFromEnv } from "@garuda/risk-engine";

const ADMIN = "admin-token-for-tests-0123456789abcdef";

describe("worker mainnet payout boot config", () => {
  it("leaves payouts off when the flag is unset", () => {
    expect(mainnetPayoutConfig({ GARUDA_CHAIN: "off" })).toMatchObject({ on: false });
  });

  it("requires GARUDA_ADMIN_TOKEN when mainnet payouts are enabled", () => {
    expect(() =>
      mainnetPayoutConfig({
        GARUDA_PAYOUT_MAINNET: "true",
        GARUDA_CHAIN: "off",
        GARUDA_PAYOUT_KEYPAIR_PATH: ".keys/payout-treasury.json",
        GARUDA_PAYOUT_RPC_URL: "https://rpc.example/mainnet",
      }),
    ).toThrow(/GARUDA_ADMIN_TOKEN is required/);
  });

  it("parses a complete mainnet payout config and keeps autoMaxUsd at 0", () => {
    const cfg = mainnetPayoutConfig({
      GARUDA_PAYOUT_MAINNET: "true",
      GARUDA_CHAIN: "off",
      GARUDA_ADMIN_TOKEN: ADMIN,
      GARUDA_PAYOUT_KEYPAIR_PATH: ".keys/payout-treasury.json",
      CHECKOUT_RPC_URL: "https://rpc.example/checkout",
    });
    expect(cfg).toEqual({
      on: true,
      rpcUrl: "https://rpc.example/checkout",
      mint: MAINNET_USDC_MINT,
      keypairPath: ".keys/payout-treasury.json",
    });
    const policy = { ...payoutPolicyFromEnv({ GARUDA_PAYOUT_AUTO_MAX: "500" }), autoMaxUsd: MAINNET_PAYOUT_AUTO_MAX_USD };
    expect(policy.autoMaxUsd).toBe(0);
  });
});
