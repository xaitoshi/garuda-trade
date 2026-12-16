import { describe, expect, it } from "vitest";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { MPL_CORE_PROGRAM_ID } from "@metaplex-foundation/mpl-core";
import { base58 } from "@metaplex-foundation/umi/serializers";
import type { Transaction, Umi } from "@metaplex-foundation/umi";
import { FakeKnights, MetaplexCoreKnights, UserMintError, fakeSignUserMint, knightAssetAddress } from "../src/index.js";

const umi0 = createUmi("http://127.0.0.1:1");
const eddsa = umi0.eddsa;
const attrs = { tier: "squire" as const, level: 1, status: "active" as const, challengeId: "clm_abc", wins: 0, revives: 0 };
const BH = ["EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", "4uQeVj5tqViQh7yWWGStvkEG1Zmhx6uasJtWCJziofM"];

interface MockRpc {
  sent: Transaction[];
  exists: boolean;
  sendError?: string;
  sim?: { err: unknown; logs: string[] };
  balance?: number;
  blockhashes: number;
}

function rig(o: Partial<MockRpc> = {}) {
  const authority = eddsa.generateKeypair();
  const collection = eddsa.generateKeypair().publicKey;
  const m: MockRpc = { sent: [], exists: false, blockhashes: 0, ...o };
  const k = new MetaplexCoreKnights({
    rpcUrl: "http://127.0.0.1:1",
    authority,
    baseUrl: "https://garuda.markets/api",
    collection,
    userMintConfirmWaitMs: 1,
    userMintConfirmTries: 3,
    configureUmi: (umi: Umi) => {
      umi.rpc.getLatestBlockhash = async () => ({ blockhash: BH[m.blockhashes++ % BH.length]!, lastValidBlockHeight: 123 });
      umi.rpc.simulateTransaction = async () => (m.sim ? { err: m.sim.err as never, logs: m.sim.logs } : { err: null, logs: [] });
      umi.rpc.getBalance = async () => ({ basisPoints: BigInt(m.balance ?? 1_000_000_000), identifier: "SOL", decimals: 9 });
      umi.rpc.accountExists = async () => m.exists;
      umi.rpc.sendTransaction = async (tx: Transaction) => {
        if (m.sendError) throw new Error(m.sendError);
        m.sent.push(tx);
        return tx.signatures[0]!;
      };
      umi.rpc.getSignatureStatuses = async () => [{ slot: 1, confirmations: 1, error: null, commitment: "confirmed" }];
    },
  });
  return { k, m, authority, collection };
}

const decode = (b64: string) => umi0.transactions.deserialize(new Uint8Array(Buffer.from(b64, "base64")));
/** What a wallet does on signTransaction: sign the message as the fee payer, change nothing else. */
function walletSign(b64: string, kp = eddsa.generateKeypair()): string {
  const tx = decode(b64);
  const sigs = [...tx.signatures];
  sigs[0] = eddsa.sign(tx.serializedMessage, kp);
  return Buffer.from(umi0.transactions.serialize({ ...tx, signatures: sigs })).toString("base64");
}

describe("MetaplexCoreKnights buyer-paid mint: the user signs first (docs/prd/claim-user-signs-first.md)", () => {
  it("builds one legacy Core create with the user as fee payer and NO signatures at all", async () => {
    const { k, m, authority, collection } = rig();
    const user = eddsa.generateKeypair().publicKey;
    const out = await k.buildUserMint({ owner: user, payer: user, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    expect(out.asset).toBe(knightAssetAddress(authority, "clm_abc"));
    expect(out.asset).toBe(k.assetAddress("clm_abc"));
    expect(out.lastValidBlockHeight).toBe(123);
    expect(out.ticket.length).toBeGreaterThan(20);
    const tx = decode(out.transaction);
    const msg = tx.message;
    expect(msg.version).toBe("legacy");
    const keys = msg.accounts.map(String);
    expect(keys[0]).toBe(user);
    const ixs = msg.instructions.map((i) => ({ program: keys[i.programIndex], keys: i.accountIndexes.map((x) => keys[x]) }));
    expect(ixs.map((i) => i.program)).toEqual([MPL_CORE_PROGRAM_ID]);
    expect(ixs[0]!.keys).toEqual(expect.arrayContaining([user, collection, out.asset, authority.publicKey]));
    expect(msg.header.numRequiredSignatures).toBe(3);
    expect(keys.slice(0, 3)).toEqual(expect.arrayContaining([user, out.asset, authority.publicKey]));
    // Phantom blocks a transaction other keys signed before the user: every slot is empty.
    expect(tx.signatures.every((s) => s.every((b) => b === 0))).toBe(true);
    expect(m.sent).toHaveLength(0);
  });

  it("submit: checks the wallet's signature, adds the asset and authority signatures, sends once with all 3 valid", async () => {
    const { k, m, authority } = rig();
    const userKp = eddsa.generateKeypair();
    const out = await k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    const signedByUser = walletSign(out.transaction, userKp);
    const res = await k.submitUserMint({ transaction: signedByUser, orderId: "clm_abc", payer: userKp.publicKey, ticket: out.ticket });
    expect(res.asset).toBe(out.asset);
    expect(m.sent).toHaveLength(1);
    const sent = m.sent[0]!;
    const keys = sent.message.accounts.map(String);
    for (const signer of [userKp.publicKey, out.asset, authority.publicKey]) {
      const sig = sent.signatures[keys.indexOf(signer)]!;
      expect(eddsa.verify(sent.serializedMessage, sig, signer as never)).toBe(true);
    }
    expect(res.signature).toBe(base58.deserialize(sent.signatures[0]!)[0]);
    // the message the wallet signed went out unchanged
    expect(Buffer.from(sent.serializedMessage).equals(Buffer.from(decode(out.transaction).serializedMessage))).toBe(true);
  });

  const codeOf = async (p: Promise<unknown>) => p.then(() => "ok", (e) => (e instanceof UserMintError ? e.code : String(e)));

  it("refuses a different message, another wallet's transaction, a bad or missing signature, and never sends", async () => {
    const { k, m } = rig();
    const userKp = eddsa.generateKeypair();
    const other = eddsa.generateKeypair();
    const a = await k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    const b = await k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    // a's transaction with b's ticket (different blockhash = different message)
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, userKp), orderId: "clm_abc", payer: userKp.publicKey, ticket: b.ticket }))).toBe("message_mismatch");
    // one byte of the message changed after signing
    const raw = Buffer.from(walletSign(a.transaction, userKp), "base64");
    raw[raw.length - 5] = raw[raw.length - 5]! ^ 1;
    expect(await codeOf(k.submitUserMint({ transaction: raw.toString("base64"), orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    // another signed-in wallet submits this claim's transaction
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, userKp), orderId: "clm_abc", payer: other.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    // another claim id
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, userKp), orderId: "clm_zzz", payer: userKp.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    // signed by the wrong key, or not signed
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, other), orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("bad_signature");
    expect(await codeOf(k.submitUserMint({ transaction: a.transaction, orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("bad_signature");
    // garbage
    expect(await codeOf(k.submitUserMint({ transaction: "bm90IGEgdHg=", orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    expect(m.sent).toHaveLength(0);
  });

  it("stale blockhash on send is blockhash_expired; a knight that already exists is not sent again", async () => {
    const stale = rig({ sendError: "failed to send transaction: Transaction simulation failed: Blockhash not found" });
    const userKp = eddsa.generateKeypair();
    const a = await stale.k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    expect(await codeOf(stale.k.submitUserMint({ transaction: walletSign(a.transaction, userKp), orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("blockhash_expired");

    const done = rig({ exists: true });
    const b = await done.k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    const res = await done.k.submitUserMint({ transaction: walletSign(b.transaction, userKp), orderId: "clm_abc", payer: userKp.publicKey, ticket: b.ticket });
    expect(res.asset).toBe(b.asset);
    expect(done.m.sent).toHaveLength(0);
  });

  it("prepare-time simulation: a wallet short of SOL gets insufficient_sol with the amount needed; RPC trouble does not block", async () => {
    const poor = rig({ sim: { err: { InstructionError: [0, { Custom: 1 }] }, logs: ["Transfer: insufficient lamports 1000, need 2630425"] }, balance: 1000 });
    const user = eddsa.generateKeypair().publicKey;
    const e = await poor.k.buildUserMint({ owner: user, payer: user, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs }).catch((x) => x);
    expect(e).toBeInstanceOf(UserMintError);
    expect(e.code).toBe("insufficient_sol");
    expect(e.detail).toEqual({ needLamports: 3_000_000, haveLamports: 1000 });
    expect(e.message).toMatch(/0\.003 SOL/);

    const broken = rig({ sim: { err: "AccountInUse", logs: ["Program failed: custom program error: 0x0"] } });
    expect(await codeOf(broken.k.buildUserMint({ owner: user, payer: user, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs }))).toBe("simulation_failed");

    const down = rig();
    down.k.umi.rpc.simulateTransaction = async () => { throw new Error("rpc down"); };
    expect(await codeOf(down.k.buildUserMint({ owner: user, payer: user, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs }))).toBe("ok");
  });
});

describe("FakeKnights buyer-paid mint", () => {
  it("builds without minting; a wallet-signed submit lands it once; landUserMint stays idempotent", async () => {
    const f = new FakeKnights();
    const out = await f.buildUserMint({ owner: "W1", payer: "W1", name: "Knight Pip", orderId: "clm_x", frozen: true, attrs });
    expect(out.asset).toBe(f.assetAddress("clm_x"));
    expect(await f.get(out.asset)).toBeUndefined();
    expect(f.mintCalls).toBe(0);
    await expect(f.submitUserMint({ transaction: out.transaction, orderId: "clm_x", payer: "W1", ticket: out.ticket })).rejects.toMatchObject({ code: "bad_signature" });
    const r = await f.submitUserMint({ transaction: fakeSignUserMint(out.transaction, "W1"), orderId: "clm_x", payer: "W1", ticket: out.ticket });
    expect(r.asset).toBe(out.asset);
    await f.submitUserMint({ transaction: fakeSignUserMint(out.transaction, "W1"), orderId: "clm_x", payer: "W1", ticket: out.ticket });
    expect(f.submitSends).toBe(1);
    f.landUserMint(out.asset);
    expect(await f.get(out.asset)).toMatchObject({ owner: "W1", genuine: true, frozen: true, tier: "squire" });
  });
});
