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
  canvas: "#0a0b0d",
  bone: "#f4f4f5",
  mute: "#979899",
  dim: "#76787f",
  line: "rgba(255,255,255,.12)",
  green: "#3ce362",
  red: "#ff4953",
  orange: "#ff5a1f",
};
const DISPLAY = `"Geist Pixel Circle", ui-monospace, monospace`;
const FONT = "Inter, ui-sans-serif, system-ui, sans-serif";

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

export function tradeShareView(input: TradeShareInput, showUsd: boolean): TradeShareView {
  const market = `${input.symbol}-PERP`;
  const sideLabel = input.side === "long" ? "LONG" : "SHORT";
  const leverageLabel = formatLeverage(input.leverage);
  const statusLabel = input.status === "open" ? "OPEN" : "CLOSED";
  const roeLabel = input.roe === null ? "—" : pctSigned(input.roe, 1);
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

function pill(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, fill: string, color: string): number {
  ctx.font = `600 22px ${FONT}`;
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

export async function renderTradeShareCard(input: TradeShareInput, showUsd: boolean): Promise<HTMLCanvasElement> {
  const view = tradeShareView(input, showUsd);
  await Promise.all(
    [`400 128px "Geist Pixel Circle"`, `600 28px Inter`, `500 22px Inter`, `400 20px Inter`].map((f) => document.fonts?.load(f).catch(() => undefined)),
  );

  const cv = document.createElement("canvas");
  cv.width = TRADE_SHARE_SIZE;
  cv.height = TRADE_SHARE_SIZE;
  const ctx = cv.getContext("2d")!;
  const W = TRADE_SHARE_SIZE;
  const accent = view.positive ? C.green : C.red;

  ctx.fillStyle = C.canvas;
  ctx.fillRect(0, 0, W, W);

  const glow = ctx.createRadialGradient(W * 0.78, 80, 20, W * 0.78, 80, 620);
  glow.addColorStop(0, view.positive ? "rgba(60,227,98,.20)" : "rgba(255,73,83,.20)");
  glow.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, W);

  const fire = ctx.createRadialGradient(80, W - 40, 10, 80, W - 40, 420);
  fire.addColorStop(0, "rgba(255,90,31,.12)");
  fire.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = fire;
  ctx.fillRect(0, 0, W, W);

  ctx.fillStyle = "rgba(255,255,255,.055)";
  for (let x = 16; x < W; x += 18) {
    for (let y = 16; y < W; y += 18) ctx.fillRect(x, y, 1.35, 1.35);
  }

  ctx.strokeStyle = C.line;
  ctx.lineWidth = 2;
  ctx.strokeRect(28, 28, W - 56, W - 56);

  const knight = await loadImage(input.knightArt);
  if (knight) {
    ctx.save();
    ctx.globalAlpha = 0.38;
    ctx.globalCompositeOperation = "lighten";
    ctx.drawImage(knight, 700, 168, 320, 320);
    ctx.restore();
  }

  const mark = await loadVisibleMark();
  if (mark) ctx.drawImage(mark, 64, 58, 42, 70);
  ctx.fillStyle = C.bone;
  ctx.font = `600 28px ${FONT}`;
  ctx.textBaseline = "middle";
  ctx.fillText("GARUDA", 120, 94);

  ctx.font = `600 20px ${FONT}`;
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
  ctx.font = `600 52px ${FONT}`;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(view.market, 64, 210);

  let px0 = 64;
  const py = 236;
  px0 += pill(ctx, view.sideLabel, px0, py, view.sideLabel === "LONG" ? "rgba(60,227,98,.14)" : "rgba(255,73,83,.14)", view.sideLabel === "LONG" ? C.green : C.red) + 10;
  if (view.leverageLabel) px0 += pill(ctx, view.leverageLabel, px0, py, "rgba(255,255,255,.06)", C.bone) + 10;
  pill(ctx, view.statusLabel, px0, py, "rgba(255,90,31,.12)", C.orange);

  ctx.fillStyle = accent;
  ctx.font = `400 128px ${DISPLAY}`;
  ctx.textBaseline = "alphabetic";
  ctx.fillText(view.roeLabel, 60, 430);

  if (view.usdPnlLabel) {
    ctx.fillStyle = C.bone;
    ctx.font = `600 44px ${FONT}`;
    ctx.fillText(view.usdPnlLabel, 64, 492);
  } else {
    ctx.fillStyle = C.mute;
    ctx.font = `500 22px ${FONT}`;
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
    ctx.fillStyle = "rgba(12,13,16,.92)";
    ctx.fill();
    ctx.strokeStyle = "rgba(255,255,255,.08)";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = C.dim;
    ctx.font = `500 20px ${FONT}`;
    ctx.textBaseline = "alphabetic";
    ctx.fillText(label, x + 28, y + 48);
    ctx.fillStyle = C.bone;
    ctx.font = `600 32px ${FONT}`;
    ctx.fillText(value, x + 28, y + 102);
  });

  ctx.fillStyle = C.mute;
  ctx.font = `500 22px ${FONT}`;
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
