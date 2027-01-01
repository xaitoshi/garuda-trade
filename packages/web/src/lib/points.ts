import { useEffect, useSyncExternalStore } from "react";
import { api } from "./api";

/** Garuda Points (docs/prd/points.md). 1 point = $0.01. Mirrors the server's pricing for display only: the quote wins. */
export const POINT_USD = 0.01;
export const POINTS_CAP_PCT = 50;
export const EARN_RATE = 0.1;

export type PointsReason = "purchase" | "pass" | "funded" | "checkout" | "admin";
export interface PointsEntry { id: string; kind: "earn" | "spend" | "adjust"; reason: PointsReason; points: number; status: "posted" | "held" | "released"; ref?: string; createdAt: number }
export interface PointsView { balance: number; held: number; lifetimeEarned: number; pointUsd: number; earnRate: number; capPct: number; bonusStepRate: number; history: PointsEntry[] }

/** Most points an order total can take: half, rounded down, never the whole order. */
export function pointsCap(totalUsd: number): number {
  const cents = Math.round(totalUsd * 100);
  if (cents <= 1) return 0;
  return Math.min(Math.floor((cents * POINTS_CAP_PCT) / 100), cents - 1);
}

/** The checkout preview: points after the code, min(balance, 50% of what is left). */
export function previewPoints(totalUsd: number, balance: number, use: boolean): { pointsUsed: number; pointsUsd: number; totalUsd: number } {
  const cents = Math.round(totalUsd * 100);
  const used = use ? Math.max(0, Math.min(Math.floor(balance), pointsCap(totalUsd))) : 0;
  return { pointsUsed: used, pointsUsd: used / 100, totalUsd: (cents - used) / 100 };
}

/** What a paid order earns: 10% of the USD paid, whole points. */
export function earnFor(paidUsd: number): number {
  return paidUsd > 0 ? Math.floor(Math.round(paidUsd * 100) * EARN_RATE + 1e-9) : 0;
}

export const formatPoints = (n: number) => Math.round(n).toLocaleString("en-US");
export const pointsUsdText = (n: number) => "$" + (n / 100).toFixed(2);

export const REASON_TEXT: Record<PointsReason, string> = {
  purchase: "Account bought",
  pass: "Evaluation passed",
  funded: "Funded account",
  checkout: "Used at checkout",
  admin: "Adjustment",
};

/**
 * New credits since the last one this browser saw: their total and whether one was a pass/funded bonus (the big burst).
 * The first load (seen null) only records where we are, so an old balance never bursts. seen "" means "no credit yet".
 */
export function newEarns(history: PointsEntry[], seen: string | null): { points: number; big: boolean; latest: string | null } {
  const earns = history.filter((h) => h.kind === "earn" && h.status === "posted");
  const latest = earns[0]?.id ?? null;
  if (seen === null) return { points: 0, big: false, latest };
  const fresh: PointsEntry[] = [];
  for (const h of earns) { if (h.id === seen) break; fresh.push(h); }
  return { points: fresh.reduce((a, h) => a + h.points, 0), big: fresh.some((h) => h.reason === "pass" || h.reason === "funded"), latest };
}

// ---------------------------------------------------------------- one shared store for the header and the checkout

type State = { wallet: string | null; view: PointsView | null; burst: { id: number; points: number; big: boolean } | null };
let state: State = { wallet: null, view: null, burst: null };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());
const seenKey = (w: string) => "garuda.points.seen." + w;
let burstSeq = 0;

export async function refreshPoints(wallet = state.wallet): Promise<void> {
  if (!wallet) return;
  try {
    const view = await api.points();
    if (wallet !== state.wallet) return;
    let seen: string | null = null;
    try { seen = localStorage.getItem(seenKey(wallet)); } catch { /* private mode */ }
    const e = newEarns(view.history, seen);
    try { localStorage.setItem(seenKey(wallet), e.latest ?? ""); } catch { /* ignore */ }
    state = { ...state, view, burst: e.points > 0 ? { id: ++burstSeq, points: e.points, big: e.big } : state.burst };
    emit();
  } catch {
    /* points are optional: the server may not have them */
  }
}

/** Points for the signed-in wallet, shared by every caller. Refreshes on sign-in, on focus and every 60 s. */
export function usePoints(wallet: string | null | undefined, signedIn: boolean): State & { refresh: () => Promise<void> } {
  const snap = useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => state);
  useEffect(() => {
    const w = signedIn && wallet ? wallet : null;
    if (w !== state.wallet) { state = { wallet: w, view: null, burst: null }; emit(); }
    if (!w) return;
    void refreshPoints(w);
    const t = setInterval(() => void refreshPoints(w), 60_000);
    const onFocus = () => void refreshPoints(w);
    window.addEventListener("focus", onFocus);
    return () => { clearInterval(t); window.removeEventListener("focus", onFocus); };
  }, [wallet, signedIn]);
  return { ...snap, refresh: () => refreshPoints() };
}
