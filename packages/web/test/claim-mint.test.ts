import { ComputeBudgetProgram, Keypair, PublicKey, SystemProgram, Transaction, type Connection } from "@solana/web3.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, ApiError } from "../src/lib/api";
import { CLAIM_FAILED_FALLBACK, CLAIM_LOW_SOL, CLAIM_SIGN_RETRIES, CLAIM_STEP_TEXT, CLAIM_STILL_PROCESSING, claimSendError, claimWithKnight, confirmClaimMint } from "../src/lib/claimMint";
import { privySignOnly } from "../src/lib/privyTx";
import { adapterPaySigner, type PaySigner } from "../src/lib/session";
import type { ChallengeState } from "../src/lib/types";

const BH = "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k";
const state = { id: "clm_1", tier: "squire", knight: "Pip", knightId: "Asset1" } as unknown as ChallengeState;
const connection = { getSignatureStatuses: vi.fn(async () => ({ value: [{ confirmationStatus: "confirmed", err: null }] })) } as unknown as Connection;

/** What the server sends now: user is fee payer, and nobody has signed (docs/prd/claim-user-signs-first.md). */
function serverTx(payer: PublicKey, assetKey: Keypair): string {
  const tx = new Transaction({ feePayer: payer, recentBlockhash: BH });
  tx.add(SystemProgram.transfer({ fromPubkey: payer, toPubkey: assetKey.publicKey, lamports: 1 }));
  tx.instructions[0]!.keys.push({ pubkey: assetKey.publicKey, isSigner: true, isWritable: true });
  return Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
}

/** A wallet's signTransaction: signs as the payer, changes nothing else. */
const walletSign = (kp: Keypair) => vi.fn(async (tx: Transaction, _cluster: string) => {
  tx.partialSign(kp);
  return tx;
});

const prepared = (payer: PublicKey, assetKey: Keypair, blockhash = BH) => ({ status: "sign" as const, challengeId: "clm_1", asset: assetKey.publicKey.toBase58(), transaction: serverTx(payer, assetKey), ticket: "tkt_" + blockhash.slice(0, 6), blockhash, lastValidBlockHeight: 1, expiresAt: 0, cluster: "mainnet-beta" });

afterEach(() => vi.restoreAllMocks());

describe("free Squire claim: the wallet signs first, the server co-signs and sends", () => {
  it("asks the wallet to SIGN ONLY (never send), then submits the signed bytes with the ticket", async () => {
    const payerKp = Keypair.generate();
    const assetKey = Keypair.generate();
    vi.spyOn(api, "prepareClaim").mockResolvedValue(prepared(payerKp.publicKey, assetKey));
    const submit = vi.spyOn(api, "submitClaim").mockResolvedValue({ state, replayed: false, asset: assetKey.publicKey.toBase58(), signature: "5".repeat(88) });
    const confirm = vi.spyOn(api, "confirmClaim");
    const sign = walletSign(payerKp);
    const send = vi.fn(async () => "x");
    const signer: PaySigner = { publicKey: payerKp.publicKey, send, sign };
    const steps: string[] = [];
    const out = await claimWithKnight("SQABC", "Pip", "squire", { signer, connection, waitMs: 1 }, (s) => steps.push(s));
    expect(steps).toEqual(["prepare", "wallet", "minting"]);
    expect(out).toMatchObject({ state, asset: assetKey.publicKey.toBase58(), signature: "5".repeat(88), cluster: "mainnet-beta" });
    expect(send).not.toHaveBeenCalled(); // no signAndSend: Phantom blocks pre-signed transactions sent that way
    expect(confirm).not.toHaveBeenCalled();
    const [tx, cluster] = sign.mock.calls[0]!;
    expect(cluster).toBe("mainnet-beta");
    expect(tx.feePayer?.equals(payerKp.publicKey)).toBe(true);
    // nobody signed before the wallet
    expect(Transaction.from(Buffer.from(prepared(payerKp.publicKey, assetKey).transaction, "base64")).signatures.every((x) => x.signature === null)).toBe(true);
    const [code, wire, ticket] = submit.mock.calls[0]!;
    expect(code).toBe("SQABC");
    expect(ticket).toBe("tkt_" + BH.slice(0, 6));
    const sent = Transaction.from(Buffer.from(wire, "base64"));
    const sigOf = (k: PublicKey) => sent.signatures.find((x) => x.publicKey.equals(k))?.signature;
    expect(sigOf(payerKp.publicKey)).toBeTruthy(); // the wallet's signature
    expect(sigOf(assetKey.publicKey)).toBeNull(); // the server adds this one after
    // a compute-unit limit and a priority fee are added so wallets do not insert their own; the mint instruction is unchanged
    const original = Transaction.from(Buffer.from(prepared(payerKp.publicKey, assetKey).transaction, "base64"));
    const budget = sent.instructions.filter((ix) => ix.programId.equals(ComputeBudgetProgram.programId));
    expect(budget.map((ix) => ix.data[0])).toEqual([2, 3]);
    const rest = sent.instructions.filter((ix) => !ix.programId.equals(ComputeBudgetProgram.programId));
    expect(rest.map((ix) => ix.programId.toBase58())).toEqual(original.instructions.map((ix) => ix.programId.toBase58()));
    expect(Buffer.from(rest[0]!.data).equals(original.instructions[0]!.data)).toBe(true);
  });

  it("stale blockhash: prepares again and asks the wallet once more with a friendly step, then lands", async () => {
    const payerKp = Keypair.generate();
    const assetKey = Keypair.generate();
    const BH2 = "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM";
    vi.spyOn(api, "prepareClaim").mockResolvedValueOnce(prepared(payerKp.publicKey, assetKey)).mockResolvedValueOnce(prepared(payerKp.publicKey, assetKey, BH2));
    const submit = vi.spyOn(api, "submitClaim")
      .mockRejectedValueOnce(new ApiError(409, "blockhash_expired", "That took a little long"))
      .mockResolvedValueOnce({ state, replayed: false, asset: assetKey.publicKey.toBase58(), signature: "6".repeat(88) });
    const sign = walletSign(payerKp);
    const steps: string[] = [];
    const out = await claimWithKnight("SQABC", "Pip", "squire", { signer: { publicKey: payerKp.publicKey, sign }, connection, waitMs: 1 }, (s) => steps.push(s));
    expect(steps).toEqual(["prepare", "wallet", "minting", "retry", "minting"]);
    expect(CLAIM_STEP_TEXT.retry).toMatch(/Approve once more/);
    expect(sign).toHaveBeenCalledTimes(2);
    expect(submit.mock.calls[1]![2]).toBe("tkt_" + BH2.slice(0, 6));
    expect(out.signature).toBe("6".repeat(88));
  });

  it("gives up after the retries, polls confirm when the send was not confirmed yet, and explains a changed transaction", async () => {
    const payerKp = Keypair.generate();
    const assetKey = Keypair.generate();
    vi.spyOn(api, "prepareClaim").mockResolvedValue(prepared(payerKp.publicKey, assetKey));
    vi.spyOn(api, "submitClaim").mockRejectedValue(new ApiError(409, "blockhash_expired", "That took a little long"));
    const sign = walletSign(payerKp);
    await expect(claimWithKnight("SQABC", "Pip", "squire", { signer: { publicKey: payerKp.publicKey, sign }, connection })).rejects.toMatchObject({ code: "blockhash_expired" });
    expect(sign).toHaveBeenCalledTimes(1 + CLAIM_SIGN_RETRIES);

    vi.spyOn(api, "submitClaim").mockRejectedValue(new ApiError(503, "not_confirmed", "not yet"));
    vi.spyOn(api, "confirmClaim").mockResolvedValue({ state, replayed: false, asset: "Asset1" });
    expect((await claimWithKnight("SQABC", "Pip", "squire", { signer: { publicKey: payerKp.publicKey, sign }, connection, waitMs: 1 })).asset).toBe("Asset1");

    vi.spyOn(api, "submitClaim").mockRejectedValue(new ApiError(400, "message_mismatch", "x"));
    await expect(claimWithKnight("SQABC", "Pip", "squire", { signer: { publicKey: payerKp.publicKey, sign }, connection })).rejects.toThrow(/changed the claim transaction/);
  });

  it("a wallet that cannot sign transactions gets a clear message and nothing is sent", async () => {
    const payerKp = Keypair.generate();
    vi.spyOn(api, "prepareClaim").mockResolvedValue(prepared(payerKp.publicKey, Keypair.generate()));
    const send = vi.fn();
    await expect(claimWithKnight("SQABC", undefined, "squire", { signer: { publicKey: payerKp.publicKey, send }, connection })).rejects.toThrow(/cannot sign/);
    expect(send).not.toHaveBeenCalled();
  });

  it("the browser wallet signer uses signTransaction for sign, and Privy signs with its sign-only hook", async () => {
    const kp = Keypair.generate();
    const signTransaction = vi.fn(async <T extends Transaction>(tx: T) => tx);
    const sendTransaction = vi.fn(async () => "sig");
    const ps = adapterPaySigner({ publicKey: kp.publicKey, signTransaction, sendTransaction });
    const tx = Transaction.from(Buffer.from(serverTx(kp.publicKey, Keypair.generate()), "base64"));
    await ps.sign!(tx, "mainnet-beta");
    expect(signTransaction).toHaveBeenCalledWith(tx);
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(adapterPaySigner({ publicKey: kp.publicKey }).sign).toBeUndefined();

    const hook = vi.fn(async (input: { transaction: Uint8Array; wallet: string; chain: string }) => {
      const t = Transaction.from(input.transaction);
      t.partialSign(kp);
      return { signedTransaction: new Uint8Array(t.serialize({ requireAllSignatures: false, verifySignatures: false })) };
    });
    const signed = await privySignOnly(hook, "wallet-1", tx, "mainnet-beta");
    expect(hook.mock.calls[0]![0]).toMatchObject({ wallet: "wallet-1", chain: "solana:mainnet" });
    expect(signed.signatures.find((x) => x.publicKey.equals(kp.publicKey))?.signature).toBeTruthy();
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
    vi.spyOn(api, "prepareClaim").mockResolvedValue(prepared(other, Keypair.generate()));
    const sign = vi.fn();
    await expect(claimWithKnight("SQABC", undefined, "squire", { signer: { publicKey: Keypair.generate().publicKey, sign }, connection })).rejects.toThrow(/another wallet/);
    expect(sign).not.toHaveBeenCalled();
  });

  it("maps a declined wallet and a wallet with no SOL to clear messages", async () => {
    expect(claimSendError(new Error("User rejected the request."))).toBe("You declined the transaction in your wallet.");
    expect(claimSendError(new Error("Attempt to debit an account but found no record of a prior credit."))).toBe(CLAIM_LOW_SOL);
    expect(claimSendError(new Error("insufficient lamports 0, need 3000000"))).toBe(CLAIM_LOW_SOL);
    expect(claimSendError(new Error(""))).toBe(CLAIM_FAILED_FALLBACK);
  });

  it("an unexpected prepare payload fails with the plain fallback and nothing is signed", async () => {
    const payerKp = Keypair.generate();
    vi.spyOn(api, "prepareClaim").mockResolvedValue({ status: "sign" } as never);
    const sign = vi.fn();
    await expect(claimWithKnight("SQABC", undefined, "squire", { signer: { publicKey: payerKp.publicKey, sign }, connection })).rejects.toThrow(CLAIM_FAILED_FALLBACK);
    expect(sign).not.toHaveBeenCalled();
  });

  it("stops polling on a real error, and gives a do-not-claim-again message when it runs out of tries", async () => {
    vi.spyOn(api, "confirmClaim").mockRejectedValueOnce(new ApiError(409, "mint_mismatch", "nope"));
    await expect(confirmClaimMint("SQABC", 5, 1)).rejects.toMatchObject({ code: "mint_mismatch" });
    vi.spyOn(api, "confirmClaim").mockRejectedValue(new ApiError(409, "mint_not_found", "not yet"));
    await expect(confirmClaimMint("SQABC", 3, 1)).rejects.toThrow(CLAIM_STILL_PROCESSING);
  });
});
