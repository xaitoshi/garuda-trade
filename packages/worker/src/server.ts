/**
 * Garuda server: HTTP API and streaming risk worker in ONE process (they share the challenge cache, so a breach the
 * worker catches is what the next API read returns). Environment: see .env.example.
 */
import {
  AuthService,
  PrivyServerVerifier,
  ChallengeService,
  InMemoryAuthStore,
  InMemoryChallengeStore,
  InMemoryOrderStore,
  PaymentRequiredProvider,
  PgAuthStore,
  PgChallengeStore,
  VOLATILE_SAVE_MS,
  PgOrderStore,
  PgPayoutStore,
  InMemoryPayoutStore,
  PayoutService,
  PurchaseService,
  SolanaCheckoutFeeSponsor,
  checkoutFeeSponsorEnabled,
  loadFeePayerKeypair,
  buildApp,
  RpcProxy,
  type AuthStore,
  type ChallengeStore,
  type OrderStore,
  type PayoutStore,
  MIN_ADMIN_TOKEN_LENGTH,
  PgReviewSettingsStore,
  EarlyAccessService,
  InMemoryEarlyStore,
  PgEarlyStore,
  type EarlyStore,
  isSolanaAddress,
  InMemoryUploadStore,
  PgUploadStore,
  type UploadStore,
  MemoryTradingStore,
  PgTradingStore,
  MemoryAgentStore,
  PgAgentStore,
  AgentService,
  type AgentStore,
  MemoryChatStore,
  PgChatStore,
  ChatService,
  OpenRouterClient,
  chatConfigFromEnv,
  openRouterKey,
  type ChatStore,
  TradingService,
  TickRecorder,
  phoenixTickSource,
  recorderFromEnv,
  type TradingStore,
  InMemorySlotStore,
  PgSlotStore,
  InMemoryWaitlistStore,
  PgWaitlistStore,
  SquireSale,
  TierWaitlist,
  pixelKnightSaleConfig,
  saleConfigFromEnv,
  type SaleConfig,
  type SlotStore,
  type WaitlistStore,
  ReferralService,
  MemoryReferralStore,
  PgReferralStore,
  type ReferralStore,
  InMemoryTraderStore,
  PgTraderStore,
  MemorySocialStore,
  PgSocialStore,
  type SocialStore,
  MemoryWalletProfileStore,
  PgWalletProfileStore,
  type WalletProfileStore,
  type TraderStore,
  InMemoryNotificationStore,
  PgNotificationStore,
  type NotificationStore,
  miniappOrigin,
} from "@garuda/api";
import { CIRCLE_DEVNET_USDC_FAUCET, CIRCLE_DEVNET_USDC_MINT, DEFAULT_ART_DIR, DEVNET_SOL_FAUCET, HttpRpc, MetaplexCoreKnights, SolanaTreasuryPayout, SolanaUsdc, assertDevnetCluster, knightMintConfig, loadKeypairFile, resolveChainMode } from "@garuda/chain";
import { EarlyRpc, MAINNET_USDC_MINT, MetaplexEarlyMinter, assertEarlyCluster, keypairFromSecret, verifyUsdcPayment, type EarlyCluster } from "@garuda/chain";
import { MainnetUsdcReceiver, assertMainnetCluster, mainnetCheckoutConfig, saleConfigSafe } from "./launch-env.js";
import { openDb, pgLockSession, waitForLeadership, type Db, type Leadership } from "@garuda/db";
import { payoutPolicyFromEnv } from "@garuda/risk-engine";
import { CachedProvider, CompositeMarketDataProvider, PhoenixSdkProvider, PolymarketPerpsProvider, PollingFeed, ReplayProvider, StreamFirstProvider, isPolymarketEvalSymbol, loadRecordedPhoenixMarkets, loadRecordedPolymarketMarkets, type MarketDataProvider } from "@garuda/market-data";
import { InMemoryRoutingStore, PgRoutingStore, createRouterFromEnv, DevnetPhoenixVenue, InMemoryFundedLiveStore, PgFundedLiveStore, createFundedLiveFromEnv, safeLog, type PhoenixRouter, type RoutingStore, type FundedLiveRouter, type FundedLiveStore } from "@garuda/router";
import { ClaimCodeService, InMemoryClaimStore, PgClaimStore, type ClaimStore } from "@garuda/api";
import { InMemoryPointsStore, PgPointsStore, PointsService, type PointsStore } from "@garuda/api";
import { IntegrityService, PgActionStore, type ActionStore, InMemoryJourneyStore, InMemoryTrafficStore, JourneyService, PgJourneyStore, PgTrafficStore, TrafficService, type JourneyStore, type TrafficStore } from "@garuda/api";
import { Gate, Jobs, step } from "./handover.js";
import { RiskWorker } from "./worker.js";

const env = process.env;
const port = Number(env.PORT ?? 3000);
const authOff = env.GARUDA_AUTH === "off";

// Updates without downtime (docs/zero-downtime-deploy.md). With GARUDA_HANDOVER=1 a new server listens at once, builds
// everything, and holds the requests it gets until the old one has finished its work and let the lock go.
const handover = env.GARUDA_HANDOVER === "1" && Boolean(env.DATABASE_URL);
const gate = new Gate({ info: () => ({ jobs: jobs.busy, built, market: built ? market.name : undefined }) });
const jobs = new Jobs((name, e) => console.error(`[garuda] ${name}:`, safeLog(e instanceof Error ? e.message : String(e))));
let built = false;
const stopWaiting = new AbortController();
// Replaced below once there is something to shut down.
let shutdown: () => Promise<void> = async () => process.exit(0);
let stopping = false;
const stop = () => {
  if (stopping) return; // pm2 signals the whole process group, so the signal can come twice
  stopping = true;
  stopWaiting.abort();
  void shutdown().catch((e) => {
    console.error("[garuda] shutdown:", e instanceof Error ? e.message : e);
    process.exit(1);
  });
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
process.on("message", (m) => m === "shutdown" && stop()); // pm2 --shutdown-with-message, and systems without signals
// The deploy script sends this first: no new background job starts for a minute, so the handover itself is short.
if (handover && process.platform !== "win32") process.on("SIGUSR2", () => jobs.pause(60_000));

// Listen first: requests that come while this process starts (an update, or a restart after a crash) wait for it.
// HOST=127.0.0.1 behind a local reverse proxy (our own server); the default suits containers (Railway)
await gate.listen(port, env.HOST ?? "0.0.0.0");

// Privy sign-in (email -> embedded Solana wallet, or an external wallet through Privy). Off unless PRIVY_APP_ID is set.
// The owner supplies PRIVY_APP_ID and PRIVY_APP_SECRET from the Privy dashboard; nothing here has a default.
const privyAppId = env.PRIVY_APP_ID?.trim();
const privySecret = env.PRIVY_APP_SECRET?.trim();
if (Boolean(privyAppId) !== Boolean(privySecret)) {
  console.error("[garuda] set BOTH PRIVY_APP_ID and PRIVY_APP_SECRET (or neither, to run on wallet sign-in only)");
  process.exit(1);
}
const privy = privyAppId && privySecret ? new PrivyServerVerifier({ appId: privyAppId, appSecret: privySecret }) : undefined;

let phoenix: MarketDataProvider = new PhoenixSdkProvider();
if (!(await phoenix.ping())) {
  console.warn("[garuda] Phoenix unreachable, falling back to RECORDED books (replay). Prices will not move.");
  phoenix = new ReplayProvider(loadRecordedPhoenixMarkets());
}
let polymarket: MarketDataProvider = new PolymarketPerpsProvider();
if (!(await polymarket.ping())) {
  console.warn("[garuda] Polymarket Perps unreachable, falling back to RECORDED compute and Pre-IPO books. Those prices will not move.");
  polymarket = new ReplayProvider(loadRecordedPolymarketMarkets(), { name: "polymarket-replay" });
}
// Phoenix symbols stay on Phoenix; Compute and Pre-IPO route to Polymarket. One cache for worker + HTTP.
let market: MarketDataProvider = new CachedProvider(new CompositeMarketDataProvider({ phoenix, polymarket }));

let store: ChallengeStore = new InMemoryChallengeStore();
let authStore: AuthStore = new InMemoryAuthStore();
let orderStore: OrderStore = new InMemoryOrderStore();
let payoutStore: PayoutStore = new InMemoryPayoutStore();
let routingStore: RoutingStore = new InMemoryRoutingStore();
let fundedLiveStore: FundedLiveStore = new InMemoryFundedLiveStore();
let reviewStore: import("@garuda/api").ReviewSettingsStore | undefined;
let claimStore: ClaimStore = new InMemoryClaimStore();
let earlyStore: EarlyStore = new InMemoryEarlyStore();
let uploadStore: UploadStore = new InMemoryUploadStore();
let tradingStore: TradingStore = new MemoryTradingStore();
let agentStore: AgentStore = new MemoryAgentStore();
let chatStore: ChatStore = new MemoryChatStore();
let slotStore: SlotStore = new InMemorySlotStore();
let waitlistStore: WaitlistStore = new InMemoryWaitlistStore();
let referralStore: ReferralStore = new MemoryReferralStore();
let pointsStore: PointsStore = new InMemoryPointsStore();
let trafficStore: TrafficStore = new InMemoryTrafficStore();
let integrity: IntegrityService | undefined;
let actions: ActionStore | undefined;
let journeyStore: JourneyStore = new InMemoryJourneyStore();
let traderStore: TraderStore = new InMemoryTraderStore();
let notificationStore: NotificationStore = new InMemoryNotificationStore();
let socialStore: SocialStore = new MemorySocialStore();
let walletProfileStore: WalletProfileStore = new MemoryWalletProfileStore();
let storage = "memory (state is lost on restart: set DATABASE_URL)";
let closeDb: () => Promise<void> = async () => {};
let warmDb = async (): Promise<Db> => { throw new Error("no database"); };
if (env.DATABASE_URL) {
  const db = await openDb(env.DATABASE_URL);
  // per-tick fields (marks, funding clock, last equity) are written at most every 5s; ledger and status changes at once
  store = new PgChallengeStore(db, { volatileSaveMs: Number(env.GARUDA_VOLATILE_SAVE_MS ?? VOLATILE_SAVE_MS) });
  authStore = new PgAuthStore(db);
  orderStore = new PgOrderStore(db);
  payoutStore = new PgPayoutStore(db);
  routingStore = new PgRoutingStore(db);
  fundedLiveStore = new PgFundedLiveStore(db);
  reviewStore = new PgReviewSettingsStore(db);
  claimStore = new PgClaimStore(db);
  earlyStore = new PgEarlyStore(db);
  uploadStore = new PgUploadStore(db);
  tradingStore = new PgTradingStore(db);
  agentStore = new PgAgentStore(db);
  chatStore = new PgChatStore(db);
  slotStore = new PgSlotStore(db);
  waitlistStore = new PgWaitlistStore(db);
  referralStore = new PgReferralStore(db);
  pointsStore = new PgPointsStore(db);
  trafficStore = new PgTrafficStore(db);
  journeyStore = new PgJourneyStore(db);
  integrity = new IntegrityService(db);
  actions = new PgActionStore(db);
  traderStore = new PgTraderStore(db);
  notificationStore = new PgNotificationStore(db);
  socialStore = new PgSocialStore(db);
  walletProfileStore = new PgWalletProfileStore(db);
  closeDb = () => db.close();
  warmDb = async () => db;
  storage = "postgres";
}

// M3/M4: knight NFTs and USDC checkout on Solana DEVNET only. Off unless GARUDA_CHAIN=devnet.
// Any other value (including mainnet) refuses to start. A mainnet RPC URL or a non-devnet genesis hash also refuses.
let chainMode: ReturnType<typeof resolveChainMode>;
try {
  chainMode = resolveChainMode(env);
} catch (e) {
  console.error(`[garuda] ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
const chainOn = chainMode.on;
let knights: MetaplexCoreKnights | undefined;
let usdc: SolanaUsdc | undefined;
let payoutExecutor: SolanaTreasuryPayout | undefined;
const publicUrl = env.GARUDA_PUBLIC_URL ?? `http://localhost:${port}`;
if (chainMode.on) {
  const rpcUrl = chainMode.rpcUrl;
  const need = (k: string) => env[k] ?? (() => { throw new Error(`${k} is required when GARUDA_CHAIN=devnet (run scripts/chain-setup.ts)`); })();
  try {
    // GARUDA_CHAIN_ALLOW_LOCAL=1 skips the genesis check for a LOCAL validator on loopback (dry runs only). Mainnet URLs are already refused.
    if (!chainMode.skipGenesis) await assertDevnetCluster(new HttpRpc(rpcUrl));
    const authority = loadKeypairFile(env.GARUDA_KEYPAIR_PATH ?? ".keys/platform.json");
    knights = new MetaplexCoreKnights({ rpcUrl, authority, baseUrl: publicUrl, collection: need("GARUDA_KNIGHT_COLLECTION") });
    usdc = new SolanaUsdc({ rpcUrl, rpc: new HttpRpc(rpcUrl), mint: need("GARUDA_USDC_MINT"), treasury: authority });
    // M8 payouts: the treasury sends USDC from the platform key on devnet. "squads" (multisig proposals) is a stub that
    // is refused here until it is built, so a mainnet launch cannot silently run on a hot key.
    const executorKind = env.GARUDA_PAYOUT_EXECUTOR ?? "treasury-key";
    if (executorKind === "squads") throw new Error("GARUDA_PAYOUT_EXECUTOR=squads is not implemented yet (use treasury-key on devnet)");
    if (executorKind !== "treasury-key") throw new Error(`unknown GARUDA_PAYOUT_EXECUTOR "${executorKind}" (treasury-key)`);
    payoutExecutor = new SolanaTreasuryPayout({ rpcUrl, rpc: new HttpRpc(rpcUrl), mint: usdc.mint, treasury: authority });
  } catch (e) {
    console.error(`[garuda] refusing to start chain mode: ${e instanceof Error ? e.message : e}`);
    process.exit(1);
  }
}

// Payout policy: GARUDA_PAYOUT_SPLIT (default 0.8), GARUDA_PAYOUT_AUTO_MAX (default 500 USD). Invalid values stop the boot.
let payoutPolicy;
try {
  payoutPolicy = payoutPolicyFromEnv(env);
} catch (e) {
  console.error(`[garuda] ${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
// Garuda Beta Access (/early, docs/early-mint.md). Waitlist only unless EARLY_MINT_ENABLED=true. When enabled it runs on
// EARLY_CLUSTER (default mainnet-beta): buyers pay EARLY_PRICE_USD in USDC to EARLY_TREASURY and the mint authority
// (EARLY_MINT_KEYPAIR) mints a Metaplex Core asset into EARLY_COLLECTION. No supply cap: one per wallet and per email. Any missing or wrong setting keeps it OFF.
const earlyCluster: EarlyCluster = env.EARLY_CLUSTER === "devnet" ? "devnet" : "mainnet-beta";
const earlyBase = {
  store: earlyStore,
  priceUsd: Number(env.EARLY_PRICE_USD ?? 1.69),
  cluster: earlyCluster,
  imageUrl: env.EARLY_IMAGE_URL ?? "https://garuda.markets/early/garuda-beta-access.png",
  metadataUri: env.EARLY_METADATA_URI ?? "https://garuda.markets/early/metadata.json",
  log: (m: string) => console.log(m),
};
// Owner's treasury for the $1.69 USDC proceeds (its USDC associated token account receives them; the buyer's transaction
// creates that account idempotently if it is missing). Receive-only: the server never holds this wallet's key.
const DEFAULT_EARLY_TREASURY = "CCezKqU697kanduvFk8GPwD484DGtKH46tfV9o7T2xKq";
const earlyTreasury = (env.EARLY_MINT_TREASURY ?? env.EARLY_TREASURY ?? DEFAULT_EARLY_TREASURY).trim();
if (!isSolanaAddress(earlyTreasury)) {
  console.error(`[garuda-early] EARLY_MINT_TREASURY "${earlyTreasury}" is not a valid Solana address`);
  process.exit(1);
}
let early: EarlyAccessService;
let earlyLabel = "waitlist";
try {
  if (env.EARLY_MINT_ENABLED !== "true") throw Object.assign(new Error("EARLY_MINT_ENABLED is not true"), { quiet: true });
  const need = (k: string) => env[k]?.trim() || (() => { throw new Error(`${k} is required when EARLY_MINT_ENABLED=true`); })();
  const rpcUrl = need("EARLY_RPC_URL");
  const rpc = new EarlyRpc(rpcUrl);
  await assertEarlyCluster(rpc, earlyCluster);
  const secret = JSON.parse(need("EARLY_MINT_KEYPAIR")) as number[];
  if (!Array.isArray(secret) || secret.length !== 64) throw new Error("EARLY_MINT_KEYPAIR must be a 64-byte JSON array (Solana CLI keypair file contents)");
  const usdcMint = env.EARLY_USDC_MINT?.trim() || (earlyCluster === "mainnet-beta" ? MAINNET_USDC_MINT : need("EARLY_USDC_MINT"));
  const treasury = earlyTreasury;
  const authority = keypairFromSecret(Uint8Array.from(secret));
  const minter = new MetaplexEarlyMinter({ rpcUrl, cluster: earlyCluster, authority, collection: need("EARLY_COLLECTION"), metadataUri: earlyBase.metadataUri, soulbound: env.EARLY_SOULBOUND !== "false" });
  early = new EarlyAccessService({ ...earlyBase, enabled: true, minter, payment: { mint: usdcMint, treasury, verify: (i) => verifyUsdcPayment(rpc, { mint: usdcMint, treasury }, i) } });
  earlyLabel = `minting on ${earlyCluster} $${earlyBase.priceUsd} no cap`;
} catch (e) {
  if (!(e as { quiet?: boolean }).quiet) console.error(`[garuda-early] minting config rejected, /early stays waitlist only: ${e instanceof Error ? e.message : e}`);
  early = new EarlyAccessService({ ...earlyBase, enabled: false });
}

// Squire launch: mainnet USDC checkout for Squire only, capped by SQUIRE_SALE_CAP (UI uses SQUIRE_DISPLAY_CAP), opening at SQUIRE_SALE_OPENS_AT.
// OFF unless CHECKOUT_MAINNET=true (exact) AND GARUDA_PAYMENT_RECEIVER is a valid address AND the RPC reports mainnet.
// Receive-only: the server holds no key for the receiver and never sends funds. A bad setting keeps checkout off.
const saleConfig: SaleConfig = saleConfigSafe(env, saleConfigFromEnv);
let mainnetUsdc: MainnetUsdcReceiver | undefined;
const mainnetCfg = mainnetCheckoutConfig(env);
if (mainnetCfg.on) {
  try {
    const rpc = new EarlyRpc(mainnetCfg.rpcUrl);
    await assertMainnetCluster(rpc);
    mainnetUsdc = new MainnetUsdcReceiver({ rpc, receiver: mainnetCfg.receiver });
    if (mainnetCfg.publicRpc) console.warn("[garuda-checkout] CHECKOUT_RPC_URL is not set: using the public mainnet RPC (rate limited). Set a paid RPC for launch.");
  } catch (e) {
    console.error(`[garuda-checkout] mainnet checkout config rejected, checkout stays OFF: ${e instanceof Error ? e.message : e}`);
    mainnetUsdc = undefined;
  }
} else if ((env.CHECKOUT_MAINNET ?? "").trim() === "true") {
  console.error(`[garuda-checkout] mainnet checkout stays OFF: ${mainnetCfg.reason}`);
}

// Mainnet knight mint. Separate from GARUDA_CHAIN (that switch stays devnet-only and is not loosened here).
// Off unless KNIGHT_MINT_ENABLED=true AND mainnet checkout started. A bad setting keeps minting off and checkout up.
// The mint runs after the account is opened; a mint error never refunds the buyer.
let mainnetKnights: MetaplexCoreKnights | undefined;
const knightMintRequested = (env.KNIGHT_MINT_ENABLED ?? "").trim() === "true";
if (knightMintRequested && chainOn) {
  console.error("[garuda-knights] KNIGHT_MINT_ENABLED is set but GARUDA_CHAIN is on; mainnet knight mint stays off");
} else if (knightMintRequested && !mainnetUsdc) {
  console.error("[garuda-knights] mainnet mint stays OFF: mainnet checkout is off");
} else if (knightMintRequested && mainnetUsdc) {
  const mintCfg = knightMintConfig(env);
  if (!mintCfg.on) {
    console.error(`[garuda-knights] mainnet mint stays OFF: ${mintCfg.reason}`);
  } else {
    try {
      await assertMainnetCluster(new HttpRpc(mintCfg.rpcUrl, undefined, { allowMainnet: true }));
      const authority = loadKeypairFile(mintCfg.keypairPath);
      mainnetKnights = new MetaplexCoreKnights({
        rpcUrl: mintCfg.rpcUrl,
        authority,
        baseUrl: publicUrl,
        collection: mintCfg.collection,
        allowMainnet: true,
      });
      console.log(`[garuda-knights] mainnet mint on, collection ${mainnetKnights.collection}`);
    } catch (e) {
      console.error(`[garuda-knights] mainnet mint config rejected, minting stays OFF: ${e instanceof Error ? e.message : e}`);
      mainnetKnights = undefined;
    }
  }
}
// Browser checkout RPC proxy (POST /rpc): only with mainnet checkout ON and a paid CHECKOUT_RPC_URL. CHECKOUT_RPC_PROXY=0 turns it off.
const rpcProxy =
  mainnetUsdc && mainnetCfg.on && !mainnetCfg.publicRpc && (env.CHECKOUT_RPC_PROXY ?? "").trim() !== "0" ? new RpcProxy({ url: mainnetCfg.rpcUrl }) : undefined;
console.log(`[garuda-checkout] browser rpc proxy ${rpcProxy ? "ON" : "off"}`);
const squireSale = new SquireSale(saleConfig, slotStore, Boolean(mainnetUsdc));
const pixelKnightSale = new SquireSale(pixelKnightSaleConfig(saleConfig), slotStore, Boolean(mainnetUsdc));
const tierWaitlist = new TierWaitlist(waitlistStore, saleConfig.waitlistTiers);

// Admin API (approve, reject and retry payouts). Off (routes answer 404) unless GARUDA_ADMIN_TOKEN is set.
const adminToken = env.GARUDA_ADMIN_TOKEN?.trim() || undefined;
if (adminToken && adminToken.length < MIN_ADMIN_TOKEN_LENGTH) {
  console.error(`[garuda] GARUDA_ADMIN_TOKEN must be at least ${MIN_ADMIN_TOKEN_LENGTH} characters (openssl rand -hex 32)`);
  process.exit(1);
}

// Phase 2 Phoenix routing (packages/router, docs/phoenix-routing.md). OFF unless ROUTING_ENABLED=true; DRY_RUN by default
// once enabled. Bound late because the router reads books through the service and the service feeds it fills.
let router: PhoenixRouter | undefined;
const liveHolder: { current?: FundedLiveRouter } = {};

// Garuda Points (docs/prd/points.md): 10% back on paid challenge orders, a pass + funded bonus, spend at checkout.
const points = new PointsService(pointsStore);
const service = new ChallengeService({
  onMilestone: (m) => points.creditMilestone(m).then(() => undefined),
  fundedLive: () => liveHolder.current,
  // A live funded fill is already the Phoenix order. Do not also copy it through the A-book router.
  onFills: (ev) => {
    if (liveHolder.current?.mode === "live" && ev.stage === "funded" && !ev.demo) return;
    router?.onFills(ev);
  },
  // Path to Funded: the risk review is a manual ops step unless set to "auto" (dev only). There is no identity check.
  fundedReview: env.GARUDA_FUNDED_REVIEW === "auto" ? "auto" : "manual",
  ...(reviewStore ? { reviewSettings: reviewStore } : {}),
  market,
  store,
  payoutPolicy,
  requireWalletForDemo: !authOff,
  ...(knights ? { knights, requirePayment: true, payments: new PaymentRequiredProvider() } : {}),
  // GARUDA_REQUIRE_PAYMENT=1: paid tiers and revives stay closed (402) even with the chain off, so a server whose
  // chain is not set up yet never hands them out free. Demo accounts still open.
  ...(!knights && env.GARUDA_REQUIRE_PAYMENT === "1" ? { requirePayment: true, payments: new PaymentRequiredProvider() } : {}),
  // Mainnet checkout on: paid tiers only ever open through a verified payment, whatever GARUDA_REQUIRE_PAYMENT says.
  ...(!knights && mainnetUsdc ? { requirePayment: true, payments: new PaymentRequiredProvider() } : {}),
  // Mainnet knights: the account is saved first (deferKnightMint). PurchaseService mints after, best effort.
  ...(mainnetKnights ? { knights: mainnetKnights, deferKnightMint: true, requirePayment: true, payments: new PaymentRequiredProvider() } : {}),
});
try {
  router = await createRouterFromEnv(env, {
    store: routingStore,
    log: (m) => console.log(`[garuda-router] ${m}`),
    traderBook: async (id) => {
      const st = await service.getState(id, { refresh: false }).catch(() => undefined);
      if (!st) return undefined;
      return {
        stage: st.stage,
        demo: st.demo,
        wallet: st.wallet,
        status: st.status,
        positions: Object.fromEntries(st.positions.map((p) => [p.symbol, { size: p.side === "long" ? p.size : -p.size, markPrice: p.markPrice }])),
      };
    },
  });
} catch (e) {
  // A bad routing config must not take the API down: report it and run with routing off.
  console.error(`[garuda-router] routing config rejected, routing stays OFF: ${e instanceof Error ? e.message : e}`);
  router = undefined;
}

try {
  liveHolder.current = await createFundedLiveFromEnv(env, {
    store: fundedLiveStore,
    log: (m) => console.log(`[funded-live] ${m}`),
    openVenue: async (cfg, secret) => {
      const builderAuthority = env.PHOENIX_BUILDER_AUTHORITY?.trim();
      return DevnetPhoenixVenue.create({
        apiUrl: cfg.apiUrl!,
        rpcUrl: cfg.rpcUrl ?? (cfg.cluster === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com"),
        firmAuthority: env.FUNDED_FIRM_AUTHORITY?.trim() || "",
        delegateSecret: secret,
        priorityMicroLamports: cfg.priorityMicroLamports,
        allowMainnet: cfg.allowMainnet,
        crossAccount: cfg.accountMode !== "subaccount",
        ...(builderAuthority ? { builder: { authority: builderAuthority, pdaIndex: Number(env.PHOENIX_BUILDER_PDA_INDEX ?? 0), subaccountIndex: Number(env.PHOENIX_BUILDER_SUBACCOUNT_INDEX ?? 0) } } : {}),
      });
    },
    openPreview: async (cfg) => {
      const authority = env.FUNDED_FIRM_AUTHORITY?.trim() || "";
      if (!authority) throw new Error("FUNDED_FIRM_AUTHORITY is not set");
      const builderAuthority = env.PHOENIX_BUILDER_AUTHORITY?.trim();
      return DevnetPhoenixVenue.create({
        apiUrl: cfg.apiUrl!,
        rpcUrl: cfg.rpcUrl ?? (cfg.cluster === "mainnet" ? "https://api.mainnet-beta.solana.com" : "https://api.devnet.solana.com"),
        firmAuthority: authority,
        allowMainnet: cfg.allowMainnet,
        previewOnly: true,
        crossAccount: cfg.accountMode !== "subaccount",
        ...(builderAuthority ? { builder: { authority: builderAuthority, pdaIndex: Number(env.PHOENIX_BUILDER_PDA_INDEX ?? 0), subaccountIndex: Number(env.PHOENIX_BUILDER_SUBACCOUNT_INDEX ?? 0) } } : {}),
      });
    },
    traderPositions: () => service.fundedPositions(),
  });
} catch (e) {
  console.error(`[funded-live] config rejected, funded routing stays OFF: ${safeLog(e instanceof Error ? e.message : String(e))}`);
  liveHolder.current = undefined;
}
// Free Squire codes mint the knight in a transaction the user signs and pays the fee for (docs/prd/claim-knight-mint.md).
const claimKnights = mainnetKnights ?? knights;
const claimCodes = new ClaimCodeService(claimStore, service, Date.now, claimKnights ? { knights: claimKnights, cluster: mainnetKnights ? "mainnet-beta" : "devnet" } : {});
const payouts = payoutExecutor ? new PayoutService({ service, executor: payoutExecutor, store: payoutStore, ...(integrity ? { review: (id, wallet) => integrity!.reasons(id, wallet) } : {}) }) : undefined;
const referrals = new ReferralService({ store: referralStore });
const onFulfilled = async (o: { id: string; wallet: string; kind: string; amountUsd: number }) => {
  try {
    await referrals.recordPurchase({ orderId: o.id, wallet: o.wallet, kind: o.kind, amountUsd: o.amountUsd });
  } catch (e) {
    console.error("[garuda-referrals] commission was not recorded:", e instanceof Error ? e.message : e);
  }
};
const purchases = usdc
  ? new PurchaseService({ service, usdc, store: orderStore, onFulfilled, claimCodes, points })
  : mainnetUsdc
    ? new PurchaseService({ service, usdc: mainnetUsdc, store: orderStore, mainnet: { sale: squireSale, pixelKnight: pixelKnightSale }, onFulfilled, claimCodes, points, ...(mainnetKnights ? { bestEffortKnightMint: true } : {}) })
    : undefined;
// Checkout SOL fee cover. OFF unless CHECKOUT_FEE_SPONSOR=true. Privy sponsor:true is preferred on the client.
// The server fee payer is a dedicated key, never the treasury/platform/receiver. A bad key keeps the server path off.
let checkoutFeeSponsor: { enabled: boolean; privy: boolean; sponsor?: SolanaCheckoutFeeSponsor } | undefined;
if (checkoutFeeSponsorEnabled(env) && purchases) {
  checkoutFeeSponsor = { enabled: true, privy: true };
  try {
    const feeKey = loadFeePayerKeypair(env);
    if (feeKey) {
      const forbidden = [usdc?.treasury, mainnetUsdc?.treasury, env.GARUDA_PAYMENT_RECEIVER?.trim()].filter((x): x is string => Boolean(x));
      try {
        const platform = loadKeypairFile(env.GARUDA_KEYPAIR_PATH ?? ".keys/platform.json");
        forbidden.push(String(platform.publicKey));
      } catch {
        /* platform key may be absent on mainnet receive-only checkout */
      }
      const rpcUrl = mainnetUsdc
        ? (env.CHECKOUT_RPC_URL?.trim() || "https://api.mainnet-beta.solana.com")
        : (env.GARUDA_SOLANA_RPC_URL?.trim() || "https://api.devnet.solana.com");
      checkoutFeeSponsor.sponsor = new SolanaCheckoutFeeSponsor({
        keypair: feeKey,
        rpcUrl,
        cluster: purchases.cluster,
        forbiddenPayers: forbidden,
      });
      console.log(`[garuda-checkout] fee sponsor on | server fee payer ${checkoutFeeSponsor.sponsor.feePayer} | cluster ${purchases.cluster}`);
    } else {
      console.log("[garuda-checkout] fee sponsor on | Privy sponsor:true only (no CHECKOUT_FEE_PAYER_KEYPAIR)");
    }
  } catch (e) {
    console.error(`[garuda-checkout] server fee payer rejected, Privy sponsorship can still run: ${e instanceof Error ? e.message : e}`);
  }
} else if (checkoutFeeSponsorEnabled(env) && !purchases) {
  console.error("[garuda-checkout] CHECKOUT_FEE_SPONSOR is true but checkout is off; fee sponsorship stays off");
}
// One shared Squire count: free claims take slots from the same cap as paid checkout, and close with it.
squireSale.useClaims(claimCodes);
claimCodes.useCapacity({ squireLeft: async () => (await squireSale.status()).left });
const devnetFaucet = usdc ? { mint: usdc.mint, airdrop: (wallet: string, amountBaseUnits: bigint) => usdc!.airdropTest(wallet, amountBaseUnits) } : undefined;

// Points bonuses a crash dropped between a pass (or an approved claim) and its credit. Idempotent per challenge and step.
const reconcilePoints = () =>
  service
    .milestones()
    .then((ms) => points.reconcileMilestones(ms))
    .then((n) => { if (n) console.log("[garuda-points] reconcile credited " + n + " bonuses"); })
    .catch((e) => console.error("[garuda-points] reconcile failed:", e instanceof Error ? e.message : e));

// The worker reads Phoenix books straight from the WebSocket stream (no rate limit, so it can poll often) and falls
// back to the shared cache only when the stream book is stale or rejected, and for Polymarket symbols.
const streamed = phoenix instanceof PhoenixSdkProvider && env.PHOENIX_STREAM !== "off";
const workerMarket: MarketDataProvider = streamed
  ? new StreamFirstProvider({ stream: phoenix as PhoenixSdkProvider, fallback: market, isStreamSymbol: (s) => !isPolymarketEvalSymbol(s) })
  : market;
const pollMs = streamed ? Number(env.GARUDA_STREAM_POLL_MS ?? 250) : Number(env.GARUDA_POLL_MS ?? 1000);
console.log(`[garuda] risk feed: ${workerMarket.name}, every ${pollMs}ms`);
const feed = new PollingFeed({ provider: workerMarket, intervalMs: pollMs });
const worker = new RiskWorker({
  service,
  feed,
  staleAfterMs: Number(env.GARUDA_STALE_FEED_MS ?? 10_000),
  onError: (err, ctx) => console.error(`[garuda-worker] ${ctx}:`, err instanceof Error ? err.message : err),
  onResults: (snap, results) => {
    for (const r of results) if (r.events.length) console.log(`[garuda-worker] ${snap.symbol} ${r.challengeId} ${r.events.map((e) => e.type).join(",")}`);
  },
});

const trading = new TradingService({ store: tradingStore, market, challenges: service, env });
const agents = new AgentService(agentStore, trading, service, Date.now, env.GARUDA_PUBLIC_URL ?? "https://garuda.markets");
trading.onKeyUsed = (key) => agents.markKeyUsed(key);
// Sandbox strategy chat. Without OPENROUTER_API_KEY the chat stays off and /sandbox shows 'coming soon'.
const chatConfig = chatConfigFromEnv(env);
const chatKey = openRouterKey(env);
const chat = new ChatService({
  trading,
  store: chatStore,
  config: chatConfig,
  llm: chatKey ? new OpenRouterClient(chatKey, chatConfig, { referer: env.GARUDA_PUBLIC_URL ? new URL(env.GARUDA_PUBLIC_URL).origin : undefined }) : undefined,
});
console.log(`[garuda] sandbox chat ${chat.enabled() ? `on (${chatConfig.model})` : "off (no provider key)"}`);
const tape = recorderFromEnv(env);
let recorder: TickRecorder | undefined;
if (tape.enabled) {
  recorder = new TickRecorder({
    store: tradingStore,
    symbols: tape.symbols,
    source: phoenixTickSource(env.PHOENIX_API_URL),
    retentionMs: tape.retentionMs,
    maxRows: tape.maxRows,
  });
}

const app = buildApp({
  trading,
  agents,
  chat,
  referrals,
  traffic: new TrafficService({ store: trafficStore, secret: env.GARUDA_TRAFFIC_SECRET }),
  journeys: new JourneyService({ store: journeyStore, traffic: trafficStore }),
  ...(integrity ? { integrity } : {}),
  ...(actions ? { actions, onActionLogError: (e: unknown) => console.error("[action-log]", e instanceof Error ? e.message : e) } : {}),
  traders: traderStore,
  notifications: notificationStore,
  social: { store: socialStore },
  walletProfiles: walletProfileStore,
  miniapp: { origin: miniappOrigin(env, `http://localhost:${port}`) },
  service,
  purchases,
  launch: { sale: squireSale, pixelKnight: pixelKnightSale, waitlist: tierWaitlist, blockhash: mainnetUsdc ? () => mainnetUsdc!.latestBlockhash() : undefined },
  rpcProxy,
  devnetFaucet,
  payouts,
  adminToken,
  adminWallets: (env.GARUDA_ADMIN_WALLETS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  claimCodes,
  points,
  fundedLive: liveHolder.current,
  reserve: {
    address: env.GARUDA_RESERVE_ADDRESS?.trim() || undefined,
    mint: env.GARUDA_RESERVE_MINT?.trim() || undefined,
    rpcUrl: env.GARUDA_RESERVE_RPC_URL?.trim() || undefined,
  },
  nft: knights || mainnetKnights ? { baseUrl: publicUrl, artDir: env.GARUDA_ART_DIR ?? DEFAULT_ART_DIR } : undefined,
  logger: true,
  routing: router,
  early,
  uploads: uploadStore,
  builderCodeConfigured: Boolean(env.PHOENIX_BUILDER_CODE),
  auth: authOff ? undefined : new AuthService({ store: authStore, domain: env.GARUDA_AUTH_DOMAIN ?? "garuda", allowedOrigins: env.GARUDA_CORS_ORIGIN === "*" ? "*" : (env.GARUDA_CORS_ORIGIN ?? "").split(",").map((o) => o.trim()).filter(Boolean), privy }),
  privyAppId: privyAppId || undefined,
  checkoutFeeSponsor,
  trustProxy: env.GARUDA_TRUST_PROXY === "1",
  corsOrigins: env.GARUDA_CORS_ORIGIN === "*" ? "*" : env.GARUDA_CORS_ORIGIN?.split(",").map((o) => o.trim()).filter(Boolean),
  health: () => ({
    storage,
    worker: worker.metrics().running,
    market: market.name,
    early: earlyLabel,
    chain: chainOn ? { cluster: "devnet", collection: knights!.collection, usdcMint: usdc!.mint, treasury: usdc!.treasury, solFaucet: DEVNET_SOL_FAUCET, usdcFaucet: usdc!.mint === CIRCLE_DEVNET_USDC_MINT ? CIRCLE_DEVNET_USDC_FAUCET : null, dirtyKnights: service.dirtyKnightIds().length } : "off",
    sandbox: { recorder: tape.enabled, coingecko: Boolean(env.COINGECKO_API_KEY?.trim()) },
  }),
  metrics: () => worker.metrics(),
});

await app.ready();

// What everyone opens first is always ready: the reachability shown by /health, and the charts of the main markets.
const keepReady = () => Promise.allSettled([market.ping(), ...["SOL", "BTC", "ETH"].flatMap((s) => (["5m", "15m", "1h"] as const).map((tf) => market.candles?.(s, tf, 200)))]);

// Load what the first orders need (the market list, the books of the markets in play) before the old server is asked
// to stop. A throwaway service reads the accounts only to learn which markets those are.
if (handover) {
  const look = new ChallengeService({ market, store: new PgChallengeStore(await warmDb()) });
  await look.warm().catch((e) => console.error("[garuda] warm-up:", e instanceof Error ? e.message : e));
  const symbols = [...new Set(["BTC", "ETH", "SOL", ...look.activeSymbols()])];
  for (let left = 10; left > 0; left--) {
    const got = await Promise.allSettled([market.listMarkets(), ...symbols.map((s) => workerMarket.snapshot(s))]);
    if (got.every((g) => g.status === "fulfilled")) break;
    if (left === 1) console.warn(`[garuda] warm-up: ${got.filter((g) => g.status === "rejected").length} of ${got.length} requests still fail`);
    else await new Promise((r) => setTimeout(r, 1_000));
  }
  await Promise.race([keepReady(), new Promise((r) => setTimeout(r, 10_000))]);
}
built = true;

let leadership: Leadership | undefined;
const say = (m: string) => console.log(`[garuda] ${m}`);
shutdown = async () => {
  const t0 = Date.now();
  // Answers under way finish first, with everything still running behind them.
  const cut = await gate.drain(25_000);
  if (Date.now() - t0 > 500) say(`shutdown: answers took ${Date.now() - t0} ms`);
  if (cut) say(`shutdown: ${cut} requests were cut off`);
  await Promise.all([step("recorder", 3_000, () => recorder?.close(), say), step("jobs", 20_000, () => jobs.stop(), say), step("worker", 10_000, () => worker.stop(), say)]);
  await step("payouts", 10_000, () => payouts?.idle(), say);
  await step("router", 10_000, () => router?.stop(), say);
  await step("app", 3_000, () => app.close(), say);
  await new Promise((r) => setTimeout(r, 150)); // log lines and points written without waiting
  await step("database", 5_000, closeDb, say);
  // The very last thing: from here the next server owns the accounts.
  await step("lock", 2_000, () => leadership?.release(), say);
  say(`stopped in ${Date.now() - t0} ms`);
  process.exit(0);
};

if (handover) {
  say(`standby on :${port}, waiting to take over`);
  leadership = await waitForLeadership({
    open: () => pgLockSession(env.DATABASE_URL!),
    signal: stopWaiting.signal,
    log: say,
    onLost: (reason) => {
      // Two servers must never both write accounts: leave at once without saving anything.
      console.error(`[garuda] no longer the leader (${reason}), leaving`);
      process.exit(1);
    },
  }).catch((e) => {
    if (stopping) return undefined;
    throw e;
  });
  if (stopping) await new Promise(() => {}); // the signal came during the wait: shutdown ends the process
  // The old server may have changed these since they were read during the build.
  await liveHolder.current?.reload();
  await router?.init();
}
const tookOver = Date.now();

if (env.GARUDA_WORKER !== "off") await worker.start();
gate.open((req, res) => app.routing(req, res));
say(`answering requests, ${Date.now() - tookOver} ms after taking over`);

// Background work starts only here: exactly one server does it.
if (router && router.mode !== "disabled") router.start();
if (liveHolder.current?.mode === "live" || liveHolder.current?.mode === "dry_run") {
  const ms = Number(env.FUNDED_LIVE_RECONCILE_MS ?? 60_000);
  if (Number.isFinite(ms) && ms > 0) jobs.every(ms, "funded reconcile", () => service.closeLeftovers().then(() => liveHolder.current?.reconcile()));
}
void jobs.run("points reconcile", reconcilePoints);
jobs.every(60_000, "keep ready", keepReady);
jobs.every(Number(env.GARUDA_POINTS_RECONCILE_MS ?? 600_000), "points reconcile", reconcilePoints);
// Heal anything an RPC outage left half done: knights whose onchain state lags, paid orders not fulfilled, refunds owed.
const reconcileEveryMs = Number(env.GARUDA_RECONCILE_MS ?? 30_000);
if (chainOn) {
  const run = async () => {
    try {
      const k = await service.reconcileKnights();
      const p = await purchases!.reconcile();
      if (k.synced || k.failed || p.fulfilled || p.refunded || p.stillOwed) console.log(`[garuda-chain] reconcile knights ${JSON.stringify(k)} orders ${JSON.stringify(p)}`);
      const o = await payouts!.reconcile();
      if (o.paid || o.failed) console.log(`[garuda-chain] reconcile payouts ${JSON.stringify(o)}`);
    } catch (e) {
      console.error("[garuda-chain] reconcile failed:", e instanceof Error ? e.message : e);
    }
  };
  // Resume payouts a crash or an RPC outage left half done: finishes debits, resolves "sending" by chain lookup.
  void jobs.run("startup payouts", () => payouts!.reconcile().then((o) => console.log(`[garuda-chain] startup payout reconcile ${JSON.stringify(o)}`), (e) => console.error("[garuda-chain] startup payout reconcile failed:", e instanceof Error ? e.message : e)));
  void jobs.run("startup sync", () => service.reconcileKnights({ all: true }));
  jobs.every(reconcileEveryMs, "chain reconcile", run);
} else if (mainnetUsdc && purchases) {
  // Mainnet: finish paid orders, pick up payments the browser did not report, expire stale quotes (frees their slot).
  // When knight mint is on, also retry mints that failed and sync knight state (the devnet loop does the same sync).
  const run = async () => {
    try {
      const p = await purchases.reconcile();
      if (mainnetKnights) {
        const m = await purchases.retryKnightMints();
        const k = await service.reconcileKnights();
        if (p.fulfilled || p.stillOwed || p.expired || p.late || m.minted || m.failed || m.pending || m.linked || k.synced || k.failed) {
          console.log(`[garuda-checkout] reconcile ${JSON.stringify({ ...p, knightMints: m, knightSync: k })}`);
        }
      } else if (p.fulfilled || p.stillOwed || p.expired || p.late) console.log(`[garuda-checkout] reconcile ${JSON.stringify(p)}`);
    } catch (e) {
      console.error("[garuda-checkout] reconcile failed:", e instanceof Error ? e.message : e);
    }
  };
  jobs.every(Number(env.CHECKOUT_RECONCILE_MS ?? 20_000), "checkout reconcile", run);
  if (mainnetKnights) {
    void jobs.run("startup mint retry", () => purchases.retryKnightMints());
    void jobs.run("startup sync", () => service.reconcileKnights({ all: true }));
  }
}

if (recorder) {
  await recorder.start();
  console.log(`[garuda] sandbox recorder on: ${tape.symbols.join(",")}`);
}
const sale0 = await squireSale.status().catch(() => undefined);
console.log(
  `[garuda-checkout] mainnet ${mainnetUsdc ? "ON" : "off"} | squire cap ${saleConfig.cap} display ${saleConfig.displayCap} opens ${new Date(saleConfig.opensAt).toISOString()} override ${saleConfig.override} test wallets ${saleConfig.testWallets.size} | state ${sale0?.state ?? "?"} left ${sale0?.left ?? "?"} | pixel knight cap ${pixelKnightSale.config.cap} | waitlist ${saleConfig.waitlistTiers.join(",") || "none"}`,
);
console.log(
  `[garuda] listening on :${port} | market ${market.name} | storage ${storage} | auth ${authOff ? "OFF (dev only)" : privy ? "Privy (email + wallets) and wallet signature" : "wallet signature"} | worker ${env.GARUDA_WORKER === "off" ? "off" : `polling every ${env.GARUDA_POLL_MS ?? 1000}ms`} | payouts ${payouts ? `${payoutExecutor!.name} split ${payoutPolicy.split} auto<=$${payoutPolicy.autoMaxUsd}${adminToken ? " admin on" : " admin OFF"}` : "off"} | chain ${chainOn ? "solana DEVNET (knights + USDC)" : "off"} | early ${earlyLabel} | routing ${router?.healthLabel() ?? "disabled"}${router?.modeReason && router.mode === "disabled" && router.config.enabled ? ` (${router.modeReason})` : ""} | SIMULATED accounts`,
);
