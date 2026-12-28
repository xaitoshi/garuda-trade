/** Historical chart-pattern matcher: normalized windows, Pearson rank, non-overlapping echoes. */

export const ECHO_MIN_BARS = 20;
export const ECHO_MAX_BARS = 120;
export const ECHO_DEFAULT_BARS = 48;
/** Kept for older callers. Matching now returns every distinct window that clears the quality bar. */
export const ECHO_TOP_N = Number.POSITIVE_INFINITY;
export const ECHO_MIN_SIMILARITY = 0.62;
export const ECHO_FALLBACK_MATCHES = 5;

export interface EchoBar {
  time: number;
  close: number;
}

export interface EchoMatch {
  startIdx: number;
  endIdx: number;
  startTime: number;
  endTime: number;
  startDate: string;
  endDate: string;
  similarity: number;
  /** Matched-window normalized curve, 0% at the first close. */
  matched: number[];
  /** Next `forwardBars` closes after the match, still 0% at the match start. */
  forward: number[];
  /** Percent move from match end to the last forward bar. */
  forwardReturn: number;
}

export interface EchoSummary {
  roseAfter: number;
  of: number;
  median: number;
  rangeMin: number;
  rangeMax: number;
}

export interface EchoSearch {
  windowLen: number;
  forwardBars: number;
  reference: number[];
  matches: EchoMatch[];
  summary: EchoSummary;
}

export type EchoesPhase = "compare";

export interface EchoesUiState {
  open: boolean;
  phase: EchoesPhase;
  echoIndex: number | null;
}

export type EchoesAction =
  | { type: "open" }
  | { type: "pick"; index: number }
  | { type: "back" }
  | { type: "close" };

export const ECHOES_UI_CLOSED: EchoesUiState = { open: false, phase: "compare", echoIndex: null };

export function echoesCandleLimit(tf: string): number {
  return tf === "1h" || tf === "4h" || tf === "1d" ? 1500 : 1000;
}

export function formatEchoSpan(bars: number, earliest?: number): string {
  const n = Math.max(0, bars);
  if (!earliest) return `${n.toLocaleString("en-US")} bars`;
  const since = new Date(earliest).toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
  return `${n.toLocaleString("en-US")} bars since ${since}`;
}

export function clampWindow(startIdx: number, endIdx: number, n: number): { startIdx: number; endIdx: number } {
  if (n <= 0) return { startIdx: 0, endIdx: 0 };
  let a = Math.max(0, Math.min(startIdx, endIdx));
  let b = Math.min(n - 1, Math.max(startIdx, endIdx));
  let len = b - a + 1;
  if (len < ECHO_MIN_BARS) {
    b = Math.min(n - 1, a + ECHO_MIN_BARS - 1);
    a = Math.max(0, b - ECHO_MIN_BARS + 1);
    len = b - a + 1;
  }
  if (len > ECHO_MAX_BARS) {
    b = a + ECHO_MAX_BARS - 1;
    if (b > n - 1) {
      b = n - 1;
      a = Math.max(0, b - ECHO_MAX_BARS + 1);
    }
  }
  return { startIdx: a, endIdx: b };
}

export function defaultWindow(n: number, bars = ECHO_DEFAULT_BARS): { startIdx: number; endIdx: number } {
  if (n <= 0) return { startIdx: 0, endIdx: 0 };
  const len = Math.max(ECHO_MIN_BARS, Math.min(ECHO_MAX_BARS, bars, n));
  return clampWindow(n - len, n - 1, n);
}

export function normalizedReturns(closes: readonly number[]): number[] {
  const p0 = closes[0];
  if (!closes.length || !(p0! > 0)) return closes.map(() => 0);
  return closes.map((p) => (p / p0! - 1) * 100);
}

export function zScore(xs: readonly number[]): number[] {
  if (!xs.length) return [];
  const mean = xs.reduce((s, x) => s + x, 0) / xs.length;
  let varSum = 0;
  for (const x of xs) varSum += (x - mean) ** 2;
  const std = Math.sqrt(varSum / xs.length);
  if (!(std > 1e-12)) return xs.map(() => 0);
  return xs.map((x) => (x - mean) / std);
}

export function pearson(a: readonly number[], b: readonly number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 2) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    sa += a[i]!;
    sb += b[i]!;
  }
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i]! - ma;
    const xb = b[i]! - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  if (!(den > 1e-12)) return 0;
  return num / den;
}

export function median(xs: readonly number[]): number {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

export function formatEchoDate(ts: number): string {
  return new Date(ts).toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" });
}

export function formatSignedPct(n: number, digits = 1): string {
  const v = Number.isFinite(n) ? n : 0;
  return `${v < 0 ? "-" : "+"}${Math.abs(v).toFixed(digits)}%`;
}

/** Result headline from the live match summary, e.g. "60 of 112 echoes rose after". */
export function echoHeadline(summary: EchoSummary): string {
  if (!summary.of) return "No echoes found";
  return `${summary.roseAfter} of ${summary.of} echoes rose after`;
}

export function formatMatchScore(similarity: number): string {
  const v = Number.isFinite(similarity) ? similarity : 0;
  return v.toFixed(2);
}

/** Match indices ordered by historical start, so the scrubber walks through time. */
export function chronologicalMatchOrder(matches: readonly EchoMatch[]): number[] {
  return matches.map((_, i) => i).sort((a, b) => matches[a]!.startIdx - matches[b]!.startIdx || a - b);
}

/** Top matches by similarity (engine already ranks them). */
export function topEchoes(matches: readonly EchoMatch[], n: number): { match: EchoMatch; index: number }[] {
  const count = Math.max(0, Math.min(matches.length, Math.floor(n)));
  return matches.slice(0, count).map((match, index) => ({ match, index }));
}

export function clampEchoIndex(index: number | null | undefined, count: number): number {
  if (count <= 0) return 0;
  if (index == null || !Number.isFinite(index)) return 0;
  return Math.max(0, Math.min(count - 1, Math.round(index)));
}

function closesOf(bars: readonly EchoBar[], start: number, end: number): number[] {
  const out: number[] = [];
  for (let i = start; i <= end; i++) out.push(bars[i]!.close);
  return out;
}

function closesArray(bars: readonly EchoBar[]): Float64Array {
  const out = new Float64Array(bars.length);
  for (let i = 0; i < bars.length; i++) out[i] = bars[i]!.close;
  return out;
}

/** Z-scored percent-from-start shape for `closes[start .. start+len)`. */
function windowShape(closes: Float64Array, start: number, len: number, out: Float64Array): void {
  const p0 = closes[start]!;
  if (!(p0 > 0)) {
    out.fill(0, 0, len);
    return;
  }
  let mean = 0;
  for (let i = 0; i < len; i++) {
    const v = (closes[start + i]! / p0 - 1) * 100;
    out[i] = v;
    mean += v;
  }
  mean /= len;
  let varSum = 0;
  for (let i = 0; i < len; i++) {
    const d = out[i]! - mean;
    varSum += d * d;
  }
  const std = Math.sqrt(varSum / len);
  if (!(std > 1e-12)) {
    out.fill(0, 0, len);
    return;
  }
  for (let i = 0; i < len; i++) out[i] = (out[i]! - mean) / std;
}

function pearsonBuf(a: Float64Array, b: Float64Array, n: number): number {
  if (n < 2) return 0;
  let sa = 0;
  let sb = 0;
  for (let i = 0; i < n; i++) {
    sa += a[i]!;
    sb += b[i]!;
  }
  const ma = sa / n;
  const mb = sb / n;
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    const xa = a[i]! - ma;
    const xb = b[i]! - mb;
    num += xa * xb;
    da += xa * xa;
    db += xb * xb;
  }
  const den = Math.sqrt(da * db);
  if (!(den > 1e-12)) return 0;
  return num / den;
}

function overlaps(a0: number, a1: number, b0: number, b1: number): boolean {
  return a0 <= b1 && b0 <= a1;
}

export function summarizeEchoes(matches: readonly EchoMatch[]): EchoSummary {
  const rets = matches.map((m) => m.forwardReturn);
  return {
    roseAfter: rets.filter((r) => r > 0).length,
    of: matches.length,
    median: median(rets),
    rangeMin: rets.length ? Math.min(...rets) : 0,
    rangeMax: rets.length ? Math.max(...rets) : 0,
  };
}

/**
 * Rank historical windows by Pearson correlation of z-scored shapes.
 * Candidates need `forwardBars` of later history. Top matches stay at least half a window apart.
 */
export function findEchoes(
  bars: readonly EchoBar[],
  startIdx: number,
  endIdx: number,
  opts: { topN?: number; forwardBars?: number; minSimilarity?: number } = {},
): EchoSearch {
  const n = bars.length;
  const win = clampWindow(startIdx, endIdx, n);
  const windowLen = Math.max(0, win.endIdx - win.startIdx + 1);
  const forwardBars = Math.max(1, opts.forwardBars ?? windowLen);
  const topN = opts.topN ?? ECHO_TOP_N;
  const minSimilarity = opts.minSimilarity ?? ECHO_MIN_SIMILARITY;
  const empty: EchoSearch = {
    windowLen,
    forwardBars,
    reference: windowLen ? normalizedReturns(closesOf(bars, win.startIdx, win.endIdx)) : [],
    matches: [],
    summary: { roseAfter: 0, of: 0, median: 0, rangeMin: 0, rangeMax: 0 },
  };
  if (n < windowLen + forwardBars || windowLen < 2) return empty;

  const closes = closesArray(bars);
  const refCloses = closesOf(bars, win.startIdx, win.endIdx);
  const reference = normalizedReturns(refCloses);
  const refShape = new Float64Array(windowLen);
  const candShape = new Float64Array(windowLen);
  windowShape(closes, win.startIdx, windowLen, refShape);
  const lastStart = n - windowLen - forwardBars;
  const half = Math.max(1, Math.ceil(windowLen / 2));
  const scored: { start: number; score: number }[] = [];

  for (let s = 0; s <= lastStart; s++) {
    const e = s + windowLen - 1;
    if (overlaps(s, e, win.startIdx, win.endIdx)) continue;
    windowShape(closes, s, windowLen, candShape);
    scored.push({ start: s, score: pearsonBuf(refShape, candShape, windowLen) });
  }
  scored.sort((a, b) => b.score - a.score || a.start - b.start);

  const qualified = scored.filter((c) => c.score >= minSimilarity);
  const pool = qualified.length >= ECHO_FALLBACK_MATCHES ? qualified : scored.filter((c) => c.score > 0);
  const picked: EchoMatch[] = [];
  for (const cand of pool) {
    if (picked.length >= topN) break;
    if (qualified.length < ECHO_FALLBACK_MATCHES && picked.length >= ECHO_FALLBACK_MATCHES) break;
    if (picked.some((m) => Math.abs(m.startIdx - cand.start) < half)) continue;
    const s = cand.start;
    const e = s + windowLen - 1;
    const matchedCloses = closesOf(bars, s, e);
    const p0 = matchedCloses[0]!;
    const endPx = matchedCloses[matchedCloses.length - 1]!;
    const fwdCloses = closesOf(bars, e + 1, e + forwardBars);
    const lastFwd = fwdCloses[fwdCloses.length - 1] ?? endPx;
    picked.push({
      startIdx: s,
      endIdx: e,
      startTime: bars[s]!.time,
      endTime: bars[e]!.time,
      startDate: formatEchoDate(bars[s]!.time),
      endDate: formatEchoDate(bars[e]!.time),
      similarity: cand.score,
      matched: normalizedReturns(matchedCloses),
      forward: fwdCloses.map((p) => (p0 > 0 ? (p / p0 - 1) * 100 : 0)),
      forwardReturn: endPx > 0 ? (lastFwd / endPx - 1) * 100 : 0,
    });
  }

  return { windowLen, forwardBars, reference, matches: picked, summary: summarizeEchoes(picked) };
}

export function echoesUi(state: EchoesUiState, action: EchoesAction): EchoesUiState {
  switch (action.type) {
    case "open":
      return { open: true, phase: "compare", echoIndex: 0 };
    case "close":
      return ECHOES_UI_CLOSED;
    case "pick":
      return state.open ? { ...state, phase: "compare", echoIndex: action.index } : state;
    case "back":
      return ECHOES_UI_CLOSED;
    default:
      return state;
  }
}
