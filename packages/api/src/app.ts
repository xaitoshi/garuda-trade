import { createHash, timingSafeEqual } from "node:crypto";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { z } from "zod";
import {
  ACCOUNT_CAPS,
  SCALING_RULES,
  scalingTable,
  CIRCUIT_BREAKER,
  COMMON_RULES,
  LEVERAGE_CAP_BY_CLASS,
  REVIVE_RULES,
  TIERS,
  TIER_IDS,
  TIER_ORDER,
  bestDayMaxShareForTier,
  type TierId,
  WHITELIST,
  assetClassOf,
  leverageCap,
} from "@garuda/risk-engine";
import { PHOENIX_FEES } from "@garuda/sim-engine";
import { ClaimError, claimServiceError, type ClaimCodeService } from "./claim-codes.js";
import { SORT_KEYS, accountDetail, listAccounts } from "./admin-accounts.js";
import { WALLET_SORT_KEYS, listWallets } from "./admin-wallets.js";
import { TRACK_LIMIT, TRAFFIC_RANGES, clientIp, sgtDay, type TrafficService } from "./traffic.js";
import type { IntegrityService } from "./integrity.js";
import { registerActionLog, type ActionStore } from "./action-log.js";
import type { JourneyService } from "./journey.js";
import { SGT_OFFSET_MS, buildAdminStats, dailySince } from "./admin-stats.js";
import { FUNNEL_DEVICES, FUNNEL_RANGES, FunnelCache, buildAdminFunnel, funnelSince, type FunnelDevice, type FunnelRange } from "./admin-funnel.js";
import type { PointsService } from "./points.js";
import { KnightNameService } from "./knight-names.js";
import type { FundedLivePort } from "./funded-live-port.js";
import { leaderboard, payoutCsv, publicAccount, publicPayout, readReserveBalance, readTreasuryBalance, statsDocument, verifyDocument, accountsByTier, challengeCounts } from "./transparency.js";
import { CANDLE_TIMEFRAMES, type CandleTimeframe, type MarketSnapshot } from "@garuda/market-data";
import type { AuthService } from "./auth.js";
import { DEFAULT_RATE_LIMITS, RateLimiter, type RateLimitConfig } from "./rate-limit.js";
import { RPC_PROXY_MAX_BODY_BYTES, type RpcProxy } from "./rpc-proxy.js";
import { DEFAULT_ART_DIR, collectionMetadata, isKnightTierName, readArt, tierMetadata, usdToBaseUnits } from "@garuda/chain";
import { payoutView, type Payout, type PayoutService, type PayoutStatus } from "./payouts.js";
import { MAX_ACCOUNTS_PER_CHECKOUT, MAX_ACCOUNTS_PER_WALLET_TIER, type PurchaseService } from "./purchases.js";
import type { CheckoutFeeSponsor } from "./fee-sponsor.js";
import type { SquireSale } from "./squire-sale.js";
import type { TierWaitlist } from "./tier-waitlist.js";
import { ChallengeService, ServiceError } from "./service.js";
import { MediaProxy, TweetLookup } from "./tweets.js";
import { InMemoryUploadStore, registerUploadRoutes, type UploadStore } from "./uploads.js";
import { isSolanaAddress, registerEarlyRoutes, type EarlyAccessService } from "./early.js";
import { registerTradingRoutes } from "./trading/routes.js";
import type { TradingService } from "./trading/service.js";
import { CandleHub, echoesFallbackLimit, echoesLookbackMs } from "./trading/candles.js";
import type { Timeframe } from "./trading/backtest.js";
import { registerAgentRoutes } from "./agents/routes.js";
import type { AgentService } from "./agents/service.js";
import type { TradingLimits } from "./trading/limits.js";
import type { ChatService } from "./trading/chat.js";
import type { ReferralService } from "./referrals.js";
import { registerFarcasterRoutes, type FarcasterRouteOpts } from "./farcaster/routes.js";
import { InMemoryTraderStore } from "./farcaster/handles.js";
import { miniappOrigin } from "./farcaster/manifest.js";
import { MemorySocialStore, type SocialStore } from "./social/store.js";
import { SocialService, type SocialLimits } from "./social/service.js";
import { registerSocialRoutes } from "./social/routes.js";
import { MemoryWalletProfileStore, WalletProfileService, type WalletProfileStore } from "./wallet-profile.js";

const tierEnum = z.enum(TIER_IDS as [string, ...string[]]);

const createBody = z.object({
  tier: tierEnum,
  stage: z.enum(["evaluation", "funded"]).optional(),
  knight: z.string().min(1).max(40).optional(),
  wallet: z.string().min(1).max(64).optional(),
  nftLevels: z.array(tierEnum).optional(),
  /** Knight NFT address the wallet holds (gated tiers and funded accounts). */
  knightAsset: z.string().min(32).max(44).optional(),
});

const purchaseChallengeBody = z.object({
  tier: tierEnum,
  knightAsset: z.string().min(32).max(44).optional(),
  wallet: z.string().min(1).max(64).optional(),
  /** Cosmetic name for the knight a paid challenge mints. */
  knightName: z.string().trim().min(1).max(24).optional(),
  /** Accounts to buy in one payment (multi-account checkout). Default 1. */
  quantity: z.number().int().min(1).max(MAX_ACCOUNTS_PER_CHECKOUT).optional(),
  /** Discount code (usd_off / pct_off). The price is always computed on the server; there is no client amount. */
  code: z.string().trim().min(1).max(32).optional(),
  /** Garuda Points: take points off after the code. The server clamps to min(points, balance, 50% of the total). */
  usePoints: z.boolean().optional(),
  points: z.number().int().min(0).max(100_000_000).optional(),
});
const waitlistBody = z.object({ tier: z.string().min(1).max(20), email: z.string().min(3).max(320) });
const purchaseReviveBody = z.object({ challengeId: z.string().min(1).max(64), wallet: z.string().min(1).max(64).optional() });
const confirmBody = z.object({ signature: z.string().min(64).max(100) });

const bracketBody = z
  .object({
    /** A positive price sets that side. Null clears it. Omit the field to leave it. */
    takeProfit: z.number().positive().finite().nullable().optional(),
    stopLoss: z.number().positive().finite().nullable().optional(),
  })
  .refine((b) => b.takeProfit !== undefined || b.stopLoss !== undefined, { message: "takeProfit or stopLoss is required" });

const orderBody = z
  .object({
    symbol: z.string().min(1).max(20),
    side: z.enum(["buy", "sell"]),
    size: z.number().positive().finite(),
    type: z.enum(["market", "limit", "stop"]),
    limitPrice: z.number().positive().finite().optional(),
    triggerPrice: z.number().positive().finite().optional(),
    stopLoss: z.number().positive().finite().optional(),
    reduceOnly: z.boolean().optional(),
    postOnly: z.boolean().optional(),
    takeProfit: z.number().positive().finite().optional(),
    /** Set by the mini-app desk. The main terminal omits it, and that path is unchanged. */
    source: z.literal("miniapp").optional(),
  })
  .refine((b) => b.type !== "limit" || b.limitPrice !== undefined, { message: "limitPrice is required for limit orders", path: ["limitPrice"] })
  .refine((b) => b.type !== "stop" || b.triggerPrice !== undefined, { message: "triggerPrice is required for stop orders", path: ["triggerPrice"] });

const payoutStatusEnum = z.enum(["pending_approval", "approved", "sending", "submitted", "paid", "rejected", "failed"]);
const rejectPayoutBody = z.object({ reason: z.string().trim().min(1).max(500) });
const correctionBody = z.object({
  amount: z.number().finite().refine((n) => n !== 0, "amount must be non-zero"),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(1).max(500),
  reference: z.string().trim().min(1).max(200).optional(),
});
const claimStatusQuery = z.enum(["under_review", "approved", "rejected"]).optional();
const airdropBody = z.object({
  wallet: z.string().min(32).max(44),
  amountUsd: z.number().positive().max(10_000),
});
const routingTraderBody = z.object({
  enabled: z.boolean(),
  multiplier: z.number().positive().max(10).optional(),
  note: z.string().trim().max(500).optional(),
});

/**
 * Phase 2 Phoenix routing (packages/router), as seen by the admin API. Structural, so @garuda/api does not depend on the
 * router package. There is deliberately NO route that turns routing on: ROUTING_ENABLED in the environment is the master
 * switch, and ROUTING_DRY_RUN=false is a second, separate step.
 */
export interface RoutingAdmin {
  healthLabel(): string;
  status(): Promise<unknown>;
  listOrders(f?: { challengeId?: string; limit?: number }): Promise<unknown[]>;
  setTrader(challengeId: string, a: { enabled: boolean; multiplier?: number; note?: string; wallet?: string }, actor: string): Promise<unknown>;
  haltRouting(actor: string): Promise<void>;
  resumeRouting(actor: string): Promise<void>;
  flatten(actor: string): Promise<number>;
  reconcile(): Promise<unknown>;
}

/** The admin token must be long enough to be unguessable: refuse a weak one at startup instead of running with it. */
export const MIN_ADMIN_TOKEN_LENGTH = 24;

const nonceBody = z.object({ wallet: z.string().min(32).max(44) });
const refField = z.string().trim().min(1).max(32).optional();
const privyBody = z.object({ accessToken: z.string().min(20).max(8192), wallet: z.string().min(32).max(44).optional(), ref: refField, capturedAt: z.number().int().optional() });
const verifyBody = z.object({ wallet: z.string().min(32).max(44), nonce: z.string().min(8).max(64), signature: z.string().min(64).max(128), ref: refField, capturedAt: z.number().int().optional() });
const referralCodeBody = z.object({ code: z.string().trim().max(32).optional() }).strict();
const referralBindBody = z.object({ code: z.string().trim().min(1).max(32), capturedAt: z.number().int().optional() }).strict();
const referralClickBody = z.object({ code: z.string().trim().min(1).max(32), visitorId: z.string().trim().min(8).max(64) }).strict();
const rateBody = z.object({ rateBps: z.number().int() }).strict();
const makeAffiliateBody = z.object({ rateBps: z.number().int(), code: z.string().trim().max(32).optional() }).strict();
const renameCodeBody = z.object({ code: z.string().trim().min(1).max(32) }).strict();
const walletsQuery = z.object({
  q: z.string().trim().max(64).optional(),
  wallet: z.string().trim().max(64).optional(),
  /** An account id: the directory row of the wallet that owns it. */
  account: z.string().trim().max(64).optional(),
  affiliate: z.enum(["yes", "no"]).optional(),
  sort: z.enum(WALLET_SORT_KEYS).optional(),
  dir: z.enum(["asc", "desc"]).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
});
const grantBody = z.object({ query: z.string().trim().min(1).max(64), rateBps: z.number().int() }).strict();
const defaultRateBody = z.object({ defaultRateBps: z.number().int() }).strict();
const paidBody = z.object({ signature: z.string().trim().min(32).max(128) }).strict();
const personalKeyBody = z.object({
  name: z.string().trim().min(1).max(40),
  scopes: z.array(z.enum(["read", "trade"])).min(1).max(2),
}).strict();

export interface AppOptions {
  service: ChallengeService;
  builderCodeConfigured?: boolean;
  logger?: boolean;
  /**
   * Wallet sign-in. When provided, every /challenges route needs `Authorization: Bearer <session token>` and only
   * the owning wallet can read or act on a challenge. When omitted the API is OPEN (tests, local demos).
   */
  auth?: AuthService;
  /** Per-IP, per-wallet, auth and order rate limits. Default DEFAULT_RATE_LIMITS; `false` disables. */
  rateLimits?: RateLimitConfig | false;
  /** Clock for the rate limiter (tests). */
  now?: () => number;
  /** Honour X-Forwarded-For (set when running behind a trusted proxy / load balancer, otherwise IPs are spoofable). */
  trustProxy?: boolean;
  /** Extra fields merged into /health (storage kind, worker state...). */
  health?: () => Record<string, unknown> | Promise<Record<string, unknown>>;
  /** USDC checkout (M4). Enables the /purchases routes. */
  purchases?: PurchaseService;
  /**
   * Squire launch: GET /launch (sale state, Squire left, waitlisted tiers) and POST /waitlist. Absent = no routes.
   * `blockhash` serves the browser a mainnet blockhash from the server's RPC when mainnet checkout is on.
   * A signed-in allowlisted wallet may also see `squire.testSlot` when that wallet can still check out.
   */
  launch?: { sale: SquireSale; pixelKnight?: SquireSale; waitlist: TierWaitlist; blockhash?: () => Promise<{ blockhash: string; lastValidBlockHeight: number }> };
  /** Allowlisted JSON-RPC forwarder for browser checkout (POST /rpc). Absent = no route (the web falls back to the public RPC). */
  rpcProxy?: RpcProxy;
  /**
   * Devnet test-USDC airdrop. Present only when the server key is the mint authority of GARUDA_USDC_MINT.
   * Admin routes only. Never wired for mainnet.
   */
  devnetFaucet?: { mint: string; airdrop(wallet: string, amountBaseUnits: bigint): Promise<{ tokenAccount: string }> };
  /** USDC payouts (M8). Enables the /payouts routes. */
  payouts?: PayoutService;
  /**
   * Bearer token for the /admin routes (approve, reject and retry payouts). Without one the admin routes do not exist
   * (404). At least 24 characters; generate with `openssl rand -hex 32`.
   */
  adminToken?: string;
  /** Solana pubkeys that may call /admin with their Garuda session, in addition to the bearer token. */
  adminWallets?: string[];
  /** Squire claim codes. Absent: /claim and /admin/claim-codes answer 404. */
  claimCodes?: ClaimCodeService;
  /** Garuda Points (GET /points). Absent: 404. */
  points?: PointsService;
  /** Funded live routing. Absent means disabled. */
  fundedLive?: FundedLivePort;
  /** Public reserve address. Empty means the verify panel shows an empty state. */
  reserve?: { address?: string; mint?: string; rpcUrl?: string };
  /** Where the knight metadata JSON and PNGs are served from (the /nft routes). baseUrl must match what was written onchain. */
  nft?: { baseUrl: string; artDir?: string };
  /** Served at GET /metrics (worker latency, feed health). */
  metrics?: () => unknown;
  /**
   * Browser origins allowed to call the API (CORS), e.g. ["https://app.garuda.example"]; "*" allows any origin
   * (public read-only data and bearer-token auth only, no cookies). Default: none (same-origin or a dev proxy).
   */
  corsOrigins?: string[] | "*";
  /** How long a public /markets/:symbol snapshot is shared between callers. Default 750 ms. */
  marketCacheMs?: number;
  /** Public tweet lookup behind GET /social/tweets/:id (the /calledit page). Default: X's public embed endpoint. */
  tweets?: TweetLookup;
  /** Post photo proxy behind GET /social/media (the /calledit page). Default: fetches pbs.twimg.com. */
  media?: MediaProxy;
  /** /calledit image uploads (POST /social/uploads). Default: in memory. */
  uploads?: UploadStore;
  /** Phase 2 Phoenix order routing. Absent = routing disabled (the /admin/routing routes answer 404). */
  routing?: RoutingAdmin;
  /** Garuda Beta Access (/early). Absent = the /early routes do not exist. */
  early?: EarlyAccessService;
  /** Sandbox and the trader API (/v1 and /api/v1). */
  trading?: TradingService;
  /** Deep Echoes history. Defaults to the trading CandleHub, then a standalone hub. */
  candles?: CandleHub;
  /** BYO agents and the Pixel Knight AI Agent Competition. */
  agents?: AgentService;
  tradingLimits?: TradingLimits;
  /** Sandbox strategy chat (POST /v1/sandbox/chat). Absent = the chat routes do not exist. */
  chat?: ChatService;
  /** Referral codes, affiliate rates, and the commission ledger. Absent = those routes do not exist. */
  referrals?: ReferralService;
  /** First-party visit tracking (docs/prd/admin-traffic.md). Absent: POST /track/pageview and GET /admin/traffic do not exist. */
  traffic?: TrafficService;
  /** Visitor journeys (docs/prd/visitor-journeys.md). Absent: POST /track/journey and GET /admin/journeys do not exist. */
  journeys?: JourneyService;
  /** Hedging and linked accounts, for the admin bot (GET /admin/integrity). */
  integrity?: IntegrityService;
  /** One line per action people take (docs/prd/action-log.md). */
  actions?: ActionStore;
  onActionLogError?: (e: unknown) => void;
  /** Farcaster mini app. Handles default to memory. Origin defaults to https://garuda.markets. */
  traders?: FarcasterRouteOpts["traders"];
  /**
   * `trading` is MINIAPP_TRADING_ENABLED. When omitted, the env var is read (`1` or `true`). Default off.
   * This is not a live-money flag.
   */
  miniapp?: { origin?: string; venueFills?: FarcasterRouteOpts["venueFills"]; trading?: boolean };
  /** Farcaster notification tokens. Defaults to memory inside the mini app routes. */
  notifications?: FarcasterRouteOpts["notifications"];
  /** Garuda Social (docs/prd/garuda-social.md, Phase 1). Defaults to memory. Handles are shared with the mini app. */
  social?: { store?: SocialStore; limits?: SocialLimits };
  /** Wallet contact email (docs/prd/wallet-profile-email.md). Defaults to memory. */
  walletProfiles?: WalletProfileStore;
  /** Unique knight name suggestions for checkout and claim (docs/prd/unique-knight-names.md). */
  knightNames?: KnightNameService;
  /** Public Privy app id. Safe to send to the browser. Never the app secret. */
  privyAppId?: string;
  /**
   * Checkout SOL fee cover. Absent or `{ enabled: false }`: buyers pay their own fee (today's path).
   * `privy: true` tells the web app it may send the embedded-wallet payment with Privy `sponsor: true`.
   * `sponsor` is the optional server fee payer, limited to the exact checkout payment.
   */
  checkoutFeeSponsor?: { enabled: boolean; privy?: boolean; sponsor?: CheckoutFeeSponsor };
}

/** True only when MINIAPP_TRADING_ENABLED is `1` or `true`. Anything else, including unset, is off. */
export function miniappTradingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env.MINIAPP_TRADING_ENABLED?.trim().toLowerCase();
  return v === "1" || v === "true";
}

export function buildApp(opts: AppOptions): FastifyInstance {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: opts.trustProxy ?? false });
  const svc = opts.service;
  const knightNameService =
    opts.knightNames ??
    svc.knightNameService ??
    new KnightNameService({
      listAccountNames: () => svc.store.knightNames(),
      listOrderNames: (except) => opts.purchases?.reservedKnightNames(except) ?? Promise.resolve([]),
      now: opts.now,
    });
  svc.useKnightNames(knightNameService);
  opts.purchases?.useKnightNames(knightNameService);
  opts.claimCodes?.useKnightNames(knightNameService);
  const miniappTrading = opts.miniapp?.trading ?? miniappTradingEnabled();
  /** Replay of an accepted desk order so the same Idempotency-Key cannot fill twice. The terminal does not send the header. */
  const orderReplay = new Map<string, { status: number; body: unknown }>();
  type ReverseReplay = { status: number; body: unknown };
  const auth = opts.auth;
  const now = opts.now ?? Date.now;
  const rl = opts.rateLimits === false ? undefined : (opts.rateLimits ?? DEFAULT_RATE_LIMITS);
  const limiters = rl && {
    ip: new RateLimiter(rl.ip, now),
    wallet: new RateLimiter(rl.wallet, now),
    auth: new RateLimiter(rl.auth, now),
    orders: new RateLimiter(rl.orders, now),
  };
  const walletOf = new WeakMap<FastifyRequest, string>();
  if (opts.actions) registerActionLog(app, { store: opts.actions, walletOf: (req) => walletOf.get(req), now, onError: opts.onActionLogError });
  if (opts.adminToken !== undefined && opts.adminToken.length < MIN_ADMIN_TOKEN_LENGTH) {
    throw new Error(`GARUDA_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters`);
  }
  const adminDigest = opts.adminToken ? createHash("sha256").update(opts.adminToken).digest() : undefined;
  const adminWallets = new Set((opts.adminWallets ?? []).map((w) => w.trim()).filter(Boolean));
  const claimLimiter = new RateLimiter({ limit: 8, windowMs: 60_000 }, now);
  const sponsorLimiter = rl ? new RateLimiter({ limit: 6, windowMs: 60_000 }, now) : undefined;
  const sponsorIpLimiter = rl ? new RateLimiter({ limit: 20, windowMs: 60_000 }, now) : undefined;
  // /claim/confirm is polled while the user's knight mint lands: its own, looser limit.
  const claimConfirmLimiter = new RateLimiter({ limit: 40, windowMs: 60_000 }, now);
  const journeyLimiter = new RateLimiter(rl ? TRACK_LIMIT : { limit: Number.MAX_SAFE_INTEGER, windowMs: 60_000 }, now);
  const trackLimiter = new RateLimiter(rl ? TRACK_LIMIT : { limit: Number.MAX_SAFE_INTEGER, windowMs: 60_000 }, now);
  const funnelCache = new FunnelCache();

  const limit = (req: FastifyRequest, reply: { header(k: string, v: string | number): unknown }, l: RateLimiter | undefined, key: string, scope: string) => {
    if (!l) return;
    const d = l.check(key);
    reply.header("X-RateLimit-Limit", d.limit);
    reply.header("X-RateLimit-Remaining", d.remaining);
    if (!d.allowed) {
      const retry = Math.max(1, Math.ceil(d.resetMs / 1000));
      reply.header("Retry-After", retry);
      throw new ServiceError(429, "rate_limited", `Too many requests (${scope})`, { scope, retryAfterSeconds: retry });
    }
    void req;
  };

  const corsOk = (origin: string | undefined) => origin !== undefined && (opts.corsOrigins === "*" || (opts.corsOrigins ?? []).includes(origin));
  app.addHook("onRequest", async (req, reply) => {
    const origin = req.headers.origin;
    if (corsOk(origin)) {
      reply.header("Access-Control-Allow-Origin", opts.corsOrigins === "*" ? "*" : origin!);
      reply.header("Vary", "Origin");
      reply.header("Access-Control-Expose-Headers", "Retry-After, X-RateLimit-Limit, X-RateLimit-Remaining");
      if (req.method === "OPTIONS") {
        reply.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
        reply.header("Access-Control-Allow-Headers", "Authorization, Content-Type, Idempotency-Key, X-Garuda-Account");
        reply.header("Access-Control-Max-Age", 600);
        return reply.status(204).send();
      }
    }
  });

  app.addHook("onRequest", async (req, reply) => {
    const path = req.url.split("?")[0]!;
    if (path === "/health" || req.method === "OPTIONS") return;
    // Visit beacons have their own per-IP limit (and never fail loudly): they must not eat a visitor's API budget.
    if (path === "/track/pageview" || path === "/track/journey") return;
    limit(req, reply, limiters?.ip, req.ip, "ip");
    if (path.startsWith("/auth/")) limit(req, reply, limiters?.auth, req.ip, "auth");
    if (path.startsWith("/admin/")) limit(req, reply, limiters?.auth, `admin:${req.ip}`, "admin");
  });

  // Admin routes: invisible (404) unless a token is configured; otherwise one constant-time bearer check.
  app.addHook("preHandler", async (req) => {
    const path = req.url.split("?")[0]!;
    if (!path.startsWith("/admin/")) return;
    if (!adminDigest && adminWallets.size === 0) throw new ServiceError(404, "not_found", "Not found");
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : "";
    if (adminDigest && token) {
      const given = createHash("sha256").update(token).digest();
      if (timingSafeEqual(given, adminDigest)) return;
    }
    if (auth && token && adminWallets.size > 0) {
      const session = await auth.authenticate(token);
      if (session && adminWallets.has(session.wallet)) {
        walletOf.set(req, session.wallet);
        return;
      }
    }
    throw new ServiceError(401, "admin_unauthorized", "Admin token or an allowlisted wallet is required");
  });

  // Sign-in required on everything that touches an account; /health, /rules, /metrics and /auth/* stay public.
  app.addHook("preHandler", async (req, reply) => {
    if (!auth) return;
    const path = req.url.split("?")[0]!;
    const knightNamePublic = path === "/knights/suggest-name" || path === "/knights/name-available";
    const isAccountRoute = !knightNamePublic && (path === "/challenges" || path.startsWith("/challenges/") || path === "/purchases" || path.startsWith("/purchases/") || path === "/payouts" || path.startsWith("/payouts/") || path === "/knights" || path.startsWith("/knights/") || path === "/auth/me" || path === "/auth/logout" || path === "/claim/redeem" || path === "/claim/check" || path === "/claim/prepare" || path === "/claim/submit" || path === "/claim/confirm" || path === "/points" || path === "/account" || path.startsWith("/account/"));
    if (!isAccountRoute) return;
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
    const session = await auth.authenticate(token);
    if (!session) throw new ServiceError(401, "unauthorized", "Sign in first: Privy (POST /auth/privy) or wallet signature (POST /auth/nonce, then /auth/verify)");
    walletOf.set(req, session.wallet);
    limit(req, reply, limiters?.wallet, session.wallet, "wallet");
  });

  /** Ownership check on every :id route: 403 when the challenge belongs to another wallet. */
  const authorize = async (req: FastifyRequest, id: string, o: { rightsFollowKnight?: boolean } = {}) => {
    if (!auth) return;
    const owner = await svc.ownerOf(id); // 404 for unknown ids
    // Revive of a Wounded knight belongs to whoever holds the knight onchain now (the seller loses it).
    if (o.rightsFollowKnight) {
      if (await svc.canAct(id, walletOf.get(req))) return;
    } else if (owner && owner === walletOf.get(req)) return;
    throw new ServiceError(403, "not_owner", "This challenge belongs to another wallet");
  };

  /** Wallet for a purchase: the signed-in one, or the body's in open mode. */
  const buyer = (req: FastifyRequest, bodyWallet?: string): string => {
    if (auth) {
      const me = walletOf.get(req)!;
      if (bodyWallet && bodyWallet !== me) throw new ServiceError(403, "wallet_mismatch", "wallet does not match the signed-in wallet");
      return me;
    }
    if (!bodyWallet) throw new ServiceError(400, "wallet_required", "wallet is required");
    return bodyWallet;
  };
  const payouts = () => {
    if (!opts.payouts) throw new ServiceError(404, "payouts_disabled", "Payouts are not configured on this server");
    return opts.payouts;
  };
  const purchases = () => {
    if (!opts.purchases) throw new ServiceError(404, "payments_disabled", "USDC checkout is not configured on this server");
    return opts.purchases;
  };

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof ServiceError) {
      const d = err.detail as Record<string, unknown> | undefined;
      // Code failures carry only { reason } (docs/prd/used-code-notice.md); it is lifted to the top level. Other details (e.g. payouts) are unchanged.
      if (d && typeof d === "object" && Object.keys(d).length === 1 && typeof d.reason === "string" && err.code.startsWith("code_"))
        return reply.status(err.status).send({ error: err.code, message: err.message, reason: d.reason });
      return reply.status(err.status).send({ error: err.code, message: err.message, detail: err.detail });
    }
    if (err instanceof z.ZodError) {
      return reply.status(400).send({ error: "invalid_request", issues: err.issues });
    }
    const statusCode = (err as { statusCode?: number; code?: string }).statusCode;
    const code = (err as { code?: string }).code;
    if (_req.url.split("?")[0] === "/rpc" && statusCode && statusCode >= 400 && statusCode < 500) {
      // JSON-RPC shaped, and no echo of the body or of any parser detail.
      return reply.status(statusCode === 413 ? 413 : 400).send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: statusCode === 413 ? "Request too large" : "Invalid request" } });
    }
    if (statusCode === 415 || code === "FST_ERR_CTP_INVALID_MEDIA_TYPE") {
      return reply.status(415).send({ error: "unsupported_media_type", message: "Unsupported Media Type" });
    }
    app.log.error(err);
    return reply.status(500).send({ error: "internal_error", message: (err as Error).message });
  });

  app.get("/metrics", async () => opts.metrics?.() ?? {});

  if (opts.rpcProxy) {
    const proxy = opts.rpcProxy;
    app.post("/rpc", { bodyLimit: RPC_PROXY_MAX_BODY_BYTES }, async (req, reply) => {
      const out = await proxy.handle(req.body, req.ip);
      for (const [k, v] of Object.entries(out.headers ?? {})) reply.header(k, v);
      return reply.status(out.status).send(out.body);
    });
  }

  app.get("/health", async () => ({
    ...(await opts.health?.()),
    ...(opts.payouts ? { payouts: await opts.payouts.summary().catch(() => undefined) } : {}),
    ok: true,
    authRequired: Boolean(auth),
    privyAuth: Boolean(auth?.privy),
    ...(opts.privyAppId ? { privyAppId: opts.privyAppId } : {}),
    checkoutFeeSponsor: opts.checkoutFeeSponsor?.enabled
      ? { enabled: true, privy: opts.checkoutFeeSponsor.privy !== false, ...(opts.checkoutFeeSponsor.sponsor ? { feePayer: opts.checkoutFeeSponsor.sponsor.feePayer } : {}) }
      : { enabled: false },
    simulated: true,
    marketData: svc.market.name,
    marketDataReachable: await svc.market.ping(),
    // Phase 1 never routes orders, so the builder code is unused. Reported only as a configured flag.
    builderCodeConfigured: opts.builderCodeConfigured ?? Boolean(process.env.PHOENIX_BUILDER_CODE),
    // Phase 2 A-book routing to Phoenix: "disabled" unless ROUTING_ENABLED=true ("dry_run", "live", or "<mode>:halted").
    routing: opts.routing?.healthLabel() ?? "disabled",
    fundedLiveRouting: opts.fundedLive?.healthLabel() ?? "disabled",
    miniappTrading,
  }));

  app.get("/rules", async () => ({
    // The configured payout split and minimum, not the rulebook constant, so the UI shows what will actually be paid.
    common: { ...COMMON_RULES, profitSplit: svc.payoutPolicy.split, minPayoutUsd: svc.payoutPolicy.minUsd },
    payouts: { split: svc.payoutPolicy.split, minUsd: svc.payoutPolicy.minUsd, autoApproveUpToUsd: svc.payoutPolicy.autoMaxUsd, enabled: Boolean(opts.payouts) },
    tiers: TIERS,
    fees: PHOENIX_FEES,
    revive: REVIVE_RULES,
    pathToFunded: {
      targetCounts: "closed_balance",
      mustBeFlat: true,
      minTradingDays: COMMON_RULES.minTradingDays,
      bestDayMaxShare: COMMON_RULES.bestDayMaxShare,
      bestDayMaxShareByTier: Object.fromEntries(TIER_ORDER.map((tier) => [tier, bestDayMaxShareForTier(tier)])),
      claimRequired: true,
      riskReview: svc.fundedReview,
      riskReviewTarget: "about 1 business day",
      payoutWaitingPeriodDays: 0,
    },
    // Funded scaling (rulebook section 16): every tier open to buy; funded accounts level up on one flat rule.
    scaling: {
      tiersOpenToAll: true,
      levelUpProfitPct: SCALING_RULES.levelUpProfitPct,
      levelUpProfitBasis: "realized_since_last_level_up_including_paid_out",
      levelUpPayouts: SCALING_RULES.levelUpPayouts,
      appliedWhen: "flat",
      graduation: "Lv.3 of Squire, Knight or Paladin levels up into Lv.1 of the next tier",
      limitsResetToNewSize: true,
      profitSplit: svc.payoutPolicy.split,
      resetOnBreach: true,
      ascendedStepUsd: SCALING_RULES.ascendedStepUsd,
      ascendedMaxUsd: SCALING_RULES.ascendedMaxUsd,
      table: scalingTable(),
    },
    accountCaps: ACCOUNT_CAPS,
    circuitBreaker: CIRCUIT_BREAKER,
    leverageCapByClass: LEVERAGE_CAP_BY_CLASS,
    markets: WHITELIST.map((symbol) => ({ symbol, class: assetClass(symbol), maxLeverage: leverageCap(symbol), ...(assetClass(symbol) === "compute" || assetClass(symbol) === "pre_ipo" ? { evalOnly: true } : {}) })),
  }));

  // ------------------------------------------------------------ public market data (read-only)

  const marketCacheMs = opts.marketCacheMs ?? 750;
  const snapCache = new Map<string, { at: number; p: Promise<MarketSnapshot> }>();
  const marketSymbol = (raw: string): string => {
    const symbol = raw.trim().toUpperCase().replace(/-PERP$/, "").replace(/-USD$/, "").replace(/PERP$/, "");
    if (!(WHITELIST as readonly string[]).includes(symbol)) throw new ServiceError(404, "unknown_market", `${raw} is not a Garuda market`);
    return symbol;
  };
  const cachedSnapshot = (symbol: string): Promise<MarketSnapshot> => {
    const t = now();
    const hit = snapCache.get(symbol);
    if (hit && t - hit.at < marketCacheMs) return hit.p;
    const p = svc.market.snapshot(symbol);
    snapCache.set(symbol, { at: t, p });
    p.catch(() => snapCache.delete(symbol));
    return p;
  };

  /** Live book (top levels), mark and funding for one market: what the terminal draws. Public. */
  app.get<{ Params: { symbol: string }; Querystring: { depth?: string } }>("/markets/:symbol", async (req) => {
    const symbol = marketSymbol(req.params.symbol);
    const depth = Math.min(50, Math.max(1, Number(req.query.depth ?? 12) || 12));
    let snap: MarketSnapshot;
    try {
      snap = await cachedSnapshot(symbol);
    } catch (e) {
      throw new ServiceError(502, "market_unavailable", `No market data for ${symbol}: ${(e as Error).message}`);
    }
    const bestBid = snap.book.bids[0]?.[0];
    const bestAsk = snap.book.asks[0]?.[0];
    return {
      symbol,
      display: `${symbol}-PERP`,
      class: assetClassOf(symbol),
      maxLeverage: leverageCap(symbol),
      mark: snap.markPrice,
      bestBid,
      bestAsk,
      mid: bestBid !== undefined && bestAsk !== undefined ? (bestBid + bestAsk) / 2 : snap.markPrice,
      fundingRateHourly: snap.fundingRateHourly,
      tradable: snap.tradable,
      tradableReason: snap.tradableReason,
      source: snap.source,
      fetchedAt: snap.fetchedAt,
      slot: snap.slot,
      book: { bids: snap.book.bids.slice(0, depth), asks: snap.book.asks.slice(0, depth) },
    };
  });

  /** Public post lookup for /calledit: text, author and avatar from X's embed endpoint, plus the id-derived time. */
  const tweets = opts.tweets ?? new TweetLookup();
  app.get<{ Params: { id: string } }>("/social/tweets/:id", async (req, reply) => {
    const id = req.params.id;
    if (!/^\d{5,20}$/.test(id)) throw new ServiceError(400, "invalid_tweet_id", "id must be a numeric post id");
    reply.header("Cache-Control", "public, max-age=600");
    return tweets.get(id);
  });

  /** Post photos, served from the API so they load on every network and can be drawn onto the card canvas. */
  const media = opts.media ?? new MediaProxy();
  app.get<{ Querystring: { u?: string } }>("/social/media", async (req, reply) => {
    const u = String(req.query.u ?? "");
    const img = await media.get(u);
    if (!img) throw new ServiceError(404, "media_unavailable", "That image is not available");
    reply.header("Content-Type", img.type);
    reply.header("Cache-Control", "public, max-age=86400");
    reply.header("X-Content-Type-Options", "nosniff");
    reply.header("Access-Control-Allow-Origin", "*");
    reply.header("Cross-Origin-Resource-Policy", "cross-origin");
    return reply.send(img.body);
  });

  registerUploadRoutes(app, opts.uploads ?? new InMemoryUploadStore(), { now: opts.now });

  /** OHLCV for the chart. `source` says whether it is real Phoenix history or a synthetic offline stand-in. Public. */
  const candleHub = opts.candles ?? opts.trading?.candles ?? new CandleHub({ now });
  const echoesHistoryCache = new Map<string, { at: number; body: unknown }>();

  app.get<{ Params: { symbol: string }; Querystring: { tf?: string; limit?: string; deep?: string } }>("/markets/:symbol/candles", async (req) => {
    const symbol = marketSymbol(req.params.symbol);
    const tf = (req.query.tf ?? "1h") as CandleTimeframe;
    if (!(CANDLE_TIMEFRAMES as readonly string[]).includes(tf)) throw new ServiceError(400, "invalid_timeframe", `tf must be one of ${CANDLE_TIMEFRAMES.join(", ")}`);
    const deep = req.query.deep === "1" || req.query.deep === "true";
    if (deep) {
      const cacheKey = `${symbol}:${tf}`;
      const hit = echoesHistoryCache.get(cacheKey);
      if (hit && now() - hit.at < 60_000) return hit.body;
      const end = now();
      const start = Math.max(0, end - echoesLookbackMs(tf as Timeframe, end));
      let candles: { time: number; open: number; high: number; low: number; close: number; volume?: number }[] = [];
      let sources: string[] = [];
      let note: string | undefined;
      let attribution: string | undefined;
      try {
        const series = await candleHub.get(symbol, tf as Timeframe, start, end);
        candles = series.candles;
        sources = series.sources;
        note = series.note;
        attribution = series.attribution;
      } catch (e) {
        note = e instanceof Error ? e.message : "candle_hub_unavailable";
      }
      if (candles.length === 0 && svc.market.candles) {
        try {
          const fallback = await svc.market.candles(symbol, tf, echoesFallbackLimit(tf as Timeframe));
          if (fallback.candles.length > candles.length) {
            candles = fallback.candles;
            sources = [fallback.source];
            note = "Deep history was unavailable. Using market candles.";
          }
        } catch (e) {
          if (!candles.length) throw new ServiceError(502, "market_unavailable", `No candles for ${symbol}: ${(e as Error).message}`);
        }
      }
      const body = {
        symbol,
        timeframe: tf,
        source: sources.join("+") || "none",
        sources,
        candles,
        bars: candles.length,
        earliest: candles[0]?.time ?? null,
        latest: candles[candles.length - 1]?.time ?? null,
        note,
        attribution,
      };
      echoesHistoryCache.set(cacheKey, { at: now(), body });
      return body;
    }
    // 5m/15m stay at 1,000 bars. Hour/4h/day charts can ask for 2,000 so Echoes has room to match.
    const cap = tf === "1h" || tf === "4h" || tf === "1d" ? 2000 : 1000;
    const limit = Math.min(cap, Math.max(10, Number(req.query.limit ?? 120) || 120));
    if (!svc.market.candles) return { symbol, timeframe: tf, source: "none", candles: [] };
    try {
      const r = await svc.market.candles(symbol, tf, limit);
      return { symbol, timeframe: tf, source: r.source, candles: r.candles };
    } catch (e) {
      throw new ServiceError(502, "market_unavailable", `No candles for ${symbol}: ${(e as Error).message}`);
    }
  });

  /** Recent public trades (the tape). `source` says whether it is real Phoenix fills or a synthetic offline stand-in. Public. */
  const tradeCache = new Map<string, { at: number; body: unknown }>();
  app.get<{ Params: { symbol: string }; Querystring: { limit?: string } }>("/markets/:symbol/trades", async (req) => {
    const symbol = marketSymbol(req.params.symbol);
    const limit = Math.min(100, Math.max(5, Number(req.query.limit ?? 40) || 40));
    if (!svc.market.recentTrades) return { symbol, source: "none", trades: [] };
    const key = `${symbol}:${limit}`;
    const hit = tradeCache.get(key);
    if (hit && now() - hit.at < 1500) return hit.body;
    try {
      const r = await svc.market.recentTrades(symbol, limit);
      const body = { symbol, source: r.source, trades: r.trades };
      tradeCache.set(key, { at: now(), body });
      return body;
    } catch (e) {
      throw new ServiceError(502, "market_unavailable", `No trades for ${symbol}: ${(e as Error).message}`);
    }
  });

  app.post("/auth/nonce", async (req) => {
    if (!auth) throw new ServiceError(404, "auth_disabled");
    return auth.issueNonce(nonceBody.parse(req.body).wallet, typeof req.headers.origin === "string" ? req.headers.origin : undefined);
  });

  app.post("/auth/verify", async (req) => {
    if (!auth) throw new ServiceError(404, "auth_disabled");
    const body = verifyBody.parse(req.body);
    const session = await auth.verify(body);
    if (opts.referrals && body.ref) await opts.referrals.bind(session.wallet, body.ref, body.capturedAt);
    return session;
  });

  app.post("/auth/privy", async (req) => {
    if (!auth) throw new ServiceError(404, "auth_disabled");
    const body = privyBody.parse(req.body);
    const session = await auth.privySignIn(body);
    if (opts.referrals && body.ref) await opts.referrals.bind(session.wallet, body.ref, body.capturedAt);
    return session;
  });

  app.post("/auth/logout", async (req) => {
    await auth!.logout(req.headers.authorization!.slice(7).trim());
    return { ok: true };
  });

  app.get("/auth/me", async (req) => ({ wallet: walletOf.get(req) }));

  app.post("/challenges", async (req, reply) => {
    const body = createBody.parse(req.body);
    let wallet = body.wallet;
    if (auth) {
      // The account belongs to the signed-in wallet; a client cannot open accounts under someone else's address.
      const me = walletOf.get(req);
      if (wallet && wallet !== me) throw new ServiceError(403, "wallet_mismatch", "wallet does not match the signed-in wallet");
      wallet = me;
    }
    const state = await svc.create({ ...body, wallet, tier: body.tier as TierId, nftLevels: body.nftLevels as TierId[] | undefined });
    return reply.status(201).send(state);
  });

  app.get("/challenges", async (req) => ({ challenges: await svc.list(auth ? { wallet: walletOf.get(req) } : {}) }));

  app.get<{ Params: { id: string }; Querystring: { refresh?: string } }>("/challenges/:id", async (req) => {
    await authorize(req, req.params.id);
    return svc.getState(req.params.id, { refresh: req.query.refresh !== "false" });
  });

  app.get<{ Params: { id: string }; Querystring: { limit?: string } }>("/challenges/:id/combat-log", async (req) => {
    await authorize(req, req.params.id);
    return { entries: await svc.getCombatLog(req.params.id, Math.min(500, Number(req.query.limit ?? 100) || 100)) };
  });

  const refuseManualIfApiOnly = async (challengeId: string) => {
    if (opts.agents && (await opts.agents.isApiOnly(challengeId))) {
      throw new ServiceError(403, "competition_api_only", "This Pixel Knight is enrolled in the AI Agent Competition. Orders must come from the agent API or MCP, not the web terminal.");
    }
  };

  app.post<{ Params: { id: string } }>("/challenges/:id/orders", async (req, reply) => {
    await authorize(req, req.params.id);
    await refuseManualIfApiOnly(req.params.id);
    limit(req, reply, limiters?.orders, walletOf.get(req) ?? req.ip, "orders");
    const body = orderBody.parse(req.body);
    const idem = req.headers["idempotency-key"];
    const clientOrderId = (Array.isArray(idem) ? idem[0] : idem)?.trim();
    if (body.source === "miniapp") {
      const ch = await svc.store.get(req.params.id);
      if (!ch) throw new ServiceError(404, "not_found", "No challenge");
      if (ch.stage === "funded") {
        throw new ServiceError(403, "miniapp_funded_use_terminal", "Funded accounts trade on garuda.markets.");
      }
      if (!miniappTrading) throw new ServiceError(403, "miniapp_trading_off", "Trading in the mini app is off.");
    }
    const replayKey = clientOrderId ? `${req.params.id}\n${clientOrderId}` : "";
    if (replayKey) {
      const hit = orderReplay.get(replayKey);
      if (hit) return reply.status(hit.status).send(hit.body);
    }
    const order = {
      symbol: body.symbol,
      side: body.side,
      size: body.size,
      type: body.type,
      limitPrice: body.limitPrice,
      triggerPrice: body.triggerPrice,
      stopLoss: body.stopLoss,
      reduceOnly: body.reduceOnly,
      postOnly: body.postOnly,
      takeProfit: body.takeProfit,
    };
    const res = await svc.placeOrder(req.params.id, order, clientOrderId ? { clientOrderId } : {});
    const sent = { status: res.accepted ? 201 : 422, body: res };
    if (replayKey && res.accepted) {
      if (orderReplay.size > 500) orderReplay.clear();
      orderReplay.set(replayKey, sent);
    }
    return reply.status(sent.status).send(sent.body);
  });

  const reverseBody = z.object({ side: z.enum(["long", "short"]).optional() });
  const reverseReplay = new Map<string, ReverseReplay>();

  // Close the open position and open the opposite side at the same base size, in one locked request.
  app.post<{ Params: { id: string; market: string } }>("/challenges/:id/positions/:market/reverse", async (req, reply) => {
    await authorize(req, req.params.id);
    await refuseManualIfApiOnly(req.params.id);
    limit(req, reply, limiters?.orders, walletOf.get(req) ?? req.ip, "orders");
    const body = reverseBody.parse(req.body ?? {});
    const idem = req.headers["idempotency-key"];
    const clientKey = (Array.isArray(idem) ? idem[0] : idem)?.trim();
    const replayKey = clientKey ? `${req.params.id}\n${clientKey}` : "";
    if (replayKey) {
      const hit = reverseReplay.get(replayKey);
      if (hit) return reply.status(hit.status).send(hit.body);
    }
    const res = await svc.reversePosition(req.params.id, req.params.market, { side: body.side });
    const status = res.accepted ? 200 : res.reason === "position_changed" ? 409 : 422;
    const sent = { status, body: res };
    if (replayKey && res.accepted) {
      if (reverseReplay.size > 500) reverseReplay.clear();
      reverseReplay.set(replayKey, sent);
    }
    return reply.status(status).send(res);
  });

  app.delete<{ Params: { id: string; orderId: string } }>("/challenges/:id/orders/:orderId", async (req) => {
    await authorize(req, req.params.id);
    await refuseManualIfApiOnly(req.params.id);
    return { order: await svc.cancelOrder(req.params.id, req.params.orderId) };
  });

  // Bracket prices on a resting entry. The order itself is not replaced. Children appear when it fills.
  app.patch<{ Params: { id: string; orderId: string } }>("/challenges/:id/orders/:orderId/bracket", async (req, reply) => {
    await authorize(req, req.params.id);
    await refuseManualIfApiOnly(req.params.id);
    limit(req, reply, limiters?.orders, walletOf.get(req) ?? req.ip, "orders");
    const body = bracketBody.parse(req.body);
    const res = await svc.setOrderBracket(req.params.id, req.params.orderId, { takeProfit: body.takeProfit, stopLoss: body.stopLoss });
    return reply.status(res.accepted ? 200 : 422).send(res);
  });

  app.post<{ Params: { id: string } }>("/challenges/:id/tick", async (req) => {
    await authorize(req, req.params.id);
    return svc.getState(req.params.id);
  });

  app.get<{ Params: { id: string } }>("/challenges/:id/revive", async (req) => {
    await authorize(req, req.params.id, { rightsFollowKnight: true });
    return svc.reviveInfo(req.params.id);
  });

  app.post<{ Params: { id: string } }>("/challenges/:id/revive", async (req, reply) => {
    await authorize(req, req.params.id, { rightsFollowKnight: true });
    const key = req.headers["idempotency-key"];
    const res = await svc.revive(req.params.id, {
      idempotencyKey: typeof key === "string" && key.length > 0 ? key.slice(0, 120) : undefined,
      actorWallet: auth ? walletOf.get(req) : undefined,
    });
    return reply.status(res.replayed ? 200 : 201).send(res);
  });

  /** Path to Funded: claim the funded account on a passed challenge (then the risk review). */
  app.post<{ Params: { id: string } }>("/challenges/:id/claim", async (req, reply) => {
    await authorize(req, req.params.id);
    const state = await svc.claimFunded(req.params.id, { actorWallet: auth ? walletOf.get(req) : undefined });
    return reply.status(200).send(state);
  });

  app.post<{ Params: { id: string } }>("/challenges/:id/reactivate", async (req) => {
    await authorize(req, req.params.id);
    return svc.reactivate(req.params.id);
  });

  app.get<{ Params: { id: string } }>("/challenges/:id/payout-quote", async (req) => {
    await authorize(req, req.params.id);
    return svc.payoutQuote(req.params.id, auth ? walletOf.get(req) : undefined);
  });

  // ------------------------------------------------------------ M8: payouts

  /** Request a payout of the account's full profit to the signed-in wallet. Send an Idempotency-Key so a retry cannot pay twice. */
  app.post<{ Params: { id: string } }>("/challenges/:id/payouts", async (req, reply) => {
    await authorize(req, req.params.id);
    const key = req.headers["idempotency-key"];
    const res = await payouts().request(req.params.id, { actorWallet: auth ? walletOf.get(req) : undefined, idempotencyKey: Array.isArray(key) ? key[0] : key });
    return reply.status(res.replayed ? 200 : 201).send(res);
  });

  app.get<{ Params: { id: string } }>("/challenges/:id/payouts", async (req) => {
    await authorize(req, req.params.id);
    return { payouts: (await payouts().list({ challengeId: req.params.id })).map((p) => payoutView(p)) };
  });

  /** The signed-in wallet's payout history, newest first. */
  app.get<{ Querystring: { wallet?: string } }>("/payouts", async (req) => {
    const wallet = auth ? walletOf.get(req) : req.query.wallet;
    return { payouts: (await payouts().list(wallet ? { wallet } : {})).map((p) => payoutView(p)) };
  });

  app.get<{ Params: { id: string } }>("/payouts/:id", async (req) => {
    const p = await payouts().get(req.params.id);
    if (auth && p.wallet !== walletOf.get(req)) throw new ServiceError(403, "not_owner", "This payout belongs to another wallet");
    return payoutView(p);
  });

  // ------------------------------------------------------------ M8: payout admin (GARUDA_ADMIN_TOKEN)

  const actorOf = (req: FastifyRequest): string => {
    const h = req.headers["x-admin-actor"];
    const v = (Array.isArray(h) ? h[0] : h)?.trim().replace(/[^\w .@-]/g, "").slice(0, 64);
    return v || "admin";
  };

  app.get<{ Querystring: { status?: string; wallet?: string; challengeId?: string; limit?: string } }>("/admin/payouts", async (req) => {
    const status = req.query.status ? (req.query.status.split(",").map((x) => payoutStatusEnum.parse(x.trim())) as PayoutStatus[]) : undefined;
    const list = await payouts().list({ status, wallet: req.query.wallet, challengeId: req.query.challengeId, limit: Number(req.query.limit) || undefined });
    return { payouts: list, summary: await payouts().summary() };
  });

  app.get<{ Params: { id: string } }>("/admin/payouts/:id", async (req) => ({ payout: await payouts().get(req.params.id), events: await payouts().store.events(req.params.id) }));

  const adminResult = async (p: Payout) => ({ payout: p, events: await payouts().store.events(p.id) });

  app.post<{ Params: { id: string } }>("/admin/payouts/:id/approve", async (req) => adminResult(await payouts().approve(req.params.id, actorOf(req))));

  app.post<{ Params: { id: string } }>("/admin/payouts/:id/reject", async (req) => adminResult(await payouts().reject(req.params.id, rejectPayoutBody.parse(req.body ?? {}).reason, actorOf(req))));

  app.post<{ Params: { id: string } }>("/admin/payouts/:id/retry", async (req) => adminResult(await payouts().retryNow(req.params.id, actorOf(req))));

  // ------------------------------------------------------------ Path to Funded admin (GARUDA_ADMIN_TOKEN)
  // Graduation is a risk review. There is no identity check.

  app.get<{ Querystring: { status?: string } }>("/admin/claims", async (req) => {
    const st = claimStatusQuery.parse(req.query.status ?? undefined);
    return { claims: await svc.listClaims(st) };
  });

  app.post<{ Params: { id: string } }>("/admin/claims/:id/approve", async (req) => svc.reviewClaim(req.params.id, { decision: "approve", actor: actorOf(req) }));

  app.post<{ Params: { id: string } }>("/admin/claims/:id/reject", async (req) =>
    svc.reviewClaim(req.params.id, { decision: "reject", reason: rejectPayoutBody.parse(req.body ?? {}).reason, actor: actorOf(req) }),
  );

  const reviewBody = z.object({
    minReviewHours: z.number().min(0).max(720).optional(),
    reviewTargetText: z.string().trim().min(1).max(120).optional(),
    claimsPaused: z.boolean().optional(),
  });
  app.get("/admin/review-settings", async () => svc.reviewSettings());
  app.post("/admin/review-settings", async (req) => svc.setReviewSettings(reviewBody.parse(req.body ?? {})));

  /** Mint test USDC from the server's devnet mint authority. Refused when checkout is off. Capped at $10,000 per call. */
  app.post("/admin/devnet-usdc/airdrop", async (req) => {
    const faucet = opts.devnetFaucet;
    if (!faucet) throw new ServiceError(404, "payments_disabled", "Devnet USDC checkout is not configured on this server");
    const body = airdropBody.parse(req.body ?? {});
    if (!isSolanaAddress(body.wallet)) throw new ServiceError(400, "bad_wallet", "wallet must be a Solana address");
    try {
      const sent = await faucet.airdrop(body.wallet, usdToBaseUnits(body.amountUsd));
      return { cluster: "devnet" as const, mint: faucet.mint, wallet: body.wallet, amountUsd: body.amountUsd, tokenAccount: sent.tokenAccount };
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Airdrop failed";
      throw new ServiceError(409, "airdrop_failed", `Could not mint test USDC. The server key must be the mint authority (pnpm chain:setup). Circle devnet USDC cannot be minted here. ${msg}`.slice(0, 400));
    }
  });

  // ------------------------------------------------------------ Phase 2: Phoenix routing admin (GARUDA_ADMIN_TOKEN)

  const routing = () => opts.routing ?? (() => { throw new ServiceError(404, "not_found", "Not found"); })();
  app.get("/admin/routing", async () => routing().status());
  app.get<{ Querystring: { challengeId?: string; limit?: string } }>("/admin/routing/orders", async (req) => ({
    orders: await routing().listOrders({ challengeId: req.query.challengeId || undefined, limit: req.query.limit ? Number(req.query.limit) : undefined }),
  }));
  /** Select or deselect a FUNDED account for A-book routing (per-trader opt-in). Evaluation and demo accounts are refused. */
  app.put<{ Params: { challengeId: string } }>("/admin/routing/traders/:challengeId", async (req) => {
    const r = routing();
    const b = routingTraderBody.parse(req.body ?? {});
    const st = await svc.getState(req.params.challengeId, { refresh: false });
    if (b.enabled && (st.stage !== "funded" || st.demo || st.status !== "active")) {
      throw new ServiceError(409, "not_routable", "Only live, non-demo FUNDED accounts can be selected for routing");
    }
    return { trader: await r.setTrader(req.params.challengeId, { ...b, wallet: st.wallet }, actorOf(req)) };
  });
  app.post("/admin/routing/halt", async (req) => {
    await routing().haltRouting(actorOf(req));
    return routing().status();
  });
  app.post("/admin/routing/resume", async (req) => {
    try {
      await routing().resumeRouting(actorOf(req));
    } catch (e) {
      throw new ServiceError(409, "routing_disabled", e instanceof Error ? e.message : String(e));
    }
    return routing().status();
  });
  app.post("/admin/routing/flatten", async (req) => ({ closed: await routing().flatten(actorOf(req)) }));
  app.post("/admin/routing/reconcile", async () => ({ reconcile: await routing().reconcile() }));

  // ------------------------------------------------------------ Squire launch: sale state and tier waitlist

  if (opts.launch) {
    const launch = opts.launch;
    app.get("/launch", async (req, reply) => {
      // The body is the public sale for everyone. `testSlot` is added only for the signed-in allowlisted wallet.
      // Vary on Authorization so a shared cache cannot hand that wallet's response to anyone else. A wallet query
      // string is ignored: the flag follows the session, and the allowlist is never sent.
      reply.header("Vary", "Authorization");
      const squire = await launch.sale.status();
      const pixelKnight = launch.pixelKnight ? await launch.pixelKnight.status() : undefined;
      const header = req.headers.authorization;
      const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
      const session = auth && token ? await auth.authenticate(token).catch(() => undefined) : undefined;
      const testSlot = session && opts.purchases ? await opts.purchases.testSlotFor(session.wallet) : false;
      const body = { squire, ...(pixelKnight ? { pixelKnight } : {}), waitlist: launch.waitlist.tiers };
      if (!testSlot) return body;
      reply.header("Cache-Control", "private, no-store");
      return { ...body, squire: { ...squire, testSlot: true } };
    });
    app.post("/waitlist", async (req, reply) => {
      const body = waitlistBody.parse(req.body);
      // The signed-in wallet is attached when there is one. Signing in is not required to join.
      const header = req.headers.authorization;
      const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
      const session = auth && token ? await auth.authenticate(token).catch(() => undefined) : undefined;
      const out = await launch.waitlist.join({ tier: body.tier, email: body.email, wallet: session?.wallet, ip: req.ip });
      return reply.status(out.status === "joined" ? 201 : 200).send(out);
    });
    app.get("/purchases/blockhash", async () => {
      if (!launch.blockhash) throw new ServiceError(404, "payments_disabled", "Mainnet checkout is not configured on this server");
      return launch.blockhash();
    });
    app.get("/admin/launch", async () => ({
      squire: await launch.sale.status(),
      ...(launch.pixelKnight ? { pixelKnight: await launch.pixelKnight.status() } : {}),
      waitlist: await launch.waitlist.counts(),
      refundsDue: opts.purchases ? (await opts.purchases.refundsDue()).length : 0,
    }));
  }

  app.get("/admin/orders/refund-due", async () => ({ orders: await purchases().refundsDue() }));
  app.post<{ Params: { id: string } }>("/admin/orders/:id/refunded", async (req) => {
    const body = z.object({ signature: z.string().min(32).max(100) }).parse(req.body);
    return { order: await purchases().markRefunded(req.params.id, body.signature) };
  });

  // ------------------------------------------------------------ M4: USDC checkout

  app.post("/purchases/challenge", async (req, reply) => {
    const body = purchaseChallengeBody.parse(req.body);
    const wallet = buyer(req, body.wallet);
    // A code is a guessable secret: quotes that carry one share the claim-code rate limit with /claim/check.
    if (body.code) limit(req, reply, claimLimiter, "claim:" + wallet, "claim");
    return reply.status(201).send(await purchases().quoteChallenge({ wallet, tier: body.tier as TierId, knightAsset: body.knightAsset, knightName: body.knightName, quantity: body.quantity, code: body.code, usePoints: body.usePoints, points: body.points }));
  });

  /** How many accounts of a tier this wallet may still buy: min(per checkout, per-wallet limit minus what it holds). */
  app.get("/purchases/allowance", async (req) => {
    const q = z.object({ tier: tierEnum, wallet: z.string().min(1).max(64).optional() }).parse(req.query);
    const held = await purchases().accountsHeld(buyer(req, q.wallet), q.tier as TierId);
    const left = Math.max(0, MAX_ACCOUNTS_PER_WALLET_TIER - held);
    return { tier: q.tier, maxPerCheckout: MAX_ACCOUNTS_PER_CHECKOUT, perWallet: MAX_ACCOUNTS_PER_WALLET_TIER, held, left: Math.min(left, MAX_ACCOUNTS_PER_CHECKOUT) };
  });

  app.post("/purchases/revive", async (req, reply) => {
    const body = purchaseReviveBody.parse(req.body);
    return reply.status(201).send(await purchases().quoteRevive({ wallet: buyer(req, body.wallet), challengeId: body.challengeId }));
  });

  /** Garuda Points for the signed-in wallet: balance, holds, and the latest ledger rows. */
  app.get("/points", async (req) => {
    if (!opts.points) throw new ServiceError(404, "not_found", "Not found");
    return opts.points.view(buyer(req, (req.query as { wallet?: string }).wallet));
  });

  app.get("/purchases", async (req) => ({ orders: await purchases().list(buyer(req, (req.query as { wallet?: string }).wallet)) }));

  app.get<{ Params: { id: string } }>("/purchases/:id", async (req) => purchases().get(req.params.id, auth ? walletOf.get(req) : undefined));

  /** 200 fulfilled (or replayed), 202 transfer not visible yet (retry), 200 refunded / refund_pending with the reason in order.failure. */
  app.post<{ Params: { id: string } }>("/purchases/:id/confirm", async (req, reply) => {
    const body = confirmBody.parse(req.body);
    const out = await purchases().confirm(req.params.id, { signature: body.signature, wallet: auth ? walletOf.get(req) : undefined });
    return reply.status(out.status === "pending" ? 202 : 200).send(out);
  });

  /**
   * Cover the SOL fee on the exact checkout payment for a valid open order. Off unless the worker wired a fee sponsor
   * (`CHECKOUT_FEE_SPONSOR=true` plus a dedicated key). Never signs anything except that payment.
   */
  app.post<{ Params: { id: string } }>("/purchases/:id/sponsor", async (req, reply) => {
    const fee = opts.checkoutFeeSponsor;
    if (!fee?.enabled || !fee.sponsor) throw new ServiceError(404, "sponsor_disabled", "Checkout fee sponsorship is not configured on this server");
    const body = z.object({ transaction: z.string().min(80).max(4000), wallet: z.string().min(32).max(44).optional() }).strict().parse(req.body);
    const wallet = buyer(req, body.wallet);
    limit(req, reply, sponsorLimiter, "sponsor:" + wallet, "sponsor");
    limit(req, reply, sponsorIpLimiter, "sponsor-ip:" + req.ip, "sponsor");
    const quote = await purchases().openPayment(req.params.id, wallet);
    return fee.sponsor.sponsor({
      orderId: quote.orderId,
      wallet,
      transaction: body.transaction,
      expect: {
        wallet,
        mint: quote.mint,
        treasury: quote.treasury,
        amountBaseUnits: quote.amountBaseUnits,
        decimals: quote.decimals,
        reference: quote.reference,
        cluster: quote.cluster,
      },
    });
  });

  // --------------------------------------------------------------- M3: knights

  const knightNames = (): KnightNameService => knightNameService;

  app.get("/knights/suggest-name", async (req) => {
    const q = z.object({ holder: z.string().trim().min(1).max(80).optional() }).parse(req.query);
    return knightNames().suggest(q.holder || req.ip);
  });

  app.get("/knights/name-available", async (req) => {
    const q = z.object({ name: z.string().max(40), holder: z.string().trim().min(1).max(80).optional() }).parse(req.query);
    return knightNames().check(q.name, q.holder || req.ip);
  });

  app.get("/knights", async (req) => {
    if (!svc.knights) throw new ServiceError(404, "nft_disabled", "Knight NFTs are not configured on this server");
    return { knights: await svc.knights.listByOwner(buyer(req, (req.query as { wallet?: string }).wallet)) };
  });

  app.get<{ Params: { asset: string } }>("/knights/:asset", async (req) => {
    if (!svc.knights) throw new ServiceError(404, "nft_disabled", "Knight NFTs are not configured on this server");
    const k = await svc.knights.get(req.params.asset);
    if (!k || !k.genuine) throw new ServiceError(404, "knight_not_found", "No Garuda knight at that address");
    return k;
  });

  // Public, static: the metadata JSON and PNGs the onchain URIs point at. Devnet hosting; swap for a CDN later.
  if (opts.nft) {
    const nft = opts.nft;
    const dir = nft.artDir ?? DEFAULT_ART_DIR;
    app.get("/nft/collection.json", async () => collectionMetadata(nft.baseUrl));
    app.get<{ Params: { file: string } }>("/nft/metadata/:file", async (req) => {
      const tier = req.params.file.replace(/\.json$/, "");
      if (!isKnightTierName(tier) || !req.params.file.endsWith(".json")) throw new ServiceError(404, "not_found");
      return tierMetadata(nft.baseUrl, tier);
    });
    app.get<{ Params: { file: string } }>("/nft/images/:file", async (req, reply) => {
      const bytes = readArt(dir, req.params.file);
      if (!bytes) throw new ServiceError(404, "not_found");
      return reply.header("content-type", "image/png").header("cache-control", "public, max-age=3600").send(bytes);
    });
  }

  if (opts.early) registerEarlyRoutes(app, opts.early, now);

  registerVerifiableRoutes(app);

  const me = (req: FastifyRequest) => {
    const w = walletOf.get(req);
    if (!w) throw new ServiceError(401, "unauthorized", "Sign in first");
    return w;
  };

  const walletProfiles = new WalletProfileService(
    opts.walletProfiles ?? new MemoryWalletProfileStore(),
    now,
    opts.early ? { byWallet: (wallet) => opts.early!.store.byWallet(wallet) } : undefined,
  );
  const emailBody = z.object({ email: z.string().max(320).nullable() }).strict();
  app.get("/account/email", async (req, reply) => {
    reply.header("cache-control", "no-store");
    return walletProfiles.get(me(req));
  });
  app.put("/account/email", async (req) => {
    const body = emailBody.parse(req.body ?? {});
    return walletProfiles.save(me(req), body.email);
  });
  app.post("/account/email/dismiss", async (req) => walletProfiles.dismiss(me(req)));

  if (opts.traffic) {
    const traffic = opts.traffic;
    // The beacon sends JSON as text/plain (no CORS preflight), so a string body is expected; an object body is accepted too.
    app.post("/track/pageview", { bodyLimit: 4096 }, async (req, reply) => {
      try {
        const ip = clientIp(req.headers, req.ip);
        if (trackLimiter.check(ip).allowed) {
          const ua = req.headers["user-agent"];
          await traffic.record(req.body, ip, typeof ua === "string" ? ua : undefined);
        }
      } catch {
        /* tracking never fails a page */
      }
      return reply.status(204).send();
    });
    // Aggregates only: no wallets, no emails, no raw visitor ids. Admin auth comes from the /admin preHandler hook.
    const trafficQuery = z.object({ range: z.enum(Object.keys(TRAFFIC_RANGES) as [keyof typeof TRAFFIC_RANGES, ...(keyof typeof TRAFFIC_RANGES)[]]).default("7d") });
    app.get("/admin/traffic", async (req) => {
      const { range } = trafficQuery.parse(req.query ?? {});
      const sessions = auth ? await auth.store.walletActivity() : null;
      return traffic.report(range, sessions ? sessions.map((s) => s.firstSeen) : null);
    });
  }

  if (opts.journeys) {
    const journeys = opts.journeys;
    app.post("/track/journey", { bodyLimit: 32_768 }, async (req, reply) => {
      const ua = req.headers["user-agent"];
      if (journeyLimiter.check(clientIp(req.headers, req.ip)).allowed) await journeys.record(req.body, typeof ua === "string" ? ua : undefined);
      return reply.status(204).send();
    });
    const journeyQuery = z.object({ range: z.enum(Object.keys(TRAFFIC_RANGES) as [keyof typeof TRAFFIC_RANGES, ...(keyof typeof TRAFFIC_RANGES)[]]).default("7d") });
    app.get("/admin/journeys", async (req) => journeys.report(journeyQuery.parse(req.query ?? {}).range));
  }

  if (opts.integrity) {
    const integrity = opts.integrity;
    app.get("/admin/integrity", async () => ({ findings: await integrity.findings() }));
  }

  if (opts.referrals) {
    const ref = opts.referrals;
    app.post("/referrals/click", async (req) => {
      const body = referralClickBody.parse(req.body);
      return ref.click(body.code, body.visitorId);
    });
    app.get("/account/referral", async (req) => ref.dashboard(me(req)));
    app.post("/account/referral/code", async (req) => {
      const body = referralCodeBody.parse(req.body ?? {});
      const row = await ref.claimCode(me(req), body.code);
      return { code: row.code, createdAt: row.createdAt };
    });
    app.post("/account/referral/bind", async (req) => {
      const body = referralBindBody.parse(req.body);
      return ref.bind(me(req), body.code, body.capturedAt);
    });
    app.get("/admin/referrals", async () => ref.adminView());
    app.post("/admin/referrals/settings", async (req) => {
      const body = defaultRateBody.parse(req.body);
      return { defaultRateBps: await ref.setDefaultRate(body.defaultRateBps) };
    });
    app.post("/admin/affiliates", async (req) => {
      const body = grantBody.parse(req.body);
      return { affiliate: await ref.grantAffiliate(body.query, body.rateBps) };
    });
    // Wallet directory: every wallet that signed in, opened an account or holds a referral code, with a one-click affiliate action.
    app.get("/admin/wallets", async (req) => {
      const [sessions, accounts, codes, retired, rates, referred, standardRateBps] = await Promise.all([
        auth ? auth.store.walletActivity() : [],
        svc.store.summaries(),
        ref.store.listCodes(),
        ref.store.listRetired(),
        ref.store.listRates(),
        ref.store.referredCounts(),
        ref.defaultRate(),
      ]);
      const { account, ...query } = walletsQuery.parse(req.query ?? {});
      if (account !== undefined) {
        const owner = accounts.find((a) => a.id === account)?.wallet;
        if (!owner) throw new ServiceError(404, "not_found", "No account with that id, or it has no wallet");
        query.wallet = owner;
      }
      return listWallets({ sessions, accounts, codes, retired, rates, referred, standardRateBps }, query);
    });
    app.post<{ Params: { wallet: string } }>("/admin/wallets/:wallet/affiliate", async (req) => {
      const body = makeAffiliateBody.parse(req.body);
      return { affiliate: await ref.makeAffiliate(decodeURIComponent(req.params.wallet), body.rateBps, body.code) };
    });
    app.post<{ Params: { wallet: string } }>("/admin/wallets/:wallet/referral-code", async (req) => {
      const body = renameCodeBody.parse(req.body);
      return { code: await ref.renameCode(decodeURIComponent(req.params.wallet), body.code) };
    });
    app.post<{ Params: { wallet: string } }>("/admin/affiliates/:wallet/revoke", async (req) => ref.revokeAffiliate(decodeURIComponent(req.params.wallet)));
    app.post<{ Params: { wallet: string } }>("/admin/affiliates/:wallet/rate", async (req) => {
      const body = rateBody.parse(req.body);
      return { rate: await ref.setAffiliateRate(decodeURIComponent(req.params.wallet), body.rateBps) };
    });
    app.post<{ Params: { id: string } }>("/admin/commissions/:id/paid", async (req) => {
      const body = paidBody.parse(req.body);
      return { commission: await ref.markPaid(req.params.id, body.signature) };
    });
  }

  if (opts.trading) {
    const trading = opts.trading;
    app.get("/account/api-keys", async (req) => {
      const keys = (await trading.listKeys(me(req))).filter((k) => k.mode === "personal");
      return { keys };
    });
    app.post("/account/api-keys", async (req, reply) => {
      const body = personalKeyBody.parse(req.body);
      const made = await trading.createPersonalKey({ wallet: me(req), name: body.name, scopes: body.scopes });
      return reply.status(201).send({ ...made, secretShownOnce: true });
    });
    app.delete<{ Params: { id: string } }>("/account/api-keys/:id", async (req) => trading.revokeKey(req.params.id, me(req)));
  }

  if (opts.trading) registerTradingRoutes(app, { trading: opts.trading, auth, limits: opts.tradingLimits, now, chat: opts.chat });
  if (opts.agents) registerAgentRoutes(app, { agents: opts.agents, auth });

  const traders = opts.traders ?? new InMemoryTraderStore();
  registerFarcasterRoutes(app, {
    service: svc,
    payouts: opts.payouts,
    fundedLive: opts.fundedLive,
    traders,
    origin: opts.miniapp?.origin,
    now,
    auth: Boolean(auth),
    buyer,
    venueFills: opts.miniapp?.venueFills,
    notifications: opts.notifications,
  });

  const socialOrigin = miniappOrigin({ GARUDA_PUBLIC_URL: opts.miniapp?.origin });
  const social = new SocialService({
    store: opts.social?.store ?? new MemorySocialStore(),
    traders,
    challenges: (wallet) => svc.store.list(wallet === undefined ? {} : { wallet }),
    payouts: async () => (opts.payouts ? opts.payouts.list({}) : null),
    payout: async (id) => {
      if (!opts.payouts) return undefined;
      try {
        return await opts.payouts.get(id);
      } catch (e) {
        if (e instanceof ServiceError && e.status === 404) return undefined;
        throw e;
      }
    },
    venues: async (id) => (opts.miniapp?.venueFills ? opts.miniapp.venueFills(id) : opts.fundedLive ? opts.fundedLive.publicFills(id) : []),
    now,
    origin: socialOrigin,
    limits: opts.social?.limits,
  });
  registerSocialRoutes(app, {
    social,
    origin: socialOrigin,
    // Social reads are public; writes need a session. In open mode (no auth, dev and tests) the x-garuda-wallet header stands in.
    viewer: async (req) => {
      if (!auth) {
        const h = req.headers["x-garuda-wallet"];
        return typeof h === "string" && h.length > 0 ? h : undefined;
      }
      const header = req.headers.authorization;
      const token = header?.startsWith("Bearer ") ? header.slice(7).trim() : undefined;
      if (!token) return undefined;
      const session = await auth.authenticate(token).catch(() => undefined);
      return session?.wallet;
    },
  });

  return app;

  function registerVerifiableRoutes(app: FastifyInstance) {
    const liveLabel = () => opts.fundedLive?.healthLabel() ?? "disabled";
    const payoutRows = async () => (opts.payouts ? opts.payouts.list({}) : []);
    const reserve = async () => readReserveBalance({ address: opts.reserve?.address, mint: opts.reserve?.mint, rpcUrl: opts.reserve?.rpcUrl });

    app.get("/verify", async () => verifyDocument({ payouts: await payoutRows(), reserve: await reserve(), fundedLiveRouting: liveLabel() }));
    app.get("/verify/payouts.csv", async (_req, reply) => {
      const csv = payoutCsv((await payoutRows()).map((p) => publicPayout(p)));
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", "attachment; filename=garuda-payouts.csv").send(csv);
    });
    app.get("/stats", async () => {
      const rows = await svc.store.summaries();
      const fundedAccounts = rows.filter((r) => r.stage === "funded" && r.tier !== "demo" && r.status !== "wounded" && r.lifecycle !== "archived").length;
      return statsDocument({ payouts: await payoutRows(), fundedAccounts, fundedLiveRouting: liveLabel() });
    });
    app.get("/treasury", async () => readTreasuryBalance());
    app.get("/leaderboard", async () => ({ rows: leaderboard(await svc.store.list()) }));
    app.get<{ Params: { id: string } }>("/public/accounts/:id", async (req) => {
      const ch = await svc.store.get(req.params.id);
      if (!ch) throw new ServiceError(404, "not_found", "No public account");
      const fills = (await opts.fundedLive?.publicFills(ch.id)) ?? [];
      const view = publicAccount(ch, fills);
      if (!view) throw new ServiceError(404, "not_listed", "This account is not public");
      return view;
    });

    app.put<{ Params: { id: string } }>("/challenges/:id/listing", async (req) => {
      await authorize(req, req.params.id);
      const body = z.object({ listed: z.boolean(), showWallet: z.boolean().optional() }).parse(req.body ?? {});
      return svc.setListing(req.params.id, { listed: body.listed, showWallet: body.showWallet ?? false });
    });
    app.post<{ Params: { id: string; ceremonyId: string } }>("/challenges/:id/ceremonies/:ceremonyId/seen", async (req) => {
      await authorize(req, req.params.id);
      return svc.markCeremonySeen(req.params.id, req.params.ceremonyId);
    });

    app.get<{ Querystring: { code?: string } }>("/claim/lookup", async (req, reply) => {
      if (!opts.claimCodes) throw new ServiceError(404, "not_found", "Not found");
      limit(req, reply, claimLimiter, `claim:${req.ip}`, "claim");
      try {
        return await opts.claimCodes.lookup(req.query.code ?? "");
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });
    // Validate only, for the checkout "Have a code?" box. Same auth, rate limit and errors as redeem; writes nothing.
    app.post("/claim/check", async (req, reply) => {
      if (!opts.claimCodes) throw new ServiceError(404, "not_found", "Not found");
      const wallet = auth ? walletOf.get(req)! : (req.body as { wallet?: string }).wallet;
      if (!wallet) throw new ServiceError(400, "wallet_required", "Sign in first");
      limit(req, reply, claimLimiter, `claim:${wallet}`, "claim");
      const body = z.object({ code: z.string().min(1).max(32), tier: z.string().max(32).optional(), quantity: z.number().int().min(1).max(MAX_ACCOUNTS_PER_CHECKOUT).optional() }).parse(req.body ?? {});
      try {
        return await opts.claimCodes.check(body.code, wallet, body.tier, body.quantity);
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });

    app.post("/claim/redeem", async (req, reply) => {
      if (!opts.claimCodes) throw new ServiceError(404, "not_found", "Not found");
      const wallet = auth ? walletOf.get(req)! : (req.body as { wallet?: string }).wallet;
      if (!wallet) throw new ServiceError(400, "wallet_required", "Sign in first");
      limit(req, reply, claimLimiter, `claim:${wallet}`, "claim");
      const body = z.object({ code: z.string().min(4).max(32), knight: z.string().max(32).optional(), tier: z.string().max(32).optional() }).parse(req.body ?? {});
      try {
        const out = await opts.claimCodes.redeem(body.code, wallet, body.knight, body.tier);
        return reply.status(201).send(out);
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });

    // Free Squire with the knight (docs/prd/claim-knight-mint.md): prepare builds the mint the user signs and pays the fee for.
    app.post("/claim/prepare", async (req, reply) => {
      if (!opts.claimCodes) throw new ServiceError(404, "not_found", "Not found");
      const wallet = auth ? walletOf.get(req)! : (req.body as { wallet?: string }).wallet;
      if (!wallet) throw new ServiceError(400, "wallet_required", "Sign in first");
      limit(req, reply, claimLimiter, "claim:" + wallet, "claim");
      const body = z.object({ code: z.string().min(4).max(32), knight: z.string().max(32).optional(), tier: z.string().max(32).optional() }).parse(req.body ?? {});
      try {
        const out = await opts.claimCodes.prepareMint(body.code, wallet, body.knight, body.tier);
        return reply.status(out.status === "opened" ? 201 : 200).send(out);
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });
    // User signs first (docs/prd/claim-user-signs-first.md): the wallet signed the unsigned mint; the server checks it, co-signs, sends and opens.
    app.post("/claim/submit", async (req, reply) => {
      if (!opts.claimCodes) throw new ServiceError(404, "not_found", "Not found");
      const wallet = auth ? walletOf.get(req)! : (req.body as { wallet?: string }).wallet;
      if (!wallet) throw new ServiceError(400, "wallet_required", "Sign in first");
      limit(req, reply, claimLimiter, "claim:" + wallet, "claim");
      const body = z.object({ code: z.string().min(4).max(32), transaction: z.string().min(16).max(4096), ticket: z.string().min(8).max(128) }).parse(req.body ?? {});
      try {
        const out = await opts.claimCodes.submitMint(body.code, wallet, body.transaction, body.ticket);
        return reply.status(201).send(out);
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });
    app.post("/claim/confirm", async (req, reply) => {
      if (!opts.claimCodes) throw new ServiceError(404, "not_found", "Not found");
      const wallet = auth ? walletOf.get(req)! : (req.body as { wallet?: string }).wallet;
      if (!wallet) throw new ServiceError(400, "wallet_required", "Sign in first");
      limit(req, reply, claimConfirmLimiter, "claimconfirm:" + wallet, "claim");
      const body = z.object({ code: z.string().min(4).max(32), signature: z.string().max(120).optional() }).parse(req.body ?? {});
      try {
        const out = await opts.claimCodes.confirmMint(body.code, wallet);
        return reply.status(201).send(out);
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });

    const codes = () => opts.claimCodes ?? (() => { throw new ServiceError(404, "not_found", "Not found"); })();
    app.get("/admin/overview", async () => {
      const summaries = await svc.store.summaries();
      const payouts = await payoutRows();
      const paid = payouts.filter((p) => p.status === "paid");
      return {
        accountsByTier: accountsByTier(summaries),
        challenges: challengeCounts(summaries),
        codes: opts.claimCodes ? await opts.claimCodes.counts(now()) : { issued: 0, unused: 0, claimed: 0, expired: 0, revoked: 0 },
        payouts: { count: paid.length, totalUsd: Math.round(paid.reduce((s, p) => s + p.amountUsd, 0) * 100) / 100 },
        fundedLive: opts.fundedLive ? await opts.fundedLive.status() : { mode: "disabled", halted: false, markets: [], dailyPnlUsd: 0, exposureUsd: 0 },
      };
    });
    // Share stats: all-time simulated volume, trades and user counts for the /admin card. Counts only: no wallets, no emails.
    app.get("/admin/stats", async () => {
      const t = now();
      const [rollup, summaries, sessions, sale, claimRows] = await Promise.all([
        svc.store.tradeRollup({ sinceMs: dailySince(t), tzOffsetMs: SGT_OFFSET_MS }),
        svc.store.summaries(),
        auth ? auth.store.walletActivity() : null,
        opts.launch ? opts.launch.sale.status() : null,
        opts.claimCodes ? opts.claimCodes.list() : null,
      ]);
      return buildAdminStats({
        now: t,
        rollup,
        summaries,
        sessions,
        squiresSold: sale ? sale.sold : null,
        squiresClaimed: claimRows ? claimRows.filter((c) => c.kind === "free_squire").reduce((n, c) => n + c.claimers.length, 0) : null,
      });
    });
    // Trader funnel: visit → wallet → demo → free → paid. Aggregates only. Cached 30s. Admin auth from the hook above.
    const funnelQuery = z.object({
      range: z.enum(Object.keys(FUNNEL_RANGES) as [FunnelRange, ...FunnelRange[]]).default("30d"),
      device: z.enum(FUNNEL_DEVICES).default("all"),
    });
    app.get("/admin/funnel", async (req) => {
      const { range, device } = funnelQuery.parse(req.query ?? {});
      const t = now();
      const key = `${range}:${device}`;
      const cached = funnelCache.get(key, t);
      if (cached) return cached;
      const heatSince = (sgtDay(t) - 83) * 86_400_000 - SGT_OFFSET_MS;
      const viewSince = Math.min(funnelSince(t, range), heatSince);
      const [views, summaries, sessions, freeClaims, orders, estimates] = await Promise.all([
        opts.traffic ? opts.traffic.store.since(viewSince) : Promise.resolve(null),
        svc.store.summaries(),
        auth ? auth.store.walletActivity() : Promise.resolve(null),
        opts.claimCodes ? opts.claimCodes.usedFreeClaims() : Promise.resolve(null),
        opts.purchases ? opts.purchases.listAll() : Promise.resolve(null),
        opts.traffic?.store.history ? opts.traffic.store.history().catch(() => []) : Promise.resolve([]),
      ]);
      const doc = buildAdminFunnel({ now: t, range, device, views, summaries, freeClaims, orders, sessions, estimates });
      funnelCache.set(key, t, doc);
      return doc;
    });
    // Read-only account desk: which accounts are live, their rule usage, positions and trades. Admin auth only (the preHandler hook above).
    const claimCodeByChallenge = async (): Promise<Map<string, string>> => {
      const out = new Map<string, string>();
      if (!opts.claimCodes) return out;
      for (const c of await opts.claimCodes.list()) for (const k of c.claimers) out.set(k.challengeId, c.code);
      return out;
    };
    const accountsQuery = z.object({
      scope: z.enum(["live", "all"]).optional(),
      stage: z.enum(["evaluation", "funded"]).optional(),
      status: z.enum(["active", "passed", "wounded"]).optional(),
      tier: z.enum(["demo", "pixel_knight", "squire", "knight", "paladin", "ascended"]).optional(),
      sort: z.enum(SORT_KEYS).optional(),
      dir: z.enum(["asc", "desc"]).optional(),
      page: z.coerce.number().int().min(1).max(10_000).optional(),
      pageSize: z.coerce.number().int().min(1).max(100).optional(),
    });
    app.get("/admin/accounts", async (req) => listAccounts(svc, accountsQuery.parse(req.query ?? {}), await claimCodeByChallenge()));
    app.post<{ Params: { id: string } }>("/admin/challenges/:id/corrections", async (req) => {
      const body = correctionBody.parse(req.body ?? {});
      return svc.applyTradeCorrection(req.params.id, body);
    });
    app.get<{ Params: { id: string } }>("/admin/accounts/:id", async (req) => {
      const detail = await accountDetail(svc, req.params.id, (await claimCodeByChallenge()).get(req.params.id));
      if (!detail) throw new ServiceError(404, "not_found", "No account with that id");
      return detail;
    });
    // Arms lock-on-flat. Does not take a clock time, does not close positions, and does not move funds.
    app.post<{ Params: { id: string } }>("/admin/accounts/:id/lock-on-flat", async (req) => svc.armLockOnFlat(req.params.id));
    app.post("/admin/claim-codes", async (req, reply) => {
      const body = z
        .object({
          count: z.number().int().min(1).max(50).optional(),
          maxUses: z.number().int().min(1).max(1000).optional(),
          expiresAt: z.number().optional(),
          label: z.string().max(80).optional(),
          note: z.string().max(280).optional(),
          kind: z.enum(["free_squire", "usd_off", "pct_off"]).optional(),
          value: z.number().positive().max(10_000).optional(),
        })
        .parse(req.body ?? {});
      try {
        const created = await codes().generate({ ...body, actor: actorOf(req) });
        return reply.status(201).send({ codes: created });
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });
    app.get("/admin/claim-codes", async () => ({ codes: await codes().list() }));
    app.get("/admin/claim-codes.csv", async (_req, reply) => {
      const csv = await codes().csv();
      return reply.header("content-type", "text/csv; charset=utf-8").header("content-disposition", "attachment; filename=garuda-claim-codes.csv").send(csv);
    });
    app.post<{ Params: { code: string } }>("/admin/claim-codes/:code/revoke", async (req) => {
      try {
        return { code: await codes().revoke(req.params.code) };
      } catch (e) {
        if (e instanceof ClaimError) throw claimServiceError(e);
        throw e;
      }
    });
    app.get("/admin/funded-live", async () => (opts.fundedLive ? opts.fundedLive.status() : { mode: "disabled", halted: false, markets: [], dailyPnlUsd: 0, exposureUsd: 0 }));
    app.post("/admin/funded-live/halt", async (req) => {
      if (!opts.fundedLive) throw new ServiceError(404, "not_found", "Not found");
      await opts.fundedLive.halt(actorOf(req));
      return opts.fundedLive.status();
    });
    app.post("/admin/funded-live/resume", async (req) => {
      if (!opts.fundedLive) throw new ServiceError(404, "not_found", "Not found");
      try {
        await opts.fundedLive.resume(actorOf(req));
      } catch (e) {
        throw new ServiceError(409, "routing_disabled", e instanceof Error ? e.message : String(e));
      }
      return opts.fundedLive.status();
    });
    app.post("/admin/funded-live/flatten", async (req) => {
      if (!opts.fundedLive?.flatten) throw new ServiceError(404, "not_found", "Not found");
      return opts.fundedLive.flatten(actorOf(req));
    });
    app.post("/admin/funded-live/reconcile", async () => {
      if (!opts.fundedLive?.reconcile) throw new ServiceError(404, "not_found", "Not found");
      return { reconcile: await opts.fundedLive.reconcile() };
    });
    app.post<{ Params: { id: string } }>("/admin/funded-live/accounts/:id/halt", async (req) => {
      if (!opts.fundedLive?.haltAccount) throw new ServiceError(404, "not_found", "Not found");
      try {
        await opts.fundedLive.haltAccount(req.params.id, actorOf(req));
      } catch (e) {
        throw new ServiceError(404, "subaccount_missing", e instanceof Error ? e.message : String(e));
      }
      return opts.fundedLive.status();
    });
    app.post<{ Params: { id: string } }>("/admin/funded-live/accounts/:id/resume", async (req) => {
      if (!opts.fundedLive?.resumeAccount) throw new ServiceError(404, "not_found", "Not found");
      try {
        await opts.fundedLive.resumeAccount(req.params.id, actorOf(req));
      } catch (e) {
        throw new ServiceError(404, "subaccount_missing", e instanceof Error ? e.message : String(e));
      }
      return opts.fundedLive.status();
    });
    app.post<{ Params: { id: string } }>("/admin/funded-live/accounts/:id/activate", async (req) => {
      if (!opts.fundedLive?.activateAccount) throw new ServiceError(404, "not_found", "Not found");
      try {
        return { account: await opts.fundedLive.activateAccount(req.params.id, actorOf(req)), ...(await opts.fundedLive.status()) };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === "not_ready_to_activate") throw new ServiceError(409, "not_ready_to_activate", "This account is not ready to activate");
        if (msg === "deposit_not_confirmed") throw new ServiceError(409, "deposit_not_confirmed", "Activate is available after the deposit is confirmed");
        if (msg === "subaccount_missing") throw new ServiceError(404, "subaccount_missing", "No subaccount for this account");
        throw new ServiceError(409, "activate_failed", msg);
      }
    });
    app.post<{ Params: { id: string } }>("/admin/funded-live/accounts/:id/pause", async (req) => {
      if (!opts.fundedLive?.pauseAccount) throw new ServiceError(404, "not_found", "Not found");
      try {
        return { account: await opts.fundedLive.pauseAccount(req.params.id, actorOf(req)), ...(await opts.fundedLive.status()) };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === "not_active") throw new ServiceError(409, "not_active", "Only an active funded account can be paused");
        if (msg === "subaccount_missing") throw new ServiceError(404, "subaccount_missing", "No subaccount for this account");
        throw new ServiceError(409, "pause_failed", msg);
      }
    });
    app.post<{ Params: { id: string } }>("/admin/funded-live/accounts/:id/unpause", async (req) => {
      if (!opts.fundedLive?.unpauseAccount) throw new ServiceError(404, "not_found", "Not found");
      try {
        return { account: await opts.fundedLive.unpauseAccount(req.params.id, actorOf(req)), ...(await opts.fundedLive.status()) };
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        if (msg === "not_paused") throw new ServiceError(409, "not_paused", "This account is not paused");
        throw new ServiceError(409, "unpause_failed", msg);
      }
    });
    app.post<{ Params: { id: string } }>("/admin/funded-live/accounts/:id/fund", async (req) => {
      if (!opts.fundedLive?.fundAccount) throw new ServiceError(404, "not_found", "Not found");
      const result = await opts.fundedLive.fundAccount(req.params.id);
      return { fund: result, ...(await opts.fundedLive.status()) };
    });
  }
}

function assetClass(symbol: string) {
  return assetClassOf(symbol);
}

