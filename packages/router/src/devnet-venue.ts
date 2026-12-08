import { MarginType, OrderFlags, Side, createPhoenixClient } from "@ellipsis-labs/rise";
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
import { assertFundedLiveEndpoint, VenueError, type FundedVenue, type VenueOrder, type VenueSubaccount } from "./funded-live.js";

/**
 * Phoenix sender for one isolated subaccount per funded account.
 *
 * `placeIsolatedMarketOrder` does not take a trader subaccount index and sweeps collateral
 * back to the parent, so this client uses `buildPlaceMarketOrder` / `buildPlaceLimitOrder`
 * with an explicit `traderSubaccountIndex`. Register is `buildRegisterTrader` (isolated) plus
 * `buildSyncParentToChild`. Funding is `buildTransferCollateral` from subaccount 0.
 * Collateral is not swept back to the parent.
 *
 * Preview mode builds those instructions and does not sign or send.
 * A mainnet URL throws unless `allowMainnet` is set. Tests do not call this class.
 */
export class DevnetPhoenixVenue implements FundedVenue {
  readonly name: string;
  private constructor(
    private readonly px: ReturnType<typeof createPhoenixClient>,
    private readonly firmAuthority: string,
    private readonly previewOnly: boolean,
    private readonly signer?: KeyPairSigner,
    private readonly rpc?: ReturnType<typeof createSolanaRpc>,
    private readonly send?: ReturnType<typeof sendAndConfirmTransactionFactory>,
  ) {
    this.name = previewOnly ? "phoenix-preview" : "phoenix";
  }

  static async create(o: {
    apiUrl: string;
    rpcUrl: string;
    wsUrl?: string;
    firmAuthority: string;
    /** Required unless previewOnly. 64-byte secret. Never logged. */
    delegateSecret?: Uint8Array;
    allowMainnet?: boolean;
    /** Build orders only. No signer, no send. */
    previewOnly?: boolean;
    builder?: { authority: string; pdaIndex?: number; subaccountIndex?: number };
  }): Promise<DevnetPhoenixVenue> {
    assertFundedLiveEndpoint(o.apiUrl, { allowMainnet: o.allowMainnet });
    assertFundedLiveEndpoint(o.rpcUrl, { allowMainnet: o.allowMainnet });
    if (o.wsUrl) assertFundedLiveEndpoint(o.wsUrl, { allowMainnet: o.allowMainnet });
    const px = createPhoenixClient({
      apiUrl: o.apiUrl,
      rpcUrl: o.rpcUrl,
      ws: false,
      ...(o.builder
        ? { flight: { builderAuthority: o.builder.authority as never, builderPdaIndex: o.builder.pdaIndex ?? 0, builderSubaccountIndex: o.builder.subaccountIndex ?? 0 } }
        : {}),
    });
    if (o.previewOnly) return new DevnetPhoenixVenue(px, o.firmAuthority, true);
    if (!o.delegateSecret || o.delegateSecret.length !== 64) throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR must be 64 bytes");
    const signer = await createKeyPairSignerFromBytes(o.delegateSecret);
    const rpc = createSolanaRpc(o.rpcUrl);
    const subs = createSolanaRpcSubscriptions(o.wsUrl ?? o.rpcUrl.replace(/^http/, "ws"));
    const send = sendAndConfirmTransactionFactory({ rpc: rpc as never, rpcSubscriptions: subs as never });
    return new DevnetPhoenixVenue(px, o.firmAuthority, false, signer, rpc, send);
  }

  async preview(order: VenueOrder): Promise<VenueOrder> {
    const ixs = await this.buildOrderIxs(order);
    if (ixs.length === 0) throw new VenueError("empty order", false);
    return order;
  }

  async registerSubaccount(index: number): Promise<{ signature: string }> {
    if (!(index > 0)) throw new VenueError("refusing subaccount 0 (platform treasury)", false);
    const authority = this.authority();
    const snap = await this.px.api.traders().getTraderStateSnapshot(authority, { traderPdaIndex: 0 });
    const exists = (snap.snapshot.subaccounts ?? []).some((s) => s.subaccountIndex === index);
    if (exists) return { signature: "already_registered" };
    const reg = await this.px.ixs.buildRegisterTrader({
      authority: authority as never,
      marginType: MarginType.Isolated,
      traderPdaIndex: 0,
      traderSubaccountIndex: index,
    });
    const sync = await this.px.ixs.buildSyncParentToChild({
      traderWallet: authority as never,
      traderPdaIndex: 0,
      traderSubaccountIndex: index,
    });
    return { signature: await this.sendIxs([...asIxs(reg), ...asIxs(sync)]) };
  }

  async fundSubaccount(index: number, amountUsd: number): Promise<{ signature: string }> {
    if (!(index > 0)) throw new VenueError("refusing to fund subaccount 0", false);
    if (!(amountUsd > 0)) throw new VenueError("funding amount must be positive", false);
    const authority = this.authority();
    const ix = await this.px.ixs.buildTransferCollateral({
      authority: authority as never,
      ...(this.signer ? { positionAuthority: this.signer.address as never } : {}),
      traderPdaIndex: 0,
      srcSubaccountIndex: 0,
      dstSubaccountIndex: index,
      amount: BigInt(Math.round(amountUsd * 1_000_000)),
    });
    return { signature: await this.sendIxs(asIxs(ix)) };
  }

  async place(order: VenueOrder): Promise<{ signature: string; price: number; size: number }> {
    const ixs = await this.buildOrderIxs(order);
    const signature = await this.sendIxs(ixs);
    // The chain fill is not decoded here. The gateway applies whatever size a venue reports;
    // this sender reports the requested size and the price cap. Reconcile is the backstop.
    return { signature, price: order.limitPrice, size: order.size };
  }

  async positions(): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const sub of await this.snapshot()) {
      for (const [sym, size] of Object.entries(sub.positions)) out[sym] = (out[sym] ?? 0) + size;
    }
    return out;
  }

  async snapshot(): Promise<VenueSubaccount[]> {
    const authority = this.authority();
    const res = await this.px.api.traders().getTraderStateSnapshot(authority, { traderPdaIndex: 0 });
    await this.px.exchange.ready();
    const out: VenueSubaccount[] = [];
    for (const sub of res.snapshot.subaccounts ?? []) {
      const positions: Record<string, number> = {};
      for (const p of sub.positions ?? []) {
        const units = positionUnits(p, (symbol) => this.px.exchange.market(symbol as never)?.baseLotsDecimals ?? 0);
        if (units === undefined || Math.abs(units) < 1e-12) continue;
        positions[p.symbol.toUpperCase().replace(/-?PERP$/, "")] = (positions[p.symbol.toUpperCase().replace(/-?PERP$/, "")] ?? 0) + units;
      }
      const collateralUsd = quoteToUsd(sub.collateral);
      out.push({
        subaccountIndex: sub.subaccountIndex,
        ...(collateralUsd !== undefined ? { collateralUsd } : {}),
        positions,
      });
    }
    return out;
  }

  private authority(): string {
    return this.firmAuthority || this.signer?.address || "";
  }

  private async buildOrderIxs(order: VenueOrder): Promise<Instruction[]> {
    if (!(order.subaccountIndex > 0)) throw new VenueError("refusing order on subaccount 0", false);
    await this.px.exchange.ready();
    const side = order.side === "buy" ? Side.Bid : Side.Ask;
    const flags = order.reduceOnly ? OrderFlags.ReduceOnly : OrderFlags.None;
    const authority = this.authority();
    if (order.orderType === "limit") {
      const packet = await this.px.ixs.orderPackets.buildLimitOrderPacket({
        symbol: order.symbol,
        side,
        priceUsd: order.limitPrice.toFixed(8),
        baseUnits: order.size.toFixed(8),
        orderFlags: flags,
      });
      const lots = Number(packet.numBaseLots);
      if (!(lots > 0)) throw new VenueError(`size ${order.size} ${order.symbol} is below one base lot`, false);
      const ix = await this.px.ixs.buildPlaceLimitOrder({
        authority: authority as never,
        ...(this.signer ? { positionAuthority: this.signer.address as never } : {}),
        symbol: order.symbol as never,
        orderPacket: packet,
        traderPdaIndex: 0,
        traderSubaccountIndex: order.subaccountIndex,
      });
      return asIxs(ix);
    }
    const packet = await this.px.ixs.orderPackets.buildMarketOrderPacket({
      symbol: order.symbol,
      side,
      baseUnits: order.size.toFixed(8),
      priceLimitUsd: order.limitPrice.toFixed(8),
      orderFlags: flags,
    });
    const lots = Number(packet.numBaseLots);
    if (!(lots > 0)) throw new VenueError(`size ${order.size} ${order.symbol} is below one base lot`, false);
    const ix = await this.px.ixs.buildPlaceMarketOrder({
      authority: authority as never,
      ...(this.signer ? { positionAuthority: this.signer.address as never } : {}),
      symbol: order.symbol as never,
      orderPacket: packet,
      traderPdaIndex: 0,
      traderSubaccountIndex: order.subaccountIndex,
    });
    return asIxs(ix);
  }

  private async sendIxs(ixs: Instruction[]): Promise<string> {
    if (this.previewOnly || !this.signer || !this.rpc || !this.send) throw new VenueError("preview venue cannot send", false);
    for (const ix of ixs) {
      for (const a of ix.accounts ?? []) {
        const isSigner = a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER;
        if (isSigner && a.address !== this.signer.address) throw new VenueError(`order needs signer ${a.address}; refusing`, false);
      }
    }
    const { value: blockhash } = await this.rpc.getLatestBlockhash().send();
    const msg = pipe(
      createTransactionMessage({ version: 0 }),
      (m) => setTransactionMessageFeePayerSigner(this.signer!, m),
      (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
      (m) => appendTransactionMessageInstructions(ixs, m),
    );
    const tx = await signTransactionMessageWithSigners(msg);
    await this.send(tx as never, { commitment: "confirmed" });
    return getSignatureFromTransaction(tx);
  }
}

function asIxs(built: unknown): Instruction[] {
  if (Array.isArray(built)) return built as Instruction[];
  if (built && typeof built === "object") return [built as Instruction];
  return [];
}

/** Integer quote lots (1e6 per USDC) become USD. A decimal string is already USD. */
function quoteToUsd(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  if (Math.abs(n) >= 1_000_000 && Number.isInteger(n)) return n / 1_000_000;
  return n;
}

function positionUnits(
  p: { basePositionUnits?: string | number; basePositionLots?: string | number; symbol: string },
  decimalsOf: (symbol: string) => number,
): number | undefined {
  if (p.basePositionUnits !== undefined && p.basePositionUnits !== null) {
    const units = Number(p.basePositionUnits);
    if (Number.isFinite(units)) return units;
  }
  if (p.basePositionLots === undefined || p.basePositionLots === null) return undefined;
  const lots = Number(p.basePositionLots);
  if (!Number.isFinite(lots)) return undefined;
  return lots / 10 ** decimalsOf(p.symbol);
}
