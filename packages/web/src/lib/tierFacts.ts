import { pct, usd } from "./format";

/** The rows on a challenge card. Every figure comes from the shared rules payload. */
export interface TierFactInput {
  accountSize: number;
  fee: number;
  profitTargetPct: number;
  maxDrawdownPct: number;
  dailyLossPct: number;
  profitSplit: number;
  minTradingDays?: number;
  bestDayMaxShare?: number;
  /** Highest market leverage cap published with the rules. Omitted when the payload has none. */
  maxLeverage?: number;
}

export interface TierFact {
  label: string;
  value: string;
}

export function tierFacts(t: TierFactInput): TierFact[] {
  const dollars = (rate: number) => usd(t.accountSize * rate, 0);
  const rows: TierFact[] = [
    { label: "Account size", value: `${t.accountSize.toLocaleString("en-US")} USDC` },
    { label: "Profit target", value: `${dollars(t.profitTargetPct)} · ${pct(t.profitTargetPct, 0)}` },
    { label: "Max drawdown", value: `${dollars(t.maxDrawdownPct)} · ${pct(t.maxDrawdownPct, 0)}` },
    { label: "Drawdown type", value: "static" },
    { label: "Daily loss limit", value: `${dollars(t.dailyLossPct)} · ${pct(t.dailyLossPct, 0)}` },
    { label: "Profit split", value: pct(t.profitSplit, 0) },
    { label: "Time limit", value: "None" },
  ];
  if (t.minTradingDays !== undefined) rows.push({ label: "Trading days", value: String(t.minTradingDays) });
  if (t.bestDayMaxShare !== undefined) rows.push({ label: "Best day", value: t.bestDayMaxShare >= 1 ? "None" : pct(t.bestDayMaxShare, 0) });
  if (t.maxLeverage !== undefined && t.maxLeverage > 0) rows.push({ label: "Max leverage", value: `${t.maxLeverage}×` });
  return rows;
}

/** Collapsed row: account size plus the two headline limits. The price stays in the title, not a row. */
export function tierHeadlines(t: TierFactInput): TierFact[] {
  const want = new Set(["Account size", "Profit target", "Max drawdown"]);
  return tierFacts(t).filter((r) => want.has(r.label));
}

export function maxPublishedLeverage(markets: { maxLeverage: number }[] | undefined): number | undefined {
  if (!markets?.length) return undefined;
  return markets.reduce((m, x) => Math.max(m, x.maxLeverage), 0);
}
