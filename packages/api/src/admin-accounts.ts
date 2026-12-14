import type { ChallengeService, ChallengeState } from "./service.js";
import type { Challenge } from "./store.js";
import type { Fill } from "@garuda/sim-engine";

export type OpenedVia = "paid" | "claim_code" | "demo" | "revive" | "graduation";
export type StatusLabel = "Active" | "Passed" | "Failed" | "Funded" | "Dormant" | "Archived";

export interface AdminAccountRow {
  id: string;
  /** First 4 and last 4 of the wallet. Admin-only. */
  wallet?: string;
  tier: string;
  stage: string;
  status: string;
  lifecycle: string;
  statusLabel: StatusLabel;
  openedVia: OpenedVia;
  claimCode?: string;
  startBalance: number;
  equity: number;
  pnlPct: number;
  dailyUsedPct: number;
  dailyLimitUsd: number;
  drawdownUsedPct: number;
  drawdownLimitUsd: number;
  /** 0..1 closed-balance progress to the profit target. Null on funded accounts. */
  targetProgressPct: number | null;
  openPositions: number;
  createdAt: number;
  lastTradeAt: number | null;
}

export const shortWallet = (w: string): string => (w.length < 10 ? "••••" : `${w.slice(0, 4)}…${w.slice(-4)}`);

export function statusLabel(s: { stage: string; status: string; lifecycle: string }): StatusLabel {
  if (s.lifecycle === "archived") return "Archived";
  if (s.lifecycle === "dormant") return "Dormant";
  if (s.status === "wounded") return "Failed";
  if (s.status === "passed") return "Passed";
  return s.stage === "funded" ? "Funded" : "Active";
}

export function openedVia(ch: Pick<Challenge, "tier" | "stage" | "paymentRef" | "reviveOf">, codeFromRedemption?: string): { openedVia: OpenedVia; claimCode?: string } {
  if (ch.tier === "demo") return { openedVia: "demo" };
  if (ch.stage === "funded") return { openedVia: "graduation" };
  const ref = ch.paymentRef ?? "";
  if (ref.startsWith("claim:")) return { openedVia: "claim_code", claimCode: ref.slice(6) };
  if (codeFromRedemption) return { openedVia: "claim_code", claimCode: codeFromRedemption };
  if (ch.reviveOf) return { openedVia: "revive" };
  return { openedVia: "paid" };
}

export function buildRow(state: ChallengeState, ch: Pick<Challenge, "tier" | "stage" | "paymentRef" | "reviveOf">, codeFromRedemption?: string): AdminAccountRow {
  const r = state.risk;
  const start = state.account.startingBalance;
  const lastFill = state.recentFills.length ? state.recentFills[state.recentFills.length - 1]!.ts : undefined;
  const via = openedVia(ch, codeFromRedemption);
  return {
    id: state.id,
    ...(state.wallet ? { wallet: shortWallet(state.wallet) } : {}),
    tier: state.tier,
    stage: state.stage,
    status: state.status,
    lifecycle: state.lifecycle,
    statusLabel: statusLabel(state),
    ...via,
    startBalance: start,
    equity: state.account.equity,
    pnlPct: start > 0 ? (state.account.equity - start) / start : 0,
    dailyUsedPct: Math.max(0, r.dailyUsedPct),
    dailyLimitUsd: r.dailyLossLimit,
    drawdownUsedPct: Math.max(0, r.drawdownUsedPct),
    drawdownLimitUsd: Math.max(0, start - r.drawdownFloor),
    targetProgressPct: r.targetProgressPct,
    openPositions: state.positions.length,
    createdAt: state.createdAt,
    lastTradeAt: lastFill ?? null,
  };
}

export const SORT_KEYS = [
  "createdAt", "lastTradeAt", "tier", "status", "startBalance", "equity", "pnlPct", "dailyUsedPct", "drawdownUsedPct", "targetProgressPct", "openPositions",
] as const;
export type SortKey = (typeof SORT_KEYS)[number];

export interface AccountQuery {
  scope?: "live" | "all";
  stage?: string;
  status?: string;
  tier?: string;
  sort?: SortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

type Summary = { id: string; tier: string; stage: string; status: string; lifecycle: string };

/** The default view: paid, not archived, and either funded or an evaluation still running. */
export function matchesQuery(s: Summary, q: AccountQuery): boolean {
  const explicit = q.stage !== undefined || q.status !== undefined || q.tier !== undefined;
  if (explicit) {
    return (q.stage === undefined || s.stage === q.stage) && (q.status === undefined || s.status === q.status) && (q.tier === undefined || s.tier === q.tier);
  }
  if ((q.scope ?? "live") === "all") return true;
  return s.tier !== "demo" && s.lifecycle !== "archived" && (s.stage === "funded" || (s.stage === "evaluation" && s.status === "active"));
}

const cmp = (a: number | string | null, b: number | string | null): number => {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
};

export function sortRows(rows: AdminAccountRow[], key: SortKey, dir: "asc" | "desc"): AdminAccountRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const c = cmp(a[key], b[key]);
    // Nulls always last; ties by newest first, then id, so paging is stable.
    if (c !== 0) return a[key] === null || b[key] === null ? c : c * sign;
    return b.createdAt - a.createdAt || a.id.localeCompare(b.id);
  });
}

export interface AccountPage {
  total: number;
  page: number;
  pageSize: number;
  accounts: AdminAccountRow[];
}

/** Read-only: summaries pick the ids, then the stored challenge state is read without refreshing marks. */
export async function listAccounts(svc: ChallengeService, q: AccountQuery, codeByChallenge: Map<string, string>): Promise<AccountPage> {
  const summaries = (await svc.store.summaries()).filter((s) => matchesQuery(s, q));
  const rows: AdminAccountRow[] = [];
  for (const s of summaries) {
    const ch = await svc.store.get(s.id);
    if (!ch) continue;
    rows.push(buildRow(await svc.getState(s.id, { refresh: false }), ch, codeByChallenge.get(s.id)));
  }
  const sorted = sortRows(rows, q.sort ?? "createdAt", q.dir ?? "desc");
  const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 25));
  const page = Math.max(1, q.page ?? 1);
  return { total: sorted.length, page, pageSize, accounts: sorted.slice((page - 1) * pageSize, page * pageSize) };
}

export interface AdminPosition {
  symbol: string;
  side: "long" | "short";
  size: number;
  entryPrice: number;
  markPrice: number;
  notional: number;
  unrealizedPnl: number;
  /** Position notional over account equity. */
  leverage: number;
  leverageCap?: number;
}

export interface AdminTrade {
  id: string;
  ts: number;
  symbol: string;
  side: string;
  size: number;
  price: number;
  fee: number;
  realizedPnl: number;
  closedSize: number;
  forced: boolean;
}

const toTrade = (f: Fill): AdminTrade => ({ id: f.id, ts: f.ts, symbol: f.symbol, side: f.side, size: f.size, price: f.price, fee: f.fee, realizedPnl: f.realizedPnl, closedSize: f.closedSize, forced: f.forced });

export async function accountDetail(svc: ChallengeService, id: string, codeFromRedemption?: string) {
  const ch = await svc.store.get(id);
  if (!ch) return undefined;
  const state = await svc.getState(id, { refresh: false });
  const equity = Math.max(state.account.equity, 1e-9);
  const fills = state.recentFills;
  return {
    account: buildRow(state, ch, codeFromRedemption),
    /** The full owner address. Admin-only: the account row only carries the shortened one. */
    ownerWallet: state.wallet,
    knight: state.knight,
    reviveOf: state.reviveOf,
    revivedBy: state.revivedBy,
    execution: state.execution,
    dataSource: state.dataSource,
    lastActivityAt: state.lastActivityAt,
    risk: {
      dailyUsedPct: Math.max(0, state.risk.dailyUsedPct),
      dailyLossLimit: state.risk.dailyLossLimit,
      dailyFloor: state.risk.dailyFloor,
      dailyRemaining: state.risk.dailyRemaining,
      drawdownUsedPct: Math.max(0, state.risk.drawdownUsedPct),
      drawdownFloor: state.risk.drawdownFloor,
      drawdownRemaining: state.risk.drawdownRemaining,
      /** The simulation has no liquidation price: the account is closed when equity falls to this line. */
      breachFloor: state.risk.effectiveFloor,
      bufferRemaining: state.risk.bufferRemaining,
      targetEquity: state.risk.targetEquity,
      targetProgressPct: state.risk.targetProgressPct,
      breachedAt: ch.breachAt,
    },
    money: {
      startingBalance: state.account.startingBalance,
      balance: state.account.balance,
      equity: state.account.equity,
      realizedPnl: state.account.realizedPnl,
      unrealizedPnl: state.account.unrealizedPnl,
      feesPaid: state.account.feesPaid,
      fundingPaid: state.account.fundingPaid,
      grossNotional: state.account.grossNotional,
      effectiveLeverage: state.account.effectiveLeverage,
    },
    positions: state.positions.map((p): AdminPosition => ({ ...p, leverage: p.notional / equity })),
    openOrders: state.openOrders.map((o) => ({ id: o.id, symbol: o.symbol, side: o.side, type: o.type, size: o.size, remaining: o.remaining, limitPrice: o.limitPrice, reduceOnly: o.reduceOnly })),
    recentFills: fills.slice().reverse().map(toTrade),
    closedTrades: fills.filter((f) => f.closedSize > 0).reverse().map(toTrade),
  };
}
