export const ADMIN_TOKEN_KEY = "garuda.admin.token";
const FILTER_KEY = "garuda.admin.accounts.filters";

export type AccountRow = {
  id: string;
  wallet?: string;
  tier: string;
  stage: string;
  status: string;
  lifecycle: string;
  statusLabel: "Active" | "Passed" | "Failed" | "Funded" | "Dormant" | "Archived";
  openedVia: "paid" | "claim_code" | "demo" | "revive" | "graduation";
  claimCode?: string;
  startBalance: number;
  equity: number;
  pnlPct: number;
  dailyUsedPct: number;
  dailyLimitUsd: number;
  drawdownUsedPct: number;
  drawdownLimitUsd: number;
  targetProgressPct: number | null;
  openPositions: number;
  createdAt: number;
  lastTradeAt: number | null;
};

export type AccountPage = { total: number; page: number; pageSize: number; accounts: AccountRow[] };

export type SortKey = "createdAt" | "lastTradeAt" | "tier" | "status" | "startBalance" | "equity" | "pnlPct" | "dailyUsedPct" | "drawdownUsedPct" | "targetProgressPct" | "openPositions";

export type AccountFilters = { scope: "live" | "all"; stage: string; status: string; tier: string; sort: SortKey; dir: "asc" | "desc"; page: number };

export const DEFAULT_FILTERS: AccountFilters = { scope: "live", stage: "", status: "", tier: "", sort: "createdAt", dir: "desc", page: 1 };

export function accountsQuery(f: AccountFilters, pageSize = 25): string {
  const p = new URLSearchParams();
  // A stage, status or tier choice replaces the default scope on the server.
  if (f.stage) p.set("stage", f.stage);
  if (f.status) p.set("status", f.status);
  if (f.tier) p.set("tier", f.tier);
  if (!f.stage && !f.status && !f.tier) p.set("scope", f.scope);
  p.set("sort", f.sort);
  p.set("dir", f.dir);
  p.set("page", String(f.page));
  p.set("pageSize", String(pageSize));
  return p.toString();
}

export function loadFilters(): AccountFilters {
  try {
    const raw = sessionStorage.getItem(FILTER_KEY);
    return raw ? { ...DEFAULT_FILTERS, ...(JSON.parse(raw) as Partial<AccountFilters>) } : DEFAULT_FILTERS;
  } catch {
    return DEFAULT_FILTERS;
  }
}

export function saveFilters(f: AccountFilters): void {
  sessionStorage.setItem(FILTER_KEY, JSON.stringify(f));
}

export const VIA_LABEL: Record<AccountRow["openedVia"], string> = { paid: "Paid", claim_code: "Claim code", demo: "Demo", revive: "Revive", graduation: "Graduated" };

/** "Paid", "Claim code SQABC" and so on. */
export function viaText(r: Pick<AccountRow, "openedVia" | "claimCode">): string {
  return r.openedVia === "claim_code" && r.claimCode ? `Claim code ${r.claimCode}` : VIA_LABEL[r.openedVia];
}

/** Class for the status pill: reuses the app's .st colours. */
export function statusClass(label: AccountRow["statusLabel"]): string {
  return label === "Failed" ? "wounded" : label === "Funded" ? "funded" : label === "Dormant" || label === "Archived" ? "dormant" : "active";
}

export const used = (pctUsed: number, limitUsd: number): string => `${(pctUsed * 100).toFixed(0)}% of $${Math.round(limitUsd).toLocaleString("en-US")}`;

export const dateTime = (ts: number | null | undefined): string => (ts ? new Date(ts).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "—");
