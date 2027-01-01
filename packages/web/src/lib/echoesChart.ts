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

/** Linear sample of a series at a fractional index. */
export function sampleSeriesAt(series: readonly number[], t: number): number {
  if (!series.length) return 0;
  if (series.length === 1) return series[0]!;
  const x = Math.max(0, Math.min(series.length - 1, t));
  const i = Math.min(series.length - 2, Math.floor(x));
  const u = x - i;
  return series[i]! * (1 - u) + series[i + 1]! * u;
}

/** Blend two series of possibly different lengths. Used for scrub transitions. */
export function lerpSeries(from: readonly number[], to: readonly number[], t: number): number[] {
  const u = Math.max(0, Math.min(1, t));
  const n = Math.max(from.length, to.length);
  if (!n) return [];
  const out = new Array<number>(n);
  for (let i = 0; i < n; i++) {
    const a = from.length ? from[Math.min(i, from.length - 1)]! : 0;
    const b = to.length ? to[Math.min(i, to.length - 1)]! : 0;
    out[i] = a + (b - a) * u;
  }
  return out;
}

/** Echo path: matched window plus the forward bars after it. */
export function echoOverlaySeries(matched: readonly number[], forward: readonly number[]): number[] {
  if (!matched.length) return [...forward];
  return [...matched, ...forward];
}

/**
 * Overlay domain for the current window and the selected echo.
 * Both curves are percent-from-start, so they share a 0% origin and a common y-scale.
 */
export function overlayDomainValues(
  reference: readonly number[],
  matched: readonly number[],
  forward: readonly number[],
): number[] {
  return [...reference, ...matched, ...forward, 0];
}

/** Deterministic 0–1 hash for stipple dots. */
export function stippleHash(x: number, y: number): number {
  let n = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
}

/** Ease used when scrubbing from one echo to the next. */
export function echoEase(t: number): number {
  const u = Math.max(0, Math.min(1, t));
  return 1 - (1 - u) ** 3;
}

/** Scrubber bar height in 0–1. Spreads similarity so close scores still read as different heights. */
export function scrubberBarHeight(similarity: number, minSim: number, maxSim: number): number {
  const s = Number.isFinite(similarity) ? similarity : 0;
  if (!(maxSim > minSim)) return 0.78;
  const t = Math.max(0, Math.min(1, (s - minSim) / (maxSim - minSim)));
  return 0.12 + 0.88 * t ** 0.55;
}

/** Left gutter wide enough for a right-aligned axis label such as "+5.3%". */
export function axisLabelGutter(labelWidth: number, minPad = 36): number {
  return Math.max(minPad, Math.ceil(labelWidth) + 10);
}
