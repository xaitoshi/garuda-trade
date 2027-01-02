import { randomUUID } from "node:crypto";
import { bookFitForFill, type MarketDataProvider, type MarketSnapshot } from "@garuda/market-data";
import {
  CIRCUIT_BREAKER,
  COMMON_RULES,
  TIERS,
  WHITELIST,
  assetClassOf,
  checkOrderLeverage,
  bookMarkDivergenceLimit,
  correctionsFromAdjustments,
  dailyLedger,
  fundedProgress,
  isWhitelisted,
  leverageCap,
  limitsForTier,
  normalizeSymbol,
  publishedRules,
  RiskMonitor,
  type RiskMonitorState,
  type TierId,
} from "@garuda/risk-engine";
import { booksSafeToWalk, DEFAULT_BOOK_MAX_AGE_MS, SimAccount, SimEngine, type Fill, type FillContext, type L2Book, type Order } from "@garuda/sim-engine";
import { ChallengeService, ServiceError } from "../service.js";
import { runBacktest, signalsFromTemplate, TIMEFRAMES, type BacktestResult, type CandleBar, type SimOrder, type TemplateName, type TemplateParams, type Timeframe } from "./backtest.js";
import { backtestListItem, summarizeBacktest, type BacktestListItem, type BacktestStats } from "./stats.js";
import { CandleHub } from "./candles.js";
import { hashMessage, hashSecret, newKeyMaterial, verifyKeySignature, type ApiKeyRecord, type KeyCaps, type KeyMode, type KeyScope } from "./keys.js";
import type { TradingStore } from "./store.js";
import { API_TRADING_TERMS, FILL_CAVEAT } from "./terms.js";

const ACTIVE_KEY_LIMIT = 3;
const TIERS_OK = ["pixel_knight", "squire", "knight", "paladin", "ascended"] as const;

export interface TradingActor {
  key?: ApiKeyRecord;
  /** Session wallet, when the call is from the signed-in site rather than a key. */
  wallet?: string;
  /**
   * Personal keys only. A challenge id selects that evaluation. Empty, `sandbox`, or `self`
   * selects the wallet's sandbox. Funded accounts are refused.
   */
  account?: string;
}

interface PaperRuntime {
  id: string;
  wallet: string;
  tier: TierId;
  createdAt: number;
  account: SimAccount;
  risk: RiskMonitor;
  books: Map<string, L2Book>;
}

interface StoredPaper {
  startingBalance: number;
  orders: Order[];
  fills: Fill[];
  fundingPayments: SimAccount["fundingPayments"];
  marks: Record<string, number>;
  fundingAccruedTo: Record<string, number>;
  seq: number;
  risk: RiskMonitorState;
  createdAt: number;
  books?: Record<string, L2Book>;
}

export interface TradingServiceOptions {
  store: TradingStore;
  market: MarketDataProvider;
  challenges: ChallengeService;
  candles?: CandleHub;
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  /** Fired after a key is marked used, so a bound agent can flip to Live. */
  onKeyUsed?: (key: ApiKeyRecord) => void | Promise<void>;
}

export class TradingService {
  readonly store: TradingStore;
  readonly market: MarketDataProvider;
  readonly challenges: ChallengeService;
  readonly candles: CandleHub;
  readonly now: () => number;
  onKeyUsed?: (key: ApiKeyRecord) => void | Promise<void>;
  private readonly engine = new SimEngine();
  private readonly opens = new Map<string, number[]>();

  constructor(opts: TradingServiceOptions) {
    this.store = opts.store;
    this.market = opts.market;
    this.challenges = opts.challenges;
    this.now = opts.now ?? Date.now;
    this.candles = opts.candles ?? new CandleHub({ store: opts.store, env: opts.env, now: this.now, market: opts.market });
    this.onKeyUsed = opts.onKeyUsed;
  }

  rules() {
    return { ...publishedRules(), apiTrading: API_TRADING_TERMS, fillModel: FILL_CAVEAT, common: COMMON_RULES };
  }

  async markets() {
    let live: { symbol: string; tradable: boolean; status: string }[] = [];
    try {
      live = await this.market.listMarkets();
    } catch {
      live = [];
    }
    const by = new Map(live.map((m) => [normalizeSymbol(m.symbol), m]));
    return {
      markets: WHITELIST.map((symbol) => {
        const row = by.get(symbol);
        return {
          symbol,
          class: assetClassOf(symbol),
          maxLeverage: leverageCap(symbol),
          tradable: row ? row.tradable : true,
          status: row?.status ?? "listed",
        };
      }),
    };
  }

  async history(symbol: string, timeframe: Timeframe, start: number, end: number) {
    if (!TIMEFRAMES.includes(timeframe)) throw new ServiceError(400, "bad_timeframe", `timeframe must be one of ${TIMEFRAMES.join(", ")}`);
    if (!(end > start)) throw new ServiceError(400, "bad_range", "end must be after start");
    const span = end - start;
    if (span > 400 * 86_400_000) throw new ServiceError(400, "bad_range", "Range is capped at 400 days");
    return this.candles.get(normalizeSymbol(symbol), timeframe, start, end);
  }

  async authenticate(secret: string): Promise<ApiKeyRecord | undefined> {
    if (!secret.startsWith("gks_")) return undefined;
    const key = await this.store.getKeyByHash(hashSecret(secret));
    if (!key || key.revokedAt) return undefined;
    return key;
  }

  async touch(key: ApiKeyRecord, ip?: string) {
    key.lastUsedAt = this.now();
    if (ip) key.lastIp = ip;
    await this.store.saveKey(key);
    await this.onKeyUsed?.(key);
  }

  async createKey(input: {
    wallet: string;
    name: string;
    mode: KeyMode;
    scopes: KeyScope[];
    accountId: string;
    timestamp: number;
    signature: string;
    caps?: KeyCaps;
  }): Promise<{ id: string; secret: string; mode: KeyMode; scopes: KeyScope[]; accountId: string }> {
    if (input.mode === "personal") throw new ServiceError(400, "bad_mode", "Personal keys are created from the signed-in account menu");
    const name = input.name.trim();
    if (!name || name.length > 40) throw new ServiceError(400, "bad_name", "Name must be 1 to 40 characters");
    if (input.scopes.length === 0) throw new ServiceError(400, "bad_scopes", "Pick read, trade, or both");
    const checked = verifyKeySignature({ ...input, name, now: this.now() });
    if (!checked.ok) throw new ServiceError(401, checked.reason, checked.reason === "bad_signature" ? "Wallet signature does not match the key message" : "Timestamp must be within 5 minutes");
    const fresh = await this.store.saveKeyMessage(hashMessage(checked.message), input.wallet, this.now());
    if (!fresh) throw new ServiceError(409, "message_reused", "This signed message was already used");

    const accountId = await this.bindAccount(input.wallet, input.mode, input.accountId);
    const active = (await this.store.keysForAccount(accountId)).filter((k) => !k.revokedAt);
    if (active.length >= ACTIVE_KEY_LIMIT) throw new ServiceError(409, "too_many_keys", `This account already has ${ACTIVE_KEY_LIMIT} active keys. Revoke one first.`);
    const made = newKeyMaterial();
    const rec: ApiKeyRecord = {
      id: made.id,
      secretHash: made.secretHash,
      wallet: input.wallet,
      name,
      mode: input.mode,
      scopes: [...new Set(input.scopes)],
      accountId,
      caps: input.caps,
      createdAt: this.now(),
    };
    await this.store.saveKey(rec);
    return { id: made.id, secret: made.secret, mode: rec.mode, scopes: rec.scopes, accountId };
  }

  /**
   * A session-backed key for the trader's own sandbox and evaluation challenges.
   * The secret is returned once. The store keeps only the SHA-256.
   * It cannot be aimed at a funded account, a payout, or checkout.
   */
  async createPersonalKey(input: { wallet: string; name: string; scopes: KeyScope[] }): Promise<{ id: string; secret: string; mode: KeyMode; scopes: KeyScope[]; accountId: string }> {
    const name = input.name.trim();
    if (!name || name.length > 40) throw new ServiceError(400, "bad_name", "Name must be 1 to 40 characters");
    const scopes = [...new Set(input.scopes)];
    if (scopes.length === 0 || scopes.some((s) => s !== "read" && s !== "trade")) throw new ServiceError(400, "bad_scopes", "Pick read, trade, or both");
    const active = (await this.store.keysForWallet(input.wallet)).filter((k) => k.mode === "personal" && !k.revokedAt);
    if (active.length >= ACTIVE_KEY_LIMIT) throw new ServiceError(409, "too_many_keys", `You already have ${ACTIVE_KEY_LIMIT} active personal keys. Revoke one first.`);
    const made = newKeyMaterial();
    const rec: ApiKeyRecord = {
      id: made.id,
      secretHash: made.secretHash,
      wallet: input.wallet,
      name,
      mode: "personal",
      scopes,
      accountId: "self",
      createdAt: this.now(),
    };
    await this.store.saveKey(rec);
    return { id: made.id, secret: made.secret, mode: rec.mode, scopes: rec.scopes, accountId: "self" };
  }

  /**
   * Session-minted key bound to one sandbox or evaluation account.
   * Used by the My agents flow. The secret is returned once.
   */
  async createBoundKey(input: { wallet: string; name: string; mode: "sandbox" | "connected"; scopes: KeyScope[]; accountId: string }): Promise<{ id: string; secret: string; mode: KeyMode; scopes: KeyScope[]; accountId: string }> {
    const name = input.name.trim();
    if (!name || name.length > 40) throw new ServiceError(400, "bad_name", "Name must be 1 to 40 characters");
    const scopes = [...new Set(input.scopes)];
    if (scopes.length === 0 || scopes.some((s) => s !== "read" && s !== "trade")) throw new ServiceError(400, "bad_scopes", "Pick read, trade, or both");
    const accountId = await this.bindAccount(input.wallet, input.mode, input.accountId);
    const active = (await this.store.keysForAccount(accountId)).filter((k) => !k.revokedAt);
    if (active.length >= ACTIVE_KEY_LIMIT) throw new ServiceError(409, "too_many_keys", `This account already has ${ACTIVE_KEY_LIMIT} active keys. Revoke one first.`);
    const made = newKeyMaterial();
    const rec: ApiKeyRecord = {
      id: made.id,
      secretHash: made.secretHash,
      wallet: input.wallet,
      name,
      mode: input.mode,
      scopes,
      accountId,
      createdAt: this.now(),
    };
    await this.store.saveKey(rec);
    return { id: made.id, secret: made.secret, mode: rec.mode, scopes: rec.scopes, accountId };
  }

  async revokeKey(id: string, wallet: string) {
    const key = await this.store.getKey(id);
    if (!key || key.wallet !== wallet) throw new ServiceError(404, "key_not_found", "No such key on this wallet");
    key.revokedAt = this.now();
    await this.store.saveKey(key);
    return { id, revokedAt: key.revokedAt };
  }

  async listKeys(wallet: string) {
    const rows = await this.store.keysForWallet(wallet);
    return rows.map((k) => ({ id: k.id, name: k.name, mode: k.mode, scopes: k.scopes, accountId: k.accountId, createdAt: k.createdAt, lastUsedAt: k.lastUsedAt, revokedAt: k.revokedAt, caps: k.caps }));
  }

  private async bindAccount(wallet: string, mode: KeyMode, accountId: string): Promise<string> {
    if (mode === "sandbox") {
      if (accountId === "sandbox" || accountId === "") {
        const paper = await this.ensurePaper(wallet, "squire");
        return paper.id;
      }
      const paper = await this.store.getPaper(accountId);
      if (!paper || paper.wallet !== wallet) throw new ServiceError(403, "not_owner", "That sandbox account belongs to another wallet");
      return paper.id;
    }
    let state;
    try {
      state = await this.challenges.getState(accountId, { refresh: false });
    } catch (e) {
      if (e instanceof ServiceError && e.code === "challenge_not_found") throw new ServiceError(404, "account_not_found", "No such challenge");
      throw e;
    }
    if (state.wallet && state.wallet !== wallet) throw new ServiceError(403, "not_owner", "That challenge belongs to another wallet");
    if (!state.wallet) throw new ServiceError(403, "not_owner", "That challenge has no owning wallet");
    if (state.stage !== "evaluation") {
      throw new ServiceError(403, "funded_api_disabled", "Funded accounts are not available on the API yet. They open once funded routing is live.");
    }
    return state.id;
  }

  async ensurePaper(wallet: string, tier: TierId, reset = false): Promise<PaperRuntime> {
    if (!TIERS_OK.includes(tier as (typeof TIERS_OK)[number])) throw new ServiceError(400, "bad_tier", "Tier must be pixel_knight, squire, knight, paladin, or ascended");
    const existing = await this.store.getPaperByWallet(wallet);
    if (existing && !reset) return this.hydrate(existing.id, existing.wallet, existing.tier, existing.state, existing.createdAt);
    const id = existing?.id ?? `sbx_${randomUUID().slice(0, 8)}`;
    const createdAt = reset && existing ? existing.createdAt : this.now();
    const runtime = this.fresh(id, wallet, tier, createdAt);
    await this.persist(runtime);
    return runtime;
  }

  private fresh(id: string, wallet: string, tier: TierId, createdAt: number): PaperRuntime {
    const starting = TIERS[tier].accountSize;
    return {
      id,
      wallet,
      tier,
      createdAt,
      account: new SimAccount({ id, startingBalance: starting }),
      risk: new RiskMonitor({ limits: limitsForTier(tier, "evaluation"), createdAt }),
      books: new Map(),
    };
  }

  private hydrate(id: string, wallet: string, tier: TierId, state: string, createdAt: number): PaperRuntime {
    const parsed = JSON.parse(state) as StoredPaper;
    const account = SimAccount.restore({
      id,
      startingBalance: parsed.startingBalance,
      orders: parsed.orders ?? [],
      fills: parsed.fills ?? [],
      fundingPayments: parsed.fundingPayments ?? [],
      marks: parsed.marks,
      fundingAccruedTo: parsed.fundingAccruedTo,
      seq: parsed.seq,
    });
    const risk = new RiskMonitor({
      limits: limitsForTier(tier, "evaluation", parsed.startingBalance),
      createdAt,
      restore: parsed.risk,
      migrate: { traded: (parsed.fills ?? []).length > 0 },
    });
    const books = new Map<string, L2Book>(Object.entries(parsed.books ?? {}));
    return { id, wallet, tier, createdAt, account, risk, books };
  }

  private async persist(rt: PaperRuntime) {
    const state: StoredPaper = {
      startingBalance: rt.account.startingBalance,
      orders: [...rt.account.orders.values()],
      fills: rt.account.fills,
      fundingPayments: rt.account.fundingLedger(),
      marks: Object.fromEntries(rt.account.marks),
      fundingAccruedTo: Object.fromEntries(rt.account.fundingAccruedTo),
      seq: rt.account.seq,
      risk: rt.risk.state,
      createdAt: rt.createdAt,
      books: Object.fromEntries(rt.books),
    };
    const row = await this.store.getPaper(rt.id);
    await this.store.savePaper({
      id: rt.id,
      wallet: rt.wallet,
      tier: rt.tier,
      state: JSON.stringify(state),
      createdAt: row?.createdAt ?? rt.createdAt,
      updatedAt: this.now(),
    });
  }

  /**
   * A personal key is wallet-scoped. This returns a copy aimed at the sandbox or one evaluation.
   * The stored key stays `personal`. Funded stage is refused before any order is placed.
   */
  private async scope(actor: TradingActor): Promise<TradingActor> {
    const key = actor.key;
    if (!key || key.mode !== "personal") return actor;
    const hint = (actor.account ?? "").trim();
    if (!hint || hint === "sandbox" || hint === "self") {
      const paper = await this.ensurePaper(key.wallet, "squire");
      return { ...actor, key: { ...key, mode: "sandbox", accountId: paper.id } };
    }
    let state;
    try {
      state = await this.challenges.getState(hint, { refresh: false });
    } catch (e) {
      if (e instanceof ServiceError && e.code === "challenge_not_found") throw new ServiceError(404, "account_not_found", "No such challenge");
      throw e;
    }
    if (!state.wallet || state.wallet !== key.wallet) throw new ServiceError(403, "not_owner", "That challenge belongs to another wallet");
    if (state.stage !== "evaluation") {
      throw new ServiceError(403, "funded_api_disabled", "This key cannot trade a funded account. It can use your sandbox and evaluation challenges.");
    }
    return { ...actor, key: { ...key, mode: "connected", accountId: state.id } };
  }

  private async paperFor(actor: TradingActor): Promise<PaperRuntime> {
    const wallet = actor.key?.wallet ?? actor.wallet;
    if (!wallet) throw new ServiceError(401, "unauthorized", "Sign in or send a sandbox API key");
    if (actor.key && actor.key.mode !== "sandbox") throw new ServiceError(403, "wrong_mode", "This key is bound to a challenge account, not the sandbox");
    if (actor.key) {
      const row = await this.store.getPaper(actor.key.accountId);
      if (!row) throw new ServiceError(404, "sandbox_missing", "Create the sandbox account first");
      return this.hydrate(row.id, row.wallet, row.tier, row.state, row.createdAt);
    }
    const row = await this.store.getPaperByWallet(wallet);
    if (!row) throw new ServiceError(404, "sandbox_missing", "Create the sandbox account first");
    return this.hydrate(row.id, row.wallet, row.tier, row.state, row.createdAt);
  }

  async account(actor: TradingActor) {
    actor = await this.scope(actor);
    if (actor.key?.mode === "connected") return this.connectedAccount(actor.key);
    const rt = await this.paperFor(actor);
    await this.markPaper(rt);
    await this.persist(rt);
    return this.paperView(rt);
  }

  async positions(actor: TradingActor) {
    const view = await this.account(actor);
    return { positions: view.positions };
  }

  async orders(actor: TradingActor) {
    actor = await this.scope(actor);
    if (actor.key?.mode === "connected") {
      const st = await this.ownedChallenge(actor.key);
      return { orders: st.openOrders };
    }
    const rt = await this.paperFor(actor);
    return { orders: rt.account.openOrders() };
  }

  async fills(actor: TradingActor) {
    actor = await this.scope(actor);
    if (actor.key?.mode === "connected") {
      const st = await this.ownedChallenge(actor.key);
      return { fills: st.recentFills };
    }
    const rt = await this.paperFor(actor);
    return { fills: rt.account.fills.slice(-100) };
  }

  async place(actor: TradingActor, order: Omit<SimOrder, "ts"> & { symbol: string; ts?: number }, idemKey?: string) {
    actor = await this.scope(actor);
    this.rejectClientPrice(order as unknown as Record<string, unknown>);
    if (actor.key?.mode === "connected") return this.placeConnected(actor.key, order, idemKey);
    return this.placePaper(actor, order);
  }

  async cancel(actor: TradingActor, orderId: string) {
    actor = await this.scope(actor);
    if (actor.key?.mode === "connected") {
      await this.ownedChallenge(actor.key);
      const order = await this.challenges.cancelOrder(actor.key.accountId, orderId);
      await this.log(actor.key, "cancel", { orderId }, { id: order.id, status: order.status });
      return { order };
    }
    const rt = await this.paperFor(actor);
    const order = this.engine.cancel(rt.account, orderId, this.now());
    if (!order) throw new ServiceError(404, "order_not_found", "No resting order with that id");
    await this.persist(rt);
    await this.log(actor.key, "cancel", { orderId }, { id: order.id, status: order.status }, rt.id);
    return { order };
  }

  async flatten(actor: TradingActor) {
    actor = await this.scope(actor);
    if (actor.key?.mode === "connected") return this.flattenConnected(actor.key);
    const rt = await this.paperFor(actor);
    await this.markPaper(rt);
    const fills = this.engine.closeAll(rt.account, this.paperBooks(rt), this.now());
    this.evaluatePaper(rt, this.now());
    await this.persist(rt);
    await this.log(actor.key, "flatten", {}, { fills: fills.length }, rt.id);
    return { fills, account: this.paperView(rt) };
  }

  async backtest(actor: TradingActor | undefined, body: {
    symbol: string;
    timeframe: Timeframe;
    from: number;
    to: number;
    tier: TierId;
    orders?: SimOrder[];
    template?: TemplateParams & { name: TemplateName };
    spreadBps?: number;
    slippageBps?: number;
  }): Promise<{ id: string; result: BacktestResult & { attribution?: string; sources: string[]; stats: BacktestStats } }> {
    if (body.orders && body.template) throw new ServiceError(400, "bad_strategy", "Send orders or a template, not both");
    const series = await this.history(body.symbol, body.timeframe, body.from, body.to);
    if (series.candles.length === 0) throw new ServiceError(422, "no_candles", series.note ?? "No candles for that range");
    const orders = body.template
      ? signalsFromTemplate(body.template.name, body.template, series.candles, TIERS[body.tier].accountSize)
      : (body.orders ?? []);
    if (orders.length === 0) throw new ServiceError(400, "no_orders", "The strategy produced no entries in that window. Try a longer range, a smaller timeframe, or looser entry levels.");
    if (orders.length > 5_000) throw new ServiceError(400, "too_many_orders", "A backtest accepts at most 5000 orders");
    const result = runBacktest({
      symbol: series.symbol,
      tier: body.tier,
      candles: series.candles,
      orders,
      spreadBps: body.spreadBps,
      slippageBps: body.slippageBps,
      barMs: { "1m": 60_000, "5m": 300_000, "15m": 900_000, "30m": 1_800_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 }[body.timeframe],
    });
    const full = { ...result, stats: summarizeBacktest(result), attribution: series.attribution, sources: series.sources, candleNote: series.note };
    const id = `bt_${randomUUID().slice(0, 10)}`;
    const owner = actor?.key?.id ?? actor?.wallet ?? "public";
    await this.store.saveBacktest({ id, owner, request: JSON.stringify({ ...body, orders: undefined }), result: JSON.stringify(full), createdAt: this.now() });
    return { id, result: full };
  }

  private ownerOf(actor: TradingActor | undefined): string {
    return actor?.key?.id ?? actor?.wallet ?? "public";
  }

  async listBacktests(actor: TradingActor | undefined): Promise<{ backtests: BacktestListItem[] }> {
    const rows = await this.store.listBacktests(this.ownerOf(actor), 40);
    return { backtests: rows.map(backtestListItem) };
  }

  async getBacktest(actor: TradingActor | undefined, id: string) {
    const row = await this.store.getBacktest(id);
    if (!row) throw new ServiceError(404, "backtest_not_found", "No such backtest");
    const owner = this.ownerOf(actor);
    if (row.owner !== owner && row.owner !== "public") throw new ServiceError(403, "not_owner", "That backtest belongs to another key");
    let request: unknown = null;
    try {
      request = JSON.parse(row.request) as unknown;
    } catch {
      request = null;
    }
    return { id: row.id, createdAt: row.createdAt, request, result: JSON.parse(row.result) as BacktestResult };
  }

  private rejectClientPrice(body: Record<string, unknown>) {
    for (const k of ["fillPrice", "price", "avgPrice", "executionPrice"]) {
      if (k in body) throw new ServiceError(400, "client_price_rejected", "The server prices every fill. Do not send a fill price.");
    }
  }

  private async placePaper(actor: TradingActor, order: Omit<SimOrder, "ts"> & { symbol: string }) {
    const rt = await this.paperFor(actor);
    if (rt.risk.status !== "active") throw new ServiceError(409, "account_not_active", `Sandbox account is ${rt.risk.status}`);
    rt.risk.syncDay(this.now());
    if (!(order.reduceOnly ?? false) && rt.risk.dailyLocked) {
      const unlockAt = new Date(rt.risk.dailyLockedUntil(this.now()) ?? this.now()).toISOString();
      throw new ServiceError(403, "DAILY_LOSS_LOCKED", "Daily loss lock is on. New opens and increases are paused for 24 hours from the lock. Closing and reducing orders still work.", { unlockAt });
    }
    const symbol = normalizeSymbol(order.symbol);
    if (!isWhitelisted(symbol) && !order.reduceOnly) throw new ServiceError(422, "market_not_whitelisted", `${symbol} is not on the Garuda list`);
    await this.markPaper(rt, symbol);
    const raw = await this.market.snapshot(symbol);
    const fit = await bookFitForFill(this.market, raw, this.now(), { maxDivergence: bookMarkDivergenceLimit(symbol), maxBookAgeMs: DEFAULT_BOOK_MAX_AGE_MS });
    const snap = fit.snap;
    if (fit.check.ok) rt.books.set(symbol, snap.book);
    else rt.books.delete(symbol);
    this.gateBook(order, snap);
    if (!fit.check.ok && order.type !== "limit") {
      throw new ServiceError(422, fit.check.reason ?? "book_mark_divergence", "The order book does not match the mark. The order was not filled.");
    }
    const reduceOnly = order.reduceOnly ?? false;
    const mark = snap.markPrice;
    this.assertCaps(actor.key, order, mark, rt.risk.state.startOfDayBalance, rt.account.equity(), reduceOnly);
    const lev = checkOrderLeverage({
      equity: rt.account.equity(),
      positions: [...rt.account.positions.values()].map((p) => ({ symbol: p.symbol, size: p.size, markPrice: rt.account.markOf(p.symbol) ?? p.entryPrice })),
      order: { symbol, side: order.side, size: order.size, markPrice: mark, reduceOnly },
    });
    if (!lev.allowed) {
      await this.log(actor.key, "place", order, { accepted: false, reason: lev.reason }, rt.id);
      throw new ServiceError(422, lev.reason ?? "rejected", "Order rejected by the risk engine");
    }
    const wasFlat = rt.account.positionSize(symbol) === 0;
    this.engine.accrueFunding(rt.account, symbol, mark, snap.fundingRateHourly, this.now());
    const res = this.engine.submit(rt.account, { symbol, side: order.side, size: order.size, type: order.type === "limit" ? "limit" : "market", limitPrice: order.limitPrice, reduceOnly }, snap.book, this.now(), this.paperCtx(snap));
    if (wasFlat && rt.account.positionSize(symbol) !== 0) this.engine.startFundingClock(rt.account, symbol, this.now());
    if (res.order.status === "rejected") {
      await this.log(actor.key, "place", order, { accepted: false, reason: res.order.rejectReason }, rt.id);
      throw new ServiceError(422, res.order.rejectReason ?? "rejected", "Order rejected");
    }
    this.evaluatePaper(rt, this.now());
    await this.persist(rt);
    await this.log(actor.key, "place", { symbol, side: order.side, size: order.size, type: order.type }, { accepted: true, orderId: res.order.id, fills: res.fills.length }, rt.id);
    return { accepted: true, order: res.order, fills: res.fills, account: this.paperView(rt) };
  }

  private paperCtx(snap: { symbol: string; markPrice: number }): FillContext {
    return { markPrice: snap.markPrice, maxDivergence: bookMarkDivergenceLimit(snap.symbol), maxBookAgeMs: DEFAULT_BOOK_MAX_AGE_MS };
  }

  private paperBooks(rt: { account: SimAccount; books: Map<string, L2Book> }, now = this.now()): Map<string, L2Book> {
    return booksSafeToWalk(
      rt.books,
      (s) => rt.account.markOf(s),
      now,
      (s) => ({ maxDivergence: bookMarkDivergenceLimit(s), maxBookAgeMs: DEFAULT_BOOK_MAX_AGE_MS }),
    );
  }

  private gateBook(order: { symbol: string; reduceOnly?: boolean }, snap: MarketSnapshot) {
    const symbol = normalizeSymbol(order.symbol);
    if (!isWhitelisted(symbol) && !order.reduceOnly) throw new ServiceError(422, "market_not_whitelisted", `${symbol} is not on the Garuda list`);
    if (!order.reduceOnly && !snap.tradable) throw new ServiceError(422, "market_closed", snap.tradableReason ?? "market_closed");
    if (!order.reduceOnly && Date.now() - snap.fetchedAt > CIRCUIT_BREAKER.staleFeedMs) throw new ServiceError(422, "stale_feed", "The Phoenix book is stale");
    const bid = snap.book.bids[0]?.[0];
    const ask = snap.book.asks[0]?.[0];
    if (!order.reduceOnly && (bid === undefined || ask === undefined)) throw new ServiceError(422, "no_liquidity", "The book is empty");
  }

  private evaluatePaper(rt: PaperRuntime, now: number) {
    const equity = rt.account.equity();
    const ledger = dailyLedger(
      rt.account.fills.map((f) => ({ ts: f.ts, side: f.side, size: f.size, realizedPnl: f.realizedPnl, fee: f.fee, positionAfter: f.positionAfter })),
      rt.account.fundingLedger().map((p) => ({ ts: p.ts, amount: p.amount })),
      undefined,
      correctionsFromAdjustments(rt.account.adjustments),
    );
    const progress = fundedProgress({
      startingBalance: rt.account.startingBalance,
      balance: rt.account.balance,
      openPositions: rt.account.positions.size,
      ledger,
      bestDayMaxShare: rt.risk.limits.bestDayMaxShare,
    });
    if (rt.account.fills.length) rt.risk.startWindow(rt.account.fills[0]!.ts);
    const events = rt.risk.evaluate({
      balance: rt.account.balance,
      equity,
      now,
      flat: rt.account.positions.size === 0,
      gatesMet: progress.daysMet && progress.bestDay.ok,
    });
    if (events.some((e) => e.type === "breach" || e.type === "daily_lock")) {
      this.engine.closeAll(rt.account, this.paperBooks(rt, now), now);
      rt.risk.syncFinal(rt.account.balance, rt.account.equity(), now);
    }
    if (events.some((e) => e.type === "daily_lock") && rt.risk.status === "active") {
      const again = rt.risk.evaluate({
        balance: rt.account.balance,
        equity: rt.account.equity(),
        now,
        flat: rt.account.positions.size === 0,
        gatesMet: false,
      });
      events.push(...again);
      if (again.some((e) => e.type === "breach")) {
        this.engine.closeAll(rt.account, this.paperBooks(rt, now), now);
        rt.risk.syncFinal(rt.account.balance, rt.account.equity(), now);
      }
    }
    return events;
  }

  private async markPaper(rt: PaperRuntime, extra?: string) {
    const symbols = new Set<string>([...rt.account.positions.keys(), ...rt.account.openOrders().map((o) => o.symbol)]);
    if (extra) symbols.add(normalizeSymbol(extra));
    for (const symbol of symbols) {
      const raw = await this.market.snapshot(symbol);
      const fit = await bookFitForFill(this.market, raw, this.now(), { maxDivergence: bookMarkDivergenceLimit(symbol), maxBookAgeMs: DEFAULT_BOOK_MAX_AGE_MS });
      const snap = fit.snap;
      rt.account.setMark(symbol, snap.markPrice);
      this.engine.accrueFunding(rt.account, symbol, snap.markPrice, snap.fundingRateHourly, this.now());
      if (!fit.check.ok) {
        rt.books.delete(symbol);
        continue;
      }
      rt.books.set(symbol, snap.book);
      this.engine.onBook(rt.account, snap.book, this.now(), undefined, this.paperCtx(snap));
    }
    this.evaluatePaper(rt, this.now());
  }

  private paperView(rt: PaperRuntime) {
    const equity = rt.account.equity();
    const risk = rt.risk.snapshot(this.now());
    return {
      id: rt.id,
      mode: "sandbox" as const,
      tier: rt.tier,
      wallet: rt.wallet,
      status: rt.risk.status,
      simulated: true as const,
      execution: "simulated" as const,
      startingBalance: rt.account.startingBalance,
      balance: rt.account.balance,
      equity,
      realizedPnl: rt.account.realizedPnl,
      feesPaid: rt.account.feesPaid,
      fundingPaid: rt.account.fundingPaid,
      risk,
      positions: [...rt.account.positions.values()].map((p) => {
        const mark = rt.account.markOf(p.symbol) ?? p.entryPrice;
        return { symbol: p.symbol, side: p.size > 0 ? "long" : "short", size: Math.abs(p.size), entryPrice: p.entryPrice, markPrice: mark, unrealizedPnl: (mark - p.entryPrice) * p.size };
      }),
    };
  }

  private async ownedChallenge(key: ApiKeyRecord) {
    const st = await this.challenges.getState(key.accountId, { refresh: false });
    if (st.stage === "funded") throw new ServiceError(403, "funded_api_disabled", "Funded accounts are not available on the API yet. They open once funded routing is live.");
    if (st.wallet !== key.wallet) throw new ServiceError(403, "not_owner", "This key cannot trade another wallet's account");
    if (st.stage !== "evaluation") throw new ServiceError(403, "funded_api_disabled", "Funded accounts are not available on the API yet. They open once funded routing is live.");
    return st;
  }

  private async connectedAccount(key: ApiKeyRecord) {
    const st = await this.ownedChallenge(key);
    return {
      id: st.id,
      mode: "connected" as const,
      tier: st.tier,
      stage: st.stage,
      wallet: st.wallet,
      status: st.status,
      simulated: true as const,
      execution: st.execution,
      startingBalance: st.account.startingBalance,
      balance: st.account.balance,
      equity: st.account.equity,
      realizedPnl: st.account.realizedPnl,
      feesPaid: st.account.feesPaid,
      fundingPaid: st.account.fundingPaid,
      risk: st.risk,
      pathToFunded: st.pathToFunded,
      positions: st.positions,
    };
  }

  private assertCaps(key: ApiKeyRecord | undefined, order: { size: number }, mark: number, sod: number, equity: number, reduceOnly: boolean) {
    if (!key?.caps || reduceOnly) return;
    const notional = order.size * mark;
    if (key.caps.maxOrderNotionalUsd !== undefined && notional > key.caps.maxOrderNotionalUsd) {
      throw new ServiceError(403, "order_cap", `Order notional exceeds this key's cap of ${key.caps.maxOrderNotionalUsd}`);
    }
    if (key.caps.dailyLossUsd !== undefined && sod - equity >= key.caps.dailyLossUsd) {
      throw new ServiceError(403, "daily_loss_cap", "This key's own daily-loss stop is hit. Closes are still allowed.");
    }
    if (key.caps.maxOrdersPerMin !== undefined) {
      const t = this.now();
      const prev = (this.opens.get(key.id) ?? []).filter((x) => t - x < 60_000);
      if (prev.length >= key.caps.maxOrdersPerMin) throw new ServiceError(429, "order_rate_cap", "This key's own orders-per-minute cap is hit");
      prev.push(t);
      this.opens.set(key.id, prev);
    }
  }

  private async placeConnected(key: ApiKeyRecord, order: Omit<SimOrder, "ts"> & { symbol: string }, idemKey?: string) {
    const st = await this.ownedChallenge(key);
    const symbol = normalizeSymbol(order.symbol);
    const snap = await this.market.snapshot(symbol);
    const reduceOnly = order.reduceOnly ?? false;
    this.assertCaps(key, order, snap.markPrice, st.risk.startOfDayBalance, st.account.equity, reduceOnly);
    const placed = await this.challenges.placeOrder(
      key.accountId,
      {
        symbol,
        side: order.side,
        size: order.size,
        type: order.type === "limit" ? "limit" : "market",
        limitPrice: order.limitPrice,
        reduceOnly,
        stopLoss: order.stopLoss,
        takeProfit: order.takeProfit,
      },
      { clientOrderId: idemKey ? `${key.id}:${idemKey}` : key.id },
    );
    await this.log(key, "place", { symbol, side: order.side, size: order.size, type: order.type }, { accepted: placed.accepted, reason: placed.reason, orderId: placed.order?.id });
    if (!placed.accepted) throw new ServiceError(422, placed.reason ?? "rejected", "Order rejected by the risk engine");
    return { accepted: true, order: placed.order, fills: placed.fills, account: await this.connectedAccount(key) };
  }

  private async flattenConnected(key: ApiKeyRecord) {
    const st = await this.ownedChallenge(key);
    const fills = [];
    for (const p of st.positions) {
      const placed = await this.challenges.placeOrder(key.accountId, {
        symbol: p.symbol,
        side: p.side === "long" ? "sell" : "buy",
        size: p.size,
        type: "market",
        reduceOnly: true,
      }, { clientOrderId: `${key.id}:flatten:${p.symbol}:${this.now()}` });
      fills.push(...placed.fills);
      await this.log(key, "flatten", { symbol: p.symbol, size: p.size }, { accepted: placed.accepted, reason: placed.reason });
    }
    return { fills, account: await this.connectedAccount(key) };
  }

  private async log(key: ApiKeyRecord | undefined, action: string, payload: unknown, result: unknown, accountId?: string) {
    await this.store.saveOrderLog({
      id: `log_${randomUUID().slice(0, 12)}`,
      keyId: key?.id ?? "session",
      accountId: accountId ?? key?.accountId ?? "sandbox",
      mode: key?.mode ?? "sandbox",
      action,
      payload: JSON.stringify(payload),
      result: JSON.stringify(result),
      createdAt: this.now(),
    });
  }
}

export type { CandleBar };
