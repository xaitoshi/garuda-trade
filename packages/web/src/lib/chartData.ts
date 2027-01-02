import type { Candle } from "./types";

/** Same bars as before except for the newest one. */
export function onlyLastBarMoved(a: Candle[], b: Candle[]): boolean {
  if (a.length !== b.length || !b.length) return false;
  if (a[a.length - 1]!.time !== b[b.length - 1]!.time) return false;
  for (let i = 0; i < b.length - 1; i++) if (!sameBar(a[i]!, b[i]!)) return false;
  return true;
}
const sameBar = (x: Candle, y: Candle) =>
  x === y || (x.time === y.time && x.open === y.open && x.high === y.high && x.low === y.low && x.close === y.close && x.volume === y.volume);

/**
 * What changed between the bars on the chart and the new ones: `older` go in front, `newer` start at the last bar drawn.
 * Null when a finished bar was revised, or the two do not join: the chart has to be filled again.
 */
export function barChanges(drawn: Candle[], next: Candle[]): { older: Candle[]; newer: Candle[] } | null {
  const head = drawn[0], last = drawn[drawn.length - 1];
  if (!head || !last) return null;
  // The server sends the newest N bars, so each new bar pushes the oldest one out of the answer. Keep the ones drawn.
  const lost = next[0] && next[0].time > head.time ? drawn.findIndex((k) => k.time === next[0]!.time) : 0;
  if (lost < 0) return null;
  if (lost > 0) return barChanges(drawn.slice(lost), next);
  const from = next.findIndex((k) => k.time === head.time);
  const to = from + drawn.length - 1;
  if (from < 0 || next[to]?.time !== last.time) return null;
  for (let i = 0; i < drawn.length - 1; i++) if (!sameBar(drawn[i]!, next[from + i]!)) return null;
  return { older: next.slice(0, from), newer: next.slice(to) };
}

/** Price decimals when the market does not fix them. */
export const autoPrecision = (price: number): number => (price >= 1 || !(price > 0) ? 2 : price >= 0.01 ? 4 : 6);

const MIN = 60_000;
/** The time frame the bars were cut to, for the chart's own clock. */
export function periodOf(candles: Candle[]): { type: "minute" | "hour" | "day"; span: number } {
  const n = candles.length;
  const ms = n > 1 ? candles[n - 1]!.time - candles[n - 2]!.time : 60 * MIN;
  if (ms >= 1440 * MIN) return { type: "day", span: Math.round(ms / (1440 * MIN)) };
  if (ms >= 60 * MIN) return { type: "hour", span: Math.round(ms / (60 * MIN)) };
  return { type: "minute", span: Math.max(1, Math.round(ms / MIN)) };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** Dates on the chart in UTC, like the rest of the page. `template` is what the chart asks for: MM-DD, HH:mm, YYYY-MM... */
export function chartDate(ms: number, template: string): string {
  const d = new Date(ms);
  const time = `${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  const parts = [template.includes("DD") ? String(d.getUTCDate()) : "", template.includes("MM") ? MONTHS[d.getUTCMonth()]! : "", template.includes("YYYY") && !template.includes("DD") ? String(d.getUTCFullYear()) : "", template.includes("HH") ? time : ""];
  return parts.filter(Boolean).join(" ");
}
