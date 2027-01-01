import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  Key,
  createCollection,
  create,
  fetchAssetV1,
  fetchCollectionV1,
  getAssetV1GpaBuilder,
  mplCore,
  ruleSet,
  updatePlugin,
  update,
  type AssetV1,
} from "@metaplex-foundation/mpl-core";
import { mplToolbox } from "@metaplex-foundation/mpl-toolbox";
import {
  createNoopSigner,
  createSignerFromKeypair,
  generateSigner,
  keypairIdentity,
  publicKey,
  signTransaction,
  transactionBuilder,
  type Keypair,
  type KeypairSigner,
  type PublicKey,
  type Transaction,
  type TransactionBuilder,
  type Umi,
} from "@metaplex-foundation/umi";
import { createUmi } from "@metaplex-foundation/umi-bundle-defaults";
import { base58 } from "@metaplex-foundation/umi/serializers";
import { assertDevnetUrl } from "./cluster.js";
import { COLLECTION_NAME, collectionMetadataUri, fromAttributeList, tierMetadataUri, sameAttrs, toAttributeList } from "./metadata.js";
import { USER_MINT_MIN_LAMPORTS, UserMintError, type KnightInfo, type KnightNft, type MintKnightInput, type MintKnightResult, type SubmitUserMintInput, type SubmitUserMintResult, type UpdateKnightInput, type UserMintInput, type UserMintTx, type UserPaidKnightMint } from "./types.js";
import { readUserMint } from "./user-mint-message.js";

const solText = (lamports: number) => (lamports / 1e9).toFixed(4).replace(/0+$/, "").replace(/\.$/, "");

export interface MetaplexKnightsOptions {
  /**
   * RPC URL. A mainnet-looking URL is refused unless `allowMainnet` is set.
   * GARUDA_CHAIN never sets that flag. Only the KNIGHT_MINT_ENABLED path does.
   */
  rpcUrl: string;
  /** Update authority of the collection and of every knight, fee payer, and (on devnet) the treasury. */
  authority: Keypair;
  /** Where the metadata JSON and PNGs are served (the API's /nft routes for now). */
  baseUrl: string;
  /** Existing collection address. When omitted call `ensureCollection()` once. */
  collection?: string;
  /** Creator royalty in basis points on secondary sales (roadmap open question: default 5%). */
  royaltyBps?: number;
  /** Test hook: replace the Umi HTTP layer (mock RPC). */
  configureUmi?: (umi: Umi) => void;
  /** Mainnet knight mint only. Default false: a mainnet URL throws MainnetRefusedError. */
  allowMainnet?: boolean;
  /** Simulate a buyer-paid mint before handing it to the wallet. Default true. */
  simulateUserMint?: boolean;
  /** submitUserMint confirmation polling. Defaults: 20 tries x 2 s. */
  userMintConfirmTries?: number;
  userMintConfirmWaitMs?: number;
}

/** Deterministic keypair for an order's knight: the same order always means the same asset address, so a retried mint cannot duplicate. */
export function knightAssetKeypair(umi: Pick<Umi, "eddsa">, authoritySecret: Uint8Array, orderId: string): Keypair {
  const seed = createHmac("sha256", Buffer.from(authoritySecret)).update(`garuda-knight:${orderId}`).digest();
  return umi.eddsa.createKeypairFromSeed(new Uint8Array(seed));
}

/** Deterministic collection account for the mint key. Dry-run and the real create print the same address. */
export function knightCollectionKeypair(umi: Pick<Umi, "eddsa">, authoritySecret: Uint8Array): Keypair {
  const seed = createHmac("sha256", Buffer.from(authoritySecret)).update("garuda-knight-collection:v1").digest();
  return umi.eddsa.createKeypairFromSeed(new Uint8Array(seed));
}

/** Collection address the mainnet CLI will create. No network. */
export function knightCollectionAddress(authority: Keypair): string {
  return String(knightCollectionKeypair(createUmi("http://127.0.0.1:1"), authority.secretKey).publicKey);
}

/** Asset address a mint of this order will use. No network. */
export function knightAssetAddress(authority: Keypair, orderId: string): string {
  return String(knightAssetKeypair(createUmi("http://127.0.0.1:1"), authority.secretKey, orderId).publicKey);
}

const FREEZE = "permanentFreezeDelegate" as const;

/** Metaplex Core implementation of the knight NFT seam. Devnet, unless `allowMainnet` (the knight-mint config) is set. */
export class MetaplexCoreKnights implements KnightNft, UserPaidKnightMint {
  readonly umi: Umi;
  readonly authority: KeypairSigner;
  private collectionKey?: PublicKey;
  private readonly royaltyBps: number;
  private readonly baseUrl: string;

  constructor(private readonly opts: MetaplexKnightsOptions) {
    if (!opts.allowMainnet) assertDevnetUrl(opts.rpcUrl);
    this.umi = createUmi(opts.rpcUrl, { commitment: "confirmed" }).use(mplCore()).use(mplToolbox());
    this.authority = createSignerFromKeypair(this.umi, opts.authority);
    this.umi.use(keypairIdentity(opts.authority));
    opts.configureUmi?.(this.umi);
    this.baseUrl = opts.baseUrl;
    this.royaltyBps = opts.royaltyBps ?? 500;
    if (opts.collection) this.collectionKey = publicKey(opts.collection);
  }

  get collection(): string {
    if (!this.collectionKey) throw new Error("Knight collection not set: call ensureCollection() or pass `collection`");
    return this.collectionKey;
  }

  /** Asset address this order will mint. Same order, same address, including after a failed attempt. */
  assetAddress(orderId: string): string {
    return String(knightAssetKeypair(this.umi, this.opts.authority.secretKey, orderId).publicKey);
  }

  /**
   * Create the Garuda Knights collection at the address derived from the mint key (that key is the update authority).
   * Idempotent: an account that already exists is left alone. The mainnet CLI calls this only with --yes.
   */
  async ensureFixedCollection(): Promise<{ collection: string; created: boolean }> {
    const collection = createSignerFromKeypair(this.umi, knightCollectionKeypair(this.umi, this.opts.authority.secretKey));
    const existing = await this.umi.rpc.getAccount(collection.publicKey);
    if (existing.exists) {
      this.collectionKey = collection.publicKey;
      return { collection: String(collection.publicKey), created: false };
    }
    await createCollection(this.umi, {
      collection,
      name: COLLECTION_NAME,
      uri: collectionMetadataUri(this.baseUrl),
      updateAuthority: publicKey(this.authority.publicKey),
      plugins: [
        {
          type: "Royalties",
          basisPoints: this.royaltyBps,
          creators: [{ address: this.authority.publicKey, percentage: 100 }],
          ruleSet: ruleSet("None"),
        },
      ],
    }).sendAndConfirm(this.umi);
    this.collectionKey = collection.publicKey;
    return { collection: String(collection.publicKey), created: true };
  }

  /** Create the Garuda collection (with the Royalties plugin) unless one is configured. Returns its address. */
  async ensureCollection(): Promise<{ collection: string; signature?: string }> {
    if (this.collectionKey) return { collection: this.collectionKey };
    const collection = generateSigner(this.umi);
    const res = await createCollection(this.umi, {
      collection,
      name: COLLECTION_NAME,
      uri: collectionMetadataUri(this.baseUrl),
      plugins: [
        {
          type: "Royalties",
          basisPoints: this.royaltyBps,
          creators: [{ address: this.authority.publicKey, percentage: 100 }],
          ruleSet: ruleSet("None"),
        },
      ],
    }).sendAndConfirm(this.umi);
    this.collectionKey = collection.publicKey;
    return { collection: collection.publicKey, signature: base58.deserialize(res.signature)[0] };
  }

  async get(address: string): Promise<KnightInfo | undefined> {
    let pk: PublicKey;
    try {
      pk = publicKey(address);
    } catch {
      return undefined;
    }
    let asset: AssetV1;
    try {
      asset = await fetchAssetV1(this.umi, pk);
    } catch (e) {
      const name = (e as Error)?.name ?? "";
      if (name === "AccountNotFoundError" || name === "UnexpectedAccountError" || name === "DeserializingError" || /not found|deserializ|expected/i.test((e as Error)?.message ?? "")) return undefined;
      throw e;
    }
    return this.toInfo(asset);
  }

  private toInfo(asset: AssetV1): KnightInfo | undefined {
    const attrs = fromAttributeList(asset.attributes?.attributeList ?? []);
    const inCollection = asset.updateAuthority.type === "Collection" && asset.updateAuthority.address === this.collection;
    // Attributes written by anyone but our authority do not count: the plugin authority must be the update authority.
    const attrAuthorityOk = asset.attributes?.authority.type === "UpdateAuthority";
    if (!attrs) return undefined;
    return {
      ...attrs,
      asset: asset.publicKey,
      owner: asset.owner,
      frozen: asset[FREEZE]?.frozen ?? false,
      name: asset.name,
      uri: asset.uri,
      genuine: inCollection && attrAuthorityOk && asset[FREEZE]?.authority.type === "UpdateAuthority",
    };
  }

  async mint(input: MintKnightInput): Promise<MintKnightResult> {
    const kp = knightAssetKeypair(this.umi, this.opts.authority.secretKey, input.orderId);
    const signer = createSignerFromKeypair(this.umi, kp);
    const existing = await this.umi.rpc.getAccount(signer.publicKey);
    if (existing.exists) return { asset: signer.publicKey, alreadyMinted: true };
    const collection = await fetchCollectionV1(this.umi, publicKey(this.collection));
    const res = await create(this.umi, {
      asset: signer,
      collection,
      name: input.name,
      uri: tierMetadataUri(this.baseUrl, input.attrs.tier),
      owner: publicKey(input.owner),
      plugins: [
        { type: "Attributes", attributeList: toAttributeList(input.attrs), authority: { type: "UpdateAuthority" } },
        { type: "PermanentFreezeDelegate", frozen: input.frozen, authority: { type: "UpdateAuthority" } },
      ],
    }).sendAndConfirm(this.umi);
    return { asset: signer.publicKey, signature: base58.deserialize(res.signature)[0], alreadyMinted: false };
  }

  /**
   * Buyer-paid mint for a free Squire claim: the same Core create as `mint` (same asset address, plugins and URI), but the
   * user's wallet is the fee payer and rent payer. Built UNSIGNED: the wallet signs first and the server adds the asset and
   * authority signatures in `submitUserMint` (docs/prd/claim-user-signs-first.md). Phantom blocks transactions that other keys
   * signed before the user. Nothing here costs the mint key any SOL.
   */
  async buildUserMint(input: UserMintInput): Promise<UserMintTx> {
    const asset = createSignerFromKeypair(this.umi, knightAssetKeypair(this.umi, this.opts.authority.secretKey, input.orderId));
    const payer = createNoopSigner(publicKey(input.payer));
    const ix = create(this.umi, {
      asset,
      collection: { publicKey: publicKey(this.collection), oracles: [], lifecycleHooks: [] },
      name: input.name,
      uri: tierMetadataUri(this.baseUrl, input.attrs.tier),
      owner: publicKey(input.owner),
      payer,
      authority: this.authority,
      plugins: [
        { type: "Attributes", attributeList: toAttributeList(input.attrs), authority: { type: "UpdateAuthority" } },
        { type: "PermanentFreezeDelegate", frozen: input.frozen, authority: { type: "UpdateAuthority" } },
      ],
    });
    const bh = await this.umi.rpc.getLatestBlockhash({ commitment: "confirmed" });
    const tx = ix.setFeePayer(payer).useLegacyVersion().setBlockhash(bh).build(this.umi);
    if (this.opts.simulateUserMint !== false) await this.preflightUserMint(tx, input.payer);
    return {
      transaction: Buffer.from(this.umi.transactions.serialize(tx)).toString("base64"),
      asset: asset.publicKey,
      blockhash: bh.blockhash,
      lastValidBlockHeight: bh.lastValidBlockHeight,
      ticket: this.userMintTicket(input.orderId, input.payer, tx),
    };
  }

  /**
   * HMAC over the claim id, the payer and the canonical mint, keyed off the mint key.
   * Binds the instructions and account roles, not a priority fee, a Lighthouse assertion, or a refreshed blockhash
   * (docs/prd/claim-mismatch-fix.md, docs/prd/claim-lighthouse-fix.md).
   */
  private userMintTicket(orderId: string, payer: string, tx: Transaction): string {
    const view = readUserMint(tx);
    if (!view.ok) throw new Error("Knight mint transaction is not a plain legacy mint");
    const key = createHmac("sha256", Buffer.from(this.opts.authority.secretKey)).update("garuda-claim-ticket:v2").digest();
    const digest = createHash("sha256").update(view.canonical).digest("hex");
    return createHmac("sha256", key).update(`v2:${orderId}:${payer}:${digest}`).digest("base64url");
  }

  /** Simulate the unsigned mint (no signature check, its own blockhash). A wallet short of SOL gets a clear error before it is asked to sign. */
  private async preflightUserMint(tx: Transaction, payer: string): Promise<void> {
    let sim: Awaited<ReturnType<Umi["rpc"]["simulateTransaction"]>>;
    try {
      sim = await this.umi.rpc.simulateTransaction(tx, { verifySignatures: false, replaceRecentBlockhash: false, commitment: "confirmed" });
    } catch {
      return; // RPC trouble is not the user's fault: submit still sends with preflight on
    }
    if (!sim.err) return;
    const text = JSON.stringify(sim.err) + "\n" + (sim.logs ?? []).join("\n");
    let have: number | undefined;
    try {
      have = Number((await this.umi.rpc.getBalance(publicKey(payer))).basisPoints);
    } catch {
      have = undefined;
    }
    if ((have !== undefined && have < USER_MINT_MIN_LAMPORTS) || /insufficient|AccountNotFound|no record of a prior credit/i.test(text)) {
      throw new UserMintError(
        "insufficient_sol",
        `This wallet needs about ${solText(USER_MINT_MIN_LAMPORTS)} SOL for the network fee and the knight's rent${have !== undefined ? ` (it has ${solText(have)} SOL)` : ""}. Add a little SOL and try again.`,
        { needLamports: USER_MINT_MIN_LAMPORTS, ...(have !== undefined ? { haveLamports: have } : {}) },
      );
    }
    const last = (sim.logs ?? []).filter((l) => /error|failed/i.test(l)).pop() ?? JSON.stringify(sim.err);
    throw new UserMintError("simulation_failed", "The knight mint would fail right now: " + last.slice(0, 200));
  }

  /**
   * The wallet signed the unsigned mint from `buildUserMint`. The ticket binds the canonical mint, so a priority fee, a
   * Lighthouse assertion, or a refreshed blockhash is allowed (docs/prd/claim-lighthouse-fix.md). The assertions stay in the
   * transaction: the payer signed them. The payer must still pay and have signed the submitted message, and the signers
   * must be exactly payer, asset and authority. Then sign as the asset key and the authority, send that same transaction,
   * and wait for confirmation, resending while waiting. Already minted: returns without sending.
   */
  async submitUserMint(input: SubmitUserMintInput): Promise<SubmitUserMintResult> {
    let tx: Transaction;
    try {
      tx = this.umi.transactions.deserialize(new Uint8Array(Buffer.from(input.transaction, "base64")));
    } catch {
      throw new UserMintError("message_mismatch", "That is not the claim transaction we prepared. Start the claim again.", { diff: "note=unparseable" });
    }
    const view = readUserMint(tx);
    if (!view.ok) {
      throw new UserMintError("message_mismatch", "Your wallet returned a different transaction than the one we prepared. Start the claim again, or try another wallet.", { diff: view.summary });
    }
    const expected = Buffer.from(this.userMintTicket(input.orderId, input.payer, tx));
    const got = Buffer.from(String(input.ticket));
    if (expected.length !== got.length || !timingSafeEqual(expected, got)) {
      throw new UserMintError("message_mismatch", "Your wallet returned a different transaction than the one we prepared. Start the claim again, or try another wallet.", { diff: view.summary });
    }
    const keys = tx.message.accounts.map(String);
    const nSig = tx.message.header.numRequiredSignatures;
    const writableSigners = nSig - tx.message.header.numReadonlySignedAccounts;
    if (keys[0] !== input.payer || writableSigners < 1) throw new UserMintError("wrong_payer", "The claim must be paid by the signed-in wallet.");
    const kp = knightAssetKeypair(this.umi, this.opts.authority.secretKey, input.orderId);
    const signers = keys.slice(0, nSig);
    const want = [input.payer, String(kp.publicKey), String(this.authority.publicKey)];
    if (signers.length !== 3 || !want.every((k) => signers.includes(k))) throw new UserMintError("bad_signers", "Unexpected signers on the claim transaction.");
    // Slot 0 is the fee payer. A signature in another slot does not pay, and is not accepted.
    const userSig = tx.signatures[0];
    if (!userSig || userSig.length !== 64 || !this.umi.eddsa.verify(tx.serializedMessage, userSig, publicKey(input.payer))) {
      throw new UserMintError("bad_signature", "Your wallet's signature is missing or invalid. Approve the claim in your wallet again.");
    }
    const signature = base58.deserialize(userSig)[0];
    const done = (): SubmitUserMintResult => ({ asset: String(kp.publicKey), signature, ...(view.changes ? { changes: view.changes } : {}) });
    if (await this.umi.rpc.accountExists(kp.publicKey)) return done();
    const signed = await signTransaction(tx, [createSignerFromKeypair(this.umi, kp), this.authority]);
    try {
      await this.umi.rpc.sendTransaction(signed, { skipPreflight: false, preflightCommitment: "confirmed" });
    } catch (e) {
      const msg = String((e as Error)?.message ?? e);
      if (/blockhash not found|block height exceeded|BlockhashNotFound/i.test(msg)) {
        throw new UserMintError("blockhash_expired", "That took a little long and the transaction expired. Approve once more in your wallet.");
      }
      if (/insufficient|no record of a prior credit/i.test(msg)) {
        throw new UserMintError("insufficient_sol", `This wallet needs about ${solText(USER_MINT_MIN_LAMPORTS)} SOL for the network fee and the knight's rent.`, { needLamports: USER_MINT_MIN_LAMPORTS });
      }
      throw new UserMintError("send_failed", "The network did not take the claim transaction: " + msg.slice(0, 200));
    }
    const waitMs = this.opts.userMintConfirmWaitMs ?? 2_000;
    const tries = this.opts.userMintConfirmTries ?? 20;
    for (let i = 0; i < tries; i++) {
      const [st] = await this.umi.rpc.getSignatureStatuses([userSig]).catch(() => [null]);
      if (st?.error) throw new UserMintError("send_failed", "The claim transaction failed onchain: " + JSON.stringify(st.error).slice(0, 200));
      if (st && (st.commitment === "confirmed" || st.commitment === "finalized")) return done();
      await new Promise((r) => setTimeout(r, waitMs));
      // Same bytes, same signature: resending cannot double-mint (and the asset address can only be created once).
      await this.umi.rpc.sendTransaction(signed, { skipPreflight: true }).catch(() => undefined);
    }
    if (await this.umi.rpc.accountExists(kp.publicKey).catch(() => false)) return done();
    throw new UserMintError("not_confirmed", "The claim was sent but is not confirmed yet. Keep this page open; it is safe to try again.");
  }

  async update(input: UpdateKnightInput): Promise<string | undefined> {
    const asset = await fetchAssetV1(this.umi, publicKey(input.asset));
    const cur = this.toInfo(asset);
    if (!cur) throw new Error(`Knight ${input.asset} is not a Garuda knight`);
    const collection = await fetchCollectionV1(this.umi, publicKey(this.collection));
    const wantUri = tierMetadataUri(this.baseUrl, input.attrs.tier);
    let b: TransactionBuilder = transactionBuilder();
    // Compare the RAW list too: a knight minted before Funded scaling stores level as a tier name, which parses as
    // Lv.1 (equal attrs) but must still be rewritten in the new shape.
    const rawNow = JSON.stringify(asset.attributes?.attributeList ?? []);
    if (!sameAttrs(cur, input.attrs) || rawNow !== JSON.stringify(toAttributeList(input.attrs))) {
      b = b.add(updatePlugin(this.umi, { asset: asset.publicKey, collection: collection.publicKey, plugin: { type: "Attributes", attributeList: toAttributeList(input.attrs) } }));
    }
    if (cur.frozen !== input.frozen) {
      b = b.add(updatePlugin(this.umi, { asset: asset.publicKey, collection: collection.publicKey, plugin: { type: "PermanentFreezeDelegate", frozen: input.frozen } }));
    }
    if (cur.uri !== wantUri) {
      b = b.add(update(this.umi, { asset, collection, uri: wantUri }));
    }
    if (b.items.length === 0) return undefined;
    const res = await b.sendAndConfirm(this.umi);
    return base58.deserialize(res.signature)[0];
  }

  async listByOwner(owner: string): Promise<KnightInfo[]> {
    const accts = await getAssetV1GpaBuilder(this.umi).whereField("key", Key.AssetV1).whereField("owner", publicKey(owner)).getDeserialized();
    return accts.map((a) => this.toInfo(a)).filter((x): x is KnightInfo => x !== undefined && x.genuine);
  }
}
