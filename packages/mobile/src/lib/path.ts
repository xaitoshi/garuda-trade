import type { PathToFunded, TierId } from "./types";
import { pct, usd } from "./format";

export type PathReq = { id: string; label: string; value: string; ok: boolean; hint: string };

/** Pixel Knight has no best-day consistency rule (`maxShare >= 1`). */
export function bestDayRequired(p: Pick<PathToFunded, "bestDay"> | undefined, tier?: TierId): boolean {
  if (tier === "pixel_knight") return false;
  if (!p) return true;
  return p.bestDay.maxShare < 1;
}

export function pathRequirements(p: PathToFunded, tier?: TierId): PathReq[] {
  const reqs: PathReq[] = [
    {
      id: "target",
      label: "Profit target, closed trades",
      value: `${usd(Math.max(0, p.closedProfit))} / ${usd(p.targetProfit)}`,
      ok: p.targetMet,
      hint: "Only closed profit counts.",
    },
    {
      id: "flat",
      label: "No open positions",
      value: p.flat ? "Flat" : `${p.openPositions} open`,
      ok: p.flat,
      hint: "Close everything to pass.",
    },
    {
      id: "days",
      label: "Trading days",
      value: `${Math.min(p.tradingDays, p.minTradingDays)} / ${p.minTradingDays}`,
      ok: p.daysMet,
      hint: "A UTC day counts when you open or close a position.",
    },
  ];
  if (bestDayRequired(p, tier)) {
    const share = p.bestDay.share;
    reqs.push({
      id: "bestday",
      label: "Best day rule",
      value: share === null ? "No profit yet" : `${pct(share, 0)} of ${pct(p.bestDay.maxShare, 0)} max`,
      ok: p.bestDay.ok,
      hint: `Best day can be at most ${pct(p.bestDay.maxShare, 0)} of profitable days.`,
    });
  }
  return reqs;
}

export function pathProgress(p: PathToFunded, tier?: TierId): { met: number; total: number; fraction: number } {
  const reqs = pathRequirements(p, tier);
  const met = reqs.filter((r) => r.ok).length;
  return { met, total: reqs.length, fraction: reqs.length ? met / reqs.length : 0 };
}
