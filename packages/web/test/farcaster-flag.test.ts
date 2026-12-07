import { describe, expect, it } from "vitest";
import { FARCASTER_WALLET_ENABLED } from "../src/lib/farcasterFlag";

describe("farcaster wallet flag", () => {
  it("stays off unless the web build sets VITE_FARCASTER_WALLET=1", () => {
    expect(FARCASTER_WALLET_ENABLED).toBe(false);
  });
});
