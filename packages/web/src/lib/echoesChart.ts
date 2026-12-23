/**
 * Canvas y-scale for Echoes charts.
 * Fits the series min/max with padding so price lines fill the plot.
 * Percent-return charts that need a 0% baseline should include 0 in `values`.
 */

export interface EchoYDomain {
  lo: number;
  hi: number;
}

/** Domain fitted to finite series values. Flat series (`min === max`) expand around the shared price. */
export function echoSeriesDomain(values: readonly number[], padFrac = 0.08): EchoYDomain {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!Number.isFinite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (!(lo <= hi)) return { lo: 0, hi: 1 };
  if (hi - lo < 1e-12) {
    const bump = Math.max(Math.abs(lo) * 0.01, 1e-6);
    return { lo: lo - bump, hi: hi + bump };
  }
  const pad = (hi - lo) * Math.max(0, padFrac);
  return { lo: lo - pad, hi: hi + pad };
}

/** Map a value onto canvas y (top = high). `pad` is pixel inset inside height `h`. */
export function echoYScale(
  values: readonly number[],
  h: number,
  pad: number,
  padFrac = 0.08,
): (v: number) => number {
  const { lo, hi } = echoSeriesDomain(values, padFrac);
  const span = hi - lo || 1;
  const inner = Math.max(0, h - pad * 2);
  return (v: number) => pad + ((hi - v) / span) * inner;
}
