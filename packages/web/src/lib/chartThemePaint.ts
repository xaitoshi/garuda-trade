import type { Candle } from "./types";

export const THEME_BG = "#09090b";
export const LED_UNLIT = "#232428";
export const LED_PITCH = 8;
export const LED_DIAMETER_RATIO = 0.7;
export const LED_UP = "#4ade80";
export const LED_DOWN = "#f87171";
export const LED_TIP = "#e4e7ff";
export const LED_EMBER = "#ff541b";
export const ASCII_BRIGHT = "#e4e4e7";
export const ASCII_DIM = "#27272a";
export const ASCII_GLYPHS = ["@", "#", "%", "*", "+", "=", "-", ":", "."] as const;
export const ASCII_CELL_W = 7;
export const ASCII_CELL_H = 10;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export interface ThemePaintInput {
  ctx: CanvasRenderingContext2D;
  paneW: number;
  paneH: number;
  candles: Candle[];
  xOf: (timeMs: number) => number | null;
  yOf: (price: number) => number | null;
  volYOf: (volume: number) => number | null;
  livePrice: number | null;
}

export function ledDiameter(pitch = LED_PITCH, ratio = LED_DIAMETER_RATIO): number {
  return pitch * ratio;
}

export function perpLabel(symbol: string): string {
  const s = symbol.trim().toUpperCase().replace(/-?PERP$/, "");
  return `${s || symbol}-PERP`;
}

export function asciiHeaderParts(symbol: string, mark: number, change: number | undefined, fmt: (n: number) => string): {
  tag: string;
  price: string;
  change: string | null;
  up: boolean;
} {
  const up = (change ?? 0) >= 0;
  return {
    tag: `[ ${perpLabel(symbol)} · MARK ]`,
    price: fmt(mark),
    change: change === undefined || !Number.isFinite(change) ? null : `${change < 0 ? "-" : "+"}${Math.abs(change * 100).toFixed(2)}%`,
    up,
  };
}

export function formatAsciiHoverTime(ms: number): string {
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()] ?? "Jan"} ${hh}:${mm}`;
}

export function formatAsciiHover(ms: number, price: number, fmt: (n: number) => string): string {
  return `${formatAsciiHoverTime(ms)}  ${fmt(price)}`;
}

/** t=0 is bright / dense near the contour; t=1 is dim / sparse near the floor. */
export function asciiGlyphAt(t: number): string {
  const u = Math.max(0, Math.min(1, t));
  const i = Math.min(ASCII_GLYPHS.length - 1, Math.floor(u * ASCII_GLYPHS.length));
  return ASCII_GLYPHS[i] ?? ".";
}

export function asciiInk(t: number): string {
  const u = Math.max(0, Math.min(1, t));
  const a = hex(ASCII_BRIGHT);
  const b = hex(ASCII_DIM);
  return `rgb(${a.map((v, i) => Math.round(v + ((b[i] ?? v) - v) * u)).join(",")})`;
}

export function volumeAverage(candles: readonly Pick<Candle, "volume">[]): number {
  if (!candles.length) return 0;
  let sum = 0;
  for (const c of candles) sum += c.volume;
  return sum / candles.length;
}

export function volumeGlyph(frac: number): string {
  if (frac >= 0.66) return "▓";
  if (frac >= 0.33) return "▒";
  return "░";
}

export function ledGrid(paneW: number, paneH: number, pitch = LED_PITCH): { x: number; y: number }[] {
  const out: { x: number; y: number }[] = [];
  if (!(paneW > 0) || !(paneH > 0) || !(pitch > 0)) return out;
  const ox = pitch / 2;
  const oy = pitch / 2;
  for (let y = oy; y <= paneH - 1; y += pitch) {
    for (let x = ox; x <= paneW - 1; x += pitch) out.push({ x, y });
  }
  return out;
}

export function visibleCandles(candles: Candle[], xOf: (timeMs: number) => number | null, paneW: number): Candle[] {
  return candles.filter((c) => {
    const x = xOf(c.time);
    return x !== null && x >= -24 && x <= paneW + 24;
  });
}

export function barSpacing(candles: Candle[], xOf: (timeMs: number) => number | null): number {
  const xs: number[] = [];
  for (const c of candles) {
    const x = xOf(c.time);
    if (x !== null) xs.push(x);
    if (xs.length >= 8) break;
  }
  if (xs.length < 2) return 8;
  let sum = 0;
  for (let i = 1; i < xs.length; i++) sum += Math.abs((xs[i] ?? 0) - (xs[i - 1] ?? 0));
  return Math.max(3, sum / (xs.length - 1));
}

function hex(c: string): [number, number, number] {
  const h = c.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

function mix(a: string, b: string, t: number): string {
  const pa = hex(a);
  const pb = hex(b);
  const u = Math.max(0, Math.min(1, t));
  return `rgb(${pa.map((v, i) => Math.round(v + ((pb[i] ?? v) - v) * u)).join(",")})`;
}

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, d: number, col: string, glow = 0): void {
  const r = Math.max(0.55, d / 2);
  ctx.beginPath();
  ctx.fillStyle = col;
  if (glow > 0) {
    ctx.save();
    ctx.shadowBlur = glow;
    ctx.shadowColor = col;
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

function contourY(candles: Candle[], x: number, xOf: (t: number) => number | null, yOf: (p: number) => number | null): number | null {
  let prev: { x: number; y: number } | null = null;
  for (const c of candles) {
    const cx = xOf(c.time);
    const cy = yOf(c.close);
    if (cx === null || cy === null) continue;
    if (prev && x >= prev.x && x <= cx) {
      const span = cx - prev.x || 1;
      const t = (x - prev.x) / span;
      return prev.y + (cy - prev.y) * t;
    }
    prev = { x: cx, y: cy };
  }
  return prev && Math.abs(x - prev.x) < 12 ? prev.y : null;
}

function priceFloor(input: ThemePaintInput): number {
  const ys: number[] = [];
  for (const c of input.candles) {
    const y = input.yOf(c.low);
    if (y !== null) ys.push(y);
  }
  const volTop = input.volYOf(Math.max(...input.candles.map((c) => c.volume), 1));
  const floor = volTop !== null ? volTop - 6 : input.paneH * 0.78;
  return Math.min(input.paneH - 2, Math.max(...ys, floor * 0.5, floor));
}

function drawAvgLine(ctx: CanvasRenderingContext2D, paneW: number, y: number, label: boolean): void {
  ctx.save();
  ctx.strokeStyle = LED_EMBER;
  ctx.globalAlpha = 0.85;
  ctx.setLineDash([4, 4]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(0, y);
  ctx.lineTo(paneW, y);
  ctx.stroke();
  ctx.setLineDash([]);
  if (label) {
    ctx.globalAlpha = 1;
    ctx.fillStyle = LED_EMBER;
    ctx.font = "10px ui-monospace, SFMono-Regular, Menlo, monospace";
    ctx.textAlign = "right";
    ctx.textBaseline = "bottom";
    ctx.fillText("avg", paneW - 6, y - 2);
  }
  ctx.restore();
}

export function paintDotted(input: ThemePaintInput): void {
  const { ctx, paneW, paneH, candles, xOf, yOf, volYOf, livePrice } = input;
  ctx.clearRect(0, 0, paneW, paneH);
  ctx.fillStyle = THEME_BG;
  ctx.fillRect(0, 0, paneW, paneH);

  const pitch = LED_PITCH;
  const d = ledDiameter();
  for (const p of ledGrid(paneW, paneH, pitch)) dot(ctx, p.x, p.y, d * 0.72, LED_UNLIT);

  const vis = visibleCandles(candles, xOf, paneW);
  const floor = priceFloor(input);
  const spacing = barSpacing(vis, xOf);

  for (const c of vis) {
    const x = xOf(c.time);
    const yClose = yOf(c.close);
    if (x === null || yClose === null) continue;
    const up = c.close >= c.open;
    const body = up ? LED_UP : LED_DOWN;
    for (let y = yClose + pitch; y <= floor; y += pitch) {
      const t = (y - yClose) / Math.max(1, floor - yClose);
      const col = mix(LED_UNLIT, body, 0.08 + 0.38 * (1 - t) ** 1.8);
      dot(ctx, x, y, d * 0.7, col);
    }
  }

  for (const c of vis) {
    const x = xOf(c.time);
    const yO = yOf(c.open);
    const yC = yOf(c.close);
    const yH = yOf(c.high);
    const yL = yOf(c.low);
    if (x === null || yO === null || yC === null || yH === null || yL === null) continue;
    const up = c.close >= c.open;
    const body = up ? LED_UP : LED_DOWN;
    const top = Math.min(yH, yL);
    const bot = Math.max(yH, yL);
    const bodyTop = Math.min(yO, yC);
    const bodyBot = Math.max(yO, yC);
    for (let y = top; y <= bot + 0.1; y += pitch * 0.85) {
      const inBody = y >= bodyTop - 0.5 && y <= bodyBot + 0.5;
      const tip = Math.abs(y - yH) < pitch * 0.5 || Math.abs(y - yC) < pitch * 0.45;
      dot(ctx, x, y, inBody ? d : d * 0.72, tip ? LED_TIP : inBody ? body : mix(body, LED_UNLIT, 0.35), inBody ? 6 : 0);
    }
    if (spacing > pitch * 1.4) {
      dot(ctx, x, yC, d * 1.05, LED_TIP, 8);
    }
  }

  const last = candles[candles.length - 1];
  if (last && livePrice && livePrice > 0) {
    const x = xOf(last.time);
    const y = yOf(livePrice);
    if (x !== null && y !== null) dot(ctx, x, y, d * 1.25, LED_EMBER, 12);
  }

  const maxVol = Math.max(...vis.map((c) => c.volume), 1);
  const base = volYOf(0);
  if (base !== null) {
    for (const c of vis) {
      const x = xOf(c.time);
      const top = volYOf(c.volume);
      if (x === null || top === null) continue;
      const up = c.close >= c.open;
      const col = up ? LED_UP : LED_DOWN;
      const peak = c.volume >= maxVol * 0.98;
      for (let y = base; y >= top - 0.1; y -= pitch * 0.9) {
        dot(ctx, x, y, d * 0.78, peak ? LED_TIP : col, peak ? 5 : 3);
      }
    }
    const avg = volumeAverage(vis);
    const ay = volYOf(avg);
    if (ay !== null) drawAvgLine(ctx, paneW, ay, true);
  }
}

export function paintAscii(input: ThemePaintInput): void {
  const { ctx, paneW, paneH, candles, xOf, yOf, volYOf } = input;
  ctx.clearRect(0, 0, paneW, paneH);
  ctx.fillStyle = THEME_BG;
  ctx.fillRect(0, 0, paneW, paneH);

  ctx.fillStyle = "#ffffff10";
  for (let y = 10; y < paneH; y += 18) {
    for (let x = 10; x < paneW; x += 18) {
      ctx.fillRect(x, y, 1, 1);
      if ((x + y) % 54 === 0) {
        ctx.fillRect(x - 2, y, 5, 1);
        ctx.fillRect(x, y - 2, 1, 5);
      }
    }
  }

  const vis = visibleCandles(candles, xOf, paneW);
  const floor = priceFloor(input);
  ctx.font = `${ASCII_CELL_H - 1}px ui-monospace, SFMono-Regular, Menlo, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (let y = ASCII_CELL_H; y <= floor; y += ASCII_CELL_H) {
    for (let x = ASCII_CELL_W / 2; x <= paneW; x += ASCII_CELL_W) {
      const cy = contourY(vis, x, xOf, yOf);
      if (cy === null || y < cy + 2) continue;
      const t = (y - cy) / Math.max(1, floor - cy);
      ctx.fillStyle = asciiInk(t);
      ctx.fillText(asciiGlyphAt(t), x, y);
    }
  }

  const spacing = barSpacing(vis, xOf);
  const bodyW = Math.max(3, Math.min(8, spacing * 0.62));
  for (const c of vis) {
    const x = xOf(c.time);
    const yO = yOf(c.open);
    const yC = yOf(c.close);
    const yH = yOf(c.high);
    const yL = yOf(c.low);
    if (x === null || yO === null || yC === null || yH === null || yL === null) continue;
    ctx.strokeStyle = ASCII_BRIGHT;
    ctx.fillStyle = "#f4f4f5";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, yH);
    ctx.lineTo(Math.round(x) + 0.5, yL);
    ctx.stroke();
    const top = Math.min(yO, yC);
    const h = Math.max(1, Math.abs(yC - yO));
    ctx.fillRect(x - bodyW / 2, top, bodyW, h);
  }

  const maxVol = Math.max(...vis.map((c) => c.volume), 1);
  const base = volYOf(0);
  if (base !== null) {
    ctx.font = "9px ui-monospace, SFMono-Regular, Menlo, monospace";
    for (const c of vis) {
      const x = xOf(c.time);
      const top = volYOf(c.volume);
      if (x === null || top === null) continue;
      const frac = c.volume / maxVol;
      const glyph = volumeGlyph(frac);
      ctx.fillStyle = mix("#3f3f46", "#e4e4e7", 0.25 + 0.75 * frac);
      for (let y = base - 4; y >= top; y -= 8) ctx.fillText(glyph, x, y);
    }
    const avg = volumeAverage(vis);
    const ay = volYOf(avg);
    if (ay !== null) drawAvgLine(ctx, paneW, ay, true);
  }
}

export function sizeCanvas(canvas: HTMLCanvasElement, paneW: number, paneH: number, dpr: number): CanvasRenderingContext2D | null {
  const w = Math.max(1, Math.floor(paneW));
  const h = Math.max(1, Math.floor(paneH));
  const ratio = dpr > 0 ? dpr : 1;
  const pw = Math.round(w * ratio);
  const ph = Math.round(h * ratio);
  if (canvas.width !== pw || canvas.height !== ph) {
    canvas.width = pw;
    canvas.height = ph;
  }
  canvas.style.width = `${w}px`;
  canvas.style.height = `${h}px`;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  return ctx;
}
