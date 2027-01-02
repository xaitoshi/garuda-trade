import { MarginType, OrderFlags, Side, createPhoenixClient } from "@ellipsis-labs/rise";
import {
  SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE,
  isSolanaError,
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
import { assertFundedLiveEndpoint, VenueError, VenueUnconfirmedError, type FundedVenue, type VenueLookup, type VenueOrder, type VenueSubaccount } from "./funded-live.js";
import { aggregateVenueFills, positionDeltaFill, venueSymbol, type VenueFillRow } from "./venue-fill.js";
import { ORDER_COMPUTE_UNITS, PHOENIX_IOC_NO_FILL, PHOENIX_REDUCE_ONLY_NO_POSITION, computeBudgetIxs, sendOnce, type SendOutcome, type TxStatus } from "./venue-send.js";

/**
 * Phoenix sender for one isolated subaccount per funded account.
 *
 * `placeIsolatedMarketOrder` does not take a trader subaccount index and sweeps collateral
 * back to the parent, so this client uses `buildPlaceMarketOrder` / `buildPlaceLimitOrder`
 * with an explicit `traderSubaccountIndex`. Register is `buildRegisterTrader` (isolated) plus
 * `buildSyncParentToChild`. This client never transfers collateral. Anthony funds each
 * child with the Phoenix CLI (`transfer <usd> --from 0 --to <index>`).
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
    private readonly crossAccount = false,
    private readonly priorityMicroLamports = 0,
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
    /** Trade the cross account (subaccount 0). Default false keeps the isolated-child guard. */
    crossAccount?: boolean;
    /** Priority fee per compute unit. 0 sends none. */
    priorityMicroLamports?: number;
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
    if (o.previewOnly) return new DevnetPhoenixVenue(px, o.firmAuthority, true, undefined, undefined, undefined, Boolean(o.crossAccount));
    if (!o.delegateSecret || o.delegateSecret.length !== 64) throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR must be 64 bytes");
    const signer = await createKeyPairSignerFromBytes(o.delegateSecret);
    const rpc = createSolanaRpc(o.rpcUrl);
    const subs = createSolanaRpcSubscriptions(o.wsUrl ?? o.rpcUrl.replace(/^http/, "ws"));
    const send = sendAndConfirmTransactionFactory({ rpc: rpc as never, rpcSubscriptions: subs as never });
    return new DevnetPhoenixVenue(px, o.firmAuthority, false, signer, rpc, send, Boolean(o.crossAccount), o.priorityMicroLamports ?? 0);
  }

  async preview(order: VenueOrder): Promise<VenueOrder> {
    const ixs = await this.buildOrderIxs(order);
    if (ixs.length === 0) throw new VenueError("empty order", false);
    return order;
  }

  async registerSubaccount(index: number): Promise<{ signature: string }> {
    if (this.crossAccount) throw new VenueError("main account mode does not register a subaccount", false);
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
    const { signature, outcome } = await this.sendIxs([...asIxs(reg), ...asIxs(sync)]);
    if (outcome.kind !== "landed") throw new VenueError(`register ${outcome.kind}: ${outcome.detail}`, false);
    return { signature };
  }

  /** Phoenix refuses these on the shared cross account ("Isolated-only markets reject cross-margin trader accounts"). */
  async unsupported(symbol: string): Promise<string | undefined> {
    await this.px.exchange.ready();
    const market = this.px.exchange.market(symbol as never);
    if (!market) return "not_on_live_book";
    if (this.crossAccount && market.isolatedOnly) return "isolated_only_market";
    return undefined;
  }

  /**
   * One order, one transaction. A retryable VenueError means nothing was sent or the transaction can no longer land.
   * VenueUnconfirmedError means it may have filled, so the caller must not send it again.
   */
  async place(order: VenueOrder): Promise<{ signature: string; price: number; size: number; fee?: number }> {
    let before: number;
    let ixs: Instruction[];
    try {
      before = (await this.positionAt(order.subaccountIndex, order.symbol)).size;
      ixs = await this.buildOrderIxs(order);
    } catch (e) {
      if (e instanceof VenueError) throw e;
      throw new VenueError(e instanceof Error ? e.message : String(e), true);
    }
    const { signature, outcome } = await this.sendIxs(ixs);
    if (outcome.kind === "failed") {
      if (outcome.code === PHOENIX_IOC_NO_FILL) return { signature, price: 0, size: 0 };
      throw new VenueError(outcome.code === PHOENIX_REDUCE_ONLY_NO_POSITION ? "reduce_only_no_position" : `order failed: ${outcome.detail}`, false);
    }
    if (outcome.kind === "dropped") throw new VenueError(`not sent: ${outcome.detail}`, true);
    if (outcome.kind === "unknown") throw new VenueUnconfirmedError(outcome.detail, signature);
    const fill = await this.readFill(order, signature, before, outcome.slot);
    return { signature, price: fill.price, size: fill.size, ...(fill.fee > 0 ? { fee: fill.fee } : {}) };
  }

  /** What became of an earlier order whose result was not read at the time. */
  async lookup(signature: string, order: { symbol: string; subaccountIndex: number }, sentAt: number): Promise<VenueLookup> {
    const st = await this.txStatus(signature);
    // A blockhash lives for about a minute and a half.
    if (!st) return Date.now() - sentAt > 180_000 ? { state: "dropped" } : { state: "unknown" };
    if (!st.confirmed) return { state: "unknown" };
    if (st.err) return { state: "dropped" };
    const match = { signature, symbol: order.symbol, subaccountIndex: order.subaccountIndex };
    const fill = (await this.fillsFromHistory(match).catch(() => undefined)) ?? (await this.fillsFromMarket(match).catch(() => undefined));
    return fill ? { state: "filled", price: fill.price, size: fill.size } : { state: "unknown" };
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
    if (this.crossAccount ? order.subaccountIndex !== 0 : !(order.subaccountIndex > 0)) {
      throw new VenueError(this.crossAccount ? "main account mode places orders on subaccount 0" : "refusing order on subaccount 0", false);
    }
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
      // IOC: fill what the book allows inside the cap. The unfilled remainder is cancelled, not rested.
      minBaseUnitsToFill: "0",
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

  private async positionAt(subaccountIndex: number, symbol: string): Promise<{ size: number; entryPrice?: number; slot: number }> {
    const res = await this.px.api.traders().getTraderStateSnapshot(this.authority(), { traderPdaIndex: 0 });
    await this.px.exchange.ready();
    const sub = (res.snapshot.subaccounts ?? []).find((s) => s.subaccountIndex === subaccountIndex);
    const p = (sub?.positions ?? []).find((x) => venueSymbol(x.symbol) === venueSymbol(symbol));
    const size = p ? (positionUnits(p, (s) => this.px.exchange.market(s as never)?.baseLotsDecimals ?? 0) ?? 0) : 0;
    const entryPrice = Number(p?.entryPriceUsd);
    return { size, slot: res.slot, ...(entryPrice > 0 ? { entryPrice } : {}) };
  }

  /**
   * Read the confirmed execution. Phoenix fails an immediate order that matches nothing, so a landed order always filled
   * something. Trade history is preferred (size, VWAP, fees). The position change is used once history had its chance, and
   * only from a snapshot that already includes the order's slot. Price 0 means the size is known and the price is not.
   */
  private async readFill(order: VenueOrder, signature: string, before: number, slot?: number): Promise<{ size: number; price: number; fee: number }> {
    const match = { signature, symbol: order.symbol, subaccountIndex: order.subaccountIndex };
    for (let i = 0; i < 12; i++) {
      const fromHistory = await this.fillsFromHistory(match).catch(() => undefined);
      if (fromHistory) return fromHistory;
      const fromMarket = await this.fillsFromMarket(match).catch(() => undefined);
      if (fromMarket) return fromMarket;
      if (i >= 5) {
        const after = await this.positionAt(order.subaccountIndex, order.symbol).catch(() => undefined);
        if (after && (slot === undefined || after.slot >= slot)) {
          const size = Math.min(order.size, positionDeltaFill(before, after.size, order.side));
          if (size > 0) return { size, price: before === 0 ? (after.entryPrice ?? 0) : 0, fee: 0 };
        }
      }
      if (i < 11) await sleep(500);
    }
    throw new VenueUnconfirmedError("order landed, fill not readable yet", signature);
  }

  private async fillsFromHistory(match: { signature: string; symbol: string; subaccountIndex: number }) {
    const res = await this.px.api.trades().getTraderTradesHistory(this.authority(), {
      pdaIndex: 0,
      marketSymbol: match.symbol,
      limit: 50,
    });
    return aggregateVenueFills(res.data as VenueFillRow[], match);
  }

  private async fillsFromMarket(match: { signature: string; symbol: string; subaccountIndex: number }) {
    const res = await this.px.api.trades().getMarketFills(match.symbol, { limit: 100 });
    const rows: VenueFillRow[] = (res.data ?? []).map((r) => ({
      signature: r.transactionSignature,
      marketSymbol: r.marketSymbol,
      baseQty: r.baseQty,
      quoteQty: r.quoteQty,
      price: r.price,
    }));
    return aggregateVenueFills(rows, match);
  }

  private async txStatus(signature: string): Promise<TxStatus | undefined> {
    if (!this.rpc) throw new VenueError("preview venue has no RPC", false);
    const { value } = await this.rpc.getSignatureStatuses([signature as never], { searchTransactionHistory: true }).send();
    const st = value[0];
    if (!st) return undefined;
    return { err: st.err, slot: Number(st.slot), confirmed: st.confirmationStatus === "confirmed" || st.confirmationStatus === "finalized" };
  }

  private async sendIxs(ixs: Instruction[]): Promise<{ signature: string; outcome: SendOutcome }> {
    if (this.previewOnly || !this.signer || !this.rpc || !this.send) throw new VenueError("preview venue cannot send", false);
    for (const ix of ixs) {
      for (const a of ix.accounts ?? []) {
        const isSigner = a.role === AccountRole.READONLY_SIGNER || a.role === AccountRole.WRITABLE_SIGNER;
        if (isSigner && a.address !== this.signer.address) throw new VenueError(`order needs signer ${a.address}; refusing`, false);
      }
    }
    const { rpc, send, signer } = this;
    const budget = computeBudgetIxs(ORDER_COMPUTE_UNITS, this.priorityMicroLamports) as unknown as Instruction[];
    const signed = await (async () => {
      const { value: blockhash } = await rpc.getLatestBlockhash().send();
      const msg = pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayerSigner(signer, m),
        (m) => setTransactionMessageLifetimeUsingBlockhash(blockhash, m),
        (m) => appendTransactionMessageInstructions([...budget, ...ixs], m),
      );
      return { tx: await signTransactionMessageWithSigners(msg), lastValid: Number(blockhash.lastValidBlockHeight) };
    })().catch((e) => {
      // Nothing was broadcast yet.
      throw new VenueError(e instanceof Error ? e.message : String(e), true);
    });
    const signature = getSignatureFromTransaction(signed.tx);
    const outcome = await sendOnce({
      send: () => send(signed.tx as never, { commitment: "confirmed" }),
      isPreflight: (e) => isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_SEND_TRANSACTION_PREFLIGHT_FAILURE),
      status: () => this.txStatus(signature),
      blockHeight: async () => Number(await rpc.getBlockHeight({ commitment: "confirmed" }).send()),
      lastValidBlockHeight: signed.lastValid,
    });
    return { signature, outcome };
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function asIxs(built: unknown): Instruction[] {
  if (Array.isArray(built)) return built as Instruction[];
  if (built && typeof built === "object") return [built as Instruction];
  return [];
}

/** Phoenix sends collateral as whole quote lots (1e6 per USDC). A decimal string is already USD. */
export function quoteToUsd(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === "") return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n)) return undefined;
  return /^-?\d+$/.test(raw) ? n / 1_000_000 : n;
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
