import { describe, expect, it } from "vitest";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { MPL_CORE_PROGRAM_ID } from "@metaplex-foundation/mpl-core";
import { FakeKnights, MetaplexCoreKnights, knightAssetAddress } from "../src/index.js";

const eddsa = createUmi("http://127.0.0.1:1").eddsa;
const attrs = { tier: "squire" as const, level: 1, status: "active" as const, challengeId: "clm_abc", wins: 0, revives: 0 };

describe("MetaplexCoreKnights.buildUserMint (free Squire claim, user pays)", () => {
  it("builds one legacy Core create: user is fee payer and unsigned, asset key and collection authority pre-sign", async () => {
    const authority = eddsa.generateKeypair();
    const collection = eddsa.generateKeypair().publicKey;
    const k = new MetaplexCoreKnights({
      rpcUrl: "http://127.0.0.1:1",
      authority,
      baseUrl: "https://garuda.markets/api",
      collection,
      configureUmi: (umi) => {
        umi.rpc.getLatestBlockhash = async () => ({ blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 123 });
      },
    });
    const user = eddsa.generateKeypair().publicKey;
    const out = await k.buildUserMint({ owner: user, payer: user, name: "Knight Pip", orderId: "clm_abc", frozen: true, attrs });
    // same address the server-paid mint and the backfill would use for this id
    expect(out.asset).toBe(knightAssetAddress(authority, "clm_abc"));
    expect(out.asset).toBe(k.assetAddress("clm_abc"));
    expect(out.lastValidBlockHeight).toBe(123);
    const umi = createUmi("http://127.0.0.1:1");
    const tx = umi.transactions.deserialize(new Uint8Array(Buffer.from(out.transaction, "base64")));
    const msg = tx.message;
    expect(msg.version).toBe("legacy");
    const keys = msg.accounts.map(String);
    expect(keys[0]).toBe(user); // fee payer
    const ixs = msg.instructions.map((i) => ({ program: keys[i.programIndex], keys: i.accountIndexes.map((x) => keys[x]) }));
    expect(ixs.map((i) => i.program)).toEqual([MPL_CORE_PROGRAM_ID]); // no USDC transfer: $0
    expect(ixs[0]!.keys).toEqual(expect.arrayContaining([user, collection, out.asset, authority.publicKey]));
    const signers = keys.slice(0, msg.header.numRequiredSignatures);
    expect(signers).toEqual(expect.arrayContaining([user, out.asset, authority.publicKey]));
    const signed = (key: string) => tx.signatures[signers.indexOf(key)]!.some((b) => b !== 0);
    expect(signed(user)).toBe(false); // the wallet adds this one
    expect(signed(out.asset)).toBe(true);
    expect(signed(authority.publicKey)).toBe(true);
    expect(umi.eddsa.verify(tx.serializedMessage, tx.signatures[signers.indexOf(authority.publicKey)]!, authority.publicKey)).toBe(true);
  });
});

describe("FakeKnights buyer-paid mint", () => {
  it("builds without minting, and landUserMint creates the asset for the owner (idempotent)", async () => {
    const f = new FakeKnights();
    const out = await f.buildUserMint({ owner: "W1", payer: "W1", name: "Knight Pip", orderId: "clm_x", frozen: true, attrs });
    expect(out.asset).toBe(f.assetAddress("clm_x"));
    expect(await f.get(out.asset)).toBeUndefined();
    expect(f.mintCalls).toBe(0);
    f.landUserMint(out.asset);
    f.landUserMint(out.asset);
    expect(await f.get(out.asset)).toMatchObject({ owner: "W1", genuine: true, frozen: true, tier: "squire" });
  });
});
