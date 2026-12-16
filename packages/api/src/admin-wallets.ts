import type { ChallengeSummary } from "./store.js";
import type { WalletActivity } from "./auth.js";
import type { ReferralCode, RetiredCode } from "./referrals.js";

export const WALLET_SORT_KEYS = ["lastSeen", "firstSeen", "sessions", "accounts", "referred"] as const;
export type WalletSortKey = (typeof WALLET_SORT_KEYS)[number];

export interface AdminWalletRow {
  /** The full address. Admin-only: the directory exists so an admin can copy it. */
  wallet: string;
  firstSeen: number | null;
  lastSeen: number | null;
  /** Sign-in rows (expired and revoked ones too), not unique visits. */
  sessions: number;
  /** Every challenge account for the wallet, demo included. */
  accounts: number;
  /** Non-demo evaluation accounts that are active and not archived: the same rule as /admin/overview challenges.active. */
  activeChallenges: number;
  /** Newest first, capped, so a row can open its account page. */
  accountIds: string[];
  code: string | null;
  /** Codes this wallet used to have. They do not resolve and cannot be claimed. */
  retiredCodes: string[];
  /** The affiliate rate in basis points; null when the wallet is not an affiliate. */
  rateBps: number | null;
  /** Signups bound to this wallet's referral code. */
  referred: number;
}

export interface WalletQuery {
  q?: string;
  /** Exact address match (what the account page uses). */
  wallet?: string;
  affiliate?: "yes" | "no";
  sort?: WalletSortKey;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
}

export interface WalletPage {
  total: number;
  page: number;
  pageSize: number;
  standardRateBps: number;
  wallets: AdminWalletRow[];
}

export interface WalletSources {
  sessions: WalletActivity[];
  accounts: Pick<ChallengeSummary, "id" | "wallet" | "tier" | "stage" | "status" | "lifecycle" | "createdAt">[];
  codes: ReferralCode[];
  retired?: RetiredCode[];
  rates: { wallet: string; rateBps: number }[];
  referred: Map<string, number>;
  standardRateBps: number;
}

const MAX_ACCOUNT_IDS = 20;

const isActiveChallenge = (a: { tier: string; stage: string; status: string; lifecycle: string }) =>
  a.tier !== "demo" && a.stage === "evaluation" && a.status === "active" && a.lifecycle !== "archived";

/** Every distinct wallet from sign-ins, accounts, referral codes and affiliate rates, joined into one row each. Pure: no I/O. */
export function buildWalletRows(src: WalletSources): AdminWalletRow[] {
  const rows = new Map<string, AdminWalletRow & { accountTimes: { id: string; at: number }[] }>();
  const row = (wallet: string) => {
    let r = rows.get(wallet);
    if (!r) {
      r = { wallet, firstSeen: null, lastSeen: null, sessions: 0, accounts: 0, activeChallenges: 0, accountIds: [], code: null, retiredCodes: [], rateBps: null, referred: 0, accountTimes: [] };
      rows.set(wallet, r);
    }
    return r;
  };
  const seen = (r: AdminWalletRow, first: number, last: number) => {
    r.firstSeen = r.firstSeen === null ? first : Math.min(r.firstSeen, first);
    r.lastSeen = r.lastSeen === null ? last : Math.max(r.lastSeen, last);
  };
  for (const s of src.sessions) {
    const r = row(s.wallet);
    r.sessions += s.sessions;
    seen(r, s.firstSeen, s.lastSeen);
  }
  for (const a of src.accounts) {
    if (!a.wallet) continue;
    const r = row(a.wallet);
    r.accounts += 1;
    if (isActiveChallenge(a)) r.activeChallenges += 1;
    r.accountTimes.push({ id: a.id, at: a.createdAt });
    seen(r, a.createdAt, a.createdAt);
  }
  for (const c of src.codes) row(c.wallet).code = c.code;
  for (const c of src.retired ?? []) row(c.wallet).retiredCodes.push(c.code);
  for (const a of src.rates) row(a.wallet).rateBps = a.rateBps;
  for (const [wallet, n] of src.referred) row(wallet).referred = n;
  return [...rows.values()].map(({ accountTimes, ...r }) => ({
    ...r,
    accountIds: accountTimes.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id)).slice(0, MAX_ACCOUNT_IDS).map((x) => x.id),
  }));
}

const keyOf = (r: AdminWalletRow, k: WalletSortKey): number | null =>
  k === "lastSeen" ? r.lastSeen : k === "firstSeen" ? r.firstSeen : k === "sessions" ? r.sessions : k === "accounts" ? r.accounts : r.referred;

export function filterAndSort(rows: AdminWalletRow[], q: WalletQuery): AdminWalletRow[] {
  const needle = (q.q ?? "").trim().toLowerCase();
  const kept = rows.filter((r) => {
    if (q.wallet !== undefined && r.wallet !== q.wallet) return false;
    if (q.affiliate === "yes" && r.rateBps === null) return false;
    if (q.affiliate === "no" && r.rateBps !== null) return false;
    return !needle || r.wallet.toLowerCase().includes(needle) || (r.code?.toLowerCase().includes(needle) ?? false) || r.retiredCodes.some((c) => c.toLowerCase().includes(needle));
  });
  const key = q.sort ?? "lastSeen";
  const sign = (q.dir ?? "desc") === "asc" ? 1 : -1;
  return kept.sort((a, b) => {
    const x = keyOf(a, key);
    const y = keyOf(b, key);
    // Wallets with no value for the sort key always go last; ties break on the address so paging is stable.
    if (x !== y) {
      if (x === null) return 1;
      if (y === null) return -1;
      return (x < y ? -1 : 1) * sign;
    }
    return a.wallet < b.wallet ? -1 : a.wallet > b.wallet ? 1 : 0;
  });
}

export function listWallets(src: WalletSources, q: WalletQuery): WalletPage {
  const sorted = filterAndSort(buildWalletRows(src), q);
  const pageSize = Math.min(100, Math.max(1, q.pageSize ?? 25));
  const page = Math.max(1, q.page ?? 1);
  return { total: sorted.length, page, pageSize, standardRateBps: src.standardRateBps, wallets: sorted.slice((page - 1) * pageSize, page * pageSize) };
}
