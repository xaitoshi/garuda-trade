import { describe, expect, it } from "vitest";
import bs58 from "bs58";
import { MINIAPP_TRADING } from "../src/lib/farcasterFlag";
import { deskOrdersAllowed, signInWithSolanaProvider, tradingWalletStatus, type MiniappSigner, type SolanaProbe } from "../src/lib/desk";
import { roundSize, sizeForPct } from "../src/lib/trade";
import { limitTone } from "../src/lib/deskMeters";

const probe = (over: Partial<{ inMiniApp: boolean; provider: Partial<MiniappSigner> | null; throwProvider: boolean }>): SolanaProbe => ({
  inMiniApp: async () => over.inMiniApp ?? false,
  getSolanaProvider: async () => {
    if (over.throwProvider) throw new Error("no wallet");
    return over.provider ?? null;
  },
});

describe("mini app desk", () => {
  it("keeps VITE_MINIAPP_TRADING off unless the web build sets it", () => {
    expect(MINIAPP_TRADING).toBe(false);
    expect(deskOrdersAllowed(false, true)).toBe(false);
    expect(deskOrdersAllowed(true, false)).toBe(false);
    expect(deskOrdersAllowed(true, true)).toBe(true);
  });

  it("treats a missing Farcaster Solana wallet as the fallback, and a signer as ready", async () => {
    expect(await tradingWalletStatus(probe({ inMiniApp: false, provider: null }))).toBe("browser");
    expect(await tradingWalletStatus(probe({ inMiniApp: true, provider: null }))).toBe("missing");
    expect(await tradingWalletStatus(probe({ inMiniApp: true, throwProvider: true }))).toBe("missing");
    expect(await tradingWalletStatus(probe({ inMiniApp: true, provider: { signMessage: async () => new Uint8Array() } }))).toBe("ready");
  });

  it("signs the existing nonce with the wallet provider and posts that signature to verify", async () => {
    const seen: { wallet?: string; message?: string; signature?: string } = {};
    const provider: MiniappSigner = {
      publicKey: "DeskWallet1111111111111111111111111111111111",
      signMessage: async (message) => {
        seen.message = typeof message === "string" ? message : new TextDecoder().decode(message);
        return new Uint8Array([9, 8, 7, 6]);
      },
    };
    const session = await signInWithSolanaProvider(provider, {
      nonce: async (wallet) => {
        seen.wallet = wallet;
        return { nonce: "nonce-1", message: `Garuda nonce ${wallet}` };
      },
      verify: async (wallet, nonce, signature) => {
        seen.signature = signature;
        expect(wallet).toBe(provider.publicKey);
        expect(nonce).toBe("nonce-1");
        return { token: "gr_test", wallet, expiresAt: 1 };
      },
    });
    expect(session.token).toBe("gr_test");
    expect(seen.wallet).toBe(provider.publicKey);
    expect(seen.message).toBe(`Garuda nonce ${provider.publicKey}`);
    expect(seen.signature).toBe(bs58.encode(new Uint8Array([9, 8, 7, 6])));
  });

  it("connects a Farcaster provider that has no publicKey yet, and keeps a string signature", async () => {
    const provider: MiniappSigner = {
      request: async () => ({ publicKey: "ConnectedWallet111111111111111111111111111" }),
      signMessage: async () => ({ signature: "sig58" }),
    };
    const session = await signInWithSolanaProvider(provider, {
      nonce: async () => ({ nonce: "n", message: "sign this" }),
      verify: async (wallet, _nonce, signature) => {
        expect(wallet).toBe("ConnectedWallet111111111111111111111111111");
        expect(signature).toBe("sig58");
        return { token: "gr_fc", wallet, expiresAt: 2 };
      },
    });
    expect(session.token).toBe("gr_fc");
  });

  it("colours a loss meter amber from 70% used and red from 90%", () => {
    expect(limitTone(0.69)).toBe("ok");
    expect(limitTone(0.7)).toBe("amber");
    expect(limitTone(0.89)).toBe("amber");
    expect(limitTone(0.9)).toBe("red");
    expect(limitTone(0.46)).toBe("ok");
    expect(limitTone(0.2, true)).toBe("red");
  });

  it("sizes the ticket in base units from equity and leverage, and does not invent a leverage field", () => {
    const price = 123;
    const equity = 5_000;
    const leverage = 2;
    const size = sizeForPct(1, equity, leverage, price);
    expect(size).toBe(roundSize((equity * leverage) / price, price));
    expect(size).toBeGreaterThan(0);
    expect(size).toBeLessThanOrEqual((equity * leverage) / price);
    expect(sizeForPct(0.25, 10_000, 5, 100)).toBe(roundSize(125, 100));
  });
});
