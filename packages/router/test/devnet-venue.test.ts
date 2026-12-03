import { describe, expect, it } from "vitest";
import { DevnetPhoenixVenue } from "../src/devnet-venue.js";

const secret = Uint8Array.from({ length: 64 }, (_, i) => i);

describe("devnet venue guard", () => {
  it("refuses the published mainnet API before building a client", async () => {
    await expect(
      DevnetPhoenixVenue.create({
        apiUrl: "https://perp-api.phoenix.trade",
        rpcUrl: "https://api.devnet.solana.com",
        firmAuthority: "Firm111111111111111111111111111111111111111",
        delegateSecret: secret,
      }),
    ).rejects.toThrow(/perp-api/);
  });

  it("refuses a mainnet RPC", async () => {
    await expect(
      DevnetPhoenixVenue.create({
        apiUrl: "https://perp-api.devnet.phoenix.trade",
        rpcUrl: "https://api.mainnet-beta.solana.com",
        firmAuthority: "Firm111111111111111111111111111111111111111",
        delegateSecret: secret,
      }),
    ).rejects.toThrow(/mainnet/);
  });
});
