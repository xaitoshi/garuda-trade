import { createPhoenixClient, Side } from "@ellipsis-labs/rise";
import {
  AccountRole,
  appendTransactionMessageInstructions,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createSolanaRpcSubscriptions,
  createTransactionMessage,
  getSignatureFromTransaction,
  pipe,
  sendAndConfirmTransactionFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { assertFundedLiveEndpoint, type FundedVenue, type VenueOrder } from "./funded-live.js";

/**
 * Devnet-only Phoenix sender. Constructing it with a mainnet URL or with perp-api.phoenix.trade throws
 * before a client is built. Tests never call place(). The isolated-market route Phoenix publishes does
 * not take a trader subaccount index; the index Garuda computes is kept on the audit row for a later
 * register-trader call. This sender uses the same isolated market order the existing router uses.
 */
export class DevnetPhoenixVenue implements FundedVenue {
  readonly name = "phoenix-devnet";
  private constructor(
    private readonly px: ReturnType<typeof createPhoenixClient>,
    private readonly signer: KeyPairSigner,
    private readonly firmAuthority: string,
    private readonly rpc: ReturnType<typeof createSolanaRpc>,
    private readonly send: ReturnType<typeof sendAndConfirmTransactionFactory>,
    readonly signerIsOwner: boolean,
  ) {}

  static async create(o: {
    apiUrl: string;
    rpcUrl: string;
    wsUrl?: string;
    firmAuthority: string;
    delegateSecret: Uint8Array;
    builder?: { authority: string; pdaIndex?: number; subaccountIndex?: number };
  }): Promise<DevnetPhoenixVenue> {
    assertFundedLiveEndpoint(o.apiUrl);
    assertFundedLiveEndpoint(o.rpcUrl);
    if (o.wsUrl) assertFundedLiveEndpoint(o.wsUrl);
    if (o.delegateSecret.length !== 64) throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR must be 64 bytes");
    const signer = await createKeyPairSignerFromBytes(o.delegateSecret);
    const px = createPhoenixClient({
      apiUrl: o.apiUrl,
      rpcUrl: o.rpcUrl,
      ws: false,
      ...(o.builder ? { flight: { builderAuthority: o.builder.authority as never, builderPdaIndex: o.builder.pdaIndex ?? 0, builderSubaccountIndex: o.builder.subaccountIndex ?? 0 } } : {}),
    });
    const rpc = createSolanaRpc(o.rpcUrl);
    const subs = createSolanaRpcSubscriptions(o.wsUrl ?? o.rpcUrl.replace(/^http/, "ws"));
    const send = sendAndConfirmTransactionFactory({ rpc: rpc as never, rpcSubscriptions: subs as never });
    return new DevnetPhoenixVenue(px, signer, o.firmAuthority, rpc, send, signer.address === o.firmAuthority);
  }

  async place(order: VenueOrder): Promise<{ signature: string; price: number; size: number }> {
    await this.px.exchange.ready();
    const packet = await this.px.ixs.orderPackets.buildMarketOrderPacket({
      symbol: order.symbol,
      side: order.side === "buy" ? Side.Bid : Side.Ask,
      baseUnits: order.size.toFixed(8),
      priceLimitUsd: order.limitPrice.toFixed(8),
    });
    const lots = Number(packet.numBaseLots);
    if (!(lots > 0)) throw new Error(`size ${order.size} ${order.symbol} is below one base lot`);
    const authority = this.firmAuthority || this.signer.address;
    const ixs = await this.px.api.orders().placeIsolatedMarketOrder({
      authority,
      positionAuthority: this.signer.address,
      feePayer: this.signer.address,
      symbol: order.symbol,
      side: order.side,
      numBaseLots: lots,
      minBaseLotsToFill: lots,
      maxPriceInTicks: packet.priceInTicks === null ? undefined : Number(packet.priceInTicks),
      pdaIndex: 0,
      isReduceOnly: order.reduceOnly,
      ...(order.collateralUsd > 0 ? { transferAmount: Math.ceil(order.collateralUsd * 1e6) } : {}),
    });
    for (const ix of ixs) {
      for (const a of ix.accounts ?? []) {
        const isSigner = a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER;
        if (isSigner && a.address !== this.signer.address) throw new Error(`order needs signer ${a.address}; refusing`);
      }
    }
    const { value: blockhash } = await this.rpc.getLatestBlockhash().send();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(this.signer, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(ixs as unknown as Instruction[], m),
    );
    const tx = await signTransactionMessageWithSigners(msg);
    await this.send(tx as never, { commitment: "confirmed" });
    return { signature: getSignatureFromTransaction(tx), price: order.limitPrice, size: order.size };
  }

  async positions(): Promise<Record<string, number>> {
    const authority = this.firmAuthority || this.signer.address;
    const res = await this.px.api.traders().getTraderStateSnapshot(authority, { traderPdaIndex: 0 });
    await this.px.exchange.ready();
    const out: Record<string, number> = {};
    for (const sub of res.snapshot.subaccounts ?? []) {
      for (const p of sub.positions ?? []) {
        const units = p.basePositionUnits !== undefined ? Number(p.basePositionUnits) : Number(p.basePositionLots);
        const sym = p.symbol.toUpperCase().replace(/-?PERP$/, "");
        out[sym] = (out[sym] ?? 0) + (Number.isFinite(units) ? units : 0);
      }
    }
    return out;
  }
}
