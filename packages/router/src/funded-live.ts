import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { FUNDED_LIVE_MARKETS } from "@garuda/rules";
import { phoenixSubaccountAddress } from "./subaccount-address.js";

/** Collateral may be this many dollars under the account size and still count as deposited. */
export const DEPOSIT_TOLERANCE_USD = 1;
/** Phoenix isolated subaccounts are one byte. Index 0 is the treasury. */
export const MAX_ISOLATED_SUBACCOUNT = 255;
const PUBLIC_MAINNET_RPC = "https://api.mainnet-beta.solana.com";

export type FundedLiveMode = "disabled" | "dry_run" | "live";
export type FundedCluster = "devnet" | "mainnet";
/** `main` trades the firm's cross account (subaccount 0). `subaccount` keeps one isolated child per funded account. */
export type FundedAccountMode = "main" | "subaccount";
export type FundedSubaccountStatus = "awaiting_registration" | "awaiting_deposit" | "deposit_confirmed" | "awaiting_activation" | "funded" | "paused";

export interface FundedLiveConfig {
  enabled: boolean;
  /** Default true. Live sends need this false. */
  dryRun: boolean;
  /**
   * Ignored. USDC is never moved by this process. A set flag logs one warning.
   * Kept so an old environment file does not change the parser.
   */
  fundingEnabled: boolean;
  /** Platform pubkey. Used only to derive the admin deposit address. Never logged. */
  authority?: string;
  /** Mainnet URLs and perp-api.phoenix.trade. Default false. Exact string `true`. */
  allowMainnet: boolean;
  /** Env kill switch. Resume is refused while this is set. */
  killSwitch: boolean;
  /**
   * Reconcile may send a reduce-only order that cuts excess venue exposure.
   * Default false. Exact string `true` only. Never adds exposure.
   */
  autoCorrect: boolean;
  /** Default `main`. `subaccount` is the isolated-child path. */
  accountMode: FundedAccountMode;
  cluster: FundedCluster;
  markets: string[];
  maxOrderNotionalUsd: number;
  maxAccountNotionalUsd: number;
  maxGlobalNotionalUsd: number;
  maxLeverage: number;
  maxAccountDailyLossUsd: number;
  maxGlobalDailyLossUsd: number;
  maxSlippageBps: number;
  /** Priority fee per compute unit on each order. 0 sends none. */
  priorityMicroLamports: number;
  retries: number;
  apiUrl?: string;
  rpcUrl?: string;
}

export interface FundedLiveOrder {
  challengeId: string;
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  size: number;
  reduceOnly: boolean;
  refPrice: number;
  /** Signed position before this order. */
  positionSize: number;
  type?: "market" | "limit";
  limitPrice?: number;
  /** Funded account size. Used for the leverage cap once the row exists. */
  accountSizeUsd?: number;
  /**
   * Market IOC price cap. When set on a market order, this replaces the slippage band.
   * Triggered limits use the trader's limit so the send cannot fill through it.
   */
  priceLimit?: number;
  /** Which gateway path built this order. Logged only. Not a secret. */
  source?: "place" | "trigger" | "breach" | "archive" | "daily_lock" | "flatten" | "correct";
}

export interface FundedLiveFill {
  ok: true;
  price: number;
  size: number;
  signature?: string;
  subaccountIndex: number;
  liquidity: "taker";
}

export interface FundedLiveReject {
  ok: false;
  reason: string;
}

export interface VenueOrder {
  clientOrderId: string;
  symbol: string;
  side: "buy" | "sell";
  size: number;
  limitPrice: number;
  reduceOnly: boolean;
  subaccountIndex: number;
  collateralUsd: number;
  orderType: "market" | "limit";
}

export interface VenueSubaccount {
  subaccountIndex: number;
  collateralUsd?: number;
  positions: Record<string, number>;
}

export interface FundedVenue {
  readonly name: string;
  /**
   * Size 0 means nothing filled. Price 0 with a size means the price could not be read.
   * A retryable VenueError promises that nothing landed. Any other error may hide a fill.
   */
  place(order: VenueOrder): Promise<{ signature: string; price: number; size: number; fee?: number }>;
  /** Why this market cannot be opened on this account, if it cannot. */
  unsupported?(symbol: string): Promise<string | undefined>;
  /** The result of an order that ended in VenueUnconfirmedError. */
  lookup?(signature: string, order: { symbol: string; subaccountIndex: number }, sentAt: number): Promise<VenueLookup>;
  /** Build the order. Must not sign or send. */
  preview?(order: VenueOrder): Promise<VenueOrder>;
  positions(): Promise<Record<string, number>>;
  snapshot?(): Promise<VenueSubaccount[]>;
  registerSubaccount?(index: number): Promise<{ signature?: string }>;
}

export class VenueError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = "VenueError";
  }
}

/** The order was broadcast and its result is not known. Sending it again could fill it twice. */
export class VenueUnconfirmedError extends VenueError {
  constructor(
    message: string,
    readonly signature: string,
  ) {
    super(message, false);
    this.name = "VenueUnconfirmedError";
  }
}

export type VenueLookup = { state: "filled"; price: number; size: number } | { state: "dropped" } | { state: "unknown" };

/** A reduce-only order cannot open or flip a position, so it may be sent again once the first had time to show up. */
const PENDING_REDUCE_RESEND_MS = 120_000;

/**
 * Legacy per-market hash. Routing does not use it.
 * Live allocation is sequential, one isolated subaccount per funded account, in 1..255.
 */
export function subaccountIndex(challengeId: string, symbol: string): number {
  const digest = createHash("sha256").update(`${challengeId}:${symbol}`).digest();
  const n = digest.readUInt16BE(0) % MAX_ISOLATED_SUBACCOUNT;
  return n + 1;
}

const MAINNET_HOSTS = ["mainnet", "api.mainnet-beta", "perp-api.phoenix.trade"];

/**
 * Refuse mainnet and the published Phoenix production API unless `allowMainnet` is set.
 * Localhost and hosts containing "devnet" pass either way.
 */
export function assertFundedLiveEndpoint(url: string, opts: { allowMainnet?: boolean } = {}): void {
  let host = "";
  try {
    host = new URL(url).host.toLowerCase();
  } catch {
    throw new Error("FUNDED_LIVE URL is not a URL");
  }
  const blob = `${url} ${host}`.toLowerCase();
  const mainnet = MAINNET_HOSTS.some((h) => blob.includes(h));
  if (mainnet && !opts.allowMainnet) {
    // The host only: an RPC URL carries its API key in the query.
    throw new Error(`Refusing ${host}: funded live routing does not talk to mainnet or perp-api.phoenix.trade unless GARUDA_FUNDED_MAINNET=true`);
  }
  const ok = host.includes("devnet") || host.includes("localhost") || host.startsWith("127.0.0.1") || (Boolean(opts.allowMainnet) && mainnet);
  if (!ok) throw new Error(`Refusing ${host}: funded live routing only accepts a devnet or localhost host`);
}

const num = (env: Record<string, string | undefined>, key: string, def: number, check: (n: number) => boolean = (n) => n > 0): number => {
  const raw = env[key]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || !check(n)) throw new Error(`${key} must be a valid number (got "${raw}")`);
  return n;
};

const exactTrue = (v: string | undefined) => v?.trim().toLowerCase() === "true";

export function fundedLiveConfigFromEnv(env: Record<string, string | undefined> = process.env): FundedLiveConfig {
  const flag = (v: string | undefined) => v?.trim().toLowerCase();
  const allowMainnet = exactTrue(env.GARUDA_FUNDED_MAINNET);
  const clusterRaw = (env.FUNDED_LIVE_CLUSTER ?? "devnet").trim().toLowerCase();
  if (clusterRaw !== "devnet" && clusterRaw !== "mainnet") throw new Error(`FUNDED_LIVE_CLUSTER must be devnet or mainnet (got "${clusterRaw}")`);
  if (clusterRaw === "mainnet" && !allowMainnet) throw new Error(`FUNDED_LIVE_CLUSTER=mainnet requires GARUDA_FUNDED_MAINNET=true`);
  const cluster = clusterRaw as FundedCluster;
  const explicitRpc = env.FUNDED_LIVE_RPC_URL?.trim();
  const rpcUrl = explicitRpc || (cluster === "mainnet" ? PUBLIC_MAINNET_RPC : "https://api.devnet.solana.com");
  if (!explicitRpc && cluster === "mainnet") {
    console.warn(
      "[funded-live] WARNING: FUNDED_LIVE_RPC_URL is not set. Falling back to the public mainnet RPC (https://api.mainnet-beta.solana.com). Public RPC drops transactions. Set FUNDED_LIVE_RPC_URL to a paid trading RPC before any send.",
    );
  }
  assertFundedLiveEndpoint(rpcUrl, { allowMainnet });
  const apiUrl = env.FUNDED_LIVE_API_URL?.trim() || undefined;
  if (apiUrl) assertFundedLiveEndpoint(apiUrl, { allowMainnet });
  const modeRaw = (env.FUNDED_LIVE_ACCOUNT_MODE ?? "main").trim().toLowerCase();
  if (modeRaw !== "main" && modeRaw !== "subaccount") throw new Error(`FUNDED_LIVE_ACCOUNT_MODE must be main or subaccount (got "${modeRaw}")`);
  const markets = (env.FUNDED_LIVE_MARKETS?.trim() || FUNDED_LIVE_MARKETS.join(","))
    .split(",")
    .map((s) => s.trim().toUpperCase().replace(/-?PERP$/, ""))
    .filter(Boolean);
  return {
    enabled: flag(env.FUNDED_LIVE_ROUTING) === "true" || flag(env.FUNDED_LIVE_ROUTING) === "1",
    dryRun: !(flag(env.FUNDED_LIVE_DRY_RUN) === "false" || flag(env.FUNDED_LIVE_DRY_RUN) === "0"),
    fundingEnabled: exactTrue(env.FUNDED_SUBACCOUNT_FUNDING),
    ...(env.FUNDED_FIRM_AUTHORITY?.trim() ? { authority: env.FUNDED_FIRM_AUTHORITY.trim() } : {}),
    allowMainnet,
    killSwitch: exactTrue(env.FUNDED_LIVE_KILL),
    autoCorrect: exactTrue(env.FUNDED_LIVE_AUTO_CORRECT),
    accountMode: modeRaw,
    cluster,
    markets,
    maxOrderNotionalUsd: num(env, "FUNDED_LIVE_MAX_ORDER_NOTIONAL_USD", 10_000),
    maxAccountNotionalUsd: num(env, "FUNDED_LIVE_MAX_ACCOUNT_NOTIONAL_USD", 50_000),
    maxGlobalNotionalUsd: num(env, "FUNDED_LIVE_MAX_GLOBAL_NOTIONAL_USD", 250_000),
    maxLeverage: num(env, "FUNDED_LIVE_MAX_LEVERAGE", 5, (n) => n >= 1 && n <= 50),
    maxAccountDailyLossUsd: num(env, "FUNDED_LIVE_MAX_ACCOUNT_LOSS_USD", 1_500),
    maxGlobalDailyLossUsd: num(env, "FUNDED_LIVE_MAX_GLOBAL_LOSS_USD", 5_000),
    maxSlippageBps: num(env, "FUNDED_LIVE_MAX_SLIPPAGE_BPS", 50, (n) => n > 0 && n <= 1_000),
    priorityMicroLamports: num(env, "FUNDED_LIVE_PRIORITY_MICROLAMPORTS", 50_000, (n) => n >= 0 && n <= 5_000_000),
    retries: Math.floor(num(env, "FUNDED_LIVE_RETRIES", 3, (n) => n >= 1 && n <= 8)),
    ...(apiUrl ? { apiUrl } : {}),
    rpcUrl,
  };
}

export interface FundedLiveAttempt {
  id: string;
  clientOrderId: string;
  challengeId: string;
  symbol: string;
  side?: "buy" | "sell";
  size: number;
  price?: number;
  notional: number;
  status: "dry_run" | "sent" | "failed" | "skipped" | "pending";
  signature?: string;
  error?: string;
  subaccountIndex: number;
  attempts: number;
  ts: number;
}

export interface FundedPosition {
  symbol: string;
  size: number;
  price: number;
}

export interface FundedSubaccount {
  challengeId: string;
  subaccountIndex: number;
  traderPdaIndex: number;
  status: FundedSubaccountStatus;
  onchain: boolean;
  accountSizeUsd: number;
  collateralUsd: number;
  halted: boolean;
  drift: boolean;
  driftDetail?: string;
  error?: string;
  lastReconcileAt?: number;
  createdAt: number;
  fundedAt?: number;
  activatedAt?: number;
  /** Admin label. Not a wallet. Not logged. */
  activatedBy?: string;
  /** Phoenix trader PDA. Filled on the admin status response. Not stored. */
  depositAddress?: string;
  updatedAt: number;
  positions: FundedPosition[];
}

export interface FundedLiveStore {
  getByClient(challengeId: string, clientOrderId: string): Promise<FundedLiveAttempt | undefined>;
  insert(row: FundedLiveAttempt): Promise<void>;
  /** Close a `pending` row once its result is known. */
  settle(id: string, patch: { status: "sent" | "failed"; size?: number; price?: number; error?: string }): Promise<void>;
  pending(): Promise<FundedLiveAttempt[]>;
  getState(key: string): Promise<string | undefined>;
  setState(key: string, value: string, now: number): Promise<void>;
  list(challengeId?: string): Promise<FundedLiveAttempt[]>;
  getSubaccount(challengeId: string): Promise<FundedSubaccount | undefined>;
  listSubaccounts(): Promise<FundedSubaccount[]>;
  saveSubaccount(row: FundedSubaccount): Promise<void>;
  nextSubaccountIndex(): Promise<number>;
}

export class InMemoryFundedLiveStore implements FundedLiveStore {
  rows: FundedLiveAttempt[] = [];
  state = new Map<string, string>();
  subs: FundedSubaccount[] = [];
  async getByClient(challengeId: string, clientOrderId: string) {
    return this.rows.find((r) => r.challengeId === challengeId && r.clientOrderId === clientOrderId && r.status === "sent");
  }
  async insert(row: FundedLiveAttempt) {
    this.rows.push(row);
  }
  async settle(id: string, patch: { status: "sent" | "failed"; size?: number; price?: number; error?: string }) {
    const row = this.rows.find((r) => r.id === id);
    if (row) Object.assign(row, patch);
  }
  async pending() {
    return this.rows.filter((r) => r.status === "pending");
  }
  async getState(key: string) {
    return this.state.get(key);
  }
  async setState(key: string, value: string) {
    this.state.set(key, value);
  }
  async list(challengeId?: string) {
    return this.rows.filter((r) => !challengeId || r.challengeId === challengeId).slice().reverse();
  }
  async getSubaccount(challengeId: string) {
    return this.subs.find((s) => s.challengeId === challengeId);
  }
  async listSubaccounts() {
    return this.subs.slice();
  }
  async saveSubaccount(row: FundedSubaccount) {
    const clash = row.subaccountIndex > 0 && this.subs.find((s) => s.traderPdaIndex === row.traderPdaIndex && s.subaccountIndex === row.subaccountIndex && s.challengeId !== row.challengeId);
    if (clash) throw new Error("subaccount index taken");
    const i = this.subs.findIndex((s) => s.challengeId === row.challengeId);
    if (i >= 0) this.subs[i] = row;
    else this.subs.push(row);
  }
  async nextSubaccountIndex() {
    let n = 1;
    const used = new Set(this.subs.filter((s) => s.traderPdaIndex === 0).map((s) => s.subaccountIndex));
    while (used.has(n)) n += 1;
    if (n > MAX_ISOLATED_SUBACCOUNT) throw new Error("Phoenix isolated subaccounts stop at index 255 (0 is the treasury). No index left.");
    return n;
  }
}

export class MockFundedVenue implements FundedVenue {
  readonly name = "mock";
  calls: VenueOrder[] = [];
  previews: VenueOrder[] = [];
  registers: number[] = [];
  funds: { subaccountIndex: number; amountUsd: number }[] = [];
  /** Throw this many times before a client order id succeeds. */
  failTimes = 0;
  error: Error = new VenueError("transient", true);
  /** When true, preview throws. place() is still not called by dry run. */
  previewThrows = false;
  /** Fraction of the requested size a successful place() reports. 1 fills the order. 0 is a zero fill. */
  fillFraction = 1;
  /** When set, place() reports this price instead of the order's limit / cap. */
  fillPrice?: number;
  private seen = new Map<string, { signature: string; price: number; size: number; fee?: number }>();
  /** Legacy aggregate, kept in step with `books`. */
  book: Record<string, number> = {};
  books: Record<number, Record<string, number>> = {};
  collateral: Record<number, number> = {};

  async preview(order: VenueOrder) {
    if (this.previewThrows) throw new Error("preview failed");
    this.previews.push(order);
    return order;
  }

  async registerSubaccount(index: number) {
    this.registers.push(index);
    return { signature: `reg_${index}` };
  }

  async place(order: VenueOrder) {
    const prior = this.seen.get(order.clientOrderId);
    if (prior) return prior;
    this.calls.push(order);
    if (this.failTimes > 0) {
      this.failTimes -= 1;
      throw this.error;
    }
    const frac = this.fillFraction >= 0 && this.fillFraction <= 1 ? this.fillFraction : 1;
    const res = { signature: `sig_${this.calls.length}`, price: this.fillPrice ?? order.limitPrice, size: order.size * frac };
    this.seen.set(order.clientOrderId, res);
    const sign = order.side === "buy" ? 1 : -1;
    const book = (this.books[order.subaccountIndex] ??= {});
    book[order.symbol] = (book[order.symbol] ?? 0) + sign * res.size;
    this.book[order.symbol] = (this.book[order.symbol] ?? 0) + sign * res.size;
    return res;
  }

  async positions() {
    return { ...this.book };
  }

  async snapshot(): Promise<VenueSubaccount[]> {
    const indexes = new Set<number>([...Object.keys(this.books).map(Number), ...Object.keys(this.collateral).map(Number)]);
    return [...indexes].map((subaccountIndex) => ({
      subaccountIndex,
      ...(this.collateral[subaccountIndex] !== undefined ? { collateralUsd: this.collateral[subaccountIndex] } : {}),
      positions: { ...(this.books[subaccountIndex] ?? {}) },
    }));
  }
}

const dayKey = (now: number) => new Date(now).toISOString().slice(0, 10);
/** Strip wallet keys and URL query values (an RPC URL carries its API key there). */
export const safeLog = (s: string) => s.replace(/([?&][\w.-]+=)[^&\s"'`]+/g, "$1***").replace(/[1-9A-HJ-NP-Za-km-z]{32,44}/g, "[key]");

export interface FundedLiveStatus {
  mode: FundedLiveMode;
  reason?: string;
  halted: boolean;
  dryRun: boolean;
  fundingEnabled: boolean;
  mainnet: boolean;
  killSwitch: boolean;
  autoCorrect: boolean;
  accountMode: FundedAccountMode;
  markets: string[];
  /** Markets held by more than one funded account. Main mode refuses a second holder. */
  marketConflicts: { symbol: string; challengeIds: string[] }[];
  cluster: FundedCluster;
  delegateKeyLoaded: boolean;
  exposureUsd: number;
  dailyPnlUsd: number;
  caps: { maxOrderNotionalUsd: number; maxAccountNotionalUsd: number; maxGlobalNotionalUsd: number; maxLeverage: number };
  accounts: FundedSubaccount[];
}

export interface FundResult {
  ok: boolean;
  reason?: string;
  status: string;
  signature?: string;
}

/**
 * Routes funded orders to one Phoenix isolated subaccount per funded account.
 * Off unless FUNDED_LIVE_ROUTING=true. Dry-run unless FUNDED_LIVE_DRY_RUN=false.
 * Mainnet is refused unless GARUDA_FUNDED_MAINNET=true.
 * USDC is never transferred. FUNDED_SUBACCOUNT_FUNDING is ignored.
 */
export class FundedLiveRouter {
  readonly config: FundedLiveConfig;
  readonly mode: FundedLiveMode;
  readonly modeReason?: string;
  private readonly store: FundedLiveStore;
  private readonly venue?: FundedVenue;
  private readonly now: () => number;
  private readonly log: (msg: string) => void;
  /** challengeId -> symbol -> signed size, from sends this process accepted. */
  private readonly positions = new Map<string, Map<string, { size: number; price: number }>>();
  private readonly accounts = new Map<string, FundedSubaccount>();
  private readonly traderPositions?: () => Promise<Record<string, Record<string, number>>>;
  private loaded = false;
  private readonly recheckMs: number;
  private readonly locks = new Map<string, Promise<unknown>>();
  /** Orders being sent right now, by symbol. Their positions are not comparable yet. */
  private readonly busy = new Map<string, number>();
  private inflightUsd = 0;
  private rowSeq = 0;

  constructor(deps: {
    config: FundedLiveConfig;
    store: FundedLiveStore;
    venue?: FundedVenue;
    now?: () => number;
    log?: (msg: string) => void;
    /** Set when live was requested but refused (missing signer or URL). */
    forceDisabled?: string;
    /** Live Garuda funded books, challengeId -> symbol -> signed size. Reconcile reads this. */
    traderPositions?: () => Promise<Record<string, Record<string, number>>>;
    /** Drift must still be there after this wait before it counts. */
    driftRecheckMs?: number;
  }) {
    this.recheckMs = deps.driftRecheckMs ?? 0;
    this.config = deps.config;
    this.store = deps.store;
    this.venue = deps.venue;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((m) => console.log(`[funded-live] ${m}`));
    this.traderPositions = deps.traderPositions;
    if (!deps.config.enabled || deps.forceDisabled) {
      this.mode = "disabled";
      this.modeReason = deps.forceDisabled ?? "FUNDED_LIVE_ROUTING is not true";
    } else if (deps.config.dryRun) {
      this.mode = "dry_run";
    } else if (!deps.venue) {
      this.mode = "disabled";
      this.modeReason = "live routing needs a venue (FUNDED_LIVE_API_URL and FUNDED_FIRM_SIGNER_KEYPAIR)";
    } else {
      this.mode = "live";
    }
    if (deps.config.killSwitch) this.haltCache = true;
    if (deps.config.fundingEnabled) this.log("FUNDED_SUBACCOUNT_FUNDING is set and ignored: USDC moves into subaccounts are manual");
  }

  healthLabel(): string {
    if (this.mode === "disabled") return "disabled";
    return this.haltedSync() ? `${this.mode}:halted` : this.mode;
  }

  /** Sync hint for health. The persisted halt is applied in status(). */
  private haltCache = false;

  halted(): boolean {
    return this.haltCache;
  }

  private haltedSync() {
    return this.haltCache;
  }

  /** Read the stored accounts again: another server may have worked on them since `init`. */
  async reload(): Promise<void> {
    this.loaded = false;
    this.accounts.clear();
    this.positions.clear();
    await this.init();
  }

  async init(): Promise<void> {
    if (this.config.killSwitch && (await this.store.getState("halt")) !== "1") await this.store.setState("halt", "1", this.now());
    this.haltCache = this.config.killSwitch || (await this.store.getState("halt")) === "1";
    if (this.loaded) return;
    for (const row of await this.store.listSubaccounts()) {
      this.accounts.set(row.challengeId, row);
      for (const p of row.positions) this.remember(row.challengeId, p.symbol, p.size, p.price);
    }
    this.loaded = true;
  }

  async halt(actor: string): Promise<void> {
    this.haltCache = true;
    await this.store.setState("halt", "1", this.now());
    this.log(`halt actor=${actor}`);
  }

  async resume(actor: string): Promise<void> {
    if (this.config.killSwitch) throw new Error("FUNDED_LIVE_KILL is true");
    if (this.mode === "disabled") throw new Error(this.modeReason ?? "routing disabled");
    this.haltCache = false;
    await this.store.setState("halt", "0", this.now());
    this.log(`resume actor=${actor}`);
  }

  async haltAccount(challengeId: string, actor: string): Promise<void> {
    await this.init();
    const row = this.accounts.get(challengeId) ?? (await this.store.getSubaccount(challengeId));
    if (!row) throw new Error("subaccount_missing");
    row.halted = true;
    row.updatedAt = this.now();
    await this.persist(row);
    this.log(`halt account challenge=${challengeId} actor=${actor}`);
  }

  async resumeAccount(challengeId: string, actor: string): Promise<void> {
    await this.init();
    const row = this.accounts.get(challengeId) ?? (await this.store.getSubaccount(challengeId));
    if (!row) throw new Error("subaccount_missing");
    row.halted = false;
    row.updatedAt = this.now();
    await this.persist(row);
    this.log(`resume account challenge=${challengeId} actor=${actor}`);
  }

  async status(): Promise<FundedLiveStatus> {
    await this.init();
    const pnl = Number((await this.store.getState(`pnl:${dayKey(this.now())}`)) ?? "0");
    return {
      mode: this.mode,
      ...(this.modeReason ? { reason: this.modeReason } : {}),
      halted: this.haltCache,
      dryRun: this.config.dryRun,
      fundingEnabled: this.config.fundingEnabled,
      mainnet: this.config.allowMainnet,
      killSwitch: this.config.killSwitch,
      autoCorrect: this.config.autoCorrect,
      accountMode: this.config.accountMode,
      markets: this.config.markets,
      marketConflicts: this.marketConflicts(),
      cluster: this.config.cluster,
      delegateKeyLoaded: Boolean(this.venue) && this.mode === "live",
      exposureUsd: this.exposure(),
      dailyPnlUsd: Number.isFinite(pnl) ? pnl : 0,
      caps: {
        maxOrderNotionalUsd: this.config.maxOrderNotionalUsd,
        maxAccountNotionalUsd: this.config.maxAccountNotionalUsd,
        maxGlobalNotionalUsd: this.config.maxGlobalNotionalUsd,
        maxLeverage: this.config.maxLeverage,
      },
      accounts: await this.publicAccounts(),
    };
  }

  /** Admin view. The deposit address is derived here and is not logged. */
  async account(challengeId: string): Promise<FundedSubaccount | undefined> {
    await this.init();
    const row = this.accounts.get(challengeId);
    if (!row) return undefined;
    return this.withAddress(row);
  }

  private async publicAccounts(): Promise<FundedSubaccount[]> {
    return Promise.all([...this.accounts.values()].map((row) => this.withAddress(row)));
  }

  private marketConflicts(): { symbol: string; challengeIds: string[] }[] {
    if (this.config.accountMode !== "main") return [];
    const holders = new Map<string, string[]>();
    for (const [challengeId, book] of this.positions) {
      for (const [symbol, p] of book) {
        if (Math.abs(p.size) < 1e-9) continue;
        const ids = holders.get(symbol) ?? [];
        ids.push(challengeId);
        holders.set(symbol, ids);
      }
    }
    return [...holders.entries()].filter(([, ids]) => ids.length > 1).map(([symbol, challengeIds]) => ({ symbol, challengeIds }));
  }

  /** Another funded account already holds this market on the shared cross account. */
  private occupant(challengeId: string, symbol: string): string | undefined {
    if (this.config.accountMode !== "main") return undefined;
    for (const [id, book] of this.positions) {
      if (id === challengeId) continue;
      const size = book.get(symbol)?.size ?? 0;
      if (Math.abs(size) > 1e-9) return id;
    }
    return undefined;
  }

  private async withAddress(row: FundedSubaccount): Promise<FundedSubaccount> {
    if (!this.config.authority) return { ...row };
    try {
      const depositAddress = await phoenixSubaccountAddress(this.config.authority, row.subaccountIndex, row.traderPdaIndex);
      return { ...row, depositAddress };
    } catch {
      return { ...row };
    }
  }

  /**
   * Turn trading on. Only after a reconcile has confirmed the deposit.
   * Does not move USDC.
   */
  async activateAccount(challengeId: string, actor: string): Promise<FundedSubaccount> {
    await this.init();
    const row = this.accounts.get(challengeId) ?? (await this.store.getSubaccount(challengeId));
    if (!row) throw new Error("subaccount_missing");
    const ready = this.config.accountMode === "main" ? row.status === "awaiting_activation" || row.status === "deposit_confirmed" : row.status === "deposit_confirmed";
    if (!ready) throw new Error(this.config.accountMode === "main" ? "not_ready_to_activate" : "deposit_not_confirmed");
    row.status = "funded";
    row.activatedAt = this.now();
    row.activatedBy = actor.replace(/[^\w .@-]/g, "").slice(0, 64) || "admin";
    row.fundedAt = row.activatedAt;
    row.error = undefined;
    await this.persist(row);
    this.log(`activated challenge=${challengeId} sub=${row.subaccountIndex}`);
    return this.withAddress(row);
  }

  /** Block new exposure. Reduce-only closes still send. Positions stay. */
  async pauseAccount(challengeId: string, actor: string): Promise<FundedSubaccount> {
    await this.init();
    const row = this.accounts.get(challengeId) ?? (await this.store.getSubaccount(challengeId));
    if (!row) throw new Error("subaccount_missing");
    if (row.status !== "funded") throw new Error("not_active");
    row.status = "paused";
    row.updatedAt = this.now();
    await this.persist(row);
    this.log(`paused challenge=${challengeId} sub=${row.subaccountIndex}`);
    void actor;
    return this.withAddress(row);
  }

  /** Resume a pause. The deposit is already confirmed, so this does not look at collateral again. */
  async unpauseAccount(challengeId: string, actor: string): Promise<FundedSubaccount> {
    await this.init();
    const row = this.accounts.get(challengeId) ?? (await this.store.getSubaccount(challengeId));
    if (!row) throw new Error("subaccount_missing");
    if (row.status !== "paused") throw new Error("not_paused");
    row.status = "funded";
    row.updatedAt = this.now();
    await this.persist(row);
    this.log(`unpaused challenge=${challengeId} sub=${row.subaccountIndex}`);
    void actor;
    return this.withAddress(row);
  }

  /** Live Phoenix fills only: sent rows that carry a signature. */
  async publicFills(challengeId: string): Promise<{ symbol: string; side?: "buy" | "sell"; size: number; price?: number; signature: string; ts: number }[]> {
    if (this.mode !== "live") return [];
    const rows = await this.store.list(challengeId);
    return rows
      .filter((r) => r.status === "sent" && r.signature)
      .map((r) => ({ symbol: r.symbol, side: r.side, size: r.size, price: r.price, signature: r.signature!, ts: r.ts }));
  }

  async notePnl(challengeId: string, realizedNet: number, now = this.now()): Promise<void> {
    const day = dayKey(now);
    const add = async (key: string) => {
      const cur = Number((await this.store.getState(key)) ?? "0");
      await this.store.setState(key, String(cur + realizedNet), now);
    };
    await add(`pnl:${day}`);
    await add(`pnl:${day}:${challengeId}`);
    const global = Number((await this.store.getState(`pnl:${day}`)) ?? "0");
    if (-global >= this.config.maxGlobalDailyLossUsd) {
      await this.halt("daily-loss");
      this.log(`daily loss halt global pnl=${global}`);
    }
  }

  /**
   * Reserve one isolated subaccount for a funded account. Idempotent.
   * Chain register and the USDC transfer run only in live mode, and the transfer only when funding is enabled.
   */
  async assign(input: { challengeId: string; accountSizeUsd: number }): Promise<FundedSubaccount> {
    await this.init();
    const existing = this.accounts.get(input.challengeId) ?? (await this.store.getSubaccount(input.challengeId));
    if (existing) {
      if (input.accountSizeUsd > 0 && existing.accountSizeUsd <= 0) existing.accountSizeUsd = input.accountSizeUsd;
      this.accounts.set(existing.challengeId, existing);
      return this.finish(existing);
    }
    for (let attempt = 0; attempt < 3; attempt++) {
      const main = this.config.accountMode === "main";
      const subaccountIndex = main ? 0 : await this.store.nextSubaccountIndex();
      const now = this.now();
      const row: FundedSubaccount = {
        challengeId: input.challengeId,
        subaccountIndex,
        traderPdaIndex: 0,
        status: main ? "awaiting_activation" : "awaiting_registration",
        onchain: main,
        accountSizeUsd: input.accountSizeUsd,
        collateralUsd: 0,
        halted: false,
        drift: false,
        createdAt: now,
        updatedAt: now,
        positions: [],
      };
      try {
        await this.store.saveSubaccount(row);
        this.accounts.set(row.challengeId, row);
        this.log(`assign challenge=${row.challengeId} sub=${row.subaccountIndex} size=${row.accountSizeUsd}`);
        return this.finish(row);
      } catch (e) {
        const raced = await this.store.getSubaccount(input.challengeId);
        if (raced) {
          this.accounts.set(raced.challengeId, raced);
          return this.finish(raced);
        }
        if (attempt === 2) throw e;
      }
    }
    throw new Error("subaccount allocation failed");
  }

  async fundAccount(challengeId: string): Promise<FundResult> {
    await this.init();
    const row = this.accounts.get(challengeId) ?? (await this.store.getSubaccount(challengeId));
    this.log(`fund refused challenge=${challengeId} reason=funding_manual`);
    return { ok: false, reason: "funding_manual", status: row?.status ?? "missing" };
  }

  private async finish(row: FundedSubaccount): Promise<FundedSubaccount> {
    if (this.config.accountMode === "main") return row;
    if (this.mode !== "live" || !this.venue) return row;
    try {
      if (!row.onchain && this.venue.registerSubaccount) {
        await this.venue.registerSubaccount(row.subaccountIndex);
        row.onchain = true;
        row.error = undefined;
        if (row.status === "awaiting_registration") row.status = "awaiting_deposit";
        this.log(`registered challenge=${row.challengeId} sub=${row.subaccountIndex}`);
      }
    } catch (e) {
      row.error = safeLog(e instanceof Error ? e.message : String(e));
      row.status = "awaiting_registration";
      this.log(`register failed challenge=${row.challengeId} sub=${row.subaccountIndex} err=${row.error}`);
    }
    await this.persist(row);
    return row;
  }

  private exposure(): number {
    let n = 0;
    for (const book of this.positions.values()) for (const p of book.values()) n += Math.abs(p.size) * p.price;
    return n;
  }

  private equity(challengeId: string): number {
    const row = this.accounts.get(challengeId);
    if (!row || !(row.accountSizeUsd > 0)) return 0;
    if (row.collateralUsd > 0) return Math.min(row.accountSizeUsd, row.collateralUsd);
    return row.accountSizeUsd;
  }

  private remember(challengeId: string, symbol: string, size: number, price: number) {
    let book = this.positions.get(challengeId);
    if (!book) this.positions.set(challengeId, (book = new Map()));
    if (Math.abs(size) < 1e-12) book.delete(symbol);
    else book.set(symbol, { size, price });
  }

  private async persist(row: FundedSubaccount) {
    const book = this.positions.get(row.challengeId);
    row.positions = book
      ? [...book.entries()].filter(([, p]) => Math.abs(p.size) >= 1e-12).map(([symbol, p]) => ({ symbol, size: p.size, price: p.price }))
      : row.positions;
    row.updatedAt = this.now();
    await this.store.saveSubaccount(row);
    this.accounts.set(row.challengeId, row);
  }

  private limitPrice(side: "buy" | "sell", ref: number): number {
    const slip = this.config.maxSlippageBps / 10_000;
    return side === "buy" ? ref * (1 + slip) : ref * (1 - slip);
  }

  private toVenue(order: FundedLiveOrder, sub: number, increasing: boolean): VenueOrder {
    const fromLimit = order.type === "limit" && order.limitPrice ? order.limitPrice : undefined;
    const fromCap = order.priceLimit && order.priceLimit > 0 ? order.priceLimit : undefined;
    const limit = fromLimit ?? fromCap ?? this.limitPrice(order.side, order.refPrice);
    return {
      clientOrderId: order.clientOrderId,
      symbol: order.symbol,
      side: order.side,
      size: order.size,
      limitPrice: limit,
      reduceOnly: order.reduceOnly || !increasing,
      subaccountIndex: sub,
      collateralUsd: 0,
      orderType: order.type === "limit" ? "limit" : "market",
    };
  }

  private async ensure(order: FundedLiveOrder): Promise<FundedSubaccount> {
    const cached = this.accounts.get(order.challengeId);
    if (cached) {
      if (cached.accountSizeUsd <= 0 && (order.accountSizeUsd ?? 0) > 0) {
        cached.accountSizeUsd = order.accountSizeUsd!;
        await this.persist(cached);
      }
      return cached;
    }
    return this.assign({ challengeId: order.challengeId, accountSizeUsd: order.accountSizeUsd ?? 0 });
  }

  /**
   * Dry-run audit. Builds the order that live mode would send and logs it.
   * Calls venue.preview when a venue is attached. Never calls place() or fund.
   */
  async recordDryRun(order: FundedLiveOrder): Promise<void> {
    if (this.mode !== "dry_run") return;
    const refused = this.config.markets.includes(order.symbol)
      ? await this.venue?.unsupported?.(order.symbol).catch(() => undefined)
      : "not_on_live_book";
    const allowed = !refused;
    let sub = 0;
    let built: VenueOrder | undefined;
    if (allowed) {
      const row = await this.ensure(order);
      sub = row.subaccountIndex;
      built = this.toVenue(order, sub, true);
      if (this.venue?.preview) {
        try {
          await this.venue.preview(built);
        } catch (e) {
          this.log(`preview failed challenge=${order.challengeId} err=${safeLog(e instanceof Error ? e.message : String(e))}`);
        }
      }
      this.log(
        `dry_run challenge=${order.challengeId} sub=${sub} symbol=${order.symbol} side=${order.side} size=${order.size} type=${built.orderType} limit=${built.limitPrice} reduceOnly=${built.reduceOnly} source=${order.source ?? "place"}`,
      );
    } else {
      this.log(`dry_run challenge=${order.challengeId} symbol=${order.symbol} size=${order.size} status=skipped`);
    }
    await this.store.insert({
      id: this.rowId(order),
      clientOrderId: order.clientOrderId,
      challengeId: order.challengeId,
      symbol: order.symbol,
      side: order.side,
      size: order.size,
      notional: order.size * order.refPrice,
      status: allowed ? "dry_run" : "skipped",
      subaccountIndex: sub,
      attempts: 0,
      ts: this.now(),
      ...(refused ? { error: refused } : {}),
    });
  }

  /** Unique per row. A reused order key (a dry run, then live) must never make the write of a real fill fail. */
  private rowId(order: FundedLiveOrder): string {
    this.rowSeq += 1;
    return `fl_${order.challengeId}_${order.clientOrderId}_${this.now().toString(36)}_${this.rowSeq}`;
  }

  /**
   * One order at a time per market on the shared account (per trader on isolated ones), so the "market already held" check
   * and the position read around a fill cannot interleave with another order.
   */
  async submit(order: FundedLiveOrder): Promise<FundedLiveFill | FundedLiveReject> {
    const key = this.config.accountMode === "main" ? `m:${order.symbol}` : `c:${order.challengeId}`;
    const prev = this.locks.get(key) ?? Promise.resolve();
    const run = prev.then(async () => {
      this.busy.set(order.symbol, (this.busy.get(order.symbol) ?? 0) + 1);
      try {
        return await this.submitLocked(order);
      } finally {
        const left = (this.busy.get(order.symbol) ?? 1) - 1;
        if (left > 0) this.busy.set(order.symbol, left);
        else this.busy.delete(order.symbol);
      }
    });
    const tail = run.catch(() => undefined);
    this.locks.set(key, tail);
    void tail.then(() => {
      if (this.locks.get(key) === tail) this.locks.delete(key);
    });
    return run;
  }

  /**
   * An earlier order of this trader on the same market and side whose result was never read. Returns its fill if it turned
   * out to have filled, a reject while that is still open, or undefined when it is safe to send.
   */
  private async settlePending(order: FundedLiveOrder, row: FundedSubaccount): Promise<FundedLiveFill | FundedLiveReject | undefined> {
    for (const p of await this.store.pending()) {
      if (p.challengeId !== order.challengeId || p.symbol !== order.symbol || p.side !== order.side) continue;
      if (p.clientOrderId !== order.clientOrderId && !order.reduceOnly) continue;
      const seen = await this.lookupPending(p);
      if (seen.state === "filled") {
        const size = Math.min(order.size, seen.size);
        this.remember(order.challengeId, order.symbol, order.positionSize + (order.side === "buy" ? size : -size), seen.price);
        await this.persist(row).catch((e) => this.log(`save failed challenge=${order.challengeId} err=${safeLog(String(e))}`));
        return { ok: true, price: seen.price, size, ...(p.signature ? { signature: p.signature } : {}), subaccountIndex: p.subaccountIndex, liquidity: "taker" };
      }
      if (seen.state === "unknown") {
        if (!order.reduceOnly || this.now() - p.ts < PENDING_REDUCE_RESEND_MS) return { ok: false, reason: "venue_unconfirmed" };
        await this.store.settle(p.id, { status: "failed", error: "unconfirmed, reduce-only sent again" });
      }
    }
    return undefined;
  }

  private async lookupPending(p: FundedLiveAttempt): Promise<VenueLookup> {
    const seen: VenueLookup =
      p.signature && this.venue?.lookup
        ? await this.venue.lookup(p.signature, { symbol: p.symbol, subaccountIndex: p.subaccountIndex }, p.ts).catch(() => ({ state: "unknown" as const }))
        : { state: "unknown" };
    if (seen.state === "filled") await this.store.settle(p.id, { status: "sent", size: seen.size, price: seen.price });
    if (seen.state === "dropped") await this.store.settle(p.id, { status: "failed", error: "never landed" });
    if (seen.state !== "unknown") this.log(`pending settled challenge=${p.challengeId} symbol=${p.symbol} state=${seen.state}`);
    return seen;
  }

  private async submitLocked(order: FundedLiveOrder): Promise<FundedLiveFill | FundedLiveReject> {
    if (this.mode !== "live" || !this.venue) return { ok: false, reason: this.modeReason ?? "funded_live_disabled" };
    const prior = await this.store.getByClient(order.challengeId, order.clientOrderId);
    if (prior?.status === "sent" && prior.price !== undefined && prior.price > 0 && prior.size > 0) {
      this.log(`idempotent challenge=${order.challengeId} client=${order.clientOrderId} sig=${prior.signature ?? "-"}`);
      return { ok: true, price: prior.price, size: prior.size, signature: prior.signature, subaccountIndex: prior.subaccountIndex, liquidity: "taker" };
    }
    if (!this.config.markets.includes(order.symbol)) return { ok: false, reason: "not_on_live_book" };
    if (order.type === "limit" && !(order.limitPrice && order.limitPrice > 0)) return { ok: false, reason: "limit_price_required" };
    const signed = order.side === "buy" ? order.size : -order.size;
    const next = order.positionSize + signed;
    const increasing = Math.abs(next) > Math.abs(order.positionSize) + 1e-9;
    await this.init();
    const row = await this.ensure(order);
    if (row.accountSizeUsd > 0 && row.status !== "funded") {
      const closing = Boolean(order.reduceOnly) || !increasing;
      if (!(row.status === "paused" && closing)) {
        return { ok: false, reason: row.status === "paused" ? "funded_paused" : "funded_not_activated" };
      }
    }
    const settled = await this.settlePending(order, row);
    if (settled) return settled;
    if (increasing) {
      const why = await this.venue.unsupported?.(order.symbol).catch(() => undefined);
      if (why) return { ok: false, reason: why };
    }
    if (increasing && this.haltCache) return { ok: false, reason: "funded_live_halted" };
    if (increasing && row.halted) return { ok: false, reason: "account_halted" };
    if (increasing) {
      const holder = this.occupant(order.challengeId, order.symbol);
      if (holder) {
        row.error = `market_occupied:${order.symbol}`;
        await this.persist(row);
        this.log(`market occupied challenge=${order.challengeId} symbol=${order.symbol} holder=${holder}`);
        return { ok: false, reason: "market_occupied" };
      }
    }
    if (increasing && this.config.accountMode === "subaccount") {
      const book = this.positions.get(order.challengeId);
      if (book) {
        for (const [sym, p] of book) {
          if (sym !== order.symbol && Math.abs(p.size) > 1e-9) return { ok: false, reason: "isolated_one_position" };
        }
      }
    }
    const notional = order.size * order.refPrice;
    if (increasing) {
      if (notional > this.config.maxOrderNotionalUsd + 1e-6) return { ok: false, reason: "order_notional_limit" };
      const acct = this.accountNotionalAfter(order);
      const equity = this.equity(order.challengeId);
      if (equity > 0 && acct / equity > this.config.maxLeverage + 1e-9) return { ok: false, reason: "leverage_limit" };
      if (acct > this.config.maxAccountNotionalUsd + 1e-6) return { ok: false, reason: "account_notional_limit" };
      const day = dayKey(this.now());
      const acctPnl = Number((await this.store.getState(`pnl:${day}:${order.challengeId}`)) ?? "0");
      const globalPnl = Number((await this.store.getState(`pnl:${day}`)) ?? "0");
      if (-acctPnl >= this.config.maxAccountDailyLossUsd) return { ok: false, reason: "account_loss_limit" };
      if (-globalPnl >= this.config.maxGlobalDailyLossUsd) return { ok: false, reason: "global_loss_limit" };
      // Last, with nothing awaited before the reservation below: two orders cannot both take the same room.
      if (this.exposure() + this.inflightUsd + notional > this.config.maxGlobalNotionalUsd + 1e-6) return { ok: false, reason: "global_notional_limit" };
    }
    const venueOrder = this.toVenue(order, row.subaccountIndex, increasing);
    const held = increasing ? notional : 0;
    this.inflightUsd += held;
    try {
      return await this.send(order, row, venueOrder, notional);
    } finally {
      this.inflightUsd -= held;
    }
  }

  private async send(order: FundedLiveOrder, row: FundedSubaccount, venueOrder: VenueOrder, notional: number): Promise<FundedLiveFill | FundedLiveReject> {
    const base = () => ({
      id: this.rowId(order),
      clientOrderId: order.clientOrderId,
      challengeId: order.challengeId,
      symbol: order.symbol,
      side: order.side,
      subaccountIndex: row.subaccountIndex,
      attempts,
      ts: this.now(),
    });
    let lastError = "venue_failed";
    let attempts = 0;
    let fill: Awaited<ReturnType<FundedVenue["place"]>> | undefined;
    while (!fill && attempts < this.config.retries) {
      attempts += 1;
      try {
        fill = await this.venue!.place(venueOrder);
      } catch (e) {
        lastError = e instanceof Error ? e.message : String(e);
        this.log(`attempt challenge=${order.challengeId} symbol=${order.symbol} n=${attempts} err=${safeLog(lastError)}`);
        if (e instanceof VenueError && !(e instanceof VenueUnconfirmedError)) {
          if (e.retryable) continue;
          break;
        }
        // It may have filled. Stop new exposure and keep the signature, so the next order or reconcile can find out.
        const signature = e instanceof VenueUnconfirmedError ? e.signature : undefined;
        await this.record({ ...base(), size: order.size, notional, status: "pending", error: safeLog(lastError), ...(signature ? { signature } : {}) }, row);
        row.halted = true;
        row.error = `unconfirmed:${order.symbol}`;
        await this.persist(row).catch((err) => this.log(`save failed challenge=${order.challengeId} err=${safeLog(String(err))}`));
        return { ok: false, reason: "venue_unconfirmed" };
      }
    }
    if (!fill) {
      await this.record({ ...base(), size: order.size, notional, status: "failed", error: safeLog(lastError) }, row);
      return { ok: false, reason: "venue_failed" };
    }
    const filled = Math.max(0, Math.min(order.size, fill.size));
    const result = { ok: true as const, signature: fill.signature, subaccountIndex: row.subaccountIndex, liquidity: "taker" as const };
    if (!(filled > 0)) {
      // Not a fill: the same key may be sent again.
      await this.record({ ...base(), size: 0, notional: 0, status: "failed", error: "venue_no_fill", signature: fill.signature }, row);
      return { ...result, price: 0, size: 0 };
    }
    // The firm holds this position now, so it is booked even when Phoenix has not published the price yet.
    const estimated = !(fill.price > 0);
    const price = estimated ? order.refPrice : fill.price;
    this.remember(order.challengeId, order.symbol, order.positionSize + (order.side === "buy" ? filled : -filled), price);
    await this.record(
      { ...base(), size: filled, price, notional: filled * price, status: "sent", signature: fill.signature, ...(estimated ? { error: "price_estimated" } : {}) },
      row,
    );
    await this.persist(row).catch((e) => this.log(`save failed challenge=${order.challengeId} err=${safeLog(String(e))}`));
    this.log(`sent challenge=${order.challengeId} symbol=${order.symbol} size=${filled} price=${price}${estimated ? " (estimated)" : ""} sig=${fill.signature} sub=${row.subaccountIndex} source=${order.source ?? "place"}${fill.fee !== undefined ? ` fee=${fill.fee}` : ""}`);
    return { ...result, price, size: filled };
  }

  /** Write the order row. The order is already final, so a database error is never a reason to send it again. */
  private async record(attempt: FundedLiveAttempt, row: FundedSubaccount): Promise<void> {
    for (let i = 0; i < 3; i++) {
      try {
        await this.store.insert(attempt);
        return;
      } catch (e) {
        this.log(`row not saved challenge=${attempt.challengeId} symbol=${attempt.symbol} status=${attempt.status} n=${i + 1} sig=${attempt.signature ?? "-"} err=${safeLog(e instanceof Error ? e.message : String(e))}`);
      }
    }
    if (attempt.status !== "failed") row.halted = true;
  }

  private accountNotionalAfter(order: FundedLiveOrder): number {
    const signed = order.side === "buy" ? order.size : -order.size;
    const next = order.positionSize + signed;
    const book = this.positions.get(order.challengeId);
    let n = Math.abs(next) * order.refPrice;
    if (book) {
      n = 0;
      let seen = false;
      for (const [sym, p] of book) {
        if (sym === order.symbol) {
          n += Math.abs(next) * order.refPrice;
          seen = true;
        } else n += Math.abs(p.size) * p.price;
      }
      if (!seen) n += Math.abs(next) * order.refPrice;
    }
    return n;
  }

  /**
   * A reduce that moves the venue toward `expected` without adding exposure.
   * Undefined when the only way to match the book is to add size.
   */
  private excessCut(expected: number, actual: number): { side: "buy" | "sell"; size: number } | undefined {
    if (Math.abs(actual) <= 1e-8) return undefined;
    const same = expected === 0 || Math.sign(expected) === Math.sign(actual);
    if (same && Math.abs(expected) >= Math.abs(actual) - 1e-8) return undefined;
    const target = same ? expected : 0;
    const delta = target - actual;
    if (Math.abs(delta) <= 1e-8) return undefined;
    return { side: delta > 0 ? "buy" : "sell", size: Math.abs(delta) };
  }

  /** One reading of both books. Markets with an order on the way are left out. */
  private async compare(): Promise<{
    byIndex: Map<number, VenueSubaccount>;
    diffs: Map<string, { symbol: string; expected: number; actual: number }[]>;
  }> {
    const busy = new Set(this.busy.keys());
    const byIndex = new Map((await this.venue!.snapshot!()).map((s) => [s.subaccountIndex, s]));
    const main = this.config.accountMode === "main";
    const garuda = this.mode === "live" && this.traderPositions ? await this.traderPositions().catch(() => undefined) : undefined;
    for (const s of this.busy.keys()) busy.add(s);
    const summed = new Map<string, number>();
    if (main) {
      if (garuda) {
        for (const book of Object.values(garuda)) {
          for (const [symbol, size] of Object.entries(book)) summed.set(symbol, (summed.get(symbol) ?? 0) + size);
        }
      } else {
        for (const book of this.positions.values()) {
          for (const [symbol, p] of book) summed.set(symbol, (summed.get(symbol) ?? 0) + p.size);
        }
      }
    }
    const out = new Map<string, { symbol: string; expected: number; actual: number }[]>();
    for (const row of this.accounts.values()) {
      const actual = main ? (byIndex.get(0)?.positions ?? {}) : (byIndex.get(row.subaccountIndex)?.positions ?? {});
      const expectedBook = main ? undefined : garuda ? garuda[row.challengeId] : undefined;
      const expected = main ? undefined : this.positions.get(row.challengeId);
      const symbols = new Set<string>(
        main
          ? [...summed.keys(), ...Object.keys(actual)]
          : [...(expectedBook ? Object.keys(expectedBook) : expected ? expected.keys() : []), ...Object.keys(actual)],
      );
      const diffs: { symbol: string; expected: number; actual: number }[] = [];
      for (const symbol of symbols) {
        if (busy.has(symbol)) continue;
        const e = main ? (summed.get(symbol) ?? 0) : expectedBook ? (expectedBook[symbol] ?? 0) : (expected?.get(symbol)?.size ?? 0);
        const a = actual[symbol] ?? 0;
        if (Math.abs(e - a) > 1e-8) diffs.push({ symbol, expected: e, actual: a });
      }
      out.set(row.challengeId, diffs);
    }
    return { byIndex, diffs: out };
  }

  /**
   * Compare Garuda (live) or the unsent router book (dry run) to Phoenix.
   * Drift is logged and stored for /admin. Live mode halts that account's new exposure.
   * This path does not write a trader fill. Auto-correct, off unless
   * FUNDED_LIVE_AUTO_CORRECT=true, may send a reduce-only order that cuts excess
   * venue size. It does not add exposure and it does not resume the account.
   */
  async reconcile(): Promise<{
    drift: { challengeId: string; symbol: string; expected: number; actual: number }[];
    corrected: { challengeId: string; symbol: string; side?: "buy" | "sell"; size: number; ok: boolean; reason?: string }[];
  }> {
    if (!this.venue?.snapshot || (this.mode !== "live" && this.mode !== "dry_run")) return { drift: [], corrected: [] };
    await this.init();
    for (const p of this.mode === "live" ? await this.store.pending() : []) await this.lookupPending(p).catch(() => undefined);
    const drift: { challengeId: string; symbol: string; expected: number; actual: number }[] = [];
    const corrected: { challengeId: string; symbol: string; side?: "buy" | "sell"; size: number; ok: boolean; reason?: string }[] = [];
    const main = this.config.accountMode === "main";
    const first = await this.compare();
    // An order that is landing shows on one side before the other. Only a difference that stays is drift.
    let steady = first.diffs;
    if ([...first.diffs.values()].some((d) => d.length)) {
      if (this.recheckMs > 0) await new Promise((r) => setTimeout(r, this.recheckMs));
      const second = await this.compare();
      steady = new Map(
        [...first.diffs].map(([id, ds]) => [id, ds.filter((d) => second.diffs.get(id)?.some((x) => x.symbol === d.symbol && x.expected === d.expected && x.actual === d.actual))]),
      );
    }
    const byIndex = first.byIndex;
    for (const row of this.accounts.values()) {
      const expected = main ? undefined : this.positions.get(row.challengeId);
      const diffs = steady.get(row.challengeId) ?? [];
      const col = byIndex.get(main ? 0 : row.subaccountIndex)?.collateralUsd;
      if (col !== undefined && Number.isFinite(col)) {
        row.collateralUsd = col;
        const need = row.accountSizeUsd;
        if (!main && need > 0 && col + DEPOSIT_TOLERANCE_USD >= need && (row.status === "awaiting_deposit" || row.status === "awaiting_registration")) {
          row.status = "deposit_confirmed";
          this.log(`deposit_confirmed challenge=${row.challengeId} sub=${row.subaccountIndex} collateral=${col} required=${need}`);
        }
      }
      row.lastReconcileAt = this.now();
      if (diffs.length) {
        row.drift = true;
        if (this.mode === "live") row.halted = true;
        row.driftDetail = JSON.stringify(diffs);
        for (const d of diffs) drift.push({ challengeId: row.challengeId, ...d });
        this.log(`drift challenge=${row.challengeId} sub=${row.subaccountIndex} mode=${this.mode} ${row.driftDetail}`);
        if (this.mode === "live" && this.config.autoCorrect && !main) {
          for (const d of diffs) {
            const cut = this.excessCut(d.expected, d.actual);
            if (!cut) {
              this.log(`auto_correct skipped challenge=${row.challengeId} symbol=${d.symbol} reason=would_increase`);
              corrected.push({ challengeId: row.challengeId, symbol: d.symbol, size: 0, ok: false, reason: "would_increase" });
              continue;
            }
            const price = expected?.get(d.symbol)?.price ?? 1;
            const res = await this.submit({
              challengeId: row.challengeId,
              clientOrderId: `correct_${row.challengeId}_${d.symbol}_${Math.round(d.expected * 1e6)}_${Math.round(d.actual * 1e6)}`,
              symbol: d.symbol,
              side: cut.side,
              size: cut.size,
              reduceOnly: true,
              refPrice: price > 0 ? price : 1,
              positionSize: d.actual,
              type: "market",
              accountSizeUsd: row.accountSizeUsd,
              source: "correct",
            });
            this.remember(row.challengeId, d.symbol, d.expected, price > 0 ? price : 1);
            corrected.push({
              challengeId: row.challengeId,
              symbol: d.symbol,
              side: cut.side,
              size: cut.size,
              ok: res.ok,
              ...(res.ok ? {} : { reason: res.reason }),
            });
          }
        }
      } else {
        row.drift = false;
        row.driftDetail = undefined;
      }
      await this.persist(row);
    }
    return { drift, corrected };
  }

  /**
   * Flatten every open subaccount with a reduce-only order.
   * Dry run logs the orders and does not send. Halt does not call this.
   */
  async flatten(actor: string): Promise<{ planned: number; sent: number }> {
    await this.init();
    let planned = 0;
    let sent = 0;
    for (const row of this.accounts.values()) {
      const book = this.positions.get(row.challengeId);
      if (!book) continue;
      for (const [symbol, p] of book) {
        if (Math.abs(p.size) < 1e-12) continue;
        planned += 1;
        const order: FundedLiveOrder = {
          challengeId: row.challengeId,
          clientOrderId: `flatten_${row.challengeId}_${symbol}_${this.now()}`,
          symbol,
          side: p.size > 0 ? "sell" : "buy",
          size: Math.abs(p.size),
          reduceOnly: true,
          refPrice: p.price > 0 ? p.price : 1,
          positionSize: p.size,
          type: "market",
          accountSizeUsd: row.accountSizeUsd,
          source: "flatten",
        };
        if (this.mode !== "live" || !this.venue) {
          if (this.mode === "dry_run") await this.recordDryRun(order);
          else this.log(`flatten dry_run challenge=${row.challengeId} sub=${row.subaccountIndex} symbol=${symbol} size=${order.size}`);
          continue;
        }
        const res = await this.submit(order);
        if (res.ok) sent += 1;
      }
    }
    this.log(`flatten actor=${actor} planned=${planned} sent=${sent}`);
    return { planned, sent };
  }
}

/**
 * Parse FUNDED_FIRM_SIGNER_KEYPAIR. A value that starts with '[' is the JSON array.
 * Anything else is a file path; the file holds that same JSON. The bytes are never logged.
 */
export function parseFirmSigner(raw: string): Uint8Array {
  const trimmed = raw.trim();
  const text = trimmed.startsWith("[") ? trimmed : readSignerFile(trimmed);
  let arr: unknown;
  try {
    arr = JSON.parse(text);
  } catch {
    throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR is not valid JSON");
  }
  if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 255)) {
    throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR must be a JSON array of 64 bytes");
  }
  return Uint8Array.from(arr as number[]);
}

function readSignerFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR file could not be read");
  }
}

/**
 * Build the router from the environment. A bad URL or cluster throws, and the caller leaves routing off.
 * The signer is removed from process.env when `env` is process.env. It is never logged.
 * A signing client is constructed only when live was requested AND a signer and API URL exist.
 * Dry run may open a preview client (no key) that builds orders and does not send them.
 */
export async function createFundedLiveFromEnv(
  env: Record<string, string | undefined>,
  deps: {
    store: FundedLiveStore;
    log?: (msg: string) => void;
    openVenue?: (cfg: FundedLiveConfig, secret: Uint8Array) => Promise<FundedVenue>;
    openPreview?: (cfg: FundedLiveConfig) => Promise<FundedVenue>;
    traderPositions?: () => Promise<Record<string, Record<string, number>>>;
  },
): Promise<FundedLiveRouter> {
  const cfg = fundedLiveConfigFromEnv(env);
  const raw = env.FUNDED_FIRM_SIGNER_KEYPAIR;
  if (raw && env === process.env) delete process.env.FUNDED_FIRM_SIGNER_KEYPAIR;
  let venue: FundedVenue | undefined;
  let forceDisabled: string | undefined;
  const log = deps.log ?? ((m: string) => console.log(m));
  if (cfg.enabled && cfg.dryRun && !cfg.authority) forceDisabled = "FUNDED_FIRM_AUTHORITY is not set";
  if (!forceDisabled && cfg.enabled && cfg.dryRun && cfg.apiUrl && deps.openPreview) {
    try {
      venue = await deps.openPreview(cfg);
    } catch (e) {
      log(`preview client not opened: ${safeLog(e instanceof Error ? e.message : String(e))}`);
    }
  }
  if (cfg.enabled && !cfg.dryRun) {
    if (!raw) forceDisabled = "FUNDED_FIRM_SIGNER_KEYPAIR is not set";
    else if (!cfg.apiUrl) forceDisabled = "FUNDED_LIVE_API_URL is not set";
    else if (!deps.openVenue) forceDisabled = "no venue factory";
    else {
      const secret = parseFirmSigner(raw);
      venue = await deps.openVenue(cfg, secret);
    }
  }
  const router = new FundedLiveRouter({
    config: cfg,
    store: deps.store,
    venue,
    log: deps.log,
    driftRecheckMs: 3_000,
    ...(forceDisabled ? { forceDisabled } : {}),
    ...(deps.traderPositions ? { traderPositions: deps.traderPositions } : {}),
  });
  await router.init();
  return router;
}
