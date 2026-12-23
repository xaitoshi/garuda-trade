export type WalletSortKey = "lastSeen" | "firstSeen" | "sessions" | "accounts" | "referred";

export type WalletRow = {
  wallet: string;
  firstSeen: number | null;
  lastSeen: number | null;
  sessions: number;
  accounts: number;
  activeChallenges: number;
  accountIds: string[];
  code: string | null;
  retiredCodes: string[];
  rateBps: number | null;
  referred: number;
};

export type WalletPage = { total: number; page: number; pageSize: number; standardRateBps: number; wallets: WalletRow[] };

export type WalletFilters = { q: string; affiliate: "" | "yes" | "no"; sort: WalletSortKey; dir: "asc" | "desc"; page: number };

export const DEFAULT_WALLET_FILTERS: WalletFilters = { q: "", affiliate: "", sort: "lastSeen", dir: "desc", page: 1 };

export function walletsQuery(f: WalletFilters, pageSize = 25): string {
  const p = new URLSearchParams();
  if (f.q.trim()) p.set("q", f.q.trim());
  if (f.affiliate) p.set("affiliate", f.affiliate);
  p.set("sort", f.sort);
  p.set("dir", f.dir);
  p.set("page", String(f.page));
  p.set("pageSize", String(pageSize));
  return p.toString();
}

/** 1500 -> "15", 1250 -> "12.5". */
export const bpsToPct = (bps: number): string => String(bps / 100);

export const pctLabel = (bps: number): string => `${bpsToPct(bps)}%`;

/** "15" or "12.5" -> basis points; undefined when it is not a number with at most two decimals. */
export function pctToBps(raw: string): number | undefined {
  const s = raw.trim().replace(/%$/, "");
  if (!/^\d{1,2}(\.\d{1,2})?$/.test(s)) return undefined;
  return Math.round(Number(s) * 100);
}

/** The same checks the API makes, so a mistake shows before the request: above the standard rate, at most 50%. */
export function rateProblem(raw: string, standardRateBps: number): string | undefined {
  const bps = pctToBps(raw);
  if (bps === undefined) return "Enter a rate like 15 or 12.5";
  if (bps > 5000) return "The highest rate is 50%";
  if (bps <= standardRateBps) return `The rate has to be above the standard ${pctLabel(standardRateBps)}`;
  return undefined;
}

/** The custom code is optional: empty is fine, otherwise 4 to 16 letters or numbers. */
export function codeProblem(raw: string): string | undefined {
  const s = raw.trim();
  if (!s) return undefined;
  return /^[A-Za-z0-9]{4,16}$/.test(s) ? undefined : "A code is 4 to 16 letters or numbers";
}

/** A rename needs a new code: 4 to 16 letters or numbers, and not the code they already have. */
export function renameProblem(raw: string, current: string | null): string | undefined {
  const s = raw.trim();
  if (!s) return "Enter a code";
  const format = codeProblem(s);
  if (format) return format;
  if (current && s.toUpperCase() === current.toUpperCase()) return "That is already their code";
  return undefined;
}

/** A suggested starting rate: five points above the standard rate. */
export const suggestedRatePct = (standardRateBps: number): string => bpsToPct(Math.min(5000, standardRateBps + 500));
