import { PAYOUT_ECONOMICS, TREASURY, TREASURY_RPC, TREASURY_USDC_MINT, publishedRules, type TierId } from "@garuda/risk-engine";
import { API_TRADING_TERMS } from "./trading/terms.js";
import type { Challenge } from "./store.js";
import type { Payout } from "./payouts.js";

export interface PublicPayout {
  id: string;
  amountUsd: number;
  status: string;
  createdAt: number;
  paidAt?: number;
  signature?: string;
  explorerUrl?: string;
}

export interface ReserveView {
  address: string | null;
  cluster: "devnet";
  mint: string | null;
  /** Null when unset, unconfigured, or the RPC read failed. Never a made-up number. */
  balanceUsd: number | null;
  reason?: "unset" | "mint_unset" | "unavailable";
}

export function explorerTx(signature: string, cluster = "devnet"): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=${cluster}`;
}

export function explorerAddress(address: string, cluster = "devnet"): string {
  return `https://explorer.solana.com/address/${address}?cluster=${cluster}`;
}

/** Public ledger row. No wallet, no email. */
export function publicPayout(p: Payout, cluster = "devnet"): PublicPayout {
  return {
    id: p.id,
    amountUsd: p.amountUsd,
    status: p.status,
    createdAt: p.createdAt,
    ...(p.paidAt !== undefined ? { paidAt: p.paidAt } : {}),
    ...(p.signature ? { signature: p.signature, explorerUrl: explorerTx(p.signature, cluster) } : {}),
  };
}

export function payoutCsv(rows: PublicPayout[]): string {
  const header = "id,status,amountUsd,createdAt,paidAt,signature,explorerUrl";
  const lines = rows.map((r) => [r.id, r.status, r.amountUsd, r.createdAt, r.paidAt ?? "", r.signature ?? "", r.explorerUrl ?? ""].join(","));
  return [header, ...lines].join("\n") + "\n";
}

export function payoutStats(rows: Payout[]): { count: number; totalUsd: number; medianTimeToPayMs: number | null } {
  const paid = rows.filter((p) => p.status === "paid" && p.paidAt !== undefined);
  const times = paid.map((p) => p.paidAt! - p.createdAt).sort((a, b) => a - b);
  const mid = times.length === 0 ? null : times.length % 2 === 1 ? times[(times.length - 1) / 2]! : (times[times.length / 2 - 1]! + times[times.length / 2]!) / 2;
  return {
    count: paid.length,
    totalUsd: Math.round(paid.reduce((s, p) => s + p.amountUsd, 0) * 100) / 100,
    medianTimeToPayMs: mid,
  };
}

export function accountsByTier(rows: { tier: TierId }[]): Record<TierId, number> {
  const out: Record<TierId, number> = { demo: 0, pixel_knight: 0, squire: 0, knight: 0, paladin: 0, ascended: 0 };
  for (const r of rows) out[r.tier] += 1;
  return out;
}

export type PaidTierId = Exclude<TierId, "demo">;

export interface ChallengeCounts {
  /** Evaluation, non-demo, status active, not archived. */
  active: number;
  activeByTier: Record<PaidTierId, number>;
  /** Evaluation, non-demo, status passed. */
  passed: number;
  /** Evaluation, non-demo, status wounded (breached). */
  failed: number;
  /** Funded stage, non-demo, status active, not archived (same rule as public /stats). */
  fundedActive: number;
  /** Demo tier, status active, not archived. */
  demoActive: number;
}

/** Admin dashboard counts of challenge accounts by where they are. Counts only. */
export function challengeCounts(
  rows: { tier: TierId; stage: string; status: string; lifecycle: string }[],
): ChallengeCounts {
  const out: ChallengeCounts = {
    active: 0,
    activeByTier: { pixel_knight: 0, squire: 0, knight: 0, paladin: 0, ascended: 0 },
    passed: 0,
    failed: 0,
    fundedActive: 0,
    demoActive: 0,
  };
  for (const r of rows) {
    const open = r.status === "active" && r.lifecycle !== "archived";
    if (r.tier === "demo") {
      if (open) out.demoActive += 1;
      continue;
    }
    if (r.stage === "funded") {
      if (open) out.fundedActive += 1;
      continue;
    }
    if (r.stage !== "evaluation") continue;
    if (open) {
      out.active += 1;
      out.activeByTier[r.tier] += 1;
    } else if (r.status === "passed") out.passed += 1;
    else if (r.status === "wounded") out.failed += 1;
  }
  return out;
}

export type LeaderStage = "evaluation" | "funded";
export type LeaderStatus = "active" | "passed" | "breached";

export interface LeaderRow {
  id: string;
  knight: string;
  tier: TierId;
  stage: LeaderStage;
  level: number | null;
  size: number;
  equity: number;
  pnlUsd: number;
  returnPct: number;
  status: LeaderStatus;
  payoutsUsd: number;
  wallet?: string;
}

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Demo practice accounts and sandbox paper books stay off the public board. */
export function leaderboardEligible(c: Challenge): boolean {
  return c.tier !== "demo" && (c.stage === "evaluation" || c.stage === "funded");
}

/** Hidden only after the trader turns listing off. Historical `listed: false` is the old default, not an opt-out. */
export function leaderboardHidden(c: Challenge): boolean {
  return c.listing?.optedOut === true;
}

export function leaderStatus(c: Challenge): LeaderStatus {
  if (c.risk.status === "wounded") return "breached";
  if (c.risk.status === "passed") return "passed";
  return "active";
}

function leaderRow(c: Challenge): LeaderRow {
  const size = c.account.startingBalance;
  const equity = money(c.account.equity());
  const pnlUsd = money(equity - size);
  const ret = size > 0 ? (pnlUsd / size) * 100 : 0;
  return {
    id: c.id,
    knight: c.knight,
    tier: c.tier,
    stage: c.stage === "funded" ? "funded" : "evaluation",
    level: c.stage === "funded" ? (c.scaling?.level ?? 1) : null,
    size,
    equity,
    pnlUsd,
    returnPct: Math.round(ret * 100) / 100,
    status: leaderStatus(c),
    payoutsUsd: money(c.account.payoutsSwept()),
    ...(c.listing?.showWallet && c.wallet ? { wallet: c.wallet } : {}),
  };
}

/**
 * Evaluation and funded accounts appear by default.
 * Demo and sandbox stay off. Explicit opt-out (`optedOut`) hides a row.
 * Wallet only when showWallet is on. Breached accounts stay visible with a badge, after active and passed.
 */
export function leaderboard(challenges: Challenge[]): LeaderRow[] {
  const rows: LeaderRow[] = [];
  for (const c of challenges) {
    if (!leaderboardEligible(c) || leaderboardHidden(c)) continue;
    rows.push(leaderRow(c));
  }
  const rank = (s: LeaderStatus) => (s === "breached" ? 1 : 0);
  return rows.sort((a, b) => rank(a.status) - rank(b.status) || b.returnPct - a.returnPct || a.id.localeCompare(b.id));
}

export function publicAccount(c: Challenge, fills: { symbol: string; side?: string; size: number; price?: number; signature: string; ts: number }[]) {
  if (!leaderboardEligible(c) || leaderboardHidden(c)) return undefined;
  const row = leaderRow(c);
  return {
    ...row,
    status: c.risk.status,
    execution: "see fills",
    phoenixFills: fills,
    fillsNote: fills.length === 0 ? "No live Phoenix fills for this account. Evaluations stay simulated, and funded fills appear here only after live routing has sent them." : undefined,
  };
}

export function verifyDocument(input: { payouts: Payout[]; reserve: ReserveView; fundedLiveRouting: string; cluster?: string }) {
  const rules = publishedRules();
  const ledger = input.payouts.map((p) => publicPayout(p, input.cluster ?? "devnet"));
  return {
    entity: rules.entity,
    version: rules.version,
    source: rules.source,
    rules,
    payoutEconomics: PAYOUT_ECONOMICS,
    changelog: rules.changelog,
    payouts: ledger,
    payoutStats: payoutStats(input.payouts),
    reserve: { ...input.reserve, explorerUrl: input.reserve.address ? explorerAddress(input.reserve.address, "devnet") : null },
    execution: {
      evaluations: "simulated",
      funded: input.fundedLiveRouting === "live" || input.fundedLiveRouting === "live:halted" ? "phoenix" : "simulated",
      fundedLiveRouting: input.fundedLiveRouting,
      subaccounts: subaccountCopy(input.fundedLiveRouting),
    },
    apiTrading: API_TRADING_TERMS,
  };
}

function subaccountCopy(label: string): string {
  if (label === "live" || label.startsWith("live:")) {
    return "Each funded account's trades execute on that trader's own Phoenix subaccount under the platform authority.";
  }
  return "Rolling out. Funded trades are still simulated. When funded live routing is on, each funded account's trades execute on that trader's own Phoenix subaccount.";
}

export function statsDocument(input: { payouts: Payout[]; fundedAccounts: number; fundedLiveRouting: string }) {
  return {
    payouts: payoutStats(input.payouts),
    fundedAccounts: input.fundedAccounts,
    fundedLiveRouting: input.fundedLiveRouting,
    note: "Counts are rows in this deployment. An empty ledger is a zero, not a placeholder.",
  };
}

/**
 * Read a USDC token balance for the reserve address. Returns null on any failure.
 * Does not invent a number. SOL balance is not reported as USDC.
 */
export async function readReserveBalance(args: {
  address?: string;
  mint?: string;
  rpcUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<ReserveView> {
  const cluster = "devnet" as const;
  if (!args.address?.trim()) return { address: null, cluster, mint: args.mint ?? null, balanceUsd: null, reason: "unset" };
  const address = args.address.trim();
  if (!args.mint?.trim()) return { address, cluster, mint: null, balanceUsd: null, reason: "mint_unset" };
  const rpc = args.rpcUrl ?? "https://api.devnet.solana.com";
  try {
    const res = await (args.fetchImpl ?? fetch)(rpc, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTokenAccountsByOwner",
        params: [address, { mint: args.mint }, { encoding: "jsonParsed" }],
      }),
    });
    const body = (await res.json()) as { result?: { value?: { account?: { data?: { parsed?: { info?: { tokenAmount?: { uiAmount?: number | null } } } } } }[] } };
    const accounts = body.result?.value ?? [];
    let sum = 0;
    for (const a of accounts) {
      const n = a.account?.data?.parsed?.info?.tokenAmount?.uiAmount;
      if (typeof n === "number") sum += n;
    }
    return { address, cluster, mint: args.mint, balanceUsd: Math.round(sum * 100) / 100 };
  } catch {
    return { address, cluster, mint: args.mint, balanceUsd: null, reason: "unavailable" };
  }
}

export type TreasuryBalanceView = {
  address: string;
  explorerUrl: string;
  sol: number | null;
  usdc: number | null;
  reason?: "unavailable";
};

const TREASURY_CACHE_MS = 60_000;
const LAMPORTS_PER_SOL = 1_000_000_000;
let treasuryCache: { at: number; value: TreasuryBalanceView } | null = null;

export function resetTreasuryBalanceCache(): void {
  treasuryCache = null;
}

type TokenAccounts = {
  value?: { account?: { data?: { parsed?: { info?: { tokenAmount?: { uiAmount?: number | null } } } } } }[];
};

function usdcFromAccounts(result: TokenAccounts): number | null {
  const accounts = result.value ?? [];
  if (accounts.length === 0) return 0;
  let sum = 0;
  let saw = false;
  for (const a of accounts) {
    const n = a.account?.data?.parsed?.info?.tokenAmount?.uiAmount;
    if (typeof n === "number" && Number.isFinite(n)) {
      sum += n;
      saw = true;
    }
  }
  return saw ? sum : null;
}

async function rpcResult<T>(fetchImpl: typeof fetch, rpcUrl: string, method: string, params: unknown[]): Promise<T> {
  const res = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) throw new Error(`rpc ${res.status}`);
  const body = (await res.json()) as { result?: T; error?: unknown };
  if (body.error !== undefined || body.result === undefined) throw new Error("rpc error");
  return body.result;
}

/**
 * Read SOL and USDC for the published treasury vault from public RPC.
 * Cached. Returns null balances on failure. Does not invent a number.
 */
export async function readTreasuryBalance(args?: {
  rpcUrl?: string;
  fetchImpl?: typeof fetch;
  now?: () => number;
  skipCache?: boolean;
}): Promise<TreasuryBalanceView> {
  const now = args?.now ?? Date.now;
  if (!args?.skipCache && treasuryCache && now() - treasuryCache.at < TREASURY_CACHE_MS) return treasuryCache.value;

  const fetchImpl = args?.fetchImpl ?? fetch;
  const rpcUrl = args?.rpcUrl ?? TREASURY_RPC;
  const base = { address: TREASURY.address, explorerUrl: TREASURY.explorerUrl };

  try {
    const [lamports, tokens] = await Promise.all([
      rpcResult<{ value?: number }>(fetchImpl, rpcUrl, "getBalance", [TREASURY.address]),
      rpcResult<TokenAccounts>(fetchImpl, rpcUrl, "getTokenAccountsByOwner", [
        TREASURY.address,
        { mint: TREASURY_USDC_MINT },
        { encoding: "jsonParsed" },
      ]),
    ]);
    const solRaw = lamports.value;
    const sol = typeof solRaw === "number" && Number.isFinite(solRaw) ? solRaw / LAMPORTS_PER_SOL : null;
    const usdc = usdcFromAccounts(tokens);
    const value: TreasuryBalanceView = { ...base, sol, usdc };
    treasuryCache = { at: now(), value };
    return value;
  } catch {
    const value: TreasuryBalanceView = { ...base, sol: null, usdc: null, reason: "unavailable" };
    treasuryCache = { at: now(), value };
    return value;
  }
}
