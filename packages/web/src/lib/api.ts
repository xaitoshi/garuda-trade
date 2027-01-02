import { API_URL } from "./config";
import type { EarlyOutcome, EarlyStatus, KnightInfo, Candle, MarketTrade, ChallengeState, ConfirmOutcome, Health, MarketView, PaymentInstructions, PaymentOrder, PayoutQuote, PurchaseAllowance, PayoutView, PlaceOrderResult, ReversePositionResult, ReviveInfo, Rules, TierId } from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: unknown,
    /** Code failures: used, exhausted, already_used_by_wallet, expired, revoked, invalid (docs/prd/used-code-notice.md). */
    readonly reason?: string,
  ) {
    super(message);
  }
}

let token: string | undefined;
let onUnauthorized: (() => void) | undefined;
export const setApiToken = (t: string | undefined) => void (token = t);
export const setUnauthorizedHandler = (fn: (() => void) | undefined) => void (onUnauthorized = fn);

/** A read that takes longer than this is abandoned, so a stalled API shows as slow instead of loading forever. */
export const READ_TIMEOUT_MS = 10_000;

/** Worth retrying quietly: nothing came back (timeout, network) or the API failed on its side (5xx). 4xx are real answers. */
export const isTransient = (e: unknown): boolean => e instanceof ApiError && (e.status === 0 || e.status >= 500);

async function call<T>(path: string, init: { method?: string; body?: unknown; headers?: Record<string, string>; auth?: boolean; okStatuses?: number[]; timeoutMs?: number } = {}): Promise<T> {
  const headers: Record<string, string> = { ...init.headers };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.auth !== false && token) headers.authorization = `Bearer ${token}`;
  const method = init.method ?? "GET";
  // Reads time out; writes (orders, payments) are left to finish so a slow answer is never mistaken for a failed write.
  const timeoutMs = init.timeoutMs ?? (method === "GET" ? READ_TIMEOUT_MS : undefined);
  const ctl = timeoutMs ? new AbortController() : undefined;
  const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : undefined;
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${API_URL}${path}`, { method, headers, body: init.body === undefined ? undefined : JSON.stringify(init.body), signal: ctl?.signal });
    text = await res.text();
  } catch {
    if (ctl?.signal.aborted) throw new ApiError(0, "timeout", `The Garuda API did not answer within ${Math.round(timeoutMs! / 1000)}s`);
    throw new ApiError(0, "network", "Cannot reach the Garuda API");
  } finally {
    if (timer) clearTimeout(timer);
  }
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    data = undefined;
  }
  if (res.ok || init.okStatuses?.includes(res.status)) return data as T;
  const d = (data ?? {}) as { error?: string; message?: string; detail?: unknown; reason?: unknown };
  if (res.status === 401 && token) onUnauthorized?.();
  throw new ApiError(res.status, d.error ?? `http_${res.status}`, d.message ?? d.error ?? `Request failed (${res.status})`, d.detail, typeof d.reason === "string" ? d.reason : undefined);
}

const post = <T>(path: string, body?: unknown, headers?: Record<string, string>, okStatuses?: number[]) => call<T>(path, { method: "POST", body: body ?? {}, headers, okStatuses });

export const api = {
  /**
   * Squire launch state. null when the server has no launch routes (older server, stub).
   * Sends the session token when there is one, so the server can set `squire.testSlot` for this wallet only.
   */
  launch: () => call<import("./types").LaunchStatus>("/launch").catch((e) => {
    if (e instanceof ApiError && e.status === 404) return null;
    throw e;
  }),
  joinWaitlist: (tier: TierId, email: string) => post<{ status: "joined" | "already"; tier: TierId }>("/waitlist", { tier, email }, undefined, [200, 201]),
  /** Mainnet blockhash from the server's RPC (mainnet checkout only). */
  blockhash: () => call<{ blockhash: string; lastValidBlockHeight: number }>("/purchases/blockhash"),
  health: () => call<Health>("/health", { auth: false }),
  rules: () => call<Rules>("/rules", { auth: false }),
  market: (symbol: string, depth = 14) => call<MarketView>(`/markets/${symbol}?depth=${depth}`, { auth: false }),
  trades: (symbol: string, limit = 40) => call<{ trades: MarketTrade[]; source: string }>(`/markets/${symbol}/trades?limit=${limit}`, { auth: false }),
  candles: (symbol: string, tf: string, limit = 120) => call<{ candles: Candle[]; source: string }>(`/markets/${symbol}/candles?tf=${tf}&limit=${limit}`, { auth: false }),
  echoesCandles: (symbol: string, tf: string) =>
    call<{
      candles: Candle[];
      source: string;
      sources?: string[];
      bars?: number;
      earliest?: number | null;
      latest?: number | null;
      note?: string;
    }>(`/markets/${symbol}/candles?tf=${tf}&deep=1`, { auth: false, timeoutMs: 45_000 }),

  nonce: (wallet: string) => post<{ nonce: string; message: string }>("/auth/nonce", { wallet }),
  verify: (wallet: string, nonce: string, signature: string, ref?: { code: string; capturedAt?: number }) =>
    post<{ token: string; wallet: string; expiresAt: number }>("/auth/verify", { wallet, nonce, signature, ref: ref?.code, capturedAt: ref?.capturedAt }),
  /** Privy sign-in: trade a Privy access token for a Garuda session on one of the user's Solana wallets. */
  privyLogin: (accessToken: string, wallet?: string, ref?: { code: string; capturedAt?: number }) =>
    post<{ token: string; wallet: string; expiresAt: number; embedded: boolean }>("/auth/privy", { accessToken, wallet, ref: ref?.code, capturedAt: ref?.capturedAt }),
  logout: () => post<{ ok: true }>("/auth/logout"),
  /** Owner-only contact email. Never returned by public Social or leaderboard routes. */
  accountEmail: () => call<{ email: string | null; promptDismissed: boolean; emailUpdatedAt: number | null }>("/account/email"),
  saveAccountEmail: (email: string | null) => call<{ email: string | null; promptDismissed: boolean; emailUpdatedAt: number | null }>("/account/email", { method: "PUT", body: { email } }),
  dismissAccountEmailPrompt: () => post<{ email: string | null; promptDismissed: boolean; emailUpdatedAt: number | null }>("/account/email/dismiss"),

  challenges: () => call<{ challenges: ChallengeState[] }>("/challenges").then((r) => r.challenges),
  challenge: (id: string) => call<ChallengeState>(`/challenges/${id}`),
  accountLog: (id: string) => call<{ entries: ChallengeState["combatLog"] }>(`/challenges/${id}/combat-log?limit=500`),
  createDemo: (knight?: string, wallet?: string) => post<ChallengeState>("/challenges", { tier: "demo", knight, wallet }),
  createFunded: (tier: TierId, knightAsset?: string, wallet?: string) => post<ChallengeState>("/challenges", { tier, stage: "funded", knightAsset, wallet }),
  /** Path to Funded: claim the funded account on a passed challenge (then the risk review). */
  claimFunded: (id: string) => post<ChallengeState>(`/challenges/${id}/claim`),
  placeOrder: (id: string, o: { symbol: string; side: "buy" | "sell"; size: number; type: "market" | "limit" | "stop"; limitPrice?: number; triggerPrice?: number; reduceOnly?: boolean; takeProfit?: number; stopLoss?: number }) =>
    post<PlaceOrderResult>(`/challenges/${id}/orders`, o, undefined, [422]),
  /** Close the open position and open the opposite side at the same base size. */
  reversePosition: (id: string, market: string, side: "long" | "short", idempotencyKey: string) =>
    post<ReversePositionResult>(`/challenges/${id}/positions/${encodeURIComponent(market)}/reverse`, { side }, { "idempotency-key": idempotencyKey }, [409, 422]),
  /** Same order as the terminal, plus source miniapp and a new Idempotency-Key. The terminal does not call this. */
  deskOrder: (id: string, o: { symbol: string; side: "buy" | "sell"; size: number; type: "market" | "limit" | "stop"; limitPrice?: number; triggerPrice?: number; reduceOnly?: boolean; takeProfit?: number; stopLoss?: number }) =>
    post<PlaceOrderResult>(`/challenges/${id}/orders`, { ...o, source: "miniapp" }, { "idempotency-key": globalThis.crypto.randomUUID() }, [422]),
  reactivate: (id: string) => post<ChallengeState>(`/challenges/${id}/reactivate`),
  cancelOrder: (id: string, orderId: string) => call<unknown>(`/challenges/${id}/orders/${orderId}`, { method: "DELETE" }),
  /**
   * Store a take-profit and/or stop-loss on a resting entry. Null clears that side.
   * The order is not replaced. The prices become working orders when the entry fills.
   */
  setOrderBracket: (id: string, orderId: string, body: { takeProfit?: number | null; stopLoss?: number | null }) =>
    call<PlaceOrderResult>(`/challenges/${id}/orders/${orderId}/bracket`, { method: "PATCH", body, okStatuses: [422] }),
  revive: (id: string) => post<{ state: ChallengeState }>(`/challenges/${id}/revive`, {}, { "idempotency-key": `web-revive-${id}` }),
  knights: () => call<{ knights: KnightInfo[] }>("/knights").then((r) => r.knights, () => null),
  reviveInfo: (id: string) => call<ReviveInfo>(`/challenges/${id}/revive`),
  payoutQuote: (id: string) => call<PayoutQuote>(`/challenges/${id}/payout-quote`),
  /** Request the account's full profit as USDC to the signed-in wallet. Re-sending the same key never pays twice. */
  requestPayout: (id: string, idempotencyKey: string) => post<PayoutView>(`/challenges/${id}/payouts`, undefined, { "idempotency-key": idempotencyKey }),
  /** Payouts switched off on the server is an answer too: there are none. Pages must not wait for a list that never comes. */
  payouts: () => call<{ payouts: PayoutView[] }>("/payouts").then((r) => r.payouts, (e: unknown) => {
    if (e instanceof ApiError && e.code === "payouts_disabled") return [];
    throw e;
  }),

  quoteChallenge: (tier: TierId, knightName?: string, knightAsset?: string, quantity?: number, code?: string, usePoints?: boolean) =>
    post<PaymentInstructions>("/purchases/challenge", { tier, knightName, knightAsset, ...(quantity && quantity > 1 ? { quantity } : {}), ...(code ? { code } : {}), ...(usePoints ? { usePoints: true } : {}) }),
  /** One unused knight name, held for this checkout. */
  suggestKnightName: (holder: string) => call<{ name: string; expiresAt: number }>(`/knights/suggest-name?holder=${encodeURIComponent(holder)}`, { auth: false }),
  knightNameAvailable: (name: string, holder: string) => call<{ name: string; available: boolean; alternative?: string }>(`/knights/name-available?name=${encodeURIComponent(name)}&holder=${encodeURIComponent(holder)}`, { auth: false }),
  /** Garuda Points for the signed-in wallet (docs/prd/points.md). */
  points: () => call<import("./points").PointsView>("/points"),
  /** How many accounts of a tier the signed-in wallet may still buy. */
  purchaseAllowance: (tier: TierId) => call<PurchaseAllowance>(`/purchases/allowance?tier=${encodeURIComponent(tier)}`),
  quoteRevive: (challengeId: string) => post<PaymentInstructions>("/purchases/revive", { challengeId }),
  confirm: (orderId: string, signature: string) => post<ConfirmOutcome>(`/purchases/${orderId}/confirm`, { signature }, undefined, [202]),
  /** Cover the SOL fee on this open checkout payment. 404 when sponsorship is off. */
  sponsorPayment: (orderId: string, transaction: string) => post<{ signature: string }>(`/purchases/${orderId}/sponsor`, { transaction }),
  order: (orderId: string) => call<PaymentOrder>(`/purchases/${orderId}`),
  /** Garuda Beta Access (/early). */
  earlyStatus: () => call<EarlyStatus>("/early/status", { auth: false }),
  earlyClaim: (wallet: string, email: string, payer?: string) => call<EarlyOutcome>("/early/claim", { method: "POST", body: { wallet, email, payer }, auth: false }),
  earlyConfirm: (claimId: string, signature: string, payer?: string) =>
    call<EarlyOutcome | { status: "pending"; claimId: string }>(`/early/claim/${claimId}/confirm`, { method: "POST", body: { signature, payer }, auth: false, okStatuses: [202] }),
  /** Stub server only: registers a simulated USDC transfer for the quote and returns its signature. */
  stubPay: (orderId: string) => post<{ signature: string }>("/dev/stub-pay", { orderId }),

  transparency: () => call<Record<string, unknown>>("/verify", { auth: false }),
  stats: () => call<{ payouts: { count: number; totalUsd: number; medianTimeToPayMs: number | null }; fundedAccounts: number; fundedLiveRouting: string; note: string }>("/stats", { auth: false }),
  treasury: () => call<{ address: string; explorerUrl: string; sol: number | null; usdc: number | null; reason?: string }>("/treasury", { auth: false }),
  leaderboard: () => call<{ rows: import("./leaderboard").LeaderboardRow[] }>("/leaderboard", { auth: false }),
  mini: <T>(path: string) => call<T>(path, { auth: false, headers: { accept: "application/json" } }),
  publicAccount: (id: string) => call<Record<string, unknown>>(`/public/accounts/${id}`, { auth: false }),
  markCeremony: (id: string, ceremonyId: string) => post<ChallengeState>(`/challenges/${id}/ceremonies/${ceremonyId}/seen`),
  setListing: (id: string, listed: boolean, showWallet: boolean) => call<ChallengeState>(`/challenges/${id}/listing`, { method: "PUT", body: { listed, showWallet } }),
  lookupCode: (code: string) => call<{ code: string; status: string; tier: string; accountSize: number }>(`/claim/lookup?code=${encodeURIComponent(code)}`, { auth: false }),
  redeemCode: (code: string, knight?: string, tier?: TierId) => post<{ state: ChallengeState }>(`/claim/redeem`, { code, knight, ...(tier ? { tier } : {}) }),
  /** Free Squire with the knight: build the mint the wallet signs (or open directly when knights are off). */
  prepareClaim: (code: string, knight?: string, tier?: TierId) => post<import("./claimMint").ClaimPrepare>("/claim/prepare", { code, knight, ...(tier ? { tier } : {}) }),
  /** User signs first: hand the wallet-signed mint back; the server co-signs, sends and opens the account. */
  submitClaim: (code: string, transaction: string, ticket: string) => post<import("./claimMint").ClaimSubmit>("/claim/submit", { code, transaction, ticket }),
  /** Opens the account once the claim's knight is onchain. 409 mint_not_found until then. */
  confirmClaim: (code: string) => post<import("./claimMint").ClaimConfirm>("/claim/confirm", { code }),
  /** Validate only: same errors as redeem, writes nothing. Signed in. */
  checkCode: (code: string, tier: TierId = "squire", quantity?: number) => post<import("./claimCode").CodeCheck>(`/claim/check`, { code, tier, ...(quantity && quantity > 1 ? { quantity } : {}) }),
  admin: (token: string, path: string, method = "GET", body?: unknown) =>
    call<Record<string, unknown>>(path, { method, body, auth: false, headers: { authorization: `Bearer ${token}` } }),

  v1Markets: () => call<{ markets: { symbol: string; class?: string; maxLeverage?: number; tradable: boolean }[] }>("/v1/markets", { auth: false }),
  v1Backtest: (body: Record<string, unknown>) => post<{ id: string; result: SandboxBacktest }>("/v1/sandbox/backtests", body),
  v1Backtests: () => call<{ backtests: BacktestListItem[] }>("/v1/sandbox/backtests"),
  v1BacktestById: (id: string) => call<{ id: string; createdAt: number; request: Record<string, unknown> | null; result: SandboxBacktest }>(`/v1/sandbox/backtests/${encodeURIComponent(id)}`),
  v1ChatStatus: () => call<{ enabled: boolean; message?: string }>("/v1/sandbox/chat/status", { auth: false }),
  v1ChatThread: () => call<{ enabled: boolean; thread: ChatSnapshot | null }>("/v1/sandbox/chat/thread"),
  v1ChatThreads: () => call<{ enabled: boolean; threads: { id: string; title: string; updatedAt: number; createdAt: number; preview?: string }[] }>("/v1/sandbox/chat/threads"),
  v1ChatThreadById: (id: string) => call<{ thread: ChatSnapshot }>(`/v1/sandbox/chat/threads/${encodeURIComponent(id)}`),
  v1RenameChat: (id: string, title: string) => call<{ id: string; title: string }>(`/v1/sandbox/chat/threads/${encodeURIComponent(id)}`, { method: "PATCH", body: { title } }),
  v1DeleteChat: (id: string) => call<{ id: string; deleted: boolean }>(`/v1/sandbox/chat/threads/${encodeURIComponent(id)}`, { method: "DELETE" }),
  v1Chat: (message: string, threadId?: string) => call<ChatReply>("/v1/sandbox/chat", { method: "POST", body: { message, threadId }, timeoutMs: 120_000 }),
  v1CreateKey: (body: Record<string, unknown>) => post<{ id: string; secret: string; mode: string; scopes: string[]; accountId: string }>("/v1/keys", body),
  v1Keys: () => call<{ keys: { id: string; name: string; mode: string; scopes: string[]; accountId: string; revokedAt?: number }[] }>("/v1/keys"),
  v1RevokeKey: (id: string) => call<{ id: string }>(`/v1/keys/${id}`, { method: "DELETE" }),
  v1Paper: (tier: string, reset = false) => post<{ account: SandboxAccount }>("/v1/sandbox/accounts", { tier, reset }),
  v1Account: () => call<{ account: SandboxAccount }>("/v1/account"),
  v1Place: (body: Record<string, unknown>) => post<{ accepted: boolean; account: SandboxAccount }>("/v1/orders", body),

  referralClick: (code: string, visitorId: string) => post<{ counted: boolean }>("/referrals/click", { code, visitorId }),
  bindReferral: (code: string, capturedAt?: number) => post<{ bound: boolean; already?: boolean; reason?: string; code?: string }>("/account/referral/bind", { code, capturedAt }),
  referralDashboard: () => call<ReferralDashboard>("/account/referral"),
  claimReferralCode: (code?: string) => post<{ code: string; createdAt: number }>("/account/referral/code", code ? { code } : {}),
  personalKeys: () => call<{ keys: PersonalKey[] }>("/account/api-keys"),
  createPersonalKey: (name: string) => post<{ id: string; secret: string; secretShownOnce: boolean; mode: string; scopes: string[] }>("/account/api-keys", { name, scopes: ["read", "trade"] }),
  revokePersonalKey: (id: string) => call<{ id: string; revokedAt: number }>(`/account/api-keys/${id}`, { method: "DELETE" }),
  agents: () => call<{ agents: import("./agents").AgentView[] }>("/v1/agents"),
  createAgent: (body: { name: string; accountKind: "sandbox" | "pixel_knight"; accountId?: string; avatar?: string; strategyNote?: string }) =>
    post<import("./agents").AgentCreateResult>("/v1/agents", body),
  rotateAgentKey: (id: string) => post<import("./agents").AgentCreateResult>(`/v1/agents/${encodeURIComponent(id)}/keys`),
  deleteAgent: (id: string) => call<{ id: string; deleted: boolean }>(`/v1/agents/${encodeURIComponent(id)}`, { method: "DELETE" }),
  competition: () => call<{ name: string; accountSize: number; feeUsd: number; apiOnly: boolean; entry: string; rules: Record<string, number> }>("/competition", { auth: false }),
  competitionLeaderboard: () => call<{ rows: import("./agents").CompetitionRow[] }>("/competition/leaderboard", { auth: false }),
  enrollAgent: (agentId: string) => post<{ enrolled: boolean; agent: import("./agents").AgentView }>("/competition/enroll", { agentId }),
  withdrawAgent: (agentId: string) => post<{ enrolled: boolean; agent: import("./agents").AgentView }>("/competition/withdraw", { agentId }),
};

export interface ReferralDashboard {
  code: string | null;
  rateBps: number;
  standardRateBps: number;
  affiliate: boolean;
  stats: { clicks: number; signups: number; purchases: number; earnedUsd: number; pendingUsd: number; paidUsd: number };
}

export interface PersonalKey {
  id: string;
  name: string;
  mode: string;
  scopes: string[];
  accountId: string;
  createdAt: number;
  revokedAt?: number;
}

export interface SandboxAccount {
  id: string;
  mode: string;
  tier: string;
  status: string;
  balance: number;
  equity: number;
  startingBalance: number;
  positions: { symbol: string; side: string; size: number; entryPrice: number; unrealizedPnl: number }[];
}

export interface BacktestStats {
  startingBalance: number;
  endingBalance: number;
  pnl: number;
  pnlPct: number;
  roundTrips: number;
  wins: number;
  losses: number;
  winRate: number | null;
  fills: number;
  fees: number;
  maxDrawdown: number;
  maxDrawdownPct: number;
  funding: "applied" | "unavailable";
  openPosition: boolean;
}

export interface TemplateSpec {
  name: "rsi" | "ma_cross" | "breakout";
  fast?: number;
  slow?: number;
  lookback?: number;
  notionalUsd?: number;
  period?: number;
  entryBelow?: number;
  entryAbove?: number;
  exitLevel?: number;
  side?: "long" | "short" | "both";
  stopLossPct?: number;
  takeProfitPct?: number;
}

export interface ParsedSpec {
  symbol: string;
  timeframe: string;
  tier: string;
  lastDays?: number;
  from?: number;
  to?: number;
  template: TemplateSpec;
  spreadBps?: number;
  slippageBps?: number;
}

export interface RunCard {
  backtestId: string;
  spec: ParsedSpec;
  range: { from: number; to: number };
  stats: BacktestStats;
  summary: string;
  passed: boolean;
  status: string;
  attribution?: string;
  candleNote?: string;
}

export interface ChatMessageView {
  id: string;
  role: "user" | "assistant";
  content: string;
  run?: RunCard;
  createdAt: number;
}

export interface ChatSnapshot {
  threadId: string;
  messages: ChatMessageView[];
  spec: ParsedSpec | null;
  run: RunCard | null;
  result: SandboxBacktest | null;
}

export interface ChatReply {
  threadId: string;
  reply: string;
  spec: ParsedSpec | null;
  run: RunCard | null;
  result: SandboxBacktest | null;
}

export interface BacktestListItem {
  id: string;
  createdAt: number;
  name: string;
  symbol: string;
  timeframe: string;
  tier: string;
  passed: boolean;
  pnl: number;
  pnlPct: number;
  status: string;
}

export interface SandboxBacktest {
  passed: boolean;
  stats?: BacktestStats;
  summary: string;
  status: string;
  endingBalance: number;
  startingBalance: number;
  attribution?: string;
  candleNote?: string;
  funding: string;
  fillModel: { caveat: string; spreadBps: number; slippageBps: number; takerFeeRate: number; makerFeeRate: number };
  rules: { id: string; label: string; passed: boolean; at?: number; detail: string }[];
  equityCurve: { time: number; equity: number; balance: number }[];
  trades: { ts: number; side: string; size: number; price: number; fee: number; realizedPnl: number; reason: string }[];
}

export const errorText = (e: unknown): string => (e instanceof ApiError ? e.message : e instanceof Error ? e.message : "Something went wrong");

/** Generic JSON call with the session token. Used by feature clients (lib/social.ts). */
export const apiCall = call;
