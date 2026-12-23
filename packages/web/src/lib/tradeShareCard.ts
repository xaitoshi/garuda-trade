/**
 * Trade PnL share card: metric helpers plus a 1080×1080 canvas renderer.
 * Pure formatters stay free of DOM so unit tests can cover ROE, privacy, and labels.
 */
import { compactSize } from "./deskMeters";
import { num, pctSigned, px, usd, usdSigned } from "./format";
import { artState, knightSrc, levelOfTier, type KnightLevel } from "./knight";
import type { ChallengeState, Fill, Position, Rules } from "./types";

export const TRADE_SHARE_SIZE = 1080;

export type TradeShareStatus = "open" | "closed";
export type TradeShareSide = "long" | "short";

export interface TradeShareInput {
  symbol: string;
  side: TradeShareSide;
  status: TradeShareStatus;
  /** Market leverage cap, or implied leverage. Missing values are handled. */
  leverage?: number;
  pnlUsd: number;
  /** Return on margin as a fraction (0.428 = +42.8%). Null when it cannot be computed. */
  roe: number | null;
  entryPrice: number;
  markOrExit: number;
  size: number;
  notional: number;
  ts: number;
  accountBadge: string;
  knightLevel: KnightLevel;
  knightArt: string;
}

export interface TradeShareView {
  market: string;
  sideLabel: "LONG" | "SHORT";
  leverageLabel: string | null;
  statusLabel: "OPEN" | "CLOSED";
  roeLabel: string;
  usdPnlLabel: string | null;
  entryLabel: string;
  markCaption: "Mark" | "Exit";
  markLabel: string;
  sizeLabel: string;
  timeLabel: string;
  showUsd: boolean;
  positive: boolean;
  accountBadge: string;
  filename: string;
  tweetText: string;
}

const C = {
  canvas: "#000000",
  bone: "#f4f4f5",
  mute: "#979899",
  dim: "#8b8e98",
  line: "rgba(255,255,255,.12)",
  green: "#3ce362",
  red: "#ff4953",
  orange: "#ff5a1f",
};
/** Geist Pixel Circle ships as a single 400 face. Every card label uses it. */
const PIXEL = `"Geist Pixel Circle"`;
const ASCII_FONT = `ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace`;
export const ASCII_RAMP = " .:-=+*#%@";
/** Ascended is knight art level 4. */
export const ASCENDED_KNIGHT_SRC = "/art/knights/4-active.png";
const PIXEL_SIZES = [20, 22, 28, 32, 36, 44, 52, 128];

/** ROE = PnL / margin. Margin from an explicit figure, else notional / leverage. Missing leverage falls back to unlevered PnL / notional. */
export function tradeRoe(pnl: number, notional: number, leverage?: number, margin?: number): number | null {
  if (margin !== undefined && margin > 0 && Number.isFinite(margin) && Number.isFinite(pnl)) return pnl / margin;
  if (leverage !== undefined && leverage > 0 && notional > 0 && Number.isFinite(leverage) && Number.isFinite(notional) && Number.isFinite(pnl)) {
    return pnl / (notional / leverage);
  }
  if (notional > 0 && Number.isFinite(notional) && Number.isFinite(pnl)) return pnl / notional;
  return null;
}

export function formatLeverage(leverage?: number): string | null {
  if (leverage === undefined || !Number.isFinite(leverage) || leverage <= 0) return null;
  const rounded = Math.abs(leverage - Math.round(leverage)) < 0.05 ? Math.round(leverage) : Math.round(leverage * 10) / 10;
  return `${rounded}x`;
}

export function accountBadge(c: Pick<ChallengeState, "demo" | "stage" | "account">): string {
  const size = compactSize(c.account.startingBalance).replace(/k$/i, "K");
  if (c.demo) return `DEMO · ${size}`;
  if (c.stage === "funded") return `FUNDED · ${size}`;
  return `EVAL · ${size}`;
}

export function isClosedTradeFill(f: Fill): boolean {
  if ((f.closedSize ?? 0) > 0) return true;
  return f.realizedPnl !== 0;
}

export function closedFillSide(f: Fill): TradeShareSide {
  if (f.closedDirection === "long" || f.closedDirection === "short") return f.closedDirection;
  return f.side === "sell" ? "long" : "short";
}

export function reconstructEntry(fill: Fill, side: TradeShareSide): number {
  const size = fill.closedSize && fill.closedSize > 0 ? fill.closedSize : fill.size;
  if (!(size > 0) || !Number.isFinite(fill.price) || !Number.isFinite(fill.realizedPnl)) return fill.price;
  const per = fill.realizedPnl / size;
  const entry = side === "long" ? fill.price - per : fill.price + per;
  return entry > 0 && Number.isFinite(entry) ? entry : fill.price;
}

export function marketLeverage(symbol: string, rules?: Pick<Rules, "markets">, cap?: number): number | undefined {
  if (cap !== undefined && cap > 0) return cap;
  const row = rules?.markets.find((m) => m.symbol === symbol);
  return row && row.maxLeverage > 0 ? row.maxLeverage : undefined;
}

export function formatShareTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "—";
  const day = d.toLocaleDateString("en-US", { month: "short", day: "2-digit", year: "numeric", timeZone: "UTC" });
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${day}  ${hh}:${mm} UTC`;
}

export function tradeShareFilename(symbol: string, side: TradeShareSide, status: TradeShareStatus): string {
  return `garuda-${symbol.toLowerCase()}-${side}-${status}.png`;
}

/** Signed ROE for the card. Tiny moves stay "+0.0%" / "-0.0%" without a signed zero. */
export function formatShareRoe(roe: number | null): string {
  if (roe === null || !Number.isFinite(roe)) return "—";
  const pct = roe * 100;
  if (Math.abs(pct) < 0.05) return "+0.0%";
  return pctSigned(roe, 1);
}

/** Map a 0..1 luminance onto the ASCII density ramp. */
export function asciiCharForLuma(luma: number): string {
  const t = Math.max(0, Math.min(1, luma));
  const i = Math.min(ASCII_RAMP.length - 1, Math.floor(t * ASCII_RAMP.length));
  return ASCII_RAMP[i]!;
}

export function tradeShareView(input: TradeShareInput, showUsd: boolean): TradeShareView {
  const market = `${input.symbol}-PERP`;
  const sideLabel = input.side === "long" ? "LONG" : "SHORT";
  const leverageLabel = formatLeverage(input.leverage);
  const statusLabel = input.status === "open" ? "OPEN" : "CLOSED";
  const roeLabel = formatShareRoe(input.roe);
  const usdPnlLabel = showUsd ? usdSigned(input.pnlUsd, 2) : null;
  const sizeLabel = showUsd ? usd(input.notional, 2) : `${num(input.size, input.size >= 1 ? 2 : 4)} ${input.symbol}`;
  const tweetBits = [market, sideLabel];
  if (leverageLabel) tweetBits.push(leverageLabel);
  tweetBits.push(roeLabel);
  if (usdPnlLabel) tweetBits.push(usdPnlLabel);
  tweetBits.push(statusLabel === "OPEN" ? "open on Garuda" : "closed on Garuda");
  return {
    market,
    sideLabel,
    leverageLabel,
    statusLabel,
    roeLabel,
    usdPnlLabel,
    entryLabel: px(input.entryPrice),
    markCaption: input.status === "open" ? "Mark" : "Exit",
    markLabel: px(input.markOrExit),
    sizeLabel,
    timeLabel: formatShareTime(input.ts),
    showUsd,
    positive: input.pnlUsd >= 0,
    accountBadge: input.accountBadge,
    filename: tradeShareFilename(input.symbol, input.side, input.status),
    tweetText: `${tweetBits.join(" · ")}\n\ngaruda.markets`,
  };
}

function knightBits(c: ChallengeState): { knightLevel: KnightLevel; knightArt: string } {
  const knightLevel = levelOfTier(c.tier);
  return { knightLevel, knightArt: knightSrc(knightLevel, artState(c)) };
}

export function shareInputFromPosition(c: ChallengeState, p: Position, rules?: Pick<Rules, "markets">, now = Date.now()): TradeShareInput {
  const leverage = marketLeverage(p.symbol, rules, p.leverageCap);
  const notional = p.entryPrice * p.size;
  return {
    symbol: p.symbol,
    side: p.side,
    status: "open",
    leverage,
    pnlUsd: p.unrealizedPnl,
    roe: tradeRoe(p.unrealizedPnl, notional, leverage),
    entryPrice: p.entryPrice,
    markOrExit: p.markPrice,
    size: p.size,
    notional,
    ts: now,
    accountBadge: accountBadge(c),
    ...knightBits(c),
  };
}

export function shareInputFromFill(c: ChallengeState, f: Fill, rules?: Pick<Rules, "markets">): TradeShareInput {
  const side = closedFillSide(f);
  const size = f.closedSize && f.closedSize > 0 ? f.closedSize : f.size;
  const entryPrice = reconstructEntry(f, side);
  const leverage = marketLeverage(f.symbol, rules, c.positions.find((p) => p.symbol === f.symbol)?.leverageCap);
  const notional = entryPrice * size;
  return {
    symbol: f.symbol,
    side,
    status: "closed",
    leverage,
    pnlUsd: f.realizedPnl,
    roe: tradeRoe(f.realizedPnl, notional, leverage),
    entryPrice,
    markOrExit: f.price,
    size,
    notional,
    ts: f.ts,
    accountBadge: accountBadge(c),
    ...knightBits(c),
  };
}

/** Newest closing fill that was not in the previous snapshot. */
export function newestClosedShare(prev: ChallengeState, next: ChallengeState, rules?: Pick<Rules, "markets">): TradeShareInput | null {
  const seen = new Set(prev.recentFills.map((f) => f.id));
  const fresh = next.recentFills.filter((f) => !seen.has(f.id) && isClosedTradeFill(f));
  const fill = fresh[fresh.length - 1];
  return fill ? shareInputFromFill(next, fill, rules) : null;
}

function loadImage(src: string): Promise<HTMLImageElement | undefined> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(undefined);
    img.src = src;
  });
}

/** Animated SVGs can load and still paint nothing. Prefer a mark that actually draws pixels. */
async function loadVisibleMark(): Promise<HTMLImageElement | undefined> {
  for (const src of ["/logo-white.svg", "/brand/garuda-mark.svg", "/logo.svg"]) {
    const img = await loadImage(src);
    if (!img || !(img.naturalWidth > 0)) continue;
    const probe = document.createElement("canvas");
    probe.width = 32;
    probe.height = 32;
    const p = probe.getContext("2d");
    if (!p) return img;
    p.drawImage(img, 0, 0, 32, 32);
    const data = p.getImageData(0, 0, 32, 32).data;
    if (data.some((v, i) => i % 4 === 3 && v > 8)) return img;
  }
  return undefined;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function pixelFont(size: number): string {
  return `400 ${size}px ${PIXEL}`;
}

function fitPixel(ctx: CanvasRenderingContext2D, text: string, maxW: number, size: number): number {
  let s = size;
  ctx.font = pixelFont(s);
  while (s > 16 && ctx.measureText(text).width > maxW) {
    s -= 1;
    ctx.font = pixelFont(s);
  }
  return s;
}

function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, color: string): number {
  ctx.font = pixelFont(22);
  const w = ctx.measureText(text).width + 28;
  const h = 40;
  roundRect(ctx, x, y, w, h, 10);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = color;
  ctx.textBaseline = "middle";
  ctx.fillText(text, x + 14, y + h / 2 + 1);
  return w;
}

async function drawAsciiKnight(ctx: CanvasRenderingContext2D, positive: boolean): Promise<void> {
  const img = await loadImage(ASCENDED_KNIGHT_SRC);
  if (!img || !(img.naturalWidth > 0)) return;

  const cellW = 8;
  const cellH = 12;
  const cols = Math.ceil(TRADE_SHARE_SIZE / cellW);
  const rows = Math.ceil(TRADE_SHARE_SIZE / cellH);
  // Sample in card pixels so the square knight keeps its helmet and proportions.
  const off = document.createElement("canvas");
  off.width = TRADE_SHARE_SIZE;
  off.height = TRADE_SHARE_SIZE;
  const sample = off.getContext("2d", { willReadFrequently: true });
  if (!sample) return;
  sample.fillStyle = "#000";
  sample.fillRect(0, 0, TRADE_SHARE_SIZE, TRADE_SHARE_SIZE);
  sample.imageSmoothingEnabled = true;
  sample.imageSmoothingQuality = "high";

  const scale = Math.max(TRADE_SHARE_SIZE / img.naturalWidth, TRADE_SHARE_SIZE / img.naturalHeight);
  const dw = img.naturalWidth * scale;
  const dh = img.naturalHeight * scale;
  const dx = (TRADE_SHARE_SIZE - dw) * 0.72;
  const dy = 0;
  sample.drawImage(img, dx, dy, dw, dh);

  const data = sample.getImageData(0, 0, TRADE_SHARE_SIZE, TRADE_SHARE_SIZE).data;
  const lumas = new Float32Array(cols * rows);
  const lit: number[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      let sum = 0;
      let n = 0;
      const x0 = x * cellW;
      const y0 = y * cellH;
      for (let py = y0; py < Math.min(TRADE_SHARE_SIZE, y0 + cellH); py++) {
        for (let px = x0; px < Math.min(TRADE_SHARE_SIZE, x0 + cellW); px++) {
          const p = (py * TRADE_SHARE_SIZE + px) * 4;
          const a = data[p + 3]! / 255;
          sum += ((0.2126 * data[p]! + 0.7152 * data[p + 1]! + 0.0722 * data[p + 2]!) / 255) * a;
          n++;
        }
      }
      const l = n ? sum / n : 0;
      lumas[y * cols + x] = l;
      if (l > 0.02) lit.push(l);
    }
  }
  lit.sort((a, b) => a - b);
  const lo = lit[Math.floor(lit.length * 0.08)] ?? 0.04;
  const hi = lit[Math.floor(lit.length * 0.96)] ?? 0.35;
  const span = Math.max(0.04, hi - lo);

  const accent = positive ? [60, 227, 98] : [255, 73, 83];
  ctx.save();
  ctx.font = `11px ${ASCII_FONT}`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const raw = (lumas[y * cols + x]! - lo) / span;
      const t = Math.pow(Math.max(0, Math.min(1, raw)), 0.62);
      const ch = asciiCharForLuma(t);
      if (ch === " ") continue;
      const mix = 0.42 + t * 0.5;
      const r = Math.round(210 * (1 - mix) + accent[0]! * mix);
      const g = Math.round(214 * (1 - mix) + accent[1]! * mix);
      const b = Math.round(216 * (1 - mix) + accent[2]! * mix);
      ctx.fillStyle = `rgba(${r},${g},${b},${0.38 + t * 0.55})`;
      ctx.fillText(ch, x * cellW, y * cellH);
    }
  }
  ctx.restore();
}

function drawReadabilityScrim(ctx: CanvasRenderingContext2D): void {
  const W = TRADE_SHARE_SIZE;
  const left = ctx.createLinearGradient(0, 0, 640, 0);
  left.addColorStop(0, "rgba(0,0,0,.72)");
  left.addColorStop(0.38, "rgba(0,0,0,.42)");
  left.addColorStop(0.72, "rgba(0,0,0,.12)");
  left.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = left;
  ctx.fillRect(0, 0, W, W);

  const bottom = ctx.createLinearGradient(0, 540, 0, W);
  bottom.addColorStop(0, "rgba(0,0,0,0)");
  bottom.addColorStop(0.45, "rgba(0,0,0,.28)");
  bottom.addColorStop(1, "rgba(0,0,0,.55)");
  ctx.fillStyle = bottom;
  ctx.fillRect(0, 0, W, W);

  const vignette = ctx.createRadialGradient(W * 0.64, W * 0.36, 220, W * 0.5, W * 0.5, 780);
  vignette.addColorStop(0, "rgba(0,0,0,0)");
  vignette.addColorStop(1, "rgba(0,0,0,.38)");
  ctx.fillStyle = vignette;
  ctx.fillRect(0, 0, W, W);
}

export async function renderTradeShareCard(input: TradeShareInput, showUsd: boolean): Promise<HTMLCanvasElement> {
  const view = tradeShareView(input, showUsd);
  await Promise.all(PIXEL_SIZES.map((size) => document.fonts?.load(pixelFont(size)).catch(() => undefined)));
  if (document.fonts?.ready) await document.fonts.ready.catch(() => undefined);

  const cv = document.createElement("canvas");
  cv.width = TRADE_SHARE_SIZE;
  cv.height = TRADE_SHARE_SIZE;
  const ctx = cv.getContext("2d")!;
  const W = TRADE_SHARE_SIZE;
  const accent = view.positive ? C.green : C.red;

  ctx.fillStyle = C.canvas;
  ctx.fillRect(0, 0, W, W);

  await drawAsciiKnight(ctx, view.positive);
  drawReadabilityScrim(ctx);

  const glow = ctx.createRadialGradient(W * 0.78, 90, 20, W * 0.78, 90, 560);
  glow.addColorStop(0, view.positive ? "rgba(60,227,98,.16)" : "rgba(255,73,83,.16)");
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, W);

  ctx.strokeStyle = C.line;
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, W - 56, W - 56);

  const mark = await loadVisibleMark();
  if (mark) ctx.drawImage(mark, 64, 58, 42, 70);
  ctx.fillStyle = C.bone;
  ctx.font = pixelFont(28);
  ctx.textBaseline = "middle";
  ctx.fillText("GARUDA", 120, 94);

  ctx.font = pixelFont(20);
  const badgeW = ctx.measureText(view.accountBadge).width + 28;
  roundRect(ctx, W - 64 - badgeW, 74, badgeW, 40, 10);
  ctx.fillStyle = "rgba(255,90,31,.12)";
  ctx.fill();
  ctx.strokeStyle = "rgba(255,90,31,.45)";
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = C.orange;
  ctx.fillText(view.accountBadge, W - 64 - badgeW + 14, 95);

  ctx.fillStyle = C.bone;
  ctx.font = pixelFont(52);
  ctx.textBaseline = "alphabetic";
  ctx.fillText(view.market, 64, 210);

  let px0 = 64;
  const py = 236;
  px0 += pill(ctx, view.sideLabel, px0, py, view.sideLabel === "LONG" ? "rgba(60,227,98,.14)" : "rgba(255,73,83,.14)", view.sideLabel === "LONG" ? C.green : C.red) + 10;
  if (view.leverageLabel) px0 += pill(ctx, view.leverageLabel, px0, py, "rgba(255,255,255,.06)", C.bone) + 10;
  pill(ctx, view.statusLabel, px0, py, "rgba(255,90,31,.12)", C.orange);

  ctx.fillStyle = accent;
  ctx.font = pixelFont(128);
  ctx.textBaseline = "alphabetic";
  ctx.fillText(view.roeLabel, 60, 430);

  if (view.usdPnlLabel) {
    ctx.fillStyle = C.bone;
    ctx.font = pixelFont(44);
    ctx.fillText(view.usdPnlLabel, 64, 492);
  } else {
    ctx.fillStyle = C.mute;
    ctx.font = pixelFont(22);
    ctx.fillText("ROE", 64, 478);
  }

  const cells: [string, string][] = [
    ["Entry", view.entryLabel],
    [view.markCaption, view.markLabel],
    ["Size", view.sizeLabel],
    ["Time", view.timeLabel],
  ];
  const gridX = 64;
  const gridY = 560;
  const cellW = 460;
  const cellH = 150;
  cells.forEach(([label, value], i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const x = gridX + col * (cellW + 16);
    const y = gridY + row * (cellH + 16);
    roundRect(ctx, x, y, cellW, cellH, 16);
    ctx.fillStyle = "rgba(0,0,0,.86)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.10)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#c5c7ce";
    ctx.font = pixelFont(20);
    ctx.textBaseline = "alphabetic";
    ctx.fillText(label, x + 28, y + 48);
    ctx.fillStyle = C.bone;
    fitPixel(ctx, value, cellW - 56, 32);
    ctx.fillText(value, x + 28, y + 102);
  });

  ctx.fillStyle = "#c5c7ce";
  ctx.font = pixelFont(22);
  ctx.fillText("garuda.markets", 64, 1008);

  return cv;
}

export async function tradeSharePngBlob(input: TradeShareInput, showUsd: boolean): Promise<Blob> {
  const canvas = await renderTradeShareCard(input, showUsd);
  const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, "image/png"));
  if (!blob) throw new Error("Could not encode the share card");
  return blob;
}

export function downloadTradeSharePng(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export async function copyTradeSharePng(blob: Blob): Promise<"copied" | "unsupported"> {
  const item = typeof ClipboardItem !== "undefined" ? new ClipboardItem({ "image/png": blob }) : null;
  if (!item || !navigator.clipboard?.write) return "unsupported";
  try {
    await navigator.clipboard.write([item]);
    return "copied";
  } catch {
    return "unsupported";
  }
}
