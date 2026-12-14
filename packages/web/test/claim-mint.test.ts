import { Keypair, PublicKey, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../src/lib/api";
import { CLAIM_STILL_PROCESSING, claimSendError, claimWithKnight, confirmClaimMint } from "../src/lib/claimMint";
import type { PaySigner } from "../src/lib/session";
import type { ChallengeState } from "../src/lib/types";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const state = { id: "clm_1", tier: "squire", knight: "Pip", knightId: "Asset1" } as unknown as ChallengeState;
const connection = { getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })) } as unknown as Connection;

/** What the server sends: user is fee payer (unsigned), the "asset" key has pre-signed. */
function serverTx(payer: PublicKey, assetKey: Keypair): string {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: BH });
  tx.add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: assetKey.publicKey, lamports: 1 }));
  tx.instructions[0]!.keys.push({ pubkey: assetKey.publicKey, isSigner: true, isWritable: true });
  tx.partialSign(assetKey);
  return Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
}

afterEach(() => vi.restoreAllMocks());

describe("free Squire claim: the wallet signs the knight mint", () => {
  it("sends the server transaction unchanged with the user as fee payer, then polls confirm through mint_not_found", async () => {
    const payer = Keypair.generate().publicKey;
    const assetKey = Keypair.generate();
    vi.spyOn(api, "prepareClaim").mockResolvedValue({ status: "sign", challengeId: "clm_1", asset: assetKey.publicKey.toBase58(), transaction: serverTx(payer, assetKey), blockhash: BH, lastValidBlockHeight: 1, expiresAt: 0, cluster: "devnet" });
    let calls = 0;
    vi.spyOn(api, "confirmClaim").mockImplementation(async () => {
      if (++calls < 3) throw new ApiError(409, "mint_not_found", "not yet");
      return { state, replayed: false, asset: assetKey.publicKey.toBase58() };
    });
    const send = vi.fn(async (_tx: Transaction, _c: Connection, _cluster: string) => "5".repeat(88));
    const signer: PaySigner = { publicKey: payer, send };
    const steps: string[] = [];
    const out = await claimWithKnight("SQABC", "Pip", "squire", { signer, connection, waitMs: 1 }, (s) => steps.push(s));
    expect(steps).toEqual(["prepare", "wallet", "minting"]);
    expect(out).toMatchObject({ state, asset: assetKey.publicKey.toBase58(), signature: "5".repeat(88), cluster: "devnet" });
    const [tx, , cluster] = send.mock.calls[0]!;
    expect(cluster).toBe("devnet");
    expect(tx.feePayer?.equals(payer)).toBe(true);
    expect(tx.recentBlockhash).toBe(BH);
    // the server's pre-signature survives, and the payer slot is left for the wallet
    const sigOf = (k: PublicKey) => tx.signatures.find((s) => s.publicKey.equals(k))?.signature;
    expect(sigOf(assetKey.publicKey)).toBeTruthy();
    expect(sigOf(payer)).toBeNull();
    expect(calls).toBe(3);
  });

  it("knights off (dev, stub): prepare opens the account and nothing is signed", async () => {
    vi.spyOn(api, "prepareClaim").mockResolvedValue({ status: "opened", state, replayed: false });
    const confirm = vi.spyOn(api, "confirmClaim");
    const send = vi.fn();
    const out = await claimWithKnight("SQABC", undefined, undefined, { signer: { publicKey: null, send }, connection });
    expect(out.state).toBe(state);
    expect(send).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
  });

  it("already minted (tab closed after signing): goes straight to confirm without a second signature", async () => {
    vi.spyOn(api, "prepareClaim").mockResolvedValue({ status: "minted", challengeId: "clm_1", asset: "Asset1" });
    vi.spyOn(api, "confirmClaim").mockResolvedValue({ state, replayed: false, asset: "Asset1" });
    const send = vi.fn();
    const out = await claimWithKnight("SQABC", undefined, "squire", { signer: { publicKey: Keypair.generate().publicKey, send }, connection });
    expect(out.asset).toBe("Asset1");
    expect(send).not.toHaveBeenCalled();
  });

  it("refuses a transaction prepared for another wallet", async () => {
    const other = Keypair.generate().publicKey;
    vi.spyOn(api, "prepareClaim").mockResolvedValue({ status: "sign", challengeId: "clm_1", asset: "A", transaction: serverTx(other, Keypair.generate()), blockhash: BH, lastValidBlockHeight: 1, expiresAt: 0, cluster: "devnet" });
    const send = vi.fn();
    await expect(claimWithKnight("SQABC", undefined, "squire", { signer: { publicKey: Keypair.generate().publicKey, send }, connection })).rejects.toThrow(/another wallet/);
    expect(send).not.toHaveBeenCalled();
  });

  it("maps a declined wallet and a wallet with no SOL to clear messages", async () => {
    expect(claimSendError(new Error("User rejected the request."))).toBe("You declined the transaction in your wallet.");
    expect(claimSendError(new Error("Attempt to debit an account but found no record of a prior credit."))).toMatch(/needs a little SOL/);
    expect(claimSendError(new Error("insufficient lamports 0, need 3000000"))).toMatch(/needs a little SOL/);
  });

  it("stops polling on a real error, and gives a do-not-claim-again message when it runs out of tries", async () => {
    vi.spyOn(api, "confirmClaim").mockRejectedValueOnce(new ApiError(409, "mint_mismatch", "nope"));
    await expect(confirmClaimMint("SQABC", 5, 1)).rejects.toMatchObject({ code: "mint_mismatch" });
    vi.spyOn(api, "confirmClaim").mockRejectedValue(new ApiError(409, "mint_not_found", "not yet"));
    await expect(confirmClaimMint("SQABC", 3, 1)).rejects.toThrow(CLAIM_STILL_PROCESSING);
  });
});
