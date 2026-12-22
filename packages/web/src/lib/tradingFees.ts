import { PHOENIX_FEE_RATES } from "@garuda/rules";

export type FeeRates = { takerFeeRate: number; makerFeeRate: number };

/** Phoenix fee rate as a percent string: 0.00035 -> "0.035%". */
export function feeRatePct(rate: number): string {
  const pct = rate * 100;
  const raw = pct.toFixed(4).replace(/0+$/, "").replace(/\.$/, "");
  return `${raw}%`;
}

export function resolveFeeRates(fees?: Partial<FeeRates> | null): FeeRates {
  return {
    takerFeeRate: typeof fees?.takerFeeRate === "number" ? fees.takerFeeRate : PHOENIX_FEE_RATES.takerFeeRate,
    makerFeeRate: typeof fees?.makerFeeRate === "number" ? fees.makerFeeRate : PHOENIX_FEE_RATES.makerFeeRate,
  };
}

/** Short FAQ answer used on the landing page and /challenges/faq. */
export function tradingFeesFaqAnswer(fees?: Partial<FeeRates> | null): string {
  const rates = resolveFeeRates(fees);
  return `Phoenix taker ${feeRatePct(rates.takerFeeRate)} and maker ${feeRatePct(rates.makerFeeRate)}, passed through at cost with no Garuda markup. There are no inactivity, platform, data, or withdrawal fees.`;
}

/** Bullet on /verify. Reads the live rates from the verify document. */
export function tradingFeesVerifyLine(fees?: Partial<FeeRates> | null): string {
  if (typeof fees?.takerFeeRate !== "number" || typeof fees?.makerFeeRate !== "number") return "Trading fees —";
  return `Trading fees ${feeRatePct(fees.takerFeeRate)} taker, ${feeRatePct(fees.makerFeeRate)} maker — Phoenix pass-through at cost, no Garuda markup. No inactivity, platform, data, or withdrawal fees.`;
}
