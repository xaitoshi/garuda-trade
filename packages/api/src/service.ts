import { randomUUID } from "node:crypto";
import type { FundedLiveOrder, FundedLivePort } from "./funded-live-port.js";
import { bookMid, closeClientOrderId, nextTrigger, triggerClientOrderId } from "./funded-exec.js";
import { DEFAULT_REVIEW_SETTINGS, type ReviewSettings, type ReviewSettingsStore } from "./review-settings.js";
import { deriveKnightState, isKnightTier, isLive, type KnightHistoryRow, type KnightInfo, type KnightNft, type KnightTier, type MintKnightResult } from "@garuda/chain";
import { bookFitForFill, type MarketDataProvider, type MarketSnapshot } from "@garuda/market-data";
import {
  CIRCUIT_BREAKER,
  COMMON_RULES,
  DEFAULT_PAYOUT_POLICY,
  DORMANCY,
  REVIVE_RULES,
  TIERS,
  cents,
  checkAccountCaps,
  isScalingTier,
  levelProgress,
  checkOrderLeverage,
  checkRevive,
  bookMarkDivergenceLimit,
  correctionsFromAdjustments,
  dailyLedger,
  demoRestartAt,
  fundedProgress,
  fillsToCombat,
  isWhitelisted,
  isComputeMarket,
  isPolymarketEvalMarket,
  COMPUTE_MIN_NOTIONAL_USD,
  PRE_IPO_MIN_NOTIONAL_USD,
  leverageCap,
  limitsForTier,
  maxOrderSize,
  nextLifecycle,
  normalizeSymbol,
  quotePayout,
  requiredMargin,
  riskEventToCombat,
  RiskMonitor,
  usd,
  type CombatLogEntry,
  type DailyLedger,
  type FundedProgress,
  type HeldAccount,
  type LevelProgress,
  type Lifecycle,
  type PayoutPolicy,
  type PayoutQuote,
  type ReviveCheck,
  type RiskEvent,
  type RiskSnapshot,
  type Stage,
  type TierId,
} from "@garuda/risk-engine";
import {
  booksSafeToWalk,
  checkBook,
  DEFAULT_BOOK_MAX_AGE_MS,
  SimAccount,
  SimEngine,
  type BookGuardOptions,
  type EngineOptions,
  type Fill,
  type FillContext,
  type L2Book,
  type Order,
  type OrderRequest,
  type OrderResult,
  type RestingFillGate,
} from "@garuda/sim-engine";
import { StubPaymentProvider, type PaymentProvider } from "./payments.js";
import {
  InMemoryChallengeStore,
  defaultScaling,
  summarize,
  type Ceremony,
  type Challenge,
  type ChallengeStore,
  type ChallengeSummary,
  type PublicListing,
  presentClaim,
  type FundedClaim,
  type FundedScaling,
  type LevelUpRecord,
} from "./store.js";

export type { Challenge, ChallengeStore } from "./store.js";
export { InMemoryChallengeStore } from "./store.js";

/**
 * Average price an order of `size` would get walking `levels` (best first). A limit order only takes levels at or
 * better than its limit; whatever cannot fill now is priced at the limit (it rests there). A market order prices any
 * unfillable rest at the last level it reached. Undefined when the side is empty and there is no limit.
 */
function estimateFillPrice(levels: readonly (readonly [number, number])[], size: number, side: "buy" | "sell", limit?: number): number | undefined {
  let left = size;
  let cost = 0;
  let last: number | undefined;
  for (const [p, q] of levels) {
    if (left <= 0) break;
    if (limit !== undefined && (side === "buy" ? p > limit : p < limit)) break;
    const t = Math.min(left, q);
    cost += t * p;
    left -= t;
    last = p;
  }
  const restPx = limit ?? last;
  if (restPx === undefined) return undefined;
  return (cost + left * restPx) / size;
}

export class ServiceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    readonly detail?: unknown,
  ) {
    super(message ?? code);
  }
}

/** A pass or funded step on an evaluation (Garuda Points bonus, docs/prd/points.md). */
export interface ChallengeMilestone {
  kind: "pass" | "funded";
  /** The evaluation that passed (the funded step is keyed on the evaluation too). */
  challengeId: string;
  wallet?: string;
  tier: string;
}

export interface ServiceDeps {
  /**
   * Called when an evaluation passes and when its funded account opens. Fire and forget: it must not throw into the
   * risk path. Listeners must be idempotent; reconcile via milestones() heals anything a crash dropped.
   */
  onMilestone?: (m: ChallengeMilestone) => void | Promise<void>;
  market: MarketDataProvider;
  store?: ChallengeStore;
  /** Challenge clock (ms). Injectable so demos/tests can simulate days. */
  now?: () => number;
  engine?: EngineOptions;
  /** Legacy knob from the old Paladin/Ascended knight-level gate. Every tier is open to buy now (rulebook section 16); ignored. */
  enforceGating?: boolean;
  /** Revive checkout. Default: StubPaymentProvider (always succeeds; real USDC checkout is roadmap M4). */
  payments?: PaymentProvider;
  /** Refuse an anonymous Demo (no wallet). Default false for library use; the HTTP server turns it on. */
  requireWalletForDemo?: boolean;
  /**
   * Knight NFTs (Metaplex Core, M3). When set: every paid challenge mints a knight whose tier is the purchased tier,
   * a funded account opens on the knight that passed (`knightAsset`, verified onchain), the knight is transfer-locked
   * while it has a live account, and tier/funded level/status/wins/revives are written back onchain.
   */
  knights?: KnightNft;
  /**
   * Mainnet checkout: save the paid challenge first and let PurchaseService mint afterwards.
   * Devnet leaves this unset, so the mint stays inside `create` and a failure fails the order.
   * Pair it with `PurchaseService` `bestEffortKnightMint`.
   */
  deferKnightMint?: boolean;
  /**
   * Real money mode (M4): paid tiers and revives can only be opened with a verified USDC payment (the PurchaseService
   * passes `paid`). Without it, `create` of a paid tier is refused with 402 `payment_required`.
   */
  requirePayment?: boolean;
  /** Payout split, minimum and auto-approve ceiling (M8). Default: the rulebook numbers. */
  payoutPolicy?: PayoutPolicy;
  /**
   * Path to Funded risk review (target about 1 business day). "manual": a claim waits in under_review until ops
   * approves it (POST /admin/claims/:id/approve), which opens the funded account. "auto": approved at once (dev, tests).
   * When manual, a funded account can ONLY be opened through an approved claim. There is no identity check.
   */
  fundedReview?: "auto" | "manual";
  /** Persists the approval-desk settings. Absent: they live on this process only. */
  reviewSettings?: ReviewSettingsStore;
  /**
   * Phase 2 routing hook (packages/router): called synchronously after every batch of simulated fills, on every stage.
   * Must not throw or block; the router filters to selected FUNDED accounts and queues its own work.
   */
  onFills?: (ev: FillsEvent) => void;
  /**
   * Funded live routing. Absent, or mode `disabled`: funded orders stay simulated.
   * A getter so the server can attach the router after the service exists.
   */
  fundedLive?: () => FundedLivePort | undefined;
}

/** Simulated fills on one account plus its signed position per filled symbol afterwards (the routing hook's input). */
export interface FillsEvent {
  challengeId: string;
  stage: Stage;
  demo: boolean;
  wallet?: string;
  status: string;
  fills: Fill[];
  positions: Record<string, number>;
}

/** One graduation claim for the admin queue. `wallet` is shortened; the full address stays on the challenge. */
export interface ClaimQueueRow {
  challengeId: string;
  tier: TierId;
  knight: string;
  knightId?: string;
  wallet?: string;
  accountSize: number;
  claimedAt: number;
  passedAt?: number;
  /** Closed profit / starting balance. 0.1 is +10%. */
  closedProfitPct: number;
  realizedPnl: number;
  tradingDays: number;
  tradeCount: number;
  /** Days since the claim, fractional. */
  daysInReview: number;
  bestDayShare: number | null;
  /** Share of the static drawdown buffer consumed at the current equity. 0 when the account is in profit. */
  drawdownUsedPct: number;
  claim: FundedClaim;
  pathToFunded: PathToFunded | null;
}

const shortWallet = (wallet: string): string => (wallet.length < 10 ? "••••" : `${wallet.slice(0, 4)}…${wallet.slice(-4)}`);

/** Wait after a close Phoenix did not finish. */
const CLOSE_RETRY_MS = 5_000;

const orderMessage = (reason: string): string | undefined => {
  if (reason === "funded_not_activated") return "Your funded account is being set up";
  if (reason === "funded_paused") return "This funded account is paused. You can still close a position.";
  if (reason === "isolated_only_market") return "This market is not available on funded accounts yet.";
  if (reason === "venue_unconfirmed") return "Phoenix has not confirmed this order yet. New orders are paused while we check it.";
  if (reason === "market_occupied") return "Another funded account already holds this market. Close that position first.";
  return undefined;
};

/** Path to Funded view of an account: progress on the four pass requirements plus the claim (risk review). */
export interface PathToFunded extends FundedProgress {
  claim?: FundedClaim;
  /** What the trader should do next. */
  next: "trade" | "claim" | "under_review" | "awaiting_funding" | "funded" | "rejected" | "none";
  /** Copy shown while the claim is under review. */
  reviewTarget?: string;
}

export interface CreateOpts {
  /** Deterministic challenge id (purchases derive it from the order, so a retry cannot open a second account). */
  id?: string;
  /** Set by the PurchaseService after a verified payment. */
  paid?: { orderId: string; ref: string; amountUsd?: number };
  /** Internal: an approved Path to Funded claim is opening this funded account. */
  claimApproved?: boolean;
  /** A Squire claim code. Skips the USDC fee and records an unlock ceremony. */
  claimCode?: string;
}

export interface CreateChallengeInput {
  tier: TierId;
  stage?: Stage;
  knight?: string;
  wallet?: string;
  /** Legacy: knight levels from the old tier gate. Ignored (every tier is open to buy). */
  nftLevels?: TierId[];
  /** Funded accounts: the knight's asset address. Its owner and history are read onchain and from the ledger. */
  knightAsset?: string;
}

export interface PlaceOrderInput {
  symbol: string;
  side: "buy" | "sell";
  size: number;
  type: "market" | "limit" | "stop";
  limitPrice?: number;
  /** Stop orders: the mark price that triggers them. */
  triggerPrice?: number;
  reduceOnly?: boolean;
  postOnly?: boolean;
  /** Take-profit for this entry: placed as a reduce-only limit for whatever fills, now or later. */
  takeProfit?: number;
  /** Stop-loss for this entry: placed as a reduce-only stop for whatever fills, now or later. */
  stopLoss?: number;
}

export interface PlaceOrderResult {
  accepted: boolean;
  /** Present when !accepted. */
  reason?: string;
  /** Trader-facing sentence for a refusal. */
  message?: string;
  order?: Order;
  fills: Fill[];
  avgPrice?: number;
  slippageBps?: number;
  events: RiskEvent[];
  combat: CombatLogEntry[];
  state: ChallengeState;
}

/** One-shot flip: close the open position, then open the opposite side at the same base size. */
export interface ReversePositionResult {
  accepted: boolean;
  reason?: string;
  closed: boolean;
  reversed: boolean;
  symbol: string;
  fromSide?: "long" | "short";
  toSide?: "long" | "short";
  size?: number;
  state: ChallengeState;
}

export interface ChallengeState {
  id: string;
  simulated: true;
  /** `phoenix` only when this funded account's orders are sent live. Evaluations stay `simulated`. */
  execution: "simulated" | "phoenix";
  /** Live funded account setup. Absent when routing is off. */
  funding?: { status: string; requiredUsd?: number; collateralUsd?: number; depositAddress?: string; message?: string };
  tier: TierId;
  stage: Stage;
  knight: string;
  /** Paid tiers only. Demo has no knight NFT. */
  knightId?: string;
  /** True for the free Demo: no NFT, no payouts, no unlock credit. */
  demo: boolean;
  wallet?: string;
  status: RiskSnapshot["status"];
  /** True while the daily-loss lock, or an admin lock, is still in force. */
  dailyLocked: boolean;
  /** ISO unlock timestamp while daily-locked; otherwise null. */
  dailyLockedUntil: string | null;
  /** ISO timestamp of the current window end, or the unlock time while locked. */
  nextDailyResetAt: string;
  /** Epoch ms when the current 24h loss window started. Null until the first trade. */
  windowStartedAt: number | null;
  /** True while an admin lock-on-flat is armed and the 24h lock has not started. */
  lockOnFlatArmed: boolean;
  /** Funded accounts only: active, dormant (90 days idle) or archived (365 days dormant). */
  lifecycle: Lifecycle;
  lastActivityAt: number;
  dormantSince?: number;
  archivedAt?: number;
  payoutsEnabled: boolean;
  /** Evaluation accounts: progress on the Path to Funded requirements and the claim state. Null on funded accounts. */
  pathToFunded: PathToFunded | null;
  /** Funded accounts: funded level, progress to the next level, and level-up history (Funded scaling). Null otherwise. */
  scaling: ScalingView | null;
  ceremonies: Ceremony[];
  listing: PublicListing;
  reviveOf?: string;
  revivedBy?: string;
  scars: number;
  createdAt: number;
  dataSource?: string;
  account: {
    startingBalance: number;
    balance: number;
    equity: number;
    unrealizedPnl: number;
    realizedPnl: number;
    /** Net USD swept out of the balance by payouts so far (sweeps minus reversals). */
    paidOut: number;
    feesPaid: number;
    fundingPaid: number;
    grossNotional: number;
    requiredMargin: number;
    effectiveLeverage: number;
  };
  risk: RiskSnapshot;
  positions: {
    symbol: string;
    side: "long" | "short";
    size: number;
    entryPrice: number;
    markPrice: number;
    notional: number;
    unrealizedPnl: number;
    leverageCap?: number;
  }[];
  openOrders: Order[];
  recentFills: Fill[];
  combatLog: CombatLogEntry[];
}

/** Funded scaling as the API shows it: "Knight Lv.2", current size, progress to the next level, history. */
export interface ScalingView extends LevelProgress {
  levelSince: number;
  history: LevelUpRecord[];
  /** A level-up is earned but held: it would push the wallet's funded accounts over the aggregate cap. */
  capHeld: boolean;
  /** Level-ups are applied when the book is flat; true while the level-up waits for open positions to close. */
  waitingForFlat: boolean;
}

export interface ReviveInfo extends ReviveCheck {
  challengeId: string;
  knightId?: string;
  tier: TierId;
}

export interface ReviveResult {
  /** True when this call replayed an earlier request with the same idempotency key. */
  replayed: boolean;
  feeUsd: number;
  paymentRef: string;
  state: ChallengeState;
  revive: ReviveInfo;
}

export interface MarketUpdateResult {
  challengeId: string;
  events: RiskEvent[];
  fills: Fill[];
  status: RiskSnapshot["status"];
}

const depthWithin = (levels: readonly (readonly [number, number])[], mid: number, side: "buy" | "sell") => {
  const band = CIRCUIT_BREAKER.depthBandPct;
  let usd = 0;
  for (const [p, s] of levels) {
    if (side === "buy" ? p > mid * (1 + band) : p < mid * (1 - band)) break;
    usd += p * s;
  }
  return usd;
};

const TERMINAL_LIFECYCLE: Lifecycle = "archived";

/** USD rounded DOWN to whole cents: a payout never pays the trader a fraction of a cent more than the quote. */
export const floorCents = (n: number): number => Math.floor(n * 100 + 1e-9) / 100;

const payoutReasonText = (reason: PayoutQuote["reason"], p: PayoutPolicy): string =>
  reason === "open_positions"
    ? "Close all open positions before requesting a payout"
    : reason === "no_profit"
      ? "No profit above the starting balance to pay out"
      : reason === "best_day_rule"
        ? `Best-day rule: no single day may be more than ${Math.round((p.bestDayMaxShare ?? COMMON_RULES.bestDayMaxShare) * 100)}% of your profitable days. Keep trading to spread the profit`
        : `Your share of the profit is below the $${p.minUsd} minimum payout`;

/** Challenge ids opened by a paid revive derive from the order id, so a retry can never open a second account. */
export const reviveChallengeId = (orderId: string) => `ch_${orderId.replace(/^ord_/, "")}`;

export class ChallengeService {
  readonly market: MarketDataProvider;
  readonly store: ChallengeStore;
  readonly engine: SimEngine;
  readonly payments: PaymentProvider;
  private readonly now: () => number;
  private readonly enforceGating: boolean;
  private readonly requireWalletForDemo: boolean;
  private readonly requirePayment: boolean;
  readonly payoutPolicy: PayoutPolicy;
  /** Knight NFT chain (undefined = no NFTs: legacy trusted `nftLevels` mode). */
  readonly knights?: KnightNft;
  private readonly deferKnightMint: boolean;
  private knightChains = new Map<string, Promise<unknown>>();
  /** Knights whose onchain state failed to sync (RPC down). `reconcileKnights` retries them. */
  private dirtyKnights = new Set<string>();
  /** symbol -> ids of live challenges holding a position or resting order in it (the worker's routing table). */
  private bySymbol = new Map<string, Set<string>>();
  private symbolsOf = new Map<string, Set<string>>();
  private liveIds = new Set<string>();
  private haltedSymbols = new Set<string>();
  private createChains = new Map<string, Promise<unknown>>();
  readonly fundedReview: "auto" | "manual";
  private readonly reviewStore?: ReviewSettingsStore;
  private review: ReviewSettings = { ...DEFAULT_REVIEW_SETTINGS };
  private reviewLoaded = false;
  private readonly onFills?: (ev: FillsEvent) => void;
  private readonly onMilestone?: (m: ChallengeMilestone) => void | Promise<void>;
  private readonly fundedLive?: () => FundedLivePort | undefined;
  private readonly closeRetryAt = new Map<string, number>();

  constructor(deps: ServiceDeps) {
    this.onMilestone = deps.onMilestone;
    this.onFills = deps.onFills;
    this.fundedLive = deps.fundedLive;
    this.market = deps.market;
    this.store = deps.store ?? new InMemoryChallengeStore();
    this.engine = new SimEngine(deps.engine);
    this.payments = deps.payments ?? new StubPaymentProvider();
    this.now = deps.now ?? Date.now;
    this.enforceGating = deps.enforceGating ?? true;
    this.requireWalletForDemo = deps.requireWalletForDemo ?? false;
    this.knights = deps.knights;
    this.deferKnightMint = deps.deferKnightMint ?? false;
    this.requirePayment = deps.requirePayment ?? false;
    this.payoutPolicy = deps.payoutPolicy ?? DEFAULT_PAYOUT_POLICY;
    this.fundedReview = deps.fundedReview ?? "auto";
    this.reviewStore = deps.reviewSettings;
  }

  /** Notify the milestone listener without ever failing the caller. */
  private emitMilestone(m: ChallengeMilestone): void {
    if (!this.onMilestone) return;
    const log = (e: unknown) => console.error("[garuda-points] milestone " + m.kind + " " + m.challengeId + ": " + (e instanceof Error ? e.message : e));
    try {
      void Promise.resolve(this.onMilestone(m)).catch(log);
    } catch (e) {
      log(e);
    }
  }

  /** Every pass and funded step so far (passed evaluations; funded when the claim was approved). For the points reconcile. */
  async milestones(): Promise<ChallengeMilestone[]> {
    const out: ChallengeMilestone[] = [];
    const rows = (await this.store.summaries({ status: "passed" })).filter((r) => r.stage === "evaluation" && r.tier !== "demo");
    for (const r of rows) {
      const ch = await this.store.get(r.id);
      if (!ch) continue;
      out.push({ kind: "pass", challengeId: ch.id, wallet: ch.wallet, tier: ch.tier });
      if (ch.claim?.status === "approved") out.push({ kind: "funded", challengeId: ch.id, wallet: ch.claim.wallet ?? ch.wallet, tier: ch.tier });
    }
    return out;
  }

  /** True when funded accounts may only open through an approved claim (the risk review is a manual step). */
  get claimGate(): boolean {
    return this.fundedReview === "manual";
  }

  // ------------------------------------------------------------------ create

  async create(input: CreateChallengeInput, opts: CreateOpts = {}): Promise<ChallengeState> {
    const spec = TIERS[input.tier];
    if (!spec) throw new ServiceError(400, "unknown_tier");
    const stage = input.stage ?? "evaluation";
    const isDemo = input.tier === "demo";
    if (isDemo && stage !== "evaluation") throw new ServiceError(400, "demo_evaluation_only", "Demo has no funded stage");
    if (isDemo && this.requireWalletForDemo && !input.wallet) throw new ServiceError(400, "wallet_required", "Demo needs a signed-in wallet");
    // Path to Funded: with the risk review switched on, the only door to a funded account is an approved claim.
    if (stage === "funded" && this.claimGate && !opts.claimApproved) {
      throw new ServiceError(403, "claim_required", "Funded accounts open through the Path to Funded claim: POST /challenges/:id/claim on your passed challenge");
    }
    // Real money mode: a paid evaluation only opens through a verified payment (PurchaseService passes `paid`).
    if (!isDemo && stage === "evaluation" && this.requirePayment && !opts.paid && !opts.claimCode) {
      throw new ServiceError(402, "payment_required", "Paid tiers are bought with USDC: POST /purchases/challenge, pay, then confirm", { quote: "/purchases/challenge" });
    }
    // Every tier is open to buy (rulebook section 16): no knight-level gate.
    return this.withCreateLock(input.wallet, async () => {
      if (opts.id) {
        const existing = await this.store.get(opts.id);
        if (existing) return this.view(existing); // an order retry: the account is already open
      }
      await this.assertCanOpen({ tier: input.tier, stage, wallet: input.wallet });
      const ch = this.build({
        tier: input.tier,
        stage,
        knight: input.knight,
        wallet: input.wallet,
        knightId: isDemo || this.knights ? undefined : `kn_${randomUUID().slice(0, 8)}`,
        id: opts.id,
      });
      // Mainnet checkout defers the evaluation mint until after the account is saved. Funded accounts still lock here.
      const deferMint = this.deferKnightMint && stage !== "funded";
      if (!isDemo && this.knights && !deferMint) await this.attachKnight(ch, input, stage, opts);
      if (opts.paid) ch.paymentRef = opts.paid.ref;
      if (opts.claimCode) ch.paymentRef = `claim:${opts.claimCode}`;
      const tOpen = this.now();
      if (opts.claimCode && ch.tier === "squire") {
        ch.ceremonies.push({
          id: `unlock:${ch.id}`,
          kind: "unlock",
          ts: tOpen,
          fromTier: "none",
          fromLevel: 0,
          fromSize: 0,
          toTier: "squire",
          toLevel: 1,
          toSize: ch.account.startingBalance,
        });
      } else if (stage === "funded" && !isDemo) {
        ch.ceremonies.push({
          id: `funded:${ch.id}`,
          kind: "funded",
          ts: tOpen,
          fromTier: ch.tier,
          fromLevel: 0,
          fromSize: ch.account.startingBalance,
          toTier: ch.tier,
          toLevel: 1,
          toSize: ch.account.startingBalance,
        });
      }
      await this.store.save(ch);
      this.reindex(ch);
      if (ch.knightId && this.knights) await this.syncKnightSafe(ch.knightId);
      return this.view(ch);
    });
  }

  /** Everything `create` checks that does not change anything (caps, knight ownership for funded): lets a checkout fail BEFORE the user pays. */
  async assertCanCreate(input: CreateChallengeInput, count = 1): Promise<void> {
    const spec = TIERS[input.tier];
    if (!spec || input.tier === "demo") throw new ServiceError(400, "unknown_tier");
    const stage = input.stage ?? "evaluation";
    if (stage === "funded" && this.claimGate) throw new ServiceError(403, "claim_required", "Funded accounts open through the Path to Funded claim");
    await this.assertCanOpen({ tier: input.tier, stage, wallet: input.wallet, count });
    if (this.knights && input.wallet && stage === "funded") await this.verifyKnight(input);
  }

  // ----------------------------------------------------------------- knights

  /**
   * Read the knight behind a funded account trust-free: it must be a genuine asset of our collection, owned by the
   * wallet right now, with a passed evaluation of the same tier and no live funded account.
   */
  private async verifyKnight(input: CreateChallengeInput): Promise<KnightInfo> {
    const knights = this.knights!;
    if (!input.wallet) throw new ServiceError(403, "wallet_required", "Sign in with the wallet that holds the knight");
    if (!input.knightAsset) throw new ServiceError(403, "knight_required", "A funded account needs the knight that passed: pass knightAsset");
    const info = await knights.get(input.knightAsset);
    if (!info || !info.genuine) throw new ServiceError(403, "knight_not_genuine", "That asset is not a Garuda knight");
    if (info.owner !== input.wallet) throw new ServiceError(403, "not_knight_owner", "The signed-in wallet does not hold that knight");
    const rows = await this.store.summaries({ knightId: info.asset });
    const passed = rows.some((r) => r.tier === input.tier && r.stage === "evaluation" && r.status === "passed");
    if (!passed) throw new ServiceError(403, "evaluation_not_passed", "A funded account needs a passed evaluation of the same tier on this knight");
    if (rows.some((r) => r.stage === "funded" && isLive(r))) throw new ServiceError(409, "funded_exists", "This knight already has a live funded account");
    return info;
  }

  /** Predicted asset address for an order. Undefined when no minter is configured. */
  knightAssetForOrder(orderId: string): string | undefined {
    return this.knights?.assetAddress(orderId);
  }

  /**
   * Mint the knight for a challenge that is already saved. Idempotent (the asset address is derived from the order id).
   * Throws when the chain mint fails. Mainnet checkout calls this after the order is fulfilled, and keeps the order
   * fulfilled when it throws.
   */
  async mintKnightForChallenge(challengeId: string, orderId: string): Promise<MintKnightResult> {
    const knights = this.knights;
    if (!knights) throw new ServiceError(404, "nft_disabled", "Knight NFTs are not configured");
    const ch = await this.get(challengeId);
    return this.locked(ch, async () => {
      if (!ch.wallet) throw new ServiceError(400, "wallet_required", "A knight is minted to a wallet");
      if (!isKnightTier(ch.tier)) throw new ServiceError(400, "demo_has_no_knight", "Demo accounts have no knight");
      const tier = ch.tier;
      const res = await knights.mint({
        owner: ch.wallet,
        name: `Knight ${ch.knight}`.slice(0, 32),
        orderId,
        frozen: true,
        attrs: { tier, level: 1, status: "active", challengeId: ch.id, wins: 0, revives: 0 },
      });
      if (ch.knightId !== res.asset) {
        ch.knightId = res.asset;
        await this.store.save(ch);
        this.reindex(ch);
      }
      await this.syncKnightSafe(res.asset);
      return res;
    });
  }

  /**
   * Point a saved challenge at a knight that already exists (a backfill wrote the row while this process had a stale
   * copy). No-op when the id already matches. Does not mint.
   */
  async ensureKnightLinked(challengeId: string, asset: string): Promise<boolean> {
    if (!this.knights) return false;
    const ch = await this.store.get(challengeId);
    if (!ch || ch.knightId === asset) return false;
    return this.locked(ch, async () => {
      if (ch.knightId === asset) return false;
      ch.knightId = asset;
      await this.store.save(ch);
      this.reindex(ch);
      await this.syncKnightSafe(asset);
      return true;
    });
  }

  /** Bind a knight to a new account: a paid challenge mints a knight of the purchased tier; a funded account verifies and transfer-locks the knight that passed. */
  private async attachKnight(ch: Challenge, input: CreateChallengeInput, stage: Stage, opts: CreateOpts): Promise<void> {
    const knights = this.knights!;
    if (stage === "funded") {
      const info = await this.verifyKnight(input);
      ch.knightId = info.asset;
      // The knight keeps its name across accounts: reuse the onchain one unless the caller picked a name.
      if (!input.knight?.trim()) ch.knight = info.name.replace(/^Knight /, "").trim() || ch.knight;
      await this.lockKnight(ch, info.owner);
      return;
    }
    if (!input.wallet) throw new ServiceError(400, "wallet_required", "A knight is minted to a wallet: sign in first");
    try {
      const res = await knights.mint({
        owner: input.wallet,
        name: `Knight ${ch.knight}`.slice(0, 32),
        orderId: opts.paid?.orderId ?? ch.id,
        frozen: true,
        attrs: { tier: input.tier as KnightTier, level: 1, status: "active", challengeId: ch.id, wins: 0, revives: 0 },
      });
      ch.knightId = res.asset;
    } catch (e) {
      throw new ServiceError(502, "mint_failed", `Knight mint failed: ${(e as Error).message}`);
    }
  }

  /**
   * Freeze the knight for `ch` BEFORE the challenge is saved, then re-read the owner: if the knight moved between the
   * ownership check and the freeze, undo and refuse, so a live challenge never sits on a knight somebody else now holds.
   */
  private async lockKnight(ch: Challenge, expectedOwner: string): Promise<void> {
    const id = ch.knightId!;
    try {
      await this.syncKnight(id, { extra: summarize(ch) });
    } catch (e) {
      this.dirtyKnights.add(id);
      throw new ServiceError(502, "knight_lock_failed", `Could not lock the knight onchain: ${(e as Error).message}`);
    }
    const after = await this.knights!.get(id);
    if (!after || after.owner !== expectedOwner) {
      await this.syncKnightSafe(id);
      throw new ServiceError(409, "knight_moved", "The knight changed hands while the challenge was opening");
    }
  }

  private toRow(s: ChallengeSummary): KnightHistoryRow {
    return { id: s.id, tier: s.tier, stage: s.stage, status: s.status, lifecycle: s.lifecycle, createdAt: s.createdAt, reviveOf: s.reviveOf, fundedLevel: s.fundedLevel };
  }

  private knightQueue<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.knightChains.get(id) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.knightChains.set(id, tail);
    void tail.then(() => {
      if (this.knightChains.get(id) === tail) this.knightChains.delete(id);
    });
    return run;
  }

  /**
   * Write the knight's derived state onchain: tier, funded level, status, wins, revives and current challenge, the
   * per-tier metadata URI, and the transfer lock (frozen while any challenge is live). Idempotent: nothing is sent when the chain
   * already matches. `extra` is a challenge not saved yet (so a lock can land before the row exists).
   */
  async syncKnight(knightId: string, o: { extra?: ChallengeSummary } = {}): Promise<string | undefined> {
    const knights = this.knights;
    if (!knights) return undefined;
    return this.knightQueue(knightId, async () => {
      const rows = (await this.store.summaries({ knightId })).filter((r) => r.id !== o.extra?.id);
      if (o.extra) rows.push(o.extra);
      const want = deriveKnightState(rows.map((r) => this.toRow(r)));
      const sig = await knights.update({ asset: knightId, attrs: want.attrs, frozen: want.frozen });
      this.dirtyKnights.delete(knightId);
      return sig;
    });
  }

  /** `syncKnight` that never throws: a failure marks the knight dirty for `reconcileKnights`. */
  private async syncKnightSafe(knightId: string | undefined): Promise<void> {
    if (!knightId || !this.knights) return;
    try {
      await this.syncKnight(knightId);
    } catch {
      this.dirtyKnights.add(knightId);
    }
  }

  /** Knights waiting for a retry (RPC failure on the last sync). */
  dirtyKnightIds(): string[] {
    return [...this.dirtyKnights];
  }

  /** Retry dirty knights; `all` re-syncs every knight that has ever fought. Returns how many were synced and how many still fail. */
  async reconcileKnights(o: { all?: boolean } = {}): Promise<{ synced: number; failed: number }> {
    if (!this.knights) return { synced: 0, failed: 0 };
    const ids = new Set(this.dirtyKnights);
    if (o.all) for (const s of await this.store.summaries()) if (s.knightId) ids.add(s.knightId);
    let synced = 0;
    let failed = 0;
    for (const id of ids) {
      try {
        await this.syncKnight(id);
        synced++;
      } catch {
        this.dirtyKnights.add(id);
        failed++;
      }
    }
    return { synced, failed };
  }

  /** May this wallet act on the challenge? The owner of record always; for a WOUNDED knight, whoever holds it onchain now (rights follow the knight). */
  async canAct(id: string, wallet: string | undefined): Promise<boolean> {
    const ch = await this.get(id);
    if (!wallet) return false;
    if (this.knights && ch.knightId && ch.risk.status === "wounded") {
      const info = await this.knights.get(ch.knightId);
      return Boolean(info?.genuine && info.owner === wallet);
    }
    return ch.wallet === wallet;
  }

  /** Construct a fresh challenge (not yet saved). */
  private build(a: {
    tier: TierId;
    stage: Stage;
    knight?: string;
    wallet?: string;
    knightId?: string;
    reviveOf?: string;
    scars?: number;
    id?: string;
  }): Challenge {
    const spec = TIERS[a.tier];
    const id = a.id ?? `ch_${randomUUID().slice(0, 8)}`;
    const t = this.now();
    const ch: Challenge = {
      id,
      tier: a.tier,
      stage: a.stage,
      knight: a.knight?.trim() || "Sir Unnamed",
      knightId: a.knightId,
      wallet: a.wallet,
      createdAt: t,
      lifecycle: "active",
      lastActivityAt: t,
      reviveOf: a.reviveOf,
      scars: a.scars ?? 0,
      account: new SimAccount({ id, startingBalance: spec.accountSize }),
      risk: new RiskMonitor({ limits: limitsForTier(a.tier, a.stage), createdAt: t }),
      // Funded accounts open at Lv.1 of their tier (Funded scaling); the tier's account size IS the Lv.1 size.
      scaling: a.stage === "funded" ? defaultScaling(t) : undefined,
      combatLog: [],
      ceremonies: [],
      listing: { listed: false, showWallet: false, updatedAt: t },
      riskEvents: [],
      books: new Map(),
      fundingRates: new Map(),
      queue: Promise.resolve(),
    };
    ch.combatLog.push({
      ts: t,
      kind: "dawn",
      text: `${ch.knight} rides out with ${spec.accountSize.toLocaleString("en-US")} simulated USDC. Daily limit ${(COMMON_RULES.dailyLossPct * 100).toFixed(0)}%, drawdown ${(COMMON_RULES.maxDrawdownPct * 100).toFixed(0)}% static${a.stage === "evaluation" ? `, boss at +${(COMMON_RULES.profitTargetPct * 100).toFixed(0)}%` : ""}`,
    });
    return ch;
  }

  /** Account caps (rulebook section 20) and the Demo rules (one active per wallet, 1h restart after a breach). */
  /** `count`: how many accounts of this tier would open together (multi-account checkout). Default 1. */
  private async assertCanOpen(a: { tier: TierId; stage: Stage; wallet?: string; count?: number }): Promise<void> {
    if (!a.wallet) return; // identity unknown: nothing to aggregate (the HTTP layer always supplies the signed-in wallet)
    const held = await this.store.summaries({ wallet: a.wallet });
    if (a.tier === "demo") {
      const demos = held.filter((h) => h.tier === "demo");
      if (demos.some((d) => d.status === "active")) throw new ServiceError(409, "demo_exists", "One active Demo per wallet");
      const lastBreach = Math.max(0, ...demos.map((d) => d.breachAt ?? 0));
      const opens = demoRestartAt(lastBreach || undefined, this.now());
      if (opens !== undefined) throw new ServiceError(429, "demo_cooldown", "A breached Demo restarts 1 hour after the breach", { availableAt: opens });
      return;
    }
    const cap = checkAccountCaps({ held: held.map(toHeld), stage: a.stage, tier: a.tier, size: TIERS[a.tier].accountSize * (a.count ?? 1) });
    if (!cap.ok) {
      throw new ServiceError(403, cap.reason!, `Aggregate ${a.stage} account size would exceed $${cap.cap.toLocaleString("en-US")}`, cap);
    }
  }

  private withCreateLock<T>(wallet: string | undefined, fn: () => Promise<T>): Promise<T> {
    if (!wallet) return fn();
    const prev = this.createChains.get(wallet) ?? Promise.resolve();
    const run = prev.then(fn, fn);
    const tail = run.catch(() => undefined);
    this.createChains.set(wallet, tail);
    void tail.then(() => {
      if (this.createChains.get(wallet) === tail) this.createChains.delete(wallet);
    });
    return run;
  }

  private async get(id: string): Promise<Challenge> {
    const c = await this.store.get(id);
    if (!c) throw new ServiceError(404, "challenge_not_found");
    return c;
  }

  /** Wallet that owns a challenge (undefined for legacy/anonymous ones). Throws 404 for unknown ids. */
  async ownerOf(id: string): Promise<string | undefined> {
    return (await this.get(id)).wallet;
  }

  private locked<T>(ch: Challenge, fn: () => Promise<T>): Promise<T> {
    const run = ch.queue.then(fn, fn);
    ch.queue = run.catch(() => undefined);
    return run;
  }

  /** Serialise on the challenge, then persist and re-index it whatever happened (a rejected order may still have refreshed marks). */
  private mutate<T>(ch: Challenge, fn: () => Promise<T>): Promise<T> {
    return this.locked(ch, async () => {
      const before = `${ch.risk.status}|${ch.tier}|${ch.scaling?.level ?? ""}`;
      try {
        return await fn();
      } finally {
        await this.store.save(ch);
        this.reindex(ch);
        // A breach or pass (Wounded, transfer lock released) or a funded level-up / graduation changes the knight.
        if (`${ch.risk.status}|${ch.tier}|${ch.scaling?.level ?? ""}` !== before) await this.syncKnightSafe(ch.knightId);
      }
    });
  }

  // ------------------------------------------------------------ worker index

  private reindex(ch: Challenge): void {
    for (const sym of this.symbolsOf.get(ch.id) ?? []) this.bySymbol.get(sym)?.delete(ch.id);
    this.symbolsOf.delete(ch.id);
    const live = ch.risk.status === "active" && ch.lifecycle !== TERMINAL_LIFECYCLE;
    if (!live) {
      this.liveIds.delete(ch.id);
      return;
    }
    this.liveIds.add(ch.id);
    const syms = new Set<string>([...ch.account.positions.keys(), ...ch.account.openOrders().map((o) => o.symbol)]);
    this.symbolsOf.set(ch.id, syms);
    for (const sym of syms) {
      let set = this.bySymbol.get(sym);
      if (!set) this.bySymbol.set(sym, (set = new Set()));
      set.add(ch.id);
    }
  }

  /** Load every live (active, not archived) challenge from the store and index it. Call once at startup. */
  async warm(): Promise<number> {
    const live = await this.store.summaries({ status: "active" });
    let n = 0;
    for (const s of live) {
      if (s.lifecycle === TERMINAL_LIFECYCLE) continue;
      const ch = await this.store.get(s.id);
      if (ch) {
        this.reindex(ch);
        n++;
      }
    }
    return n;
  }

  /** Symbols with at least one live position or resting order: what a market feed needs to watch. */
  activeSymbols(): string[] {
    return [...this.bySymbol.entries()].filter(([, ids]) => ids.size > 0).map(([sym]) => sym);
  }

  /** Ids of live challenges (active and not archived). */
  liveChallengeIds(): string[] {
    return [...this.liveIds];
  }

  /** Stale-feed kill switch: while halted, NEW exposure in the symbol is refused (reduce-only and risk checks continue). */
  setFeedHalted(symbol: string, halted: boolean): void {
    if (halted) this.haltedSymbols.add(symbol);
    else this.haltedSymbols.delete(symbol);
  }

  haltedFeeds(): string[] {
    return [...this.haltedSymbols];
  }

  // ------------------------------------------------------------------- state

  async getState(id: string, opts: { refresh?: boolean } = {}): Promise<ChallengeState> {
    const ch = await this.get(id);
    if (opts.refresh === false) return this.decorate(ch, this.view(ch));
    return this.mutate(ch, async () => {
      await this.refresh(ch);
      return this.decorate(ch, this.view(ch));
    });
  }

  async getCombatLog(id: string, limit = 100): Promise<CombatLogEntry[]> {
    const ch = await this.get(id);
    return ch.combatLog.slice(-limit);
  }

  async list(filter: { wallet?: string } = {}): Promise<ChallengeState[]> {
    return (await this.store.list(filter)).map((c) => this.view(c));
  }

  /** Signed funded positions for reconcile. Demo and evaluation accounts are omitted. */
  async fundedPositions(): Promise<Record<string, Record<string, number>>> {
    const out: Record<string, Record<string, number>> = {};
    for (const ch of await this.store.list()) {
      if (ch.stage !== "funded" || ch.tier === "demo") continue;
      const book: Record<string, number> = {};
      for (const p of ch.account.positions.values()) {
        if (Math.abs(p.size) > 1e-12) book[p.symbol] = p.size;
      }
      out[ch.id] = book;
    }
    return out;
  }

  // -------------------------------------------------------------------- tick

  /** Pull fresh data for every symbol with exposure; accrue funding; fill resting orders; evaluate risk. */
  async tick(id: string): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      await this.refresh(ch);
      return this.view(ch);
    });
  }

  private isLive(ch: Challenge): boolean {
    return ch.risk.status === "active" && ch.lifecycle !== TERMINAL_LIFECYCLE;
  }

  private async refresh(ch: Challenge): Promise<Map<string, MarketSnapshot>> {
    const snaps = new Map<string, MarketSnapshot>();
    if (!this.isLive(ch)) return snaps;
    const symbols = new Set<string>([...ch.account.positions.keys(), ...ch.account.openOrders().map((o) => o.symbol)]);
    const results = await Promise.all([...symbols].map((s) => this.market.snapshot(s).then((x) => [s, x] as const)));
    const t = this.now();
    ch.dataSource = results[0]?.[1].source ?? ch.dataSource;
    const newFills: Fill[] = [];
    for (const [sym, snap] of results) {
      const applied = await this.applySnapshot(ch, snap, t);
      snaps.set(sym, applied.snap);
      newFills.push(...applied.fills);
    }
    this.logFills(ch, newFills);
    await this.attachTakeProfits(ch, newFills);
    await this.evaluateRisk(ch, t);
    await this.maybeLevelUp(ch, t);
    return snaps;
  }

  /** Ingest one snapshot: marks, funding accrual, resting-order fills (leverage re-checked at fill time). */
  private async applySnapshot(ch: Challenge, snap: MarketSnapshot, t: number): Promise<{ snap: MarketSnapshot; fills: Fill[] }> {
    const guarded = await bookFitForFill(this.market, snap, t, this.bookOpts(snap.symbol));
    const use = guarded.snap;
    this.ingest(ch, use);
    this.engine.accrueFunding(ch.account, use.symbol, use.markPrice, use.fundingRateHourly, t);
    const phase = this.fundedPhase(ch);
    // Live venue fills are priced by Phoenix. A bad local book must not block a reduce or a trigger send.
    if (phase === "live") return { snap: use, fills: await this.executeResting(ch, use.book, t) };
    if (!guarded.check.ok) return { snap: use, fills: [] };
    if (phase === "dry_run") await this.auditResting(ch, use.book);
    return { snap: use, fills: this.engine.onBook(ch.account, use.book, t, this.fillGate(ch, t), this.fillCtx(use)) };
  }

  private bookOpts(symbol: string): BookGuardOptions {
    return { maxDivergence: bookMarkDivergenceLimit(symbol), maxBookAgeMs: DEFAULT_BOOK_MAX_AGE_MS };
  }

  private fillCtx(snap: { symbol: string; markPrice: number }): FillContext {
    return { markPrice: snap.markPrice, ...this.bookOpts(snap.symbol) };
  }

  /** Live funded venue orders are priced by the venue. Every other fill walks our book and is guarded. */
  private bookFillsAreSimulated(ch: Challenge): boolean {
    const live = this.fundedLive?.();
    const funded = ch.stage === "funded" && ch.tier !== "demo";
    return !live || live.mode !== "live" || !funded;
  }

  private booksForClose(ch: Challenge, t: number): Map<string, L2Book> {
    return booksSafeToWalk(ch.books, (s) => ch.account.markOf(s), t, (s) => this.bookOpts(s));
  }

  private ingest(ch: Challenge, snap: MarketSnapshot): void {
    ch.books.set(snap.symbol, snap.book);
    ch.fundingRates.set(snap.symbol, snap.fundingRateHourly);
    ch.account.setMark(snap.symbol, snap.markPrice);
    ch.dataSource = snap.source;
  }

  /**
   * Leverage re-check when a RESTING limit order fills (rulebook section 12). At placement the order was within the
   * cap, but equity and other positions move while it rests. A fill that would push required margin above equity is
   * trimmed to the largest size that fits; the unfilled rest is cancelled with reason `leverage_cap_exceeded`.
   * Reduce-only orders always fill.
   */
  /** True when this order would open, flip, or increase a position. Reduce-only never increases. */
  private increasesExposure(ch: Challenge, symbol: string, side: "buy" | "sell", size: number, reduceOnly: boolean): boolean {
    if (reduceOnly) return false;
    const pos = ch.account.positionSize(symbol);
    if (Math.abs(pos) < 1e-12) return true;
    const next = pos + (side === "buy" ? size : -size);
    if (Math.abs(next) < 1e-12) return false;
    if (Math.sign(next) !== Math.sign(pos)) return true;
    return Math.abs(next) > Math.abs(pos) + 1e-9;
  }

  private opensPaused(ch: Challenge): boolean {
    return ch.risk.dailyLocked || ch.risk.lockOnFlatArmed;
  }

  private pauseError(ch: Challenge): ServiceError {
    const unlockAt = ch.risk.dailyLockedUntil(this.now());
    if (ch.risk.lockOnFlatArmed && !ch.risk.dailyLocked) {
      return new ServiceError(403, "LOCK_ON_FLAT", "Account is closing out. New opens and increases are paused until the position is flat. Closing and reducing orders still work.");
    }
    return new ServiceError(403, "DAILY_LOSS_LOCKED", "Daily loss lock is on. New opens and increases are paused for 24 hours from the lock. Closing and reducing orders still work.", {
      unlockAt: unlockAt == null ? null : new Date(unlockAt).toISOString(),
    });
  }

  /**
   * Arm lock-on-flat. Positions stay open. Resting orders that would open or increase are cancelled.
   * If the account is already flat, the 24h lock starts now. Does not move funds.
   */
  async armLockOnFlat(id: string): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      if (ch.risk.status !== "active") throw new ServiceError(409, "challenge_not_active", `challenge is ${ch.risk.status}`);
      const t = this.now();
      const flat = ch.account.positions.size === 0;
      const events = ch.risk.armLockOnFlat(t, flat);
      for (const o of ch.account.openOrders()) {
        if (o.reduceOnly) continue;
        if (this.increasesExposure(ch, o.symbol, o.side, o.remaining, false)) this.engine.cancel(ch.account, o.id, t);
      }
      if (events.length) {
        const ctx = { knight: ch.knight, startingBalance: ch.account.startingBalance };
        for (const e of events) {
          ch.riskEvents.push(e);
          ch.combatLog.push(riskEventToCombat(ctx, e));
        }
      } else {
        ch.combatLog.push({ ts: t, kind: "lock", text: `${ch.knight} can only close or reduce until the position is flat. A 24 hour lock starts then` });
      }
      return this.view(ch);
    });
  }

  private fillGate(ch: Challenge, t: number): RestingFillGate {
    return (order, size, price) => {
      if (order.reduceOnly) return { size };
      if (this.opensPaused(ch) && this.increasesExposure(ch, order.symbol, order.side, size, false)) return { size: 0, reason: "opens_paused" };
      const mark = ch.account.markOf(order.symbol);
      if (mark === undefined) return { size };
      const positions = this.legs(ch);
      const equity = ch.account.equity();
      const sign = order.side === "buy" ? 1 : -1;
      // The fill happens at the limit price, not the mark, and pays a fee: equity right after the fill is lower than now.
      const equityAfter = (s: number) => equity - sign * (price - mark) * s - s * price * this.engine.fees.makerFeeRate;
      const fits = (s: number) =>
        checkOrderLeverage({ equity: equityAfter(s), positions, order: { symbol: order.symbol, side: order.side, size: s, markPrice: mark } });
      const full = fits(size);
      if (full.allowed) return { size };
      let allowed = 0;
      if (full.reason !== "market_not_whitelisted") {
        let lo = 0;
        let hi = size;
        for (let i = 0; i < 60; i++) {
          const mid = (lo + hi) / 2;
          if (fits(mid).allowed) lo = mid;
          else hi = mid;
        }
        allowed = lo * (1 - 1e-9);
      }
      ch.combatLog.push({
        ts: t,
        kind: "warning",
        text: `${ch.knight}'s resting ${order.side} for ${size} ${order.symbol} is ${allowed > 0 ? `trimmed to ${Number(allowed.toPrecision(6))}` : "cancelled"}: leverage cap`,
      });
      return { size: allowed, reason: full.reason ?? "leverage_cap_exceeded" };
    };
  }

  private legs(ch: Challenge) {
    return [...ch.account.positions.values()].map((p) => ({
      symbol: p.symbol,
      size: p.size,
      markPrice: ch.account.markOf(p.symbol) ?? p.entryPrice,
    }));
  }

  /**
   * Entry orders that carry a take-profit and/or a stop-loss: for each new fill, place a reduce-only limit at the TP
   * and a reduce-only stop at the SL for the filled size. Runs for immediate fills (placeOrder) and for resting-order
   * fills (refresh and the streaming path). When either one closes the position the other is cancelled (the engine
   * drops reduce-only orders on a flat book).
   */
  private async attachTakeProfits(ch: Challenge, fills: Fill[]): Promise<void> {
    const bySide = new Map<string, number>();
    for (const f of fills) {
      const o = ch.account.orders.get(f.orderId);
      if (!o || (o.takeProfit === undefined && o.stopLoss === undefined) || o.reduceOnly || f.forced) continue;
      bySide.set(o.id, (bySide.get(o.id) ?? 0) + f.size);
    }
    const phase = this.fundedPhase(ch);
    for (const [orderId, size] of bySide) {
      const o = ch.account.orders.get(orderId)!;
      const book = ch.books.get(o.symbol);
      if (!book) continue;
      const ts = fills.find((f) => f.orderId === orderId)!.ts;
      const exit = o.side === "buy" ? "sell" : "buy";
      const mark = ch.account.markOf(o.symbol);
      const ctx = mark ? { markPrice: mark, ...this.bookOpts(o.symbol) } : undefined;
      const children: OrderRequest[] = [];
      if (o.takeProfit !== undefined) children.push({ symbol: o.symbol, side: exit, size, type: "limit", limitPrice: o.takeProfit, reduceOnly: true });
      if (o.stopLoss !== undefined) children.push({ symbol: o.symbol, side: exit, size, type: "stop", triggerPrice: o.stopLoss, reduceOnly: true });
      if (phase === "live") {
        for (const req of children) this.engine.rest(ch.account, req, ts);
        const extra = await this.executeResting(ch, book, ts);
        if (extra.length) this.logFills(ch, extra);
        continue;
      }
      if (phase === "dry_run") {
        for (const req of children) this.engine.rest(ch.account, req, ts);
        await this.auditResting(ch, book);
        const placed = this.engine.onBook(ch.account, book, ts, this.fillGate(ch, ts), ctx);
        if (placed.length) this.logFills(ch, placed);
        continue;
      }
      for (const req of children) {
        const placed = this.engine.submit(ch.account, req, book, ts, ctx);
        if (placed.fills.length) this.logFills(ch, placed.fills);
      }
    }
  }

  private logFills(ch: Challenge, fills: Fill[]): CombatLogEntry[] {
    const out: CombatLogEntry[] = [];
    const ctx = { knight: ch.knight, startingBalance: ch.account.startingBalance };
    out.push(...fillsToCombat(ctx, fills));
    ch.combatLog.push(...out);
    if (fills.length && this.onFills) {
      try {
        const positions: Record<string, number> = {};
        for (const f of fills) positions[f.symbol] = ch.account.positionSize(f.symbol);
        this.onFills({ challengeId: ch.id, stage: ch.stage, demo: ch.tier === "demo", wallet: ch.wallet, status: ch.risk.status, fills, positions });
      } catch {
        /* the routing hook must never break a simulated fill */
      }
    }
    return out;
  }

  /**
   * Evaluate rules; on a breach, flatten the book. A pass needs every Path to Funded rule (closed-balance target, flat
   * book, minimum trading days, best-day rule), so there is nothing to close on a pass. Returns the events produced.
   */
  private async evaluateRisk(ch: Challenge, t: number): Promise<{ events: RiskEvent[]; combat: CombatLogEntry[] }> {
    const flat = ch.account.positions.size === 0;
    let gatesMet = true;
    if (ch.stage === "evaluation" && flat && ch.risk.status === "active") {
      const p = this.progressOf(ch);
      gatesMet = p.daysMet && p.bestDay.ok;
    }
    const firstFill = ch.account.fills[0];
    if (firstFill) ch.risk.startWindow(firstFill.ts);
    const events = ch.risk.evaluate({ balance: ch.account.balance, equity: ch.account.equity(), now: t, flat, gatesMet });
    const flatLock = ch.risk.lockIfFlat(t, ch.account.positions.size === 0, ch.account.equity());
    events.push(...flatLock);
    const ctx = { knight: ch.knight, startingBalance: ch.account.startingBalance };
    const combat: CombatLogEntry[] = [];
    for (const e of events) combat.push(riskEventToCombat(ctx, e));
    ch.combatLog.push(...combat);
    ch.riskEvents.push(...events);
    if (events.some((e) => e.type === "breach")) ch.breachAt = t;
    if (events.some((e) => e.type === "pass")) {
      if (ch.stage === "evaluation" && ch.tier !== "demo") this.emitMilestone({ kind: "pass", challengeId: ch.id, wallet: ch.wallet, tier: ch.tier });
      combat.push({ ts: t, kind: "dawn", text: `${ch.knight} may now claim a funded account. A risk review of about one business day follows the claim` });
      ch.combatLog.push(combat[combat.length - 1]!);
      // the challenge is over: resting orders can never fill now, so they are cancelled rather than left hanging
      for (const o of ch.account.openOrders()) this.engine.cancel(ch.account, o.id, t);
    }
    // A daily-loss hit flattens. A lock-on-flat starts only once the book is already flat, so this close is a no-op there.
    const dailyFloorHit = ch.risk.status === "active" && ch.account.equity() <= ch.risk.dailyFloor + 1e-9;
    const hitLock = events.some((e) => e.type === "daily_lock") && dailyFloorHit;
    if (events.some((e) => e.type === "breach") || hitLock || (dailyFloorHit && ch.account.positions.size > 0)) {
      const breach = events.some((e) => e.type === "breach") || ch.risk.status === "wounded";
      const forced = breach || this.fundedPhase(ch) === "live"
        ? await this.closeBook(ch, t, breach ? "breach" : "daily_lock")
        : this.engine.closeAll(ch.account, this.booksForClose(ch, t), t);
      combat.push(...this.logFills(ch, forced));
      ch.risk.syncFinal(ch.account.balance, ch.account.equity(), t);
    }
    // Flatten slippage can still push equity through the static floor after a daily lock.
    if (events.some((e) => e.type === "daily_lock") && ch.risk.status === "active") {
      const flat = ch.account.positions.size === 0;
      const again = ch.risk.evaluate({ balance: ch.account.balance, equity: ch.account.equity(), now: t, flat, gatesMet: false });
      for (const e of again) combat.push(riskEventToCombat(ctx, e));
      ch.combatLog.push(...again.map((e) => riskEventToCombat(ctx, e)));
      ch.riskEvents.push(...again);
      events.push(...again);
      if (again.some((e) => e.type === "breach")) {
        ch.breachAt = t;
        const forced = await this.closeBook(ch, t, "breach");
        combat.push(...this.logFills(ch, forced));
        ch.risk.syncFinal(ch.account.balance, ch.account.equity(), t);
      }
    }
    return { events, combat };
  }

  // --------------------------------------------------------- streaming path

  /**
   * Streaming entry point (the risk worker calls this for every price/book update). Applies the snapshot to every
   * live challenge with exposure in that symbol, WITHOUT any API call: marks, funding, resting-order fills with the
   * fill-time leverage check, then the full risk evaluation (breach closes the book at the snapshot's book).
   */
  async onMarketUpdate(snap: MarketSnapshot): Promise<MarketUpdateResult[]> {
    const ids = [...(this.bySymbol.get(snap.symbol) ?? [])];
    const out: MarketUpdateResult[] = [];
    await Promise.all(
      ids.map(async (id) => {
        const ch = await this.store.get(id);
        if (!ch) return;
        await this.mutate(ch, async () => {
          if (!this.isLive(ch)) return;
          // A snapshot older than the book we already hold (out-of-order delivery) must not roll marks backwards.
          const held = ch.books.get(snap.symbol);
          if (held && snap.book.ts < held.ts) return;
          const t = this.now();
          const { fills } = await this.applySnapshot(ch, snap, t);
          this.logFills(ch, fills);
          await this.attachTakeProfits(ch, fills);
          const risk = await this.evaluateRisk(ch, t);
          await this.maybeLevelUp(ch, t);
          out.push({ challengeId: id, events: risk.events, fills, status: ch.risk.status });
        });
      }),
    );
    return out;
  }

  // ------------------------------------------------------------------ orders

  async placeOrder(id: string, input: PlaceOrderInput, opts: { clientOrderId?: string } = {}): Promise<PlaceOrderResult> {
    const ch = await this.get(id);
    return this.mutate(ch, () => this.placeOrderInner(ch, input, opts.clientOrderId));
  }

  /** Disabled, evaluation, and demo stay on the simulator. */
  private fundedPhase(ch: Challenge): "sim" | "dry_run" | "live" {
    const live = this.fundedLive?.();
    if (!live || live.mode === "disabled") return "sim";
    if (ch.stage !== "funded" || ch.tier === "demo") return "sim";
    return live.mode === "live" ? "live" : "dry_run";
  }

  private async haltFunded(ch: Challenge, actor: string): Promise<void> {
    const live = this.fundedLive?.();
    if (!live?.haltAccount) return;
    try {
      await live.haltAccount(ch.id, actor);
    } catch {
      await live.assign?.({ challengeId: ch.id, accountSizeUsd: ch.account.startingBalance }).catch(() => undefined);
      await live.haltAccount(ch.id, actor).catch(() => undefined);
    }
  }

  private triggerIntent(ch: Challenge, plan: NonNullable<ReturnType<typeof nextTrigger>>): FundedLiveOrder {
    return {
      challengeId: ch.id,
      clientOrderId: triggerClientOrderId(plan.order.id, plan.order.remaining),
      symbol: plan.order.symbol,
      side: plan.order.side,
      size: plan.size,
      reduceOnly: plan.order.reduceOnly,
      refPrice: plan.refPrice,
      positionSize: ch.account.positionSize(plan.order.symbol),
      type: "market",
      accountSizeUsd: ch.account.startingBalance,
      source: "trigger",
      ...(plan.priceLimit !== undefined ? { priceLimit: plan.priceLimit } : {}),
    };
  }

  /** Live mode: a triggered resting order is a Phoenix market. The venue size and price are the fill. */
  private async executeResting(ch: Challenge, book: L2Book, t: number): Promise<Fill[]> {
    const live = this.fundedLive?.();
    if (!live) return [];
    const mid = bookMid(book);
    if (mid !== undefined) ch.account.setMark(book.symbol, mid);
    const cancelFlat = (keep?: string) => {
      if (Math.abs(ch.account.positionSize(book.symbol)) > 1e-12) return;
      for (const o of ch.account.openOrders(book.symbol)) {
        if (!o.reduceOnly || o.id === keep) continue;
        o.status = "cancelled";
        o.rejectReason = "reduce_only_no_position";
        o.remaining = 0;
        o.updatedAt = t;
      }
    };
    cancelFlat();
    const fills: Fill[] = [];
    const skip = new Set<string>();
    for (let n = 0; n < 20; n++) {
      const plan = nextTrigger(ch.account.openOrders(book.symbol), book, ch.account.positionSize(book.symbol), this.fillGate(ch, t), skip);
      if (!plan) break;
      if (this.opensPaused(ch) && this.increasesExposure(ch, plan.order.symbol, plan.order.side, plan.size, plan.order.reduceOnly)) {
        plan.order.status = "cancelled";
        plan.order.rejectReason = "opens_paused";
        plan.order.remaining = 0;
        plan.order.updatedAt = t;
        continue;
      }
      if (plan.size <= 1e-12) {
        plan.order.status = "cancelled";
        plan.order.rejectReason = plan.reason ?? "cancelled";
        plan.order.remaining = 0;
        plan.order.updatedAt = t;
        continue;
      }
      const sent = await live.submit(this.triggerIntent(ch, plan));
      if (sent.ok && (!(sent.size > 0) || !(sent.price > 0))) {
        // IOC leftover: nothing filled. A resting limit stays open for the next cross.
        skip.add(plan.order.id);
        if (plan.order.type === "stop" && plan.order.reduceOnly) {
          await this.haltFunded(ch, "trigger");
          ch.combatLog.push({ ts: t, kind: "warning", text: `${ch.knight}'s ${plan.order.symbol} exit did not fill on Phoenix (venue_no_fill). The account is halted.` });
        }
        continue;
      }
      if (!sent.ok || !(sent.size > 0) || !(sent.price > 0)) {
        skip.add(plan.order.id);
        const reason = sent.ok ? "venue_no_fill" : sent.reason;
        if (plan.order.reduceOnly) {
          await this.haltFunded(ch, "trigger");
          ch.combatLog.push({ ts: t, kind: "warning", text: `${ch.knight}'s ${plan.order.symbol} exit did not reach Phoenix (${reason}). The account is halted.` });
        } else {
          plan.order.status = "cancelled";
          plan.order.rejectReason = reason;
          plan.order.remaining = 0;
          plan.order.updatedAt = t;
        }
        continue;
      }
      const got = Math.min(sent.size, plan.size);
      const fill = this.engine.fillResting(ch.account, plan.order, { price: sent.price, size: got, now: t });
      if (fill) fills.push(fill);
      const net = fill ? fill.realizedPnl - fill.fee : 0;
      await live.notePnl(ch.id, net, t).catch(() => undefined);
      plan.order.remaining = Math.max(0, plan.order.remaining - got);
      plan.order.updatedAt = t;
      if (plan.reason) {
        plan.order.remaining = 0;
        plan.order.status = "cancelled";
        plan.order.rejectReason = plan.reason;
      } else if (plan.dropRemainder || plan.order.remaining <= 1e-12) {
        const incomplete = plan.order.remaining > 1e-12;
        plan.order.remaining = 0;
        plan.order.status = incomplete ? "partially_filled" : "filled";
      } else {
        plan.order.status = "partially_filled";
      }
      cancelFlat(plan.order.id);
    }
    return fills;
  }

  /** Dry run: audit the market that live mode would send, then the caller simulates. */
  private async auditResting(ch: Challenge, book: L2Book): Promise<void> {
    const live = this.fundedLive?.();
    if (!live) return;
    const skip = new Set<string>();
    for (let n = 0; n < 20; n++) {
      const plan = nextTrigger(ch.account.openOrders(book.symbol), book, ch.account.positionSize(book.symbol), this.fillGate(ch, this.now()), skip);
      if (!plan) break;
      skip.add(plan.order.id);
      if (plan.size <= 1e-12) continue;
      await live.recordDryRun(this.triggerIntent(ch, plan)).catch(() => undefined);
    }
  }

  /**
   * Flatten one funded book. Live mode sends a reduce-only market, retries once on a new key,
   * then halts. It does not invent a simulator fill. Dry run audits, then the simulator closes.
   */
  private async closeBook(ch: Challenge, t: number, source: "breach" | "archive" | "daily_lock"): Promise<Fill[]> {
    const phase = this.fundedPhase(ch);
    if (phase !== "live") {
      if (phase === "dry_run") await this.auditClose(ch, source);
      return this.engine.closeAll(ch.account, this.booksForClose(ch, t), t);
    }
    for (const o of ch.account.openOrders()) this.engine.cancel(ch.account, o.id, t);
    const live = this.fundedLive?.();
    const fills: Fill[] = [];
    if (!live) return fills;
    // A daily lock is evaluated on every tick. A close Phoenix just refused waits before it is sent again.
    const waitKey = `${ch.id}:${source}`;
    if (t < (this.closeRetryAt.get(waitKey) ?? 0)) return fills;
    for (const pos of [...ch.account.positions.values()]) {
      for (const leg of ["a", "esc"] as const) {
        const signed = ch.account.positionSize(pos.symbol);
        if (Math.abs(signed) <= 1e-9) break;
        const side = signed > 0 ? "sell" : "buy";
        const size = Math.abs(signed);
        const mark = ch.account.markOf(pos.symbol) ?? pos.entryPrice;
        const sent = await live.submit({
          challengeId: ch.id,
          clientOrderId: closeClientOrderId(source, ch.id, pos.symbol, leg, t),
          symbol: pos.symbol,
          side,
          size,
          reduceOnly: true,
          refPrice: mark,
          positionSize: signed,
          type: "market",
          accountSizeUsd: ch.account.startingBalance,
          source,
        });
        if (!sent.ok || !(sent.size > 0) || !(sent.price > 0)) continue;
        const got = Math.min(sent.size, size);
        const applied = this.engine.applyExternalFill(
          ch.account,
          { symbol: pos.symbol, side, size: got, type: "market", reduceOnly: true },
          { price: sent.price, size: got, now: t, forced: true },
        );
        fills.push(...applied.fills);
        const net = applied.fills.reduce((s, f) => s + f.realizedPnl - f.fee, 0);
        await live.notePnl(ch.id, net, t).catch(() => undefined);
      }
      if (Math.abs(ch.account.positionSize(pos.symbol)) > 1e-8) {
        await this.haltFunded(ch, source);
        ch.combatLog.push({ ts: t, kind: "warning", text: `${ch.knight}'s ${pos.symbol} close did not finish on Phoenix. The account is halted.` });
      }
    }
    if (ch.account.positions.size > 0) this.closeRetryAt.set(waitKey, t + CLOSE_RETRY_MS);
    else this.closeRetryAt.delete(waitKey);
    return fills;
  }

  /**
   * A breached or archived funded account is no longer ticked. If its close did not finish, the firm still holds the
   * position, so the worker calls this on every reconcile until the book is flat. Returns the accounts it tried.
   */
  async closeLeftovers(): Promise<string[]> {
    if (this.fundedLive?.()?.mode !== "live") return [];
    const tried: string[] = [];
    for (const r of await this.store.list()) {
      if (r.stage !== "funded" || r.tier === "demo" || this.isLive(r) || r.account.positions.size === 0) continue;
      const ch = await this.get(r.id);
      await this.mutate(ch, async () => {
        if (this.isLive(ch) || ch.account.positions.size === 0) return;
        tried.push(ch.id);
        const t = this.now();
        this.logFills(ch, await this.closeBook(ch, t, ch.lifecycle === TERMINAL_LIFECYCLE ? "archive" : "breach"));
        ch.risk.syncFinal(ch.account.balance, ch.account.equity(), t);
      });
    }
    return tried;
  }

  private async auditClose(ch: Challenge, source: "breach" | "archive" | "daily_lock"): Promise<void> {
    const live = this.fundedLive?.();
    if (!live) return;
    for (const pos of ch.account.positions.values()) {
      if (Math.abs(pos.size) <= 1e-12) continue;
      await live.recordDryRun({
        challengeId: ch.id,
        clientOrderId: closeClientOrderId(source, ch.id, pos.symbol, "a", this.now()),
        symbol: pos.symbol,
        side: pos.size > 0 ? "sell" : "buy",
        size: Math.abs(pos.size),
        reduceOnly: true,
        refPrice: ch.account.markOf(pos.symbol) ?? pos.entryPrice,
        positionSize: pos.size,
        type: "market",
        accountSizeUsd: ch.account.startingBalance,
        source,
      }).catch(() => undefined);
    }
  }

  /**
   * Funded + live: the venue fill is the fill. Funded + dry_run: audit, then simulate.
   * Everything else simulates. A live failure does not fall back to the book.
   */
  private async routeOrSimulate(
    ch: Challenge,
    req: OrderRequest,
    snap: MarketSnapshot,
    t: number,
    clientOrderId?: string,
  ): Promise<OrderResult | { rejected: string }> {
    const live = this.fundedLive?.();
    const funded = ch.stage === "funded" && ch.tier !== "demo";
    const ctx = this.fillCtx(snap);
    if (!live || live.mode === "disabled" || !funded) return this.engine.submit(ch.account, req, snap.book, t, ctx);
    const key = clientOrderId?.trim() || `auto_${ch.id}_${ch.account.seq + 1}_${t.toString(36)}`;
    const intent: FundedLiveOrder = {
      challengeId: ch.id,
      clientOrderId: key,
      symbol: req.symbol,
      side: req.side,
      size: req.size,
      reduceOnly: req.reduceOnly ?? false,
      refPrice: snap.markPrice,
      positionSize: ch.account.positionSize(req.symbol),
      type: req.type === "limit" ? ("limit" as const) : ("market" as const),
      ...(req.limitPrice !== undefined ? { limitPrice: req.limitPrice } : {}),
      accountSizeUsd: ch.account.startingBalance,
      source: "place",
    };
    if (live.mode === "dry_run") {
      // Audit only the order live mode would send now. Stops and limits rest until they would trigger.
      if (req.type === "market") {
        await live.recordDryRun(intent).catch(() => undefined);
        return this.engine.submit(ch.account, req, snap.book, t, ctx);
      }
      if (req.type !== "limit" && req.type !== "stop") return { rejected: "live_routing_market_only" };
      const rested = req.type === "stop" ? this.engine.submit(ch.account, req, snap.book, t, ctx) : this.engine.rest(ch.account, req, t);
      if (rested.order.status === "rejected") return rested;
      await this.auditResting(ch, snap.book);
      const fills = this.engine.onBook(ch.account, snap.book, t, this.fillGate(ch, t), ctx);
      const order = ch.account.orders.get(rested.order.id) ?? rested.order;
      return { order, fills, ...this.externalStats(fills, req.side) };
    }
    // Stops and limits rest on Garuda. executeResting sends a price-capped market when they would fire.
    if (req.type === "stop") return this.engine.submit(ch.account, req, snap.book, t, ctx);
    if (req.type === "limit") {
      const rested = this.engine.rest(ch.account, req, t);
      if (rested.order.status === "rejected") return rested;
      const fills = await this.executeResting(ch, snap.book, t);
      const order = ch.account.orders.get(rested.order.id) ?? rested.order;
      return { order, fills, ...this.externalStats(fills, req.side) };
    }
    if (req.type !== "market") return { rejected: "live_routing_market_only" };
    const sent = await live.submit(intent);
    if (!sent.ok) return { rejected: sent.reason };
    if (!(sent.size > 0) || !(sent.price > 0)) return { rejected: "venue_no_fill" };
    const applied = this.engine.applyExternalFill(ch.account, req, { price: sent.price, size: sent.size, now: t });
    const net = applied.fills.reduce((s, f) => s + f.realizedPnl - f.fee, 0);
    await live.notePnl(ch.id, net, t).catch(() => undefined);
    return applied;
  }

  private externalStats(fills: Fill[], side: "buy" | "sell"): { avgPrice?: number } {
    if (fills.length === 0) return {};
    let n = 0;
    let q = 0;
    for (const f of fills) {
      n += f.price * f.size;
      q += f.size;
    }
    void side;
    return q > 0 ? { avgPrice: n / q } : {};
  }

  private reject(ch: Challenge, reason: string, events: RiskEvent[] = [], combat: CombatLogEntry[] = [], message?: string): PlaceOrderResult {
    return { accepted: false, reason, ...(message ? { message } : {}), fills: [], events, combat, state: this.view(ch) };
  }

  /**
   * Rulebook, Anti-Farming 1: no opposite positions across accounts of one trader. True when this order would leave the
   * account long (short) while another paid account of the same wallet is short (long) on the same market. Orders that
   * only bring the position down are always allowed.
   */
  private async hedgesOwnAccount(ch: Challenge, symbol: string, side: "buy" | "sell", size: number): Promise<boolean> {
    if (!ch.wallet || ch.tier === "demo") return false;
    const after = ch.account.positionSize(symbol) + (side === "buy" ? size : -size);
    const direction = Math.abs(after) < 1e-9 ? 0 : Math.sign(after);
    if (!direction || direction !== (side === "buy" ? 1 : -1)) return false;
    for (const r of await this.store.summaries({ wallet: ch.wallet, status: "active" })) {
      if (r.id === ch.id || r.tier === "demo" || r.lifecycle === "archived") continue;
      const held = (await this.store.get(r.id))?.account.positionSize(symbol) ?? 0;
      if (Math.abs(held) > 1e-9 && Math.sign(held) !== direction) return true;
    }
    return false;
  }

  private async placeOrderInner(ch: Challenge, input: PlaceOrderInput, clientOrderId?: string): Promise<PlaceOrderResult> {
    if (ch.lifecycle === "archived") throw new ServiceError(409, "account_archived", "Archived accounts cannot trade");
    if (ch.risk.status !== "active") throw new ServiceError(409, "challenge_not_active", `challenge is ${ch.risk.status}`);
    const symbol = normalizeSymbol(input.symbol);
    const reduceOnly = input.reduceOnly ?? false;

    // Refresh everything first so equity / margin use current marks, and so day rollover and funding apply.
    const snaps = await this.refresh(ch);
    if (ch.risk.status !== "active") {
      throw new ServiceError(409, "challenge_not_active", `challenge became ${ch.risk.status} before the order`);
    }
    if (this.opensPaused(ch) && this.increasesExposure(ch, symbol, input.side, input.size, reduceOnly)) {
      throw this.pauseError(ch);
    }

    // Any order attempt is activity; a Dormant account wakes for free (rulebook section 18).
    ch.lastActivityAt = this.now();
    if (ch.lifecycle === "dormant") this.wake(ch, ch.lastActivityAt);

    const holdsPosition = ch.account.positionSize(symbol) !== 0;
    if (!isWhitelisted(symbol) && !(reduceOnly && holdsPosition)) return this.reject(ch, "market_not_whitelisted");
    if (isPolymarketEvalMarket(symbol) && ch.stage === "funded" && ch.tier !== "demo" && !(reduceOnly && holdsPosition)) {
      return this.reject(ch, "eval_only_market");
    }

    const t = this.now();
    let snap = snaps.get(symbol);
    if (!snap) {
      const guarded = await bookFitForFill(this.market, await this.market.snapshot(symbol), t, this.bookOpts(symbol));
      snap = guarded.snap;
      if (input.type === "market" && this.bookFillsAreSimulated(ch) && !guarded.check.ok) {
        this.ingest(ch, snap);
        return this.reject(ch, guarded.check.reason ?? "book_mark_divergence");
      }
    } else if (input.type === "market" && this.bookFillsAreSimulated(ch)) {
      const check = checkBook(snap.book, snap.markPrice, t, this.bookOpts(symbol));
      if (!check.ok) return this.reject(ch, check.reason ?? "book_mark_divergence");
    }
    this.ingest(ch, snap);

    if (!reduceOnly && (await this.hedgesOwnAccount(ch, symbol, input.side, input.size))) return this.reject(ch, "opposite_on_other_account");

    if (!reduceOnly) {
      if (this.haltedSymbols.has(symbol)) return this.reject(ch, "feed_halted");
      if (Date.now() - snap.fetchedAt > CIRCUIT_BREAKER.staleFeedMs) return this.reject(ch, "stale_feed");
      if (!snap.tradable) return this.reject(ch, `market_closed:${snap.tradableReason ?? "unknown"}`);
      const bid = snap.book.bids[0]?.[0];
      const ask = snap.book.asks[0]?.[0];
      if (bid === undefined || ask === undefined) return this.reject(ch, "no_liquidity");
      const mid = (bid + ask) / 2;
      const spreadBps = ((ask - bid) / mid) * 10_000;
      if (spreadBps > CIRCUIT_BREAKER.maxSpreadBps) return this.reject(ch, "circuit_breaker:spread");
      const depth = depthWithin(input.side === "buy" ? snap.book.asks : snap.book.bids, mid, input.side);
      if (depth < CIRCUIT_BREAKER.minSideDepthUsd) return this.reject(ch, "circuit_breaker:depth");
      const minNotional = isComputeMarket(symbol) ? COMPUTE_MIN_NOTIONAL_USD : isPolymarketEvalMarket(symbol) ? PRE_IPO_MIN_NOTIONAL_USD : 0;
      if (minNotional > 0 && input.size * snap.markPrice + 1e-9 < minNotional) {
        return this.reject(ch, "min_notional");
      }
    }

    // Check the leverage against equity right AFTER the fill: a taker order walks the book (slippage from the mark)
    // and pays the taker fee, both of which come out of equity.
    const fillPx = estimateFillPrice(input.side === "buy" ? snap.book.asks : snap.book.bids, input.size, input.side, input.type === "limit" ? input.limitPrice : undefined) ?? snap.markPrice;
    const sgn = input.side === "buy" ? 1 : -1;
    const equityAfter = ch.account.equity() - sgn * (fillPx - snap.markPrice) * input.size - input.size * fillPx * this.engine.fees.takerFeeRate;
    const lev = checkOrderLeverage({
      equity: reduceOnly ? ch.account.equity() : equityAfter,
      positions: this.legs(ch),
      order: { symbol, side: input.side, size: input.size, markPrice: snap.markPrice, reduceOnly },
    });
    if (!lev.allowed) return this.reject(ch, lev.reason ?? "leverage_cap_exceeded");

    const req: OrderRequest = {
      symbol,
      side: input.side,
      size: input.size,
      type: input.type,
      limitPrice: input.limitPrice,
      triggerPrice: input.triggerPrice,
      reduceOnly,
      postOnly: input.postOnly,
      stopLoss: !reduceOnly ? input.stopLoss : undefined,
    };
    const entryRef = input.type === "limit" ? input.limitPrice! : input.type === "stop" ? input.triggerPrice! : snap.markPrice;
    if (input.takeProfit !== undefined && !reduceOnly && bracketOnWrongSide(input.side, entryRef, "tp", input.takeProfit)) return this.reject(ch, "take_profit_wrong_side");
    if (input.stopLoss !== undefined && !reduceOnly && bracketOnWrongSide(input.side, entryRef, "sl", input.stopLoss)) return this.reject(ch, "stop_loss_wrong_side");
    const routed = await this.routeOrSimulate(ch, req, snap, t, clientOrderId);
    if ("rejected" in routed) return this.reject(ch, routed.rejected, [], [], orderMessage(routed.rejected));
    const res = routed;
    if (res.order.status === "rejected") return this.reject(ch, res.order.rejectReason ?? "rejected");
    if ((input.takeProfit !== undefined || input.stopLoss !== undefined) && !reduceOnly) {
      if (input.takeProfit !== undefined) res.order.takeProfit = input.takeProfit;
      if (input.stopLoss !== undefined) res.order.stopLoss = input.stopLoss;
      // what filled straight away gets its TP / SL now; later fills get theirs as they happen (attachTakeProfits)
      await this.attachTakeProfits(ch, res.fills);
    }

    const combat = this.logFills(ch, res.fills);
    const risk = await this.evaluateRisk(ch, t);
    return {
      accepted: true,
      order: res.order,
      fills: res.fills,
      avgPrice: res.avgPrice,
      slippageBps: res.slippageBps,
      events: risk.events,
      combat: [...combat, ...risk.combat],
      state: this.view(ch),
    };
  }

  /**
   * Close the open position on `market` and open the opposite side at the same base size.
   * Reduce-only orders on that market are cancelled before the close, so an old stop cannot fire on the new side.
   * `side` is the side the caller saw. A mismatch means a later reverse already ran, and this call does nothing.
   */
  async reversePosition(id: string, market: string, opts: { side?: "long" | "short" } = {}): Promise<ReversePositionResult> {
    const ch = await this.get(id);
    return this.mutate(ch, () => this.reversePositionInner(ch, market, opts.side));
  }

  private reverseView(ch: Challenge, symbol: string, extra: Partial<ReversePositionResult> = {}): ReversePositionResult {
    return { accepted: false, closed: false, reversed: false, symbol, state: this.view(ch), ...extra };
  }

  private async reversePositionInner(ch: Challenge, market: string, expectSide?: "long" | "short"): Promise<ReversePositionResult> {
    if (ch.lifecycle === "archived") throw new ServiceError(409, "account_archived", "Archived accounts cannot trade");
    if (ch.risk.status !== "active") throw new ServiceError(409, "challenge_not_active", `challenge is ${ch.risk.status}`);
    const symbol = normalizeSymbol(market);
    await this.refresh(ch);
    if (ch.risk.status !== "active") throw new ServiceError(409, "challenge_not_active", `challenge became ${ch.risk.status} before the reverse`);
    const signed = ch.account.positionSize(symbol);
    if (!(Math.abs(signed) > 1e-12)) return this.reverseView(ch, symbol, { reason: "no_position" });
    const fromSide: "long" | "short" = signed > 0 ? "long" : "short";
    if (expectSide && expectSide !== fromSide) return this.reverseView(ch, symbol, { reason: "position_changed", fromSide });
    const size = Math.abs(signed);

    // Drop the old direction's reduce-only rests before the close. A stop left behind would be the wrong side after the flip.
    const t = this.now();
    for (const o of ch.account.openOrders(symbol)) {
      if (o.reduceOnly) this.engine.cancel(ch.account, o.id, t);
    }

    const closed = await this.placeOrderInner(ch, {
      symbol,
      side: fromSide === "long" ? "sell" : "buy",
      size,
      type: "market",
      reduceOnly: true,
    });
    if (!closed.accepted) return this.reverseView(ch, symbol, { reason: closed.reason ?? "close_rejected", fromSide, size });
    if (Math.abs(ch.account.positionSize(symbol)) > 1e-8) {
      return this.reverseView(ch, symbol, { reason: "reverse_close_incomplete", closed: true, fromSide, size });
    }
    if (ch.risk.status !== "active") {
      return this.reverseView(ch, symbol, { reason: "challenge_not_active", closed: true, fromSide, size });
    }

    const toSide: "long" | "short" = fromSide === "long" ? "short" : "long";
    let opened: PlaceOrderResult;
    try {
      opened = await this.placeOrderInner(ch, {
        symbol,
        side: toSide === "long" ? "buy" : "sell",
        size,
        type: "market",
      });
    } catch (e) {
      // The close already filled. A breach discovered while opening the other side must not look like a successful reverse.
      if (e instanceof ServiceError && (e.code === "challenge_not_active" || e.code === "DAILY_LOSS_LOCKED")) {
        return this.reverseView(ch, symbol, { reason: e.code === "DAILY_LOSS_LOCKED" ? "DAILY_LOSS_LOCKED" : "challenge_not_active", closed: true, fromSide, toSide, size });
      }
      throw e;
    }
    if (ch.risk.status !== "active") {
      return this.reverseView(ch, symbol, { reason: "challenge_not_active", closed: true, fromSide, toSide, size });
    }
    if (!opened.accepted) {
      return this.reverseView(ch, symbol, { reason: opened.reason ?? "reverse_open_rejected", closed: true, fromSide, toSide, size });
    }
    const nowSide = ch.account.positionSize(symbol);
    const reversed = toSide === "long" ? nowSide > 1e-8 : nowSide < -1e-8;
    if (!reversed) {
      return this.reverseView(ch, symbol, { reason: "reverse_open_rejected", closed: true, fromSide, toSide, size });
    }
    return { accepted: true, closed: true, reversed: true, symbol, fromSide, toSide, size, state: this.view(ch) };
  }

  async cancelOrder(id: string, orderId: string): Promise<Order> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      const o = ch.account.orders.get(orderId);
      if (!o) throw new ServiceError(404, "order_not_found");
      return this.engine.cancel(ch.account, orderId, this.now())!;
    });
  }

  /**
   * Write a take-profit and/or stop-loss onto a resting entry without replacing it.
   * The prices stay on the order and `attachTakeProfits` places the reduce-only children as each fill arrives.
   * A missing field is left alone. `null` clears that side. The order's price, size, and id do not change.
   */
  async setOrderBracket(id: string, orderId: string, input: { takeProfit?: number | null; stopLoss?: number | null }): Promise<PlaceOrderResult> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => this.setOrderBracketInner(ch, orderId, input));
  }

  private async setOrderBracketInner(ch: Challenge, orderId: string, input: { takeProfit?: number | null; stopLoss?: number | null }): Promise<PlaceOrderResult> {
    if (input.takeProfit === undefined && input.stopLoss === undefined) return this.reject(ch, "bracket_empty");
    const order = ch.account.orders.get(orderId);
    if (!order) throw new ServiceError(404, "order_not_found");
    if (!ch.account.openOrders().some((o) => o.id === orderId)) return this.reject(ch, "order_not_open");
    if (order.reduceOnly) return this.reject(ch, "bracket_reduce_only");
    const entryRef = order.type === "limit" ? order.limitPrice : order.type === "stop" ? order.triggerPrice : undefined;
    if (entryRef === undefined || !(entryRef > 0)) return this.reject(ch, "bracket_no_entry");
    if (typeof input.takeProfit === "number" && bracketOnWrongSide(order.side, entryRef, "tp", input.takeProfit)) return this.reject(ch, "take_profit_wrong_side");
    if (typeof input.stopLoss === "number" && bracketOnWrongSide(order.side, entryRef, "sl", input.stopLoss)) return this.reject(ch, "stop_loss_wrong_side");
    const setting = typeof input.takeProfit === "number" || typeof input.stopLoss === "number";
    const liveNow = this.fundedLive?.();
    if (setting && liveNow?.mode === "live" && ch.stage === "funded" && ch.tier !== "demo") return this.reject(ch, "live_routing_bracket_unsupported");
    if (input.takeProfit === null) delete order.takeProfit;
    else if (typeof input.takeProfit === "number") order.takeProfit = input.takeProfit;
    if (input.stopLoss === null) delete order.stopLoss;
    else if (typeof input.stopLoss === "number") order.stopLoss = input.stopLoss;
    order.updatedAt = this.now();
    return { accepted: true, order, fills: [], events: [], combat: [], state: this.view(ch) };
  }

  // --------------------------------------------------------------- lifecycle

  private wake(ch: Challenge, t: number): void {
    ch.lifecycle = "active";
    ch.dormantSince = undefined;
    ch.lastActivityAt = t;
    ch.combatLog.push({ ts: t, kind: "dawn", text: `${ch.knight} wakes from dormancy` });
  }

  /** Free reactivation of a Dormant funded account (rulebook section 18). Archived accounts cannot be reactivated here. */
  async reactivate(id: string): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      if (ch.lifecycle === "archived") throw new ServiceError(409, "account_archived", "Archived accounts cannot trade");
      if (ch.lifecycle === "active") return this.view(ch);
      this.wake(ch, this.now());
      return this.view(ch);
    });
  }

  /** Record a payout request as activity (the payout flow itself is roadmap M8). */
  async recordPayoutRequest(id: string): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      ch.lastActivityAt = this.now();
      if (ch.lifecycle === "dormant") this.wake(ch, ch.lastActivityAt);
      return this.view(ch);
    });
  }

  /**
   * Apply the funded-account inactivity rules to every live funded account: Dormant after 90 days with no order or
   * payout request, archived 365 days later. Dormant accounts keep their equity limits (a breach is still a breach);
   * archiving flattens the book at the last known books because archived accounts do not trade.
   * Returns what changed.
   */
  async sweepLifecycle(now: number = this.now()): Promise<{ id: string; from: Lifecycle; to: Lifecycle; at: number }[]> {
    const funded = (await this.store.summaries({ status: "active" })).filter((s) => s.stage === "funded" && s.lifecycle !== TERMINAL_LIFECYCLE);
    const changes: { id: string; from: Lifecycle; to: Lifecycle; at: number }[] = [];
    for (const s of funded) {
      const ch = await this.store.get(s.id);
      if (!ch) continue;
      await this.mutate(ch, async () => {
        for (let i = 0; i < 2; i++) {
          const n = nextLifecycle({
            stage: ch.stage,
            tier: ch.tier,
            status: ch.risk.status,
            lifecycle: ch.lifecycle,
            lastActivityAt: ch.lastActivityAt,
            dormantSince: ch.dormantSince,
            now,
          });
          if (n.lifecycle === ch.lifecycle) break;
          const from = ch.lifecycle;
          const at = n.at ?? now;
          ch.lifecycle = n.lifecycle;
          if (n.lifecycle === "dormant") {
            ch.dormantSince = at;
            ch.combatLog.push({ ts: at, kind: "dawn", text: `${ch.knight} falls dormant after ${DORMANCY.dormantAfterDays} idle days` });
          } else {
            ch.archivedAt = at;
            const forced = await this.closeBook(ch, at, "archive");
            this.logFills(ch, forced);
            ch.risk.syncFinal(ch.account.balance, ch.account.equity(), at);
            ch.combatLog.push({ ts: at, kind: "dawn", text: `${ch.knight} is archived after ${DORMANCY.archiveAfterDays} dormant days` });
          }
          changes.push({ id: ch.id, from, to: n.lifecycle, at });
        }
      });
    }
    return changes;
  }

  // ----------------------------------------------------------------- payouts

  /**
   * Payout quote (rulebook section 11). Funded, non-demo, not breached; archived accounts may still claim profit.
   * There is no identity gate: the payout destination is the authenticated wallet (the signed-in wallet, which for a
   * Privy email login is the embedded Solana wallet). Without a signed-in wallet (open dev mode) it falls back to the
   * knight holder, then the account's wallet.
   */
  async payoutQuote(id: string, actorWallet?: string): Promise<PayoutQuote & { destination?: string; split: number; minUsd: number; autoMaxUsd: number; autoApprove: boolean }> {
    const ch = await this.get(id);
    this.assertPayoutAccount(ch);
    const q = this.quoteFor(ch);
    const holder = this.knights && ch.knightId ? (await this.knights.get(ch.knightId))?.owner : undefined;
    const { split, minUsd, autoMaxUsd } = this.payoutPolicy;
    return { ...q, destination: actorWallet ?? holder ?? ch.wallet, split, minUsd, autoMaxUsd, autoApprove: q.eligible && floorCents(q.traderShare) <= autoMaxUsd };
  }

  private assertPayoutAccount(ch: Challenge): void {
    if (ch.tier === "demo") throw new ServiceError(403, "payouts_unavailable", "Demo accounts have no payouts");
    if (ch.stage !== "funded") throw new ServiceError(403, "payouts_unavailable", "Payouts are only available on funded accounts");
    if (ch.risk.status === "wounded") throw new ServiceError(403, "payouts_unavailable", "Breached accounts have no payouts");
  }

  private quoteFor(ch: Challenge): PayoutQuote {
    const policyShare = this.payoutPolicy.bestDayMaxShare ?? COMMON_RULES.bestDayMaxShare;
    // Pixel Knight (and any tier whose limits disable the gate) skips the best-day check even when the operator policy is 0.5.
    // Other tiers keep the operator-tunable payout policy.
    const share = ch.risk.limits.bestDayMaxShare >= 1 ? ch.risk.limits.bestDayMaxShare : policyShare;
    return quotePayout({
      startingBalance: ch.account.startingBalance,
      balance: ch.account.balance,
      hasOpenPositions: ch.account.positions.size > 0,
      split: this.payoutPolicy.split,
      minPayout: this.payoutPolicy.minUsd,
      // Rule 8: the best-day rule over the current payout cycle (since the funded account opened or the last payout).
      bestDay: share < 1 ? fundedProgress({ startingBalance: ch.account.startingBalance, balance: ch.account.balance, openPositions: 0, ledger: this.ledgerOf(ch, this.lastSweepAt(ch)), bestDayMaxShare: share }).bestDay : undefined,
    });
  }

  /** Time of the latest payout sweep that was not reversed: the start of the current payout cycle. */
  private lastSweepAt(ch: Challenge): number | undefined {
    const reversed = new Set(ch.account.adjustments.filter((a) => a.kind === "payout_reversal").map((a) => a.ref));
    let at: number | undefined;
    for (const a of ch.account.adjustments) if (a.kind === "payout_sweep" && !reversed.has(a.ref)) at = Math.max(at ?? 0, a.ts);
    return at;
  }

  // ---------------------------------------------------------- path to funded

  /** Per-UTC-day realized P&L and trading days, from the ledger (fills and funding). */
  private ledgerOf(ch: Challenge, since?: number): DailyLedger {
    return dailyLedger(ch.account.fills, ch.account.fundingLedger(), since, correctionsFromAdjustments(ch.account.adjustments));
  }

  /** Progress on the four Path to Funded pass requirements (rulebook section 9). */
  private progressOf(ch: Challenge): FundedProgress {
    const l = ch.risk.limits;
    return fundedProgress({
      startingBalance: ch.account.startingBalance,
      balance: ch.account.balance,
      openPositions: ch.account.positions.size,
      ledger: this.ledgerOf(ch),
      profitTargetPct: l.profitTargetPct ?? COMMON_RULES.profitTargetPct,
      minTradingDays: l.minTradingDays,
      bestDayMaxShare: l.bestDayMaxShare,
    });
  }

  private pathView(ch: Challenge): PathToFunded | null {
    if (ch.stage !== "evaluation") return null;
    const p = this.progressOf(ch);
    const c = ch.claim ? presentClaim(ch.claim) : undefined;
    let next: PathToFunded["next"] = "none";
    if (ch.tier === "demo") next = ch.risk.status === "active" ? "trade" : "none";
    else if (ch.risk.status === "active") next = "trade";
    else if (ch.risk.status === "passed") {
      if (!c) next = "claim";
      else if (c.status === "under_review") next = "under_review";
      else if (c.status === "approved") next = "funded";
      else next = "rejected";
    }
    // A passed account keeps showing the requirements as met even if the ledger view shifts later.
    const shown = ch.risk.status === "passed" ? { ...p, eligible: true } : p;
    return { ...shown, claim: c, next, reviewTarget: this.review.reviewTargetText };
  }

  async reviewSettings(): Promise<ReviewSettings> {
    if (!this.reviewLoaded && this.reviewStore) {
      const saved = await this.reviewStore.get().catch(() => undefined);
      if (saved) this.review = { ...DEFAULT_REVIEW_SETTINGS, ...saved };
      this.reviewLoaded = true;
    }
    return { ...this.review };
  }

  async setReviewSettings(patch: Partial<Pick<ReviewSettings, "minReviewHours" | "reviewTargetText" | "claimsPaused">>): Promise<ReviewSettings> {
    await this.reviewSettings();
    if (patch.minReviewHours !== undefined) {
      if (!Number.isFinite(patch.minReviewHours) || patch.minReviewHours < 0 || patch.minReviewHours > 24 * 30) {
        throw new ServiceError(400, "bad_review_hours", "Review hours must be between 0 and 720");
      }
      this.review.minReviewHours = patch.minReviewHours;
    }
    if (patch.reviewTargetText !== undefined) {
      const text = patch.reviewTargetText.trim();
      if (!text || text.length > 120) throw new ServiceError(400, "bad_review_text", "Review text must be 1 to 120 characters");
      this.review.reviewTargetText = text;
    }
    if (patch.claimsPaused !== undefined) this.review.claimsPaused = patch.claimsPaused;
    this.review.updatedAt = this.now();
    await this.reviewStore?.save(this.review);
    return this.reviewSettings();
  }

  /** Attach live subaccount setup onto a view. Dry run and disabled leave the view alone. */
  private async decorate(ch: Challenge, state: ChallengeState): Promise<ChallengeState> {
    const live = this.fundedLive?.();
    const fundedId = ch.stage === "funded" ? ch.id : state.pathToFunded?.claim?.fundedId;
    if (!live || live.mode !== "live" || !fundedId || !live.account) return state;
    const row = await live.account(fundedId).catch(() => undefined);
    if (!row) return state;
    const funding = {
      status: row.status,
      requiredUsd: row.accountSizeUsd,
      collateralUsd: row.collateralUsd,
      ...(row.depositAddress ? { depositAddress: row.depositAddress } : {}),
      ...(row.status === "funded" ? {} : { message: "Your funded account is being set up" }),
    };
    const path = state.pathToFunded;
    const next = path && path.next === "funded" && row.status !== "funded" && row.status !== "paused" ? "awaiting_funding" as const : path?.next;
    return {
      ...state,
      funding: ch.stage === "funded" || path ? funding : undefined,
      ...(path && next ? { pathToFunded: { ...path, next } } : {}),
    };
  }

  /**
   * The trader claims the funded account on a PASSED evaluation. The claim waits for a manual approval.
   * Idempotent: a second claim returns the current state. There is no identity check.
   * GARUDA_FUNDED_REVIEW does not auto-approve.
   */
  async claimFunded(id: string, opts: { actorWallet?: string } = {}): Promise<ChallengeState> {
    const ch = await this.get(id);
    if (ch.tier === "demo") throw new ServiceError(403, "demo_no_funded", "Demo has no funded stage");
    if (ch.stage !== "evaluation") throw new ServiceError(409, "not_an_evaluation", "Only a passed challenge can be claimed");
    if (ch.risk.status !== "passed") {
      throw new ServiceError(409, "not_eligible", ch.risk.limits.bestDayMaxShare >= 1 ? "Meet every Path to Funded requirement first: +10% closed, flat, 3 trading days" : "Meet every Path to Funded requirement first: +10% closed, flat, 3 trading days, best-day rule", { pathToFunded: this.pathView(ch) });
    }
    let holder = ch.wallet;
    if (this.knights && ch.knightId) {
      const k = await this.knights.get(ch.knightId);
      if (!k || !k.genuine) throw new ServiceError(409, "knight_not_genuine", "The knight NFT could not be verified onchain");
      if (opts.actorWallet && k.owner !== opts.actorWallet) throw new ServiceError(403, "not_knight_owner", "Only the wallet holding this knight can claim");
      holder = k.owner;
    }
    // An account funded before Path to Funded existed: record it as an approved claim instead of opening a second one.
    if (!ch.claim) {
      const legacy = (await this.store.summaries(ch.knightId ? { knightId: ch.knightId } : { wallet: ch.wallet })).find(
        (r) => r.stage === "funded" && r.tier === ch.tier && r.createdAt >= ch.createdAt && (ch.knightId ? r.knightId === ch.knightId : true) && r.lifecycle !== "archived" && r.status === "active",
      );
      if (legacy) {
        await this.locked(ch, async () => {
          const t = this.now();
          ch.claim = { status: "approved", claimedAt: t, wallet: ch.wallet, reviewedAt: t, reviewedBy: "legacy", fundedId: legacy.id };
          await this.store.save(ch);
        });
        return this.decorate(ch, this.view(ch));
      }
    }
    await this.locked(ch, async () => {
      if (ch.claim && ch.claim.status !== "rejected") return;
      if (ch.claim?.status === "rejected") throw new ServiceError(409, "claim_rejected", ch.claim.reason ? `Claim rejected: ${ch.claim.reason}` : "This claim was rejected");
      if ((await this.reviewSettings()).claimsPaused) throw new ServiceError(409, "claims_paused", "New funded claims are paused");
      const t = this.now();
      ch.claim = { status: "under_review", claimedAt: t, wallet: opts.actorWallet ?? holder };
      ch.combatLog.push({ ts: t, kind: "dawn", text: `${ch.knight} claims a funded account: risk review started` });
      await this.store.save(ch);
    });
    const fresh = (await this.store.get(id))!;
    return this.decorate(fresh, this.view(fresh));
  }

  /**
   * Risk review decision. Approve opens the funded account on the same knight at the same starting balance
   * (status under_review -> approved, the funded account is live and simulated unless funded live routing is on).
   * Checks done by ops: cross-account or external hedging, collusion, feed or latency exploits, account sharing,
   * all-in lottery cycling. A row still stored as `kyc_pending` is treated as under review.
   */
  async reviewClaim(id: string, a: { decision: "approve" | "reject"; actor?: string; reason?: string }): Promise<ChallengeState> {
    const ch = await this.get(id);
    const c = ch.claim;
    if (!c) throw new ServiceError(404, "claim_not_found", "No funded claim on this challenge");
    if ((c.status as string) === "kyc_pending") c.status = "under_review";
    if (c.status === "approved") {
      if (c.fundedId) {
        const existing = await this.store.get(c.fundedId);
        if (existing) await this.fundedLive?.()?.assign?.({ challengeId: existing.id, accountSizeUsd: existing.account.startingBalance }).catch(() => undefined);
      }
      return this.view(ch);
    }
    if (c.status !== "under_review") throw new ServiceError(409, "claim_not_under_review", `Claim is ${c.status}`);
    const t = this.now();
    if (a.decision === "approve") {
      const settings = await this.reviewSettings();
      const openAt = c.claimedAt + settings.minReviewHours * 3_600_000;
      if (t < openAt) {
        const hours = Math.max(1, Math.ceil((openAt - t) / 3_600_000));
        throw new ServiceError(409, "review_period", `Approval opens in about ${hours} hour${hours === 1 ? "" : "s"}`);
      }
    }
    if (a.decision === "reject") {
      await this.locked(ch, async () => {
        c.status = "rejected";
        c.reviewedAt = t;
        c.reviewedBy = a.actor ?? "admin";
        c.reason = a.reason ?? "risk review";
        ch.combatLog.push({ ts: t, kind: "dawn", text: `${ch.knight}'s funded claim is rejected after risk review` });
        await this.store.save(ch);
      });
      return this.decorate(ch, this.view(ch));
    }
    const funded = await this.create(
      { tier: ch.tier, stage: "funded", wallet: c.wallet ?? ch.wallet, knight: ch.knight, knightAsset: ch.knightId },
      { claimApproved: true },
    );
    await this.locked(ch, async () => {
      c.status = "approved";
      c.reviewedAt = t;
      c.reviewedBy = a.actor ?? "admin";
      c.fundedId = funded.id;
      ch.combatLog.push({ ts: t, kind: "dawn", text: `${ch.knight}'s funded claim is approved: ${usd(funded.account.startingBalance)}. Trading opens after the account is funded and activated` });
      await this.store.save(ch);
    });
    this.emitMilestone({ kind: "funded", challengeId: ch.id, wallet: c.wallet ?? ch.wallet, tier: ch.tier });
    await this.fundedLive?.()?.assign?.({ challengeId: funded.id, accountSizeUsd: funded.account.startingBalance }).catch(() => undefined);
    return this.decorate(ch, this.view(ch));
  }

  /** Ops queue: claims, optionally by status. Wallets are shortened. A stored `kyc_pending` row is listed as under review. */
  async listClaims(status?: FundedClaim["status"]): Promise<ClaimQueueRow[]> {
    const rows = (await this.store.summaries({ status: "passed" })).filter((r) => r.stage === "evaluation" && r.tier !== "demo");
    const out: ClaimQueueRow[] = [];
    for (const r of rows) {
      const ch = await this.store.get(r.id);
      if (!ch?.claim) continue;
      const claim = presentClaim(ch.claim);
      if (status && claim.status !== status) continue;
      const path = this.pathView(ch);
      const start = ch.account.startingBalance;
      const snap = ch.risk.snapshot();
      const passedAt = ch.riskEvents.find((e) => e.type === "pass")?.ts;
      out.push({
        challengeId: ch.id,
        tier: ch.tier,
        knight: ch.knight,
        knightId: ch.knightId,
        wallet: ch.wallet ? shortWallet(ch.wallet) : claim.wallet ? shortWallet(claim.wallet) : undefined,
        accountSize: start,
        claimedAt: claim.claimedAt,
        passedAt,
        closedProfitPct: start > 0 ? Math.round(((path?.closedProfit ?? 0) / start) * 10_000) / 10_000 : 0,
        realizedPnl: ch.account.realizedPnl,
        tradingDays: path?.tradingDays ?? 0,
        tradeCount: ch.account.fills.length,
        daysInReview: Math.max(0, (this.now() - claim.claimedAt) / 86_400_000),
        bestDayShare: path?.bestDay.share ?? null,
        drawdownUsedPct: Math.max(0, Math.round(snap.drawdownUsedPct * 10_000) / 10_000),
        claim: { ...claim, wallet: ch.wallet ? shortWallet(ch.wallet) : claim.wallet ? shortWallet(claim.wallet) : undefined },
        pathToFunded: path,
      });
    }
    return out.sort((x, y) => x.claimedAt - y.claimedAt);
  }

  /**
   * Reserve a payout (M8), atomically with the challenge lock held:
   *   1. refresh marks and run the risk rules (rolls the day, so the sweep below can never read as a daily loss),
   *   2. re-check eligibility on the fresh numbers (funded, not breached, flat book, profit above the minimum),
   *   3. `hooks.create` persists the payout record (it returns the existing one for an idempotent replay),
   *   4. sweep the profit out of the balance (a ledger adjustment, rulebook section 11: the balance resets to the
   *      starting balance), rebase the daily-loss baseline, save,
   *   5. `hooks.debited` marks the payout as debited.
   * A crash between 3 and 5 leaves a payout whose sweep is not applied; `payoutFinalizeDebit` finishes it.
   */
  async payoutReserve<T extends { id: string; replayed?: boolean }>(
    id: string,
    actorWallet: string | undefined,
    hooks: {
      create(q: PayoutQuote & { destination: string; sweepUsd: number }): Promise<T>;
      debited(created: T): Promise<T>;
    },
  ): Promise<T> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      this.assertPayoutAccount(ch);
      await this.refresh(ch);
      this.assertPayoutAccount(ch); // the refresh may just have breached it
      const q = this.quoteFor(ch);
      if (!q.eligible) {
        throw new ServiceError(409, "payout_not_eligible", payoutReasonText(q.reason, this.payoutPolicy), { reason: q.reason, quote: q });
      }
      const holder = this.knights && ch.knightId ? (await this.knights.get(ch.knightId))?.owner : undefined;
      if (this.knights && ch.knightId && actorWallet && holder !== actorWallet) throw new ServiceError(403, "not_knight_owner", "Only the wallet holding this knight can request a payout");
      const destination = actorWallet ?? holder ?? ch.wallet;
      if (!destination) throw new ServiceError(400, "no_destination", "No wallet to pay: sign in first");
      const created = await hooks.create({ ...q, destination, sweepUsd: q.grossProfit });
      if (created.replayed) return created;
      const t = this.now();
      this.applySweep(ch, created.id, q.grossProfit, t);
      ch.lastActivityAt = t;
      if (ch.lifecycle === "dormant") this.wake(ch, t);
      await this.store.save(ch);
      return hooks.debited(created);
    });
  }

  private applySweep(ch: Challenge, payoutId: string, sweepUsd: number, t: number): boolean {
    const applied = ch.account.applyAdjustment({ id: `payout_sweep:${payoutId}`, kind: "payout_sweep", amount: -sweepUsd, ref: payoutId, ts: t });
    if (!applied) return false;
    ch.risk.rebaseAfterPayout(ch.account.balance, ch.account.equity(), t, sweepUsd);
    ch.combatLog.push({ ts: t, kind: "tribute", text: `${ch.knight} pays tribute: ${usd(sweepUsd)} of profit swept, balance back to ${usd(ch.account.startingBalance)}` });
    return true;
  }

  /**
   * Finish the sweep of a payout whose record exists but whose debit was never confirmed (a crash in the window
   * above). Idempotent. `impossible` means the profit is no longer there (the account traded in between), so the
   * payout cannot be honoured and the caller rejects it; nothing was swept so nothing is reversed.
   */
  async payoutFinalizeDebit(id: string, payoutId: string, sweepUsd: number): Promise<"applied" | "already" | "impossible"> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      if (ch.account.hasAdjustment(`payout_sweep:${payoutId}`)) return "already";
      await this.refresh(ch);
      const profit = ch.account.balance - ch.account.startingBalance;
      if (ch.risk.status === "wounded" || ch.account.positions.size > 0 || profit < sweepUsd - 1e-6) return "impossible";
      this.applySweep(ch, payoutId, sweepUsd, this.now());
      return "applied";
    });
  }

  /**
   * Credit or debit an account for a fill that should not have stood. Append-only: the fills stay, and this row is
   * replayed into the balance. The same reference cannot be applied twice. The PnL lands on `day`, not on a new
   * trading day. Risk state is updated to the new equity; a wounded account is not reopened.
   */
  async applyTradeCorrection(
    id: string,
    input: { amount: number; day: string; reason: string; reference?: string },
  ): Promise<{ applied: true; id: string; balance: number; state: ChallengeState }> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      const day = input.day.trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ServiceError(400, "bad_day", "day is a UTC date YYYY-MM-DD");
      const ts = Date.parse(`${day}T12:00:00.000Z`);
      if (!Number.isFinite(ts) || new Date(ts).toISOString().slice(0, 10) !== day) throw new ServiceError(400, "bad_day", "day is not a real UTC date");
      if (!Number.isFinite(input.amount) || input.amount === 0) throw new ServiceError(400, "bad_amount", "amount is a non-zero number of USD");
      const reason = input.reason.trim();
      if (!reason || reason.length > 500) throw new ServiceError(400, "bad_reason", "A reason is required");
      const reference = input.reference?.trim() ?? "";
      if (reference.length > 200) throw new ServiceError(400, "bad_reference", "reference is too long");
      const adjId = reference ? `trade_correction:${reference}` : `trade_correction:${randomUUID()}`;
      if (ch.account.hasAdjustment(adjId)) throw new ServiceError(409, "correction_exists", "This correction was already applied");
      const applied = ch.account.applyAdjustment({ id: adjId, kind: "trade_correction", amount: input.amount, ref: reference || adjId, ts, reason, day });
      if (!applied) throw new ServiceError(409, "correction_exists", "This correction was already applied");
      const t = this.now();
      ch.combatLog.push({ ts: t, kind: "dawn", amount: input.amount, text: reason });
      if (ch.risk.status === "active") await this.evaluateRisk(ch, t);
      else ch.risk.syncFinal(ch.account.balance, ch.account.equity(), t);
      return { applied: true, id: adjId, balance: ch.account.balance, state: this.view(ch) };
    });
  }

  /** Give a rejected payout's profit back (a positive ledger adjustment). Idempotent; a no-op when nothing was swept. */
  async payoutReverse(id: string, payoutId: string, sweepUsd: number): Promise<boolean> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      if (!ch.account.hasAdjustment(`payout_sweep:${payoutId}`)) return false;
      const t = this.now();
      const sweptAt = ch.account.adjustments.find((a) => a.id === `payout_sweep:${payoutId}`)?.ts ?? t;
      const applied = ch.account.applyAdjustment({ id: `payout_reversal:${payoutId}`, kind: "payout_reversal", amount: sweepUsd, ref: payoutId, ts: t });
      if (!applied) return false;
      ch.risk.restoreAfterReversal(ch.account.balance, ch.account.equity(), t, sweepUsd, sweptAt);
      ch.combatLog.push({ ts: t, kind: "tribute", text: `${ch.knight}'s payout is declined: ${usd(sweepUsd)} returns to the balance` });
      return true;
    });
  }

  /**
   * A payout reached `paid` (called by the PayoutService). Logs the note, counts the payout toward the next level-up
   * when it was REQUESTED after the last level-up, then applies the level-up if both conditions now hold (on a flat
   * book; otherwise at the next flat refresh). Idempotent per payout id.
   */
  async payoutPaid(id: string, a: { payoutId: string; requestedAt: number; note?: string }): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      const t = this.now();
      if (a.note) ch.combatLog.push({ ts: t, kind: "tribute", text: a.note });
      if (ch.stage === "funded" && isScalingTier(ch.tier)) {
        const sc = (ch.scaling ??= defaultScaling(ch.createdAt));
        if (a.requestedAt >= sc.levelSince && !sc.payoutsSinceLevel.includes(a.payoutId)) sc.payoutsSinceLevel.push(a.payoutId);
        await this.maybeLevelUp(ch, t);
      }
      return this.view(ch);
    });
  }

  // --------------------------------------------------------- funded scaling

  /** Realized profit since the last level-up: fills net of fees, minus funding, from the ledger. Payouts do not reduce it. */
  private profitSinceLevel(ch: Challenge, sc: FundedScaling): number {
    let n = 0;
    for (const f of ch.account.fills.slice(sc.fillsFrom ?? 0)) n += f.realizedPnl - f.fee;
    for (const p of ch.account.fundingLedger().slice(sc.fundingFrom ?? 0)) n -= p.amount;
    for (const a of ch.account.adjustments) if (a.kind === "trade_correction" && a.ts >= (sc.levelSince ?? 0)) n += a.amount;
    return n;
  }

  private levelProgressOf(ch: Challenge): LevelProgress | undefined {
    if (ch.stage !== "funded" || !isScalingTier(ch.tier)) return undefined;
    const sc = ch.scaling ?? defaultScaling(ch.createdAt);
    return levelProgress({ tier: ch.tier, level: sc.level, profitSinceLevel: this.profitSinceLevel(ch, sc), payoutsSinceLevel: sc.payoutsSinceLevel.length });
  }

  /**
   * Funded scaling (rulebook section 16): when realized profit since the last level-up is at least 5% of the current
   * size AND at least one payout requested since then has been paid, move the account to the next size. Applied only
   * on a flat, live account. Resize method: a `level_up` balance adjustment adds the size step to the balance and the
   * reference size together (profit above the size is unchanged), then the 6% static floor and the 3% daily limit are
   * re-measured from the NEW size. From Lv.3 of Squire, Knight or Paladin the account graduates to the next tier at
   * Lv.1 (the account's tier and the knight's tier and art change). Ascended is a single $25,000 level; a level-up there is a no-op. A level-up that
   * would push the wallet's live funded accounts over the $300,000 aggregate cap is held until there is room.
   */
  private async maybeLevelUp(ch: Challenge, t: number): Promise<boolean> {
    if (ch.stage !== "funded" || !isScalingTier(ch.tier) || ch.risk.status !== "active" || ch.lifecycle === TERMINAL_LIFECYCLE || ch.lifecycle === "dormant") return false;
    if (ch.account.positions.size > 0) return false;
    const sc = (ch.scaling ??= defaultScaling(ch.createdAt));
    const p = this.levelProgressOf(ch);
    if (!p?.eligible || !p.next) return false;
    if (ch.wallet) {
      const held = (await this.store.summaries({ wallet: ch.wallet })).filter((s) => s.id !== ch.id).map(toHeld);
      const cap = checkAccountCaps({ held, stage: "funded", tier: p.next.tier, size: p.next.size });
      if (!cap.ok) {
        if (!sc.capHeld) ch.combatLog.push({ ts: t, kind: "warning", text: `${ch.knight} earned ${p.next.label} but it is held: your funded accounts would pass the $${cap.cap.toLocaleString("en-US")} cap` });
        sc.capHeld = true;
        return false;
      }
    }
    delete sc.capHeld;
    const fromSize = ch.account.startingBalance;
    const step = cents(p.next.size - fromSize);
    const applied = ch.account.applyAdjustment({ id: `level_up:${sc.history.length + 1}`, kind: "level_up", amount: step, ref: `${p.next.tier}:${p.next.level}`, ts: t });
    if (!applied) return false;
    const rec: LevelUpRecord = { ts: t, fromTier: ch.tier, fromLevel: sc.level, fromSize, toTier: p.next.tier, toLevel: p.next.level, toSize: p.next.size, profit: p.profitSinceLevel, payouts: p.payoutsSinceLevel };
    ch.tier = p.next.tier;
    ch.risk.rescale(p.next.size, ch.account.balance, ch.account.equity(), t);
    sc.history.push(rec);
    sc.level = p.next.level;
    sc.levelSince = t;
    sc.fillsFrom = ch.account.fills.length;
    ch.account.flushFunding(); // the account is flat: close any open hourly entry so the new level counts from here
    sc.fundingFrom = ch.account.fundingPayments.length;
    sc.payoutsSinceLevel = [];
    ch.ceremonies.push({
      id: `level_up:${sc.history.length}`,
      kind: "level_up",
      ts: t,
      fromTier: rec.fromTier,
      fromLevel: rec.fromLevel,
      fromSize: rec.fromSize,
      toTier: rec.toTier,
      toLevel: rec.toLevel,
      toSize: rec.toSize,
    });
    const floor = cents(p.next.size * (1 - COMMON_RULES.maxDrawdownPct));
    ch.combatLog.push({
      ts: t,
      kind: "dawn",
      text: p.next.graduates
        ? `${ch.knight} graduates from ${p.label} to ${p.next.label}: account ${usd(p.next.size)}, drawdown floor ${usd(floor)}`
        : `${ch.knight} levels up to ${p.next.label}: account ${usd(p.next.size)}, drawdown floor ${usd(floor)}`,
    });
    return true;
  }

  private scalingView(ch: Challenge): ScalingView | null {
    const p = this.levelProgressOf(ch);
    if (!p) return null;
    const sc = ch.scaling ?? defaultScaling(ch.createdAt);
    return { ...p, levelSince: sc.levelSince, history: sc.history, capHeld: Boolean(sc.capHeld), waitingForFlat: p.eligible && ch.account.positions.size > 0 };
  }

  async markCeremonySeen(id: string, ceremonyId: string): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      const c = ch.ceremonies.find((x) => x.id === ceremonyId);
      if (!c) throw new ServiceError(404, "ceremony_not_found", "No ceremony with that id");
      if (!c.seenAt) c.seenAt = this.now();
      return this.view(ch);
    });
  }

  async setListing(id: string, listing: { listed: boolean; showWallet: boolean }): Promise<ChallengeState> {
    const ch = await this.get(id);
    return this.mutate(ch, async () => {
      ch.listing = { listed: listing.listed, showWallet: listing.listed && listing.showWallet, updatedAt: this.now(), optedOut: !listing.listed };
      return this.view(ch);
    });
  }

  /** Put a line in the account's combat log (payout paid, and so on). */
  async payoutNote(id: string, text: string): Promise<void> {
    const ch = await this.get(id);
    await this.mutate(ch, async () => {
      ch.combatLog.push({ ts: this.now(), kind: "tribute", text });
    });
  }

  // ------------------------------------------------------------------ revive

  /** Can this wounded challenge be revived right now, and for how much? (Does not charge or change anything.) */
  async reviveInfo(id: string): Promise<ReviveInfo> {
    const ch = await this.get(id);
    return this.reviveCheck(ch);
  }

  private async reviveCheck(ch: Challenge): Promise<ReviveInfo> {
    const used = ch.knightId ? (await this.store.summaries({ knightId: ch.knightId })).filter((s) => s.reviveOf !== undefined).length : 0;
    const check = checkRevive({
      tier: ch.tier,
      status: ch.risk.status,
      alreadyRevived: ch.revivedBy !== undefined,
      revivesUsed: used,
      breachAt: ch.breachAt,
      now: this.now(),
    });
    return { ...check, challengeId: ch.id, knightId: ch.knightId, tier: ch.tier };
  }

  /**
   * Revive a Wounded knight (rulebook section 17): 20% off the same tier, max 3 per knight, 24h after the breach.
   * Starts a NEW challenge (fresh balance and limits, evaluation stage, new id) for the same knight; the breached
   * account is not restored. Payment goes through the stubbed PaymentProvider. With an idempotency key a retry
   * returns the original result instead of charging twice.
   */
  async revive(
    id: string,
    opts: {
      idempotencyKey?: string;
      /** Signed-in wallet making the request. With a knight chain it must hold the knight now (rights follow the knight). */
      actorWallet?: string;
      /** A verified USDC payment from the PurchaseService: skips the PaymentProvider. */
      prepaid?: { orderId: string; ref: string; amountUsd: number };
    } = {},
  ): Promise<ReviveResult> {
    const old = await this.get(id);
    if (opts.prepaid) {
      // Deterministic id per order: a retry returns the account the first call opened.
      const existing = await this.store.get(reviveChallengeId(opts.prepaid.orderId));
      if (existing) return { replayed: true, feeUsd: existing.reviveFeeUsd ?? 0, paymentRef: existing.paymentRef ?? "", state: this.view(existing), revive: await this.reviveCheck(old) };
    }
    if (opts.idempotencyKey) {
      const prior = await this.store.findReviveRequest(opts.idempotencyKey);
      if (prior) {
        if (prior.sourceChallengeId !== id) throw new ServiceError(409, "idempotency_key_reused", "Idempotency key was used for a different challenge");
        const fresh = await this.get(prior.newChallengeId);
        return { replayed: true, feeUsd: fresh.reviveFeeUsd ?? 0, paymentRef: fresh.paymentRef ?? "", state: this.view(fresh), revive: await this.reviveCheck(old) };
      }
    }
    return this.withCreateLock(old.wallet, () =>
      this.locked(old, async () => {
        const info = await this.reviveCheck(old);
        if (!info.eligible) {
          const status = info.reason === "revive_cooldown" ? 429 : info.reason === "demo_no_revive" ? 403 : 409;
          throw new ServiceError(status, info.reason!, `Revive unavailable: ${info.reason}`, info);
        }
        // Whoever holds the knight onchain NOW owns the revive and the new account (a Wounded knight may have been sold).
        let owner = old.wallet;
        if (this.knights && old.knightId) {
          const k = await this.knights.get(old.knightId);
          if (!k || !k.genuine) throw new ServiceError(409, "knight_not_genuine", "The knight NFT could not be verified onchain");
          if (opts.actorWallet && k.owner !== opts.actorWallet) throw new ServiceError(403, "not_knight_owner", "The signed-in wallet does not hold this knight");
          owner = k.owner;
        }
        // Reviving closes the wounded account out of the caps, so check the cap for the replacement.
        await this.assertCanOpen({ tier: old.tier, stage: "evaluation", wallet: owner });
        let receipt: { ok: boolean; ref?: string; error?: string };
        if (opts.prepaid) {
          if (Math.abs(opts.prepaid.amountUsd - info.fee) > 0.005) throw new ServiceError(409, "price_changed", `Revive price is now $${info.fee.toFixed(2)}`, { fee: info.fee });
          receipt = { ok: true, ref: opts.prepaid.ref };
        } else {
          receipt = await this.payments.charge({
            wallet: owner ?? "anonymous",
            amountUsd: info.fee,
            kind: "revive",
            reference: old.id,
            idempotencyKey: opts.idempotencyKey,
          });
        }
        if (!receipt.ok) {
          if (receipt.error === "payment_required") throw new ServiceError(402, "payment_required", "Revive is paid in USDC: POST /purchases/revive, pay, then confirm", { quote: "/purchases/revive" });
          throw new ServiceError(402, "payment_failed", receipt.error ?? "payment failed");
        }

        const fresh = this.build({
          tier: old.tier,
          stage: "evaluation",
          knight: old.knight,
          wallet: owner,
          knightId: old.knightId,
          reviveOf: old.id,
          scars: old.scars + 1,
          id: opts.prepaid ? reviveChallengeId(opts.prepaid.orderId) : undefined,
        });
        fresh.reviveFeeUsd = info.fee;
        fresh.paymentRef = receipt.ref;
        fresh.combatLog.push({
          ts: fresh.createdAt,
          kind: "dawn",
          text: `${fresh.knight} is revived (scar ${fresh.scars}, ${REVIVE_RULES.maxPerKnight - (info.revivesUsed + 1)} revives left) for $${info.fee.toFixed(2)}`,
        });
        // Transfer-lock the knight (and write revives + 1, status Active) before the new account exists.
        if (this.knights && fresh.knightId && owner) await this.lockKnight(fresh, owner);
        old.revivedBy = fresh.id;
        await this.store.save(fresh);
        await this.store.save(old);
        if (opts.idempotencyKey && owner) {
          await this.store.saveReviveRequest({ idempotencyKey: opts.idempotencyKey, wallet: owner, sourceChallengeId: old.id, newChallengeId: fresh.id, createdAt: this.now() });
        }
        this.reindex(fresh);
        this.reindex(old);
        await this.syncKnightSafe(fresh.knightId);
        return { replayed: false, feeUsd: info.fee, paymentRef: receipt.ref ?? "", state: this.view(fresh), revive: await this.reviveCheck(old) };
      }),
    );
  }

  // -------------------------------------------------------------------- view

  private view(ch: Challenge): ChallengeState {
    const a = ch.account;
    const equity = a.equity();
    const gross = a.grossNotional();
    const snapNow = this.now();
    // Lift an expired lock even if no tick has landed yet, then snapshot.
    const rolled = ch.risk.syncDay(snapNow);
    rolled.push(...ch.risk.lockIfFlat(snapNow, ch.account.positions.size === 0, ch.account.equity()));
    if (rolled.length) {
      const ctx = { knight: ch.knight, startingBalance: ch.account.startingBalance };
      for (const e of rolled) ch.combatLog.push(riskEventToCombat(ctx, e));
      ch.riskEvents.push(...rolled);
    }
    // Keep the risk snapshot consistent with the ledger even between evaluations.
    const risk = ch.risk.snapshot(snapNow);
    return {
      id: ch.id,
      simulated: true,
      execution: this.fundedLive?.()?.mode === "live" && ch.stage === "funded" && ch.tier !== "demo" ? "phoenix" : "simulated",
      tier: ch.tier,
      stage: ch.stage,
      knight: ch.knight,
      knightId: ch.knightId,
      demo: ch.tier === "demo",
      wallet: ch.wallet,
      status: ch.risk.status,
      dailyLocked: risk.dailyLocked,
      dailyLockedUntil: risk.dailyLockedUntil === null ? null : new Date(risk.dailyLockedUntil).toISOString(),
      nextDailyResetAt: new Date(risk.nextDailyResetAt).toISOString(),
      windowStartedAt: risk.windowStartedAt,
      lockOnFlatArmed: risk.lockOnFlatArmed,
      lifecycle: ch.lifecycle,
      lastActivityAt: ch.lastActivityAt,
      dormantSince: ch.dormantSince,
      archivedAt: ch.archivedAt,
      payoutsEnabled: TIERS[ch.tier].payouts && ch.stage === "funded" && ch.risk.status !== "wounded",
      pathToFunded: this.pathView(ch),
      scaling: this.scalingView(ch),
      ceremonies: ch.ceremonies.map((c) => ({ ...c })),
      listing: { ...ch.listing },
      reviveOf: ch.reviveOf,
      revivedBy: ch.revivedBy,
      scars: ch.scars,
      createdAt: ch.createdAt,
      dataSource: ch.dataSource,
      account: {
        startingBalance: a.startingBalance,
        balance: a.balance,
        equity,
        unrealizedPnl: a.unrealizedPnl(),
        realizedPnl: a.realizedPnl,
        paidOut: a.payoutsSwept(),
        feesPaid: a.feesPaid,
        fundingPaid: a.fundingPaid,
        grossNotional: gross,
        requiredMargin: requiredMargin(this.legs(ch)),
        effectiveLeverage: gross / Math.max(equity, 1e-9),
      },
      risk,
      positions: [...a.positions.values()].map((p) => {
        const mark = a.markOf(p.symbol) ?? p.entryPrice;
        return {
          symbol: p.symbol,
          side: p.size > 0 ? ("long" as const) : ("short" as const),
          size: Math.abs(p.size),
          entryPrice: p.entryPrice,
          markPrice: mark,
          notional: Math.abs(p.size) * mark,
          unrealizedPnl: (mark - p.entryPrice) * p.size,
          leverageCap: leverageCap(p.symbol),
        };
      }),
      openOrders: a.openOrders(),
      recentFills: a.fills.slice(-20),
      combatLog: ch.combatLog.slice(-20),
    };
  }
}

const toHeld = (s: ChallengeSummary): HeldAccount => ({ tier: s.tier, stage: s.stage, size: s.size, status: s.status, lifecycle: s.lifecycle });

/** Buy take-profit sits above the entry; buy stop-loss sits below. Sell is the mirror. A bad price is the wrong side. */
function bracketOnWrongSide(side: "buy" | "sell", entry: number, kind: "tp" | "sl", price: number): boolean {
  if (!(entry > 0) || !(price > 0) || !Number.isFinite(price)) return true;
  if (kind === "tp") return side === "buy" ? price <= entry : price >= entry;
  return side === "buy" ? price >= entry : price <= entry;
}
