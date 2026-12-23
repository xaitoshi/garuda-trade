/**
 * The shareable Garuda stats card, drawn straight onto a canvas (16:9 is 1600x900, 1:1 is 1200x1200, rendered at 2x).
 * Same approach as the Called it card: the PNG is exactly what is on screen, no cross-origin taint, no extra dependency.
 * It draws only what is in the CardModel: counts and dollar totals. No wallets, no emails, no admin controls.
 */
import { CARD_SIZE, type CardModel, type Tile } from "./adminStats";

const C = { ink: "#000000", tile: "#08080a", line: "rgba(255,255,255,.11)", bone: "#f4f4f5", mute: "#979899", dim: "#6d6f76" };
const DISPLAY = '"Geist Pixel Circle", ui-monospace, monospace';
const FONT = "Inter, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif";
const SCALE = 2;

type Ctx = CanvasRenderingContext2D;

function loadImage(src: string): Promise<HTMLImageElement | undefined> {
  return new Promise((res) => {
    const img = new Image();
    img.onload = () => res(img);
    img.onerror = () => res(undefined);
    img.src = src;
  });
}

const spaced = (ctx: Ctx, px: number) => {
  (ctx as unknown as { letterSpacing: string }).letterSpacing = `${px}px`;
};

function box(ctx: Ctx, x: number, y: number, w: number, h: number) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 18);
  ctx.fillStyle = C.tile;
  ctx.fill();
  ctx.strokeStyle = C.line;
  ctx.lineWidth = 1;
  ctx.stroke();
}

function label(ctx: Ctx, text: string, x: number, y: number, size = 15, maxW = Infinity) {
  ctx.fillStyle = C.mute;
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  spaced(ctx, 1.6);
  // Long labels shrink to fit their tile instead of touching the edge.
  let px = size;
  const set = () => { ctx.font = `500 ${px}px ${FONT}`; };
  set();
  while (px > 11 && ctx.measureText(text).width > maxW) {
    px -= 0.5;
    set();
  }
  ctx.fillText(text, x, y);
  spaced(ctx, 0);
}

/** Shrinks the pixel font until the text fits, so a long figure never spills out of its tile. */
function fitDisplay(ctx: Ctx, text: string, maxW: number, start: number): number {
  let size = start;
  ctx.font = `400 ${size}px ${DISPLAY}`;
  while (size > 16 && ctx.measureText(text).width > maxW) {
    size -= 2;
    ctx.font = `400 ${size}px ${DISPLAY}`;
  }
  return size;
}

function statTile(ctx: Ctx, t: Tile, x: number, y: number, w: number, h: number, valueSize: number) {
  box(ctx, x, y, w, h);
  const pad = 24;
  label(ctx, t.label, x + pad, y + 36, 15, w - pad * 2);
  ctx.fillStyle = C.bone;
  const size = fitDisplay(ctx, t.value, w - pad * 2, valueSize);
  ctx.font = `400 ${size}px ${DISPLAY}`;
  ctx.textAlign = "left";
  ctx.fillText(t.value, x + pad - 2, y + 36 + 18 + size * 0.86);
  if (t.sub) {
    ctx.font = `400 16px ${FONT}`;
    ctx.fillStyle = C.dim;
    ctx.fillText(t.sub, x + pad, y + h - 22);
  }
}

/** A bar made of dots: columns of round dots stacked from the baseline, brighter toward the top. */
function dotBars(ctx: Ctx, bars: { value: number }[], x: number, y: number, w: number, h: number) {
  const n = bars.length;
  if (n === 0) return;
  const slot = w / n;
  const pitch = n > 14 ? 8 : 12;
  const r = pitch * 0.32;
  const cols = Math.max(1, Math.floor((slot * (n > 14 ? 0.78 : 0.66)) / pitch));
  const rowsMax = Math.max(1, Math.floor(h / pitch));
  const max = bars.reduce((m, b) => Math.max(m, b.value), 0);
  bars.forEach((b, i) => {
    const rows = b.value > 0 && max > 0 ? Math.max(1, Math.round((b.value / max) * rowsMax)) : 0;
    const left = x + i * slot + (slot - cols * pitch) / 2 + pitch / 2;
    for (let c = 0; c < cols; c++) {
      const cx = left + c * pitch;
      // The baseline row always shows, dim, so an empty day reads as a day with nothing in it.
      ctx.fillStyle = "rgba(255,255,255,.14)";
      ctx.beginPath();
      ctx.arc(cx, y + h - r, r * 0.7, 0, Math.PI * 2);
      ctx.fill();
      for (let k = 0; k < rows; k++) {
        const cy = y + h - r - k * pitch;
        const a = 0.35 + 0.65 * (k / Math.max(1, rowsMax - 1));
        ctx.fillStyle = `rgba(244,244,245,${a.toFixed(3)})`;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  });
}

function dotTrack(ctx: Ctx, rel: number, x: number, y: number, w: number) {
  const slots = Math.floor(w / 14);
  const on = rel > 0 ? Math.max(1, Math.round(rel * slots)) : 0;
  for (let i = 0; i < slots; i++) {
    ctx.fillStyle = i < on ? C.bone : "rgba(255,255,255,.12)";
    ctx.beginPath();
    ctx.arc(x + i * 14 + 5, y, i < on ? 4 : 3, 0, Math.PI * 2);
    ctx.fill();
  }
}

function chartTile(ctx: Ctx, m: CardModel, x: number, y: number, w: number, h: number) {
  box(ctx, x, y, w, h);
  const pad = 24;
  label(ctx, m.chartTitle, x + pad, y + 36);
  ctx.font = `400 16px ${FONT}`;
  ctx.fillStyle = C.dim;
  ctx.textAlign = "right";
  ctx.fillText(m.chartPeak, x + w - pad, y + 36);
  ctx.textAlign = "left";
  dotBars(ctx, m.bars, x + pad, y + 64, w - pad * 2, h - 64 - 56);
  ctx.font = `400 15px ${FONT}`;
  ctx.fillStyle = C.dim;
  ctx.fillText(m.chartFrom, x + pad, y + h - 22);
  ctx.textAlign = "right";
  ctx.fillText(m.chartTo, x + w - pad, y + h - 22);
  ctx.textAlign = "left";
}

function marketsTile(ctx: Ctx, m: CardModel, x: number, y: number, w: number, h: number) {
  box(ctx, x, y, w, h);
  const pad = 24;
  label(ctx, "TOP MARKETS · BY VOLUME", x + pad, y + 36);
  if (m.markets.length === 0) {
    ctx.font = `400 18px ${FONT}`;
    ctx.fillStyle = C.dim;
    ctx.fillText("No trades yet", x + pad, y + 84);
    return;
  }
  const rows = m.markets.length;
  const top = y + 52;
  const rowH = Math.min(54, (h - 52 - 16) / rows);
  const trackX = x + pad + 92;
  const trackW = w - pad * 2 - 92 - 168;
  m.markets.forEach((mk, i) => {
    const cy = top + i * rowH + rowH / 2 + 4;
    ctx.font = `600 21px ${FONT}`;
    ctx.fillStyle = C.bone;
    ctx.textAlign = "left";
    ctx.fillText(mk.symbol, x + pad, cy + 7);
    dotTrack(ctx, mk.rel, trackX, cy, trackW);
    ctx.textAlign = "right";
    ctx.font = `500 19px ${FONT}`;
    ctx.fillStyle = C.bone;
    ctx.fillText(mk.volume, x + w - pad - 64, cy + 7);
    ctx.font = `400 16px ${FONT}`;
    ctx.fillStyle = C.dim;
    ctx.fillText(mk.pct, x + w - pad, cy + 6);
    ctx.textAlign = "left";
  });
}

function header(ctx: Ctx, W: number, logo: HTMLImageElement | undefined, pad: number) {
  const top = pad - 6;
  if (logo) {
    const h = 50;
    ctx.drawImage(logo, pad, top, (h * logo.naturalWidth) / logo.naturalHeight, h);
  }
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = C.bone;
  ctx.font = `600 30px ${FONT}`;
  spaced(ctx, 3);
  ctx.fillText("GARUDA", pad + 44, top + 35);
  spaced(ctx, 0);
  ctx.textAlign = "right";
  ctx.font = `500 26px ${FONT}`;
  ctx.fillStyle = C.bone;
  ctx.fillText("garuda.markets", W - pad, top + 34);
  ctx.textAlign = "left";
}

function dotRule(ctx: Ctx, x: number, y: number, w: number) {
  ctx.fillStyle = "rgba(255,255,255,.2)";
  for (let px = x; px < x + w; px += 10) ctx.fillRect(px, y, 2, 2);
}

function footer(ctx: Ctx, m: CardModel, W: number, H: number, pad: number) {
  ctx.textBaseline = "alphabetic";
  ctx.font = `400 17px ${FONT}`;
  ctx.fillStyle = C.dim;
  ctx.textAlign = "left";
  ctx.fillText(`Simulated trading on challenge accounts. As of ${m.stamp}`, pad, H - pad + 18);
  ctx.textAlign = "right";
  ctx.fillText("Onchain crypto prop firm", W - pad, H - pad + 18);
  ctx.textAlign = "left";
}

function hero(ctx: Ctx, m: CardModel, x: number, y: number, maxW: number, size: number) {
  label(ctx, m.heroLabel, x, y, 16);
  ctx.fillStyle = C.bone;
  const s = fitDisplay(ctx, m.heroValue, maxW, size);
  ctx.font = `400 ${s}px ${DISPLAY}`;
  ctx.textAlign = "left";
  ctx.fillText(m.heroValue, x - 6, y + 18 + s * 0.9);
  ctx.font = `500 22px ${FONT}`;
  ctx.fillStyle = C.mute;
  ctx.fillText(m.heroSub, x, y + 18 + s * 0.9 + 40);
}

export async function renderStatsCard(cv: HTMLCanvasElement, m: CardModel): Promise<void> {
  await Promise.all([`400 80px "Geist Pixel Circle"`, `600 20px Inter`, `500 20px Inter`, `400 20px Inter`].map((f) => document.fonts?.load(f).catch(() => undefined)));
  const logo = await loadImage("/logo-white.svg");
  const { w: W, h: H } = CARD_SIZE[m.ratio];
  cv.width = W * SCALE;
  cv.height = H * SCALE;
  const ctx = cv.getContext("2d")!;
  ctx.setTransform(SCALE, 0, 0, SCALE, 0, 0);
  ctx.clearRect(0, 0, W, H);

  // Ink with a soft glow and the site's dot grid.
  ctx.fillStyle = C.ink;
  ctx.fillRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W * 0.2, -60, 20, W * 0.2, -60, W * 0.8);
  g.addColorStop(0, "rgba(255,255,255,.09)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = "rgba(255,255,255,.055)";
  for (let x = 12; x < W; x += 24) for (let y = 12; y < H; y += 24) ctx.fillRect(x, y, 1.6, 1.6);

  const pad = 56;
  header(ctx, W, logo, pad);
  dotRule(ctx, pad, pad + 62, W - pad * 2);

  if (m.ratio === "16:9") {
    const leftW = 820;
    hero(ctx, m, pad, 170, leftW, 150);
    const tw = (leftW - 2 * 16) / 3;
    m.trades.forEach((t, i) => statTile(ctx, t, pad + i * (tw + 16), 392, tw, 124, 44));
    if (m.fundedLine) {
      ctx.font = `400 16px ${FONT}`;
      ctx.fillStyle = C.dim;
      ctx.fillText(m.fundedLine, pad, 548);
    }
    const rx = pad + leftW + 40;
    const rw = W - pad - rx;
    chartTile(ctx, m, rx, 150, rw, 214);
    marketsTile(ctx, m, rx, 380, rw, 176);
    const tw2 = (W - pad * 2 - 5 * 16) / 6;
    m.tiles.forEach((t, i) => statTile(ctx, t, pad + i * (tw2 + 16), 600, tw2, 190, 56));
  } else {
    hero(ctx, m, pad, 170, W - pad * 2, 150);
    const tw = (W - pad * 2 - 2 * 16) / 3;
    m.trades.forEach((t, i) => statTile(ctx, t, pad + i * (tw + 16), 396, tw, 116, 44));
    if (m.fundedLine) {
      ctx.font = `400 16px ${FONT}`;
      ctx.fillStyle = C.dim;
      ctx.fillText(m.fundedLine, pad, 542);
    }
    const hw = (W - pad * 2 - 16) / 2;
    const top = m.fundedLine ? 564 : 540;
    chartTile(ctx, m, pad, top, hw, 214);
    marketsTile(ctx, m, pad + hw + 16, top, hw, 214);
    const tw3 = (W - pad * 2 - 2 * 16) / 3;
    m.tiles.forEach((t, i) => statTile(ctx, t, pad + (i % 3) * (tw3 + 16), top + 214 + 16 + Math.floor(i / 3) * (150 + 16), tw3, 150, 46));
  }
  footer(ctx, m, W, H, pad);
}
