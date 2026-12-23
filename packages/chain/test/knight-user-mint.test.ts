import { describe, expect, it } from "vitest";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { MPL_CORE_PROGRAM_ID } from "@metaplex-foundation/mpl-core";
import { publicKey, type Instruction, type Transaction, type Umi } from "@metaplex-foundation/umi";
import { base58 } from "@metaplex-foundation/umi/serializers";
import { AddressLookupTableAccount, ComputeBudgetProgram, Keypair as Web3Keypair, Transaction as Web3Transaction, TransactionMessage as Web3Message, VersionedTransaction } from "@solana/web3.js";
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
  return signTx(tx, kp);
}
function signTx(tx: Transaction, kp: ReturnType<typeof eddsa.generateKeypair>): string {
  const sigs = [...tx.signatures];
  sigs[0] = eddsa.sign(tx.serializedMessage, kp);
  return Buffer.from(umi0.transactions.serialize({ ...tx, signatures: sigs })).toString("base64");
}
/** web3.js recompile: the same edit Phantom / Solflare make when they add a priority fee (accounts get re-sorted). */
function walletAddsPriorityFee(b64: string, secret: Uint8Array): string {
  const tx = Web3Transaction.from(Buffer.from(b64, "base64"));
  tx.instructions.unshift(
    ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
    ComputeBudgetProgram.setComputeUnitPrice({ microLamports: 50_000 }),
  );
  tx.partialSign(Web3Keypair.fromSecretKey(secret));
  return Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
}
/** A wallet that refreshes the blockhash by recompiling. Account order inside a role can change with the hash. */
function walletRefreshesBlockhash(b64: string, secret: Uint8Array, blockhash: string): string {
  const tx = Web3Transaction.from(Buffer.from(b64, "base64"));
  tx.recentBlockhash = blockhash;
  tx.partialSign(Web3Keypair.fromSecretKey(secret));
  return Buffer.from(tx.serialize({ requireAllSignatures: false, verifySignatures: false })).toString("base64");
}
function decompile(tx: Transaction): Instruction[] {
  const m = tx.message;
  const nSig = m.header.numRequiredSignatures;
  const nRoS = m.header.numReadonlySignedAccounts;
  const nRoU = m.header.numReadonlyUnsignedAccounts;
  const role = (i: number) => ({ isSigner: i < nSig, isWritable: i < nSig ? i < nSig - nRoS : i < m.accounts.length - nRoU });
  return m.instructions.map((ix) => ({
    programId: m.accounts[ix.programIndex]!,
    data: ix.data,
    keys: ix.accountIndexes.map((i) => ({ pubkey: m.accounts[i]!, ...role(i) })),
  }));
}
const BUDGET_PROGRAM = publicKey("ComputeBudget111111111111111111111111111111");
function compile(payer: string, ixs: Instruction[], blockhash: string, version: "legacy" | 0 | 1 = "legacy"): Transaction {
  return umi0.transactions.create({
    version,
    payer: publicKey(payer),
    instructions: ixs,
    blockhash,
    ...(version === 1 ? { transactionConfig: { computeUnitLimit: 400_000 } } : {}),
  });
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
    // a second build differs only by blockhash. The ticket binds the mint, not the hash, so the two tickets match.
    expect(b.blockhash).not.toBe(a.blockhash);
    expect(b.ticket).toBe(a.ticket);
    // one byte of the message changed after signing
    const raw = Buffer.from(walletSign(a.transaction, userKp), "base64");
    raw[raw.length - 5] = raw[raw.length - 5]! ^ 1;
    expect(await codeOf(k.submitUserMint({ transaction: raw.toString("base64"), orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    // another signed-in wallet submits this claim's transaction
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, userKp), orderId: "clm_abc", payer: other.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    // another claim id
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, userKp), orderId: "clm_zzz", payer: userKp.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    // signed by the wrong key, or not signed, or the payer signature sitting in another slot
    expect(await codeOf(k.submitUserMint({ transaction: walletSign(a.transaction, other), orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("bad_signature");
    expect(await codeOf(k.submitUserMint({ transaction: a.transaction, orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("bad_signature");
    const swapped = decode(walletSign(a.transaction, userKp));
    const sigs = [...swapped.signatures];
    const slot0 = sigs[0]!;
    sigs[0] = sigs[1]!;
    sigs[1] = slot0;
    const wrongSlot = Buffer.from(umi0.transactions.serialize({ ...swapped, signatures: sigs })).toString("base64");
    expect(await codeOf(k.submitUserMint({ transaction: wrongSlot, orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("bad_signature");
    // garbage
    expect(await codeOf(k.submitUserMint({ transaction: "bm90IGEgdHg=", orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket }))).toBe("message_mismatch");
    expect(m.sent).toHaveLength(0);
  });

  it("accepts a priority fee, a refreshed blockhash, and a v0 re-encode, and still rejects a tampered mint", async () => {
    const { k, m, authority } = rig();
    const userKp = eddsa.generateKeypair();
    const other = eddsa.generateKeypair();
    const a = await k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    const coreData = Buffer.from(decode(a.transaction).message.instructions[0]!.data);
    const submit = (transaction: string, ticket = a.ticket) => k.submitUserMint({ transaction, orderId: "clm_abc", payer: userKp.publicKey, ticket });

    const priced = walletAddsPriorityFee(a.transaction, userKp.secretKey);
    const pricedRes = await submit(priced);
    expect(pricedRes.changes).toBe("budget=2");
    expect(m.sent).toHaveLength(1);
    const sent = m.sent[0]!;
    expect(Buffer.from(sent.serializedMessage).equals(Buffer.from(decode(priced).serializedMessage))).toBe(true);
    const sentIxs = sent.message.instructions.map((ix) => ({ program: String(sent.message.accounts[ix.programIndex]), data: Buffer.from(ix.data) }));
    expect(sentIxs.filter((ix) => ix.program === "ComputeBudget111111111111111111111111111111")).toHaveLength(2);
    expect(sentIxs.some((ix) => ix.data.equals(coreData))).toBe(true);
    for (const signer of [userKp.publicKey, a.asset, authority.publicKey]) {
      const sig = sent.signatures[sent.message.accounts.map(String).indexOf(String(signer))]!;
      expect(eddsa.verify(sent.serializedMessage, sig, signer as never)).toBe(true);
    }

    const fresh = walletRefreshesBlockhash(a.transaction, userKp.secretKey, BH[1]!);
    const freshRes = await submit(fresh);
    expect(freshRes.changes).toBeUndefined();
    expect(m.sent[1]!.message.blockhash).toBe(BH[1]);
    expect(eddsa.verify(m.sent[1]!.serializedMessage, m.sent[1]!.signatures[0]!, userKp.publicKey)).toBe(true);

    const ixs = decompile(decode(a.transaction));
    const heapAndCap = [
      { programId: BUDGET_PROGRAM, keys: [], data: Uint8Array.from([1, 0x00, 0x80, 0x00, 0x00]) },
      { programId: BUDGET_PROGRAM, keys: [], data: Uint8Array.from([4, 0x40, 0x42, 0x0f, 0x00]) },
      ...ixs,
    ];
    expect((await submit(signTx(compile(userKp.publicKey, heapAndCap, a.blockhash), userKp))).changes).toBe("budget=2");

    const v0 = signTx(compile(userKp.publicKey, ixs, a.blockhash, 0), userKp);
    expect((await submit(v0)).changes).toBe("version=v0");
    expect(decode(v0).message.version).toBe(0);
    expect(decode(v0).message.addressLookupTables).toHaveLength(0);

    const v1 = signTx(compile(userKp.publicKey, ixs, a.blockhash, 1), userKp);
    expect((await submit(v1)).changes).toBe("version=v1");

    const refuse = async (tx: Transaction) => {
      const err = await submit(signTx(tx, userKp)).catch((e) => e);
      expect(err).toBeInstanceOf(UserMintError);
      expect(err.code).toBe("message_mismatch");
      expect(err.detail.diff).toMatch(/programs=|alts=|note=/);
      expect(String(err.detail.diff)).not.toContain(String(userKp.publicKey));
      expect(String(err.detail.diff)).not.toContain(String(other.publicKey));
      expect(String(err.detail.diff)).not.toContain(String(a.asset));
      return err.detail.diff as string;
    };
    const owner = ixs.map((ix) => ({ ...ix, keys: ix.keys.map((k) => ({ ...k })) }));
    owner[0]!.keys[4] = { pubkey: other.publicKey, isSigner: false, isWritable: false };
    await refuse(compile(userKp.publicKey, owner, a.blockhash));
    const collection = ixs.map((ix) => ({ ...ix, keys: ix.keys.map((k) => ({ ...k })) }));
    collection[0]!.keys[1] = { ...collection[0]!.keys[1]!, pubkey: other.publicKey };
    await refuse(compile(userKp.publicKey, collection, a.blockhash));
    const asset = ixs.map((ix) => ({ ...ix, keys: ix.keys.map((k) => ({ ...k })) }));
    asset[0]!.keys[0] = { ...asset[0]!.keys[0]!, pubkey: other.publicKey };
    await refuse(compile(userKp.publicKey, asset, a.blockhash));
    const transferData = new Uint8Array(12);
    transferData[0] = 2;
    transferData[4] = 1;
    const transfer = [
      ...ixs,
      {
        programId: publicKey("11111111111111111111111111111111"),
        data: transferData,
        keys: [
          { pubkey: userKp.publicKey, isSigner: true, isWritable: true },
          { pubkey: other.publicKey, isSigner: false, isWritable: true },
        ],
      },
    ];
    expect(await refuse(compile(userKp.publicKey, transfer, a.blockhash))).toMatch(/1111\.\.1111/);
    const extraSigner = ixs.map((ix) => ({ ...ix, keys: [...ix.keys, { pubkey: other.publicKey, isSigner: true, isWritable: false }] }));
    expect(await refuse(compile(userKp.publicKey, extraSigner, a.blockhash))).toMatch(/signers=4/);
    const deprecatedBudget = [{ programId: BUDGET_PROGRAM, keys: [], data: Uint8Array.from([0, 0, 0, 0, 0]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, deprecatedBudget, a.blockhash))).toMatch(/badBudget=1/);
    const budgetWithAccount = [{ programId: BUDGET_PROGRAM, keys: [{ pubkey: userKp.publicKey, isSigner: false, isWritable: true }], data: Uint8Array.from([2, 0x80, 0x1a, 0x06, 0x00]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, budgetWithAccount, a.blockhash))).toMatch(/badBudget=1/);
    // A v0 message that loads an account through a lookup table. The signature does not commit to that address.
    const legacy = Web3Transaction.from(Buffer.from(a.transaction, "base64"));
    const hidden = legacy.instructions[0]!.keys.find((k) => !k.isSigner)!.pubkey;
    const tableKey = Web3Keypair.generate().publicKey;
    const table = new AddressLookupTableAccount({
      key: tableKey,
      state: { deactivationSlot: 2n ** 64n - 1n, lastExtendedSlot: 0, lastExtendedSlotStartIndex: 0, authority: tableKey, addresses: [hidden] },
    });
    const v0Lookup = new VersionedTransaction(
      new Web3Message({ payerKey: legacy.feePayer!, recentBlockhash: a.blockhash, instructions: legacy.instructions }).compileToV0Message([table]),
    );
    expect(v0Lookup.message.addressTableLookups.length).toBeGreaterThan(0);
    expect(await refuse(decode(Buffer.from(v0Lookup.serialize()).toString("base64")))).toMatch(/address-lookup/);
    // the tampered ones were not sent; the five accepted edits above were
    expect(m.sent).toHaveLength(5);
  });

  it("accepts Lighthouse assertions around the mint and still rejects a signer, a transfer, and a memory write", async () => {
    const { k, m, authority } = rig();
    const userKp = eddsa.generateKeypair();
    const other = eddsa.generateKeypair();
    const a = await k.buildUserMint({ owner: userKp.publicKey, payer: userKp.publicKey, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    const ixs = decompile(decode(a.transaction));
    const submit = (transaction: string) => k.submitUserMint({ transaction, orderId: "clm_abc", payer: userKp.publicKey, ticket: a.ticket });
    const LH = publicKey("L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95");
    const payerKey = { pubkey: userKp.publicKey, isSigner: true, isWritable: true };
    // Discriminant 5 is AssertAccountInfo, 6 is AssertAccountInfoMulti. Both only read.
    const assertPayer = (disc: number): Instruction => ({ programId: LH, keys: [payerKey], data: Uint8Array.from([disc, 0]) });
    const around = [assertPayer(5), assertPayer(6), ...ixs, assertPayer(5)];
    const signed = signTx(compile(userKp.publicKey, around, a.blockhash), userKp);
    const res = await submit(signed);
    expect(res.changes).toBe("lighthouse=3 L2TE..3S95");
    expect(res.changes).not.toContain(String(LH));
    expect(m.sent).toHaveLength(1);
    const sent = m.sent[0]!;
    expect(Buffer.from(sent.serializedMessage).equals(Buffer.from(decode(signed).serializedMessage))).toBe(true);
    const sentPrograms = sent.message.instructions.map((ix) => String(sent.message.accounts[ix.programIndex]));
    expect(sentPrograms).toEqual([String(LH), String(LH), MPL_CORE_PROGRAM_ID, String(LH)]);
    expect(sent.message.header.numRequiredSignatures).toBe(3);
    for (const signer of [userKp.publicKey, a.asset, authority.publicKey]) {
      const sig = sent.signatures[sent.message.accounts.map(String).indexOf(String(signer))]!;
      expect(eddsa.verify(sent.serializedMessage, sig, signer as never)).toBe(true);
    }

    const limit = { programId: BUDGET_PROGRAM, keys: [], data: Uint8Array.from([2, 0x80, 0x1a, 0x06, 0x00]) };
    const price = { programId: BUDGET_PROGRAM, keys: [], data: Uint8Array.from([3, 0x50, 0xc3, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]) };
    const clock = { programId: LH, keys: [], data: Uint8Array.from([15, 0]) };
    const mixed = signTx(compile(userKp.publicKey, [limit, price, assertPayer(5), ...ixs, clock], BH[1]!), userKp);
    const mixedRes = await submit(mixed);
    expect(mixedRes.changes).toBe("budget=2 lighthouse=2 L2TE..3S95");
    expect(m.sent[1]!.message.blockhash).toBe(BH[1]);
    expect(eddsa.verify(m.sent[1]!.serializedMessage, m.sent[1]!.signatures[0]!, userKp.publicKey)).toBe(true);
    const mixedPrograms = m.sent[1]!.message.instructions.map((ix) => String(m.sent[1]!.message.accounts[ix.programIndex]));
    expect(mixedPrograms.filter((id) => id === String(LH))).toHaveLength(2);
    expect(mixedPrograms.filter((id) => id === String(BUDGET_PROGRAM))).toHaveLength(2);

    // A new writable account that only an assertion names. The assertion cannot debit it, and the mint never sees it.
    const extra = eddsa.generateKeypair().publicKey;
    const withExtra = [
      { programId: LH, keys: [{ pubkey: extra, isSigner: false, isWritable: true }], data: Uint8Array.from([9, 0]) },
      ...ixs,
      assertPayer(5),
    ];
    const extraRes = await submit(signTx(compile(userKp.publicKey, withExtra, a.blockhash), userKp));
    expect(extraRes.changes).toBe("lighthouse=2 L2TE..3S95");
    expect(m.sent[2]!.message.accounts.map(String)).toContain(String(extra));
    expect(m.sent[2]!.message.header.numRequiredSignatures).toBe(3);

    const refuse = async (tx: Transaction) => {
      const err = await submit(signTx(tx, userKp)).catch((e) => e);
      expect(err).toBeInstanceOf(UserMintError);
      expect(err.code).toBe("message_mismatch");
      expect(String(err.detail.diff)).not.toContain(String(LH));
      expect(String(err.detail.diff)).not.toContain(String(userKp.publicKey));
      expect(String(err.detail.diff)).not.toContain(String(other.publicKey));
      expect(String(err.detail.diff)).not.toContain(String(a.asset));
      return err.detail.diff as string;
    };
    const addedSigner = [{ programId: LH, keys: [{ pubkey: other.publicKey, isSigner: true, isWritable: false }], data: Uint8Array.from([5, 0]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, addedSigner, a.blockhash))).toMatch(/signers=4/);
    expect(await refuse(compile(userKp.publicKey, addedSigner, a.blockhash))).toMatch(/note=extra-signer/);
    expect(await refuse(compile(userKp.publicKey, addedSigner, a.blockhash))).toContain("L2TE..3S95");

    const transferData = new Uint8Array(12);
    transferData[0] = 2;
    transferData[4] = 1;
    const transfer = [
      assertPayer(5),
      ...ixs,
      {
        programId: publicKey("11111111111111111111111111111111"),
        data: transferData,
        keys: [
          { pubkey: userKp.publicKey, isSigner: true, isWritable: true },
          { pubkey: other.publicKey, isSigner: false, isWritable: true },
        ],
      },
    ];
    expect(await refuse(compile(userKp.publicKey, transfer, a.blockhash))).toMatch(/1111\.\.1111/);

    // MemoryWrite (0) and MemoryClose (1) move lamports. An unknown discriminant does too, as far as we know.
    const memoryWrite = [{ programId: LH, keys: [payerKey, { pubkey: other.publicKey, isSigner: false, isWritable: true }], data: Uint8Array.from([0, 1, 2]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, memoryWrite, a.blockhash))).toMatch(/badLighthouse=1/);
    const memoryClose = [{ programId: LH, keys: [payerKey], data: Uint8Array.from([1, 0]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, memoryClose, a.blockhash))).toMatch(/badLighthouse=1/);
    const unknown = [{ programId: LH, keys: [], data: Uint8Array.from([18]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, unknown, a.blockhash))).toMatch(/badLighthouse=1/);
    const empty = [{ programId: LH, keys: [], data: new Uint8Array() }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, empty, a.blockhash))).toMatch(/badLighthouse=1/);

    // Promoting a mint account from readonly to writable changes the mint's own flags, so the ticket fails.
    const readonly = ixs[0]!.keys.find((key) => !key.isWritable);
    expect(readonly).toBeTruthy();
    const promoted = [{ programId: LH, keys: [{ pubkey: readonly!.pubkey, isSigner: readonly!.isSigner, isWritable: true }], data: Uint8Array.from([5, 0]) }, ...ixs];
    expect(await refuse(compile(userKp.publicKey, promoted, a.blockhash))).toMatch(/lighthouse=1/);

    expect(m.sent).toHaveLength(3);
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
    const edited = JSON.parse(Buffer.from(out.transaction, "base64").toString()) as { message: string; signatures: Record<string, string> };
    const body = JSON.parse(edited.message) as { blockhash: string; budget?: string[]; lighthouse?: string[]; extra?: unknown };
    body.blockhash = "refreshed";
    body.budget = ["limit", "price"];
    body.lighthouse = ["before", "before", "after"];
    edited.message = JSON.stringify(body);
    const resigned = fakeSignUserMint(Buffer.from(JSON.stringify({ message: edited.message, signatures: {} })).toString("base64"), "W1");
    const again = await f.submitUserMint({ transaction: resigned, orderId: "clm_x", payer: "W1", ticket: out.ticket });
    expect(again.changes).toBe("budget=2 lighthouse=3 L2TE..3S95");
    body.extra = { transfer: 1 };
    const stolen = fakeSignUserMint(Buffer.from(JSON.stringify({ message: JSON.stringify(body), signatures: {} })).toString("base64"), "W1");
    await expect(f.submitUserMint({ transaction: stolen, orderId: "clm_x", payer: "W1", ticket: out.ticket })).rejects.toMatchObject({ code: "message_mismatch" });
    await f.submitUserMint({ transaction: fakeSignUserMint(out.transaction, "W1"), orderId: "clm_x", payer: "W1", ticket: out.ticket });
    expect(f.submitSends).toBe(1);
    f.landUserMint(out.asset);
    expect(await f.get(out.asset)).toMatchObject({ owner: "W1", genuine: true, frozen: true, tier: "squire" });
  });
});
