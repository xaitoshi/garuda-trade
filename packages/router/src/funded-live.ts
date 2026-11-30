import { createHash } from "node:crypto";
import { FUNDED_LIVE_MARKETS } from "@garuda/rules";

export type FundedLiveMode = "disabled" | "dry_run" | "live";

export interface FundedLiveConfig {
  enabled: boolean;
  /** Default true. Live sends need this false. */
  dryRun: boolean;
  cluster: "devnet";
  markets: string[];
  maxAccountNotionalUsd: number;
  maxGlobalNotionalUsd: number;
  maxAccountDailyLossUsd: number;
  maxGlobalDailyLossUsd: number;
  maxSlippageBps: number;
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
}

export interface FundedVenue {
  readonly name: string;
  place(order: VenueOrder): Promise<{ signature: string; price: number; size: number }>;
  positions(): Promise<Record<string, number>>;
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

/** Stable isolated subaccount index in 1…65535 for one funded account and market. */
export function subaccountIndex(challengeId: string, symbol: string): number {
  const digest = createHash("sha256").update(`${challengeId}:${symbol}`).digest();
  const n = digest.readUInt16BE(0) % 65535;
  return n + 1;
}

const MAINNET_HOSTS = ["mainnet", "api.mainnet-beta", "perp-api.phoenix.trade"];

/** Refuse mainnet and the published Phoenix production API. Localhost and hosts containing "devnet" pass. */
export function assertFundedLiveEndpoint(url: string): void {
  let host = "";
  try {
    host = new URL(url).host.toLowerCase();
  } catch {
    throw new Error(`FUNDED_LIVE URL is not a URL: ${url}`);
  }
  const blob = `${url} ${host}`.toLowerCase();
  if (MAINNET_HOSTS.some((h) => blob.includes(h))) {
    throw new Error(`Refusing ${url}: funded live routing does not talk to mainnet or perp-api.phoenix.trade`);
  }
  const ok = host.includes("devnet") || host.includes("localhost") || host.startsWith("127.0.0.1");
  if (!ok) throw new Error(`Refusing ${host}: funded live routing only accepts a devnet or localhost host`);
}

const num = (env: Record<string, string | undefined>, key: string, def: number, check: (n: number) => boolean = (n) => n > 0): number => {
  const raw = env[key]?.trim();
  if (!raw) return def;
  const n = Number(raw);
  if (!Number.isFinite(n) || !check(n)) throw new Error(`${key} must be a valid number (got "${raw}")`);
  return n;
};

export function fundedLiveConfigFromEnv(env: Record<string, string | undefined> = process.env): FundedLiveConfig {
  const flag = (v: string | undefined) => v?.trim().toLowerCase();
  const cluster = (env.FUNDED_LIVE_CLUSTER ?? "devnet").trim().toLowerCase();
  if (cluster !== "devnet") throw new Error(`FUNDED_LIVE_CLUSTER must be devnet (got "${cluster}")`);
  const rpcUrl = env.FUNDED_LIVE_RPC_URL?.trim() || "https://api.devnet.solana.com";
  assertFundedLiveEndpoint(rpcUrl);
  const apiUrl = env.FUNDED_LIVE_API_URL?.trim() || undefined;
  if (apiUrl) assertFundedLiveEndpoint(apiUrl);
  const markets = (env.FUNDED_LIVE_MARKETS?.trim() || FUNDED_LIVE_MARKETS.join(","))
    .split(",")
    .map((s) => s.trim().toUpperCase().replace(/-?PERP$/, ""))
    .filter(Boolean);
  return {
    enabled: flag(env.FUNDED_LIVE_ROUTING) === "true" || flag(env.FUNDED_LIVE_ROUTING) === "1",
    dryRun: !(flag(env.FUNDED_LIVE_DRY_RUN) === "false" || flag(env.FUNDED_LIVE_DRY_RUN) === "0"),
    cluster: "devnet",
    markets,
    maxAccountNotionalUsd: num(env, "FUNDED_LIVE_MAX_ACCOUNT_NOTIONAL_USD", 50_000),
    maxGlobalNotionalUsd: num(env, "FUNDED_LIVE_MAX_GLOBAL_NOTIONAL_USD", 250_000),
    maxAccountDailyLossUsd: num(env, "FUNDED_LIVE_MAX_ACCOUNT_LOSS_USD", 1_500),
    maxGlobalDailyLossUsd: num(env, "FUNDED_LIVE_MAX_GLOBAL_LOSS_USD", 5_000),
    maxSlippageBps: num(env, "FUNDED_LIVE_MAX_SLIPPAGE_BPS", 50, (n) => n > 0 && n <= 1_000),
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

export interface FundedLiveStore {
  getByClient(challengeId: string, clientOrderId: string): Promise<FundedLiveAttempt | undefined>;
  insert(row: FundedLiveAttempt): Promise<void>;
  getState(key: string): Promise<string | undefined>;
  setState(key: string, value: string, now: number): Promise<void>;
  list(challengeId?: string): Promise<FundedLiveAttempt[]>;
}

export class InMemoryFundedLiveStore implements FundedLiveStore {
  rows: FundedLiveAttempt[] = [];
  state = new Map<string, string>();
  async getByClient(challengeId: string, clientOrderId: string) {
    return this.rows.find((r) => r.challengeId === challengeId && r.clientOrderId === clientOrderId && r.status === "sent");
  }
  async insert(row: FundedLiveAttempt) {
    this.rows.push(row);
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
}

export class MockFundedVenue implements FundedVenue {
  readonly name = "mock";
  calls: VenueOrder[] = [];
  /** Throw this many times before a client order id succeeds. */
  failTimes = 0;
  error: Error = new VenueError("transient", true);
  private seen = new Map<string, { signature: string; price: number; size: number }>();
  book: Record<string, number> = {};

  async place(order: VenueOrder) {
    const prior = this.seen.get(order.clientOrderId);
    if (prior) return prior;
    this.calls.push(order);
    if (this.failTimes > 0) {
      this.failTimes -= 1;
      throw this.error;
    }
    const res = { signature: `sig_${this.calls.length}`, price: order.limitPrice, size: order.size };
    this.seen.set(order.clientOrderId, res);
    const sign = order.side === "buy" ? 1 : -1;
    this.book[order.symbol] = (this.book[order.symbol] ?? 0) + sign * order.size;
    return res;
  }

  async positions() {
    return { ...this.book };
  }
}

const dayKey = (now: number) => new Date(now).toISOString().slice(0, 10);

export interface FundedLiveStatus {
  mode: FundedLiveMode;
  reason?: string;
  halted: boolean;
  dryRun: boolean;
  markets: string[];
  cluster: "devnet";
  delegateKeyLoaded: boolean;
  exposureUsd: number;
  dailyPnlUsd: number;
}

/**
 * Routes funded market orders to a firm Phoenix account.
 * Off unless FUNDED_LIVE_ROUTING=true. Dry-run unless FUNDED_LIVE_DRY_RUN=false.
 * Never constructed against a mainnet URL: the config parser throws first.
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

  constructor(deps: {
    config: FundedLiveConfig;
    store: FundedLiveStore;
    venue?: FundedVenue;
    now?: () => number;
    log?: (msg: string) => void;
    /** Set when live was requested but refused (missing signer or URL). */
    forceDisabled?: string;
  }) {
    this.config = deps.config;
    this.store = deps.store;
    this.venue = deps.venue;
    this.now = deps.now ?? Date.now;
    this.log = deps.log ?? ((m) => console.log(`[funded-live] ${m}`));
    if (!deps.config.enabled || deps.forceDisabled) {
      this.mode = "disabled";
      this.modeReason = deps.forceDisabled ?? "FUNDED_LIVE_ROUTING is not true";
    } else if (deps.config.dryRun) {
      this.mode = "dry_run";
    } else if (!deps.venue) {
      this.mode = "disabled";
      this.modeReason = "live routing needs a devnet venue (FUNDED_LIVE_API_URL and FUNDED_FIRM_SIGNER_KEYPAIR)";
    } else {
      this.mode = "live";
    }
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

  async init(): Promise<void> {
    this.haltCache = (await this.store.getState("halt")) === "1";
  }

  async halt(actor: string): Promise<void> {
    this.haltCache = true;
    await this.store.setState("halt", "1", this.now());
    this.log(`halt actor=${actor}`);
  }

  async resume(actor: string): Promise<void> {
    if (this.mode === "disabled") throw new Error(this.modeReason ?? "routing disabled");
    this.haltCache = false;
    await this.store.setState("halt", "0", this.now());
    this.log(`resume actor=${actor}`);
  }

  async status(): Promise<FundedLiveStatus> {
    await this.init();
    const pnl = Number((await this.store.getState(`pnl:${dayKey(this.now())}`)) ?? "0");
    return {
      mode: this.mode,
      ...(this.modeReason ? { reason: this.modeReason } : {}),
      halted: this.haltCache,
      dryRun: this.config.dryRun,
      markets: this.config.markets,
      cluster: "devnet",
      delegateKeyLoaded: Boolean(this.venue),
      exposureUsd: this.exposure(),
      dailyPnlUsd: Number.isFinite(pnl) ? pnl : 0,
    };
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

  private exposure(): number {
    let n = 0;
    for (const book of this.positions.values()) for (const p of book.values()) n += Math.abs(p.size) * p.price;
    return n;
  }

  private accountExposure(challengeId: string, symbol: string, nextSize: number, price: number): number {
    const book = this.positions.get(challengeId);
    let n = 0;
    if (book) for (const [sym, p] of book) n += Math.abs(sym === symbol ? nextSize : p.size) * (sym === symbol ? price : p.price);
    else n = Math.abs(nextSize) * price;
    if (!book?.has(symbol)) n += 0;
    return n;
  }

  private remember(challengeId: string, symbol: string, size: number, price: number) {
    let book = this.positions.get(challengeId);
    if (!book) this.positions.set(challengeId, (book = new Map()));
    if (Math.abs(size) < 1e-12) book.delete(symbol);
    else book.set(symbol, { size, price });
  }

  private limitPrice(side: "buy" | "sell", ref: number): number {
    const slip = this.config.maxSlippageBps / 10_000;
    return side === "buy" ? ref * (1 + slip) : ref * (1 - slip);
  }

  /**
   * Dry-run audit only. The caller still simulates the fill.
   * Never throws into the order path.
   */
  async recordDryRun(order: FundedLiveOrder): Promise<void> {
    if (this.mode !== "dry_run") return;
    const allowed = this.config.markets.includes(order.symbol);
    const row: FundedLiveAttempt = {
      id: `fl_${order.challengeId}_${order.clientOrderId}`,
      clientOrderId: order.clientOrderId,
      challengeId: order.challengeId,
      symbol: order.symbol,
      side: order.side,
      size: order.size,
      notional: order.size * order.refPrice,
      status: allowed ? "dry_run" : "skipped",
      subaccountIndex: subaccountIndex(order.challengeId, order.symbol),
      attempts: 0,
      ts: this.now(),
      ...(allowed ? {} : { error: "not_on_live_book" }),
    };
    await this.store.insert(row);
    this.log(`dry_run challenge=${order.challengeId} symbol=${order.symbol} size=${order.size} status=${row.status}`);
  }

  async submit(order: FundedLiveOrder): Promise<FundedLiveFill | FundedLiveReject> {
    if (this.mode !== "live" || !this.venue) return { ok: false, reason: this.modeReason ?? "funded_live_disabled" };
    const prior = await this.store.getByClient(order.challengeId, order.clientOrderId);
    if (prior?.status === "sent" && prior.price !== undefined) {
      this.log(`idempotent challenge=${order.challengeId} client=${order.clientOrderId} sig=${prior.signature ?? "-"}`);
      return { ok: true, price: prior.price, size: prior.size, signature: prior.signature, subaccountIndex: prior.subaccountIndex, liquidity: "taker" };
    }
    if (!this.config.markets.includes(order.symbol)) return { ok: false, reason: "not_on_live_book" };
    const signed = order.side === "buy" ? order.size : -order.size;
    const next = order.positionSize + signed;
    const increasing = Math.abs(next) > Math.abs(order.positionSize) + 1e-9;
    await this.init();
    if (increasing && this.haltCache) return { ok: false, reason: "funded_live_halted" };
    const notional = order.size * order.refPrice;
    if (increasing) {
      const acct = this.accountNotionalAfter(order);
      if (acct > this.config.maxAccountNotionalUsd + 1e-6) return { ok: false, reason: "account_notional_limit" };
      if (this.exposure() + notional > this.config.maxGlobalNotionalUsd + 1e-6) return { ok: false, reason: "global_notional_limit" };
      const day = dayKey(this.now());
      const acctPnl = Number((await this.store.getState(`pnl:${day}:${order.challengeId}`)) ?? "0");
      const globalPnl = Number((await this.store.getState(`pnl:${day}`)) ?? "0");
      if (-acctPnl >= this.config.maxAccountDailyLossUsd) return { ok: false, reason: "account_loss_limit" };
      if (-globalPnl >= this.config.maxGlobalDailyLossUsd) return { ok: false, reason: "global_loss_limit" };
    }
    const sub = subaccountIndex(order.challengeId, order.symbol);
    const limit = this.limitPrice(order.side, order.refPrice);
    let lastError = "venue_failed";
    let attempts = 0;
    for (let i = 0; i < this.config.retries; i++) {
      attempts += 1;
      try {
        const fill = await this.venue.place({
          clientOrderId: order.clientOrderId,
          symbol: order.symbol,
          side: order.side,
          size: order.size,
          limitPrice: limit,
          reduceOnly: order.reduceOnly || !increasing,
          subaccountIndex: sub,
          collateralUsd: increasing ? notional / 3 : 0,
        });
        const row: FundedLiveAttempt = {
          id: `fl_${order.challengeId}_${order.clientOrderId}`,
          clientOrderId: order.clientOrderId,
          challengeId: order.challengeId,
          symbol: order.symbol,
          side: order.side,
          size: fill.size,
          price: fill.price,
          notional: fill.size * fill.price,
          status: "sent",
          signature: fill.signature,
          subaccountIndex: sub,
          attempts,
          ts: this.now(),
        };
        await this.store.insert(row);
        this.remember(order.challengeId, order.symbol, next, fill.price);
        this.log(`sent challenge=${order.challengeId} symbol=${order.symbol} size=${fill.size} sig=${fill.signature} sub=${sub}`);
        return { ok: true, price: fill.price, size: fill.size, signature: fill.signature, subaccountIndex: sub, liquidity: "taker" };
      } catch (e) {
        const retryable = !(e instanceof VenueError) || e.retryable;
        lastError = e instanceof Error ? e.message : String(e);
        this.log(`attempt challenge=${order.challengeId} symbol=${order.symbol} n=${attempts} err=${lastError}`);
        if (!retryable) break;
      }
    }
    await this.store.insert({
      id: `fl_${order.challengeId}_${order.clientOrderId}_fail_${this.now()}`,
      clientOrderId: order.clientOrderId,
      challengeId: order.challengeId,
      symbol: order.symbol,
      side: order.side,
      size: order.size,
      notional,
      status: "failed",
      error: lastError,
      subaccountIndex: sub,
      attempts,
      ts: this.now(),
    });
    return { ok: false, reason: "venue_failed" };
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
   * Compare the venue aggregate to the sum of routed positions.
   * Drift halts new exposure and is logged. It does not write a trader fill.
   */
  async reconcile(): Promise<{ drift: { symbol: string; expected: number; actual: number }[] }> {
    if (!this.venue || this.mode !== "live") return { drift: [] };
    const expected: Record<string, number> = {};
    for (const book of this.positions.values()) {
      for (const [sym, p] of book) expected[sym] = (expected[sym] ?? 0) + p.size;
    }
    const actual = await this.venue.positions();
    const symbols = new Set([...Object.keys(expected), ...Object.keys(actual)]);
    const drift: { symbol: string; expected: number; actual: number }[] = [];
    for (const symbol of symbols) {
      const e = expected[symbol] ?? 0;
      const a = actual[symbol] ?? 0;
      if (Math.abs(e - a) > 1e-8) drift.push({ symbol, expected: e, actual: a });
    }
    if (drift.length) {
      await this.halt("drift");
      this.log(`drift ${JSON.stringify(drift)} halt`);
    }
    return { drift };
  }
}

/** Parse FUNDED_FIRM_SIGNER_KEYPAIR. Never logs the value. */
export function parseFirmSigner(raw: string): Uint8Array {
  let arr: unknown;
  try {
    arr = JSON.parse(raw);
  } catch {
    throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR is not valid JSON");
  }
  if (!Array.isArray(arr) || arr.length !== 64 || !arr.every((n) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 255)) {
    throw new Error("FUNDED_FIRM_SIGNER_KEYPAIR must be a JSON array of 64 bytes");
  }
  return Uint8Array.from(arr as number[]);
}

/**
 * Build the router from the environment. A bad URL or cluster throws, and the caller leaves routing off.
 * The signer is removed from process.env when `env` is process.env. It is never logged.
 * The devnet SDK client is constructed only when live was requested AND a signer and API URL exist.
 * This function does not import the SDK. `openVenue` does, and only the server passes it.
 */
export async function createFundedLiveFromEnv(
  env: Record<string, string | undefined>,
  deps: {
    store: FundedLiveStore;
    log?: (msg: string) => void;
    openVenue?: (cfg: FundedLiveConfig, secret: Uint8Array) => Promise<FundedVenue>;
  },
): Promise<FundedLiveRouter> {
  const cfg = fundedLiveConfigFromEnv(env);
  const raw = env.FUNDED_FIRM_SIGNER_KEYPAIR;
  if (raw && env === process.env) delete process.env.FUNDED_FIRM_SIGNER_KEYPAIR;
  let venue: FundedVenue | undefined;
  let forceDisabled: string | undefined;
  if (cfg.enabled && !cfg.dryRun) {
    if (!raw) forceDisabled = "FUNDED_FIRM_SIGNER_KEYPAIR is not set";
    else if (!cfg.apiUrl) forceDisabled = "FUNDED_LIVE_API_URL is not set";
    else if (!deps.openVenue) forceDisabled = "no devnet venue factory";
    else {
      const secret = parseFirmSigner(raw);
      venue = await deps.openVenue(cfg, secret);
    }
  }
  const router = new FundedLiveRouter({ config: cfg, store: deps.store, venue, log: deps.log, ...(forceDisabled ? { forceDisabled } : {}) });
  await router.init();
  return router;
}
