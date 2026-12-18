import {
  axisLabels,
  formatHoverTime,
  gridXs,
  indexToX,
  priceTicks,
  priceToY,
  xToIndex,
  type ChartView,
  type Plot,
} from "../lib/dotMatrix";

const BG = "#101010";
const UNLIT = "#1d1f24";
const UNLIT_VOL = "#232428";
const BONE = "#f2f0f0";
const AREA = "#e4e7ff";
const EMBER = "#ff5f01";
const GREEN = "#3ddc97";
const AXIS = "#8b8e98";
const MUTE = "#948f90";

export interface DotCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export interface DotLine {
  price: number;
  color: string;
  gap: number;
  diameter: number;
  alpha: number;
}

export interface DotMark {
  price: number;
  title: string;
  color: string;
}

export interface DotReadout {
  label: string;
  price: string;
  change?: string;
  up: boolean;
}

export interface DotPaint {
  plot: Plot;
  candles: DotCandle[];
  view: ChartView;
  range: { min: number; max: number } | null;
  lines: DotLine[];
  marks: DotMark[];
  livePrice: number | null;
  hoverIndex: number | null;
  fmt: (n: number) => string;
  fontFamily: string;
  fontSize: number;
  readout: DotReadout | null;
  dpr: number;
}

const GLYPH: Record<string, string> = {
  "0": "01110 10001 10011 10101 11001 10001 01110",
  "1": "00100 01100 00100 00100 00100 00100 01110",
  "2": "01110 10001 00001 00010 00100 01000 11111",
  "3": "11110 00001 00001 01110 00001 00001 11110",
  "4": "00010 00110 01010 10010 11111 00010 00010",
  "5": "11111 10000 11110 00001 00001 10001 01110",
  "6": "00110 01000 10000 11110 10001 10001 01110",
  "7": "11111 00001 00010 00100 01000 01000 01000",
  "8": "01110 10001 10001 01110 10001 10001 01110",
  "9": "01110 10001 10001 01111 00001 00010 01100",
  ".": "0 0 0 0 0 0 1",
  ",": "000 000 000 000 000 010 100",
  "-": "00000 00000 00000 11111 00000 00000 00000",
  " ": "00 00 00 00 00 00 00",
};

function glyphRows(ch: string): string[] {
  return (GLYPH[ch] ?? GLYPH[" "] ?? "00").split(" ");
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

function dot(ctx: CanvasRenderingContext2D, x: number, y: number, d: number, col: string, glow = 0, glowCol?: string, dpr = 1) {
  const px = Math.round(x * dpr) / dpr;
  const py = Math.round(y * dpr) / dpr;
  const r = Math.max(0.6, Math.round((d / 2) * dpr) / dpr);
  ctx.beginPath();
  ctx.fillStyle = col;
  if (glow > 0) {
    ctx.save();
    ctx.shadowBlur = glow;
    ctx.shadowColor = glowCol || col;
    ctx.arc(px, py, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return;
  }
  ctx.arc(px, py, r, 0, Math.PI * 2);
  ctx.fill();
}

function dotTextWidth(text: string, pitch: number): number {
  let w = 0;
  for (const ch of text) {
    const rows = glyphRows(ch);
    w += ((rows[0]?.length ?? 1) + 1) * pitch;
  }
  return Math.max(0, w - pitch);
}

function dotText(ctx: CanvasRenderingContext2D, text: string, x: number, y: number, pitch: number, col: string, glow: number, dpr: number): number {
  let cx = x;
  for (const ch of text) {
    const rows = glyphRows(ch);
    rows.forEach((row, ry) => {
      [...row].forEach((bit, rx) => {
        if (bit === "1") dot(ctx, cx + rx * pitch + pitch / 2, y + (ry - 3) * pitch, pitch * 0.78, col, glow, "rgba(200,210,255,.55)", dpr);
      });
    });
    cx += ((rows[0]?.length ?? 1) + 1) * pitch;
  }
  return cx - x - pitch;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function priceRows(plot: Plot): number[] {
  const ys: number[] = [];
  const step = 10.6667 * 1.25;
  if (plot.priceBottom < plot.priceTop) return ys;
  for (let y = plot.priceBottom; y >= plot.priceTop; y -= step) ys.push(y);
  return ys;
}

function volumeRows(plot: Plot): number[] {
  const ys: number[] = [];
  if (plot.volBottom < plot.volTop) return ys;
  for (let y = plot.volBottom; y >= plot.volTop; y -= 10.6667) ys.push(y);
  return ys;
}

interface Pill {
  y: number;
  text: string;
  bg: string;
  fg: string;
}

/** Keep each pill inside the plot. An off-scale breach must not drag the entry and mark pills off the top. */
function separatePills(pills: Pill[], top: number, bottom: number): Pill[] {
  const items = pills.map((p) => ({ ...p, y: Math.max(top, Math.min(bottom, p.y)) })).sort((a, b) => a.y - b.y);
  const gap = 18;
  for (let i = 1; i < items.length; i++) {
    const prev = items[i - 1];
    const cur = items[i];
    if (!prev || !cur) continue;
    if (cur.y < prev.y + gap) cur.y = prev.y + gap;
  }
  const last = items[items.length - 1];
  if (last && last.y > bottom) {
    const shift = last.y - bottom;
    for (const it of items) it.y = Math.max(top, it.y - shift);
  }
  return items;
}

function drawPill(ctx: CanvasRenderingContext2D, right: number, pill: Pill, font: string) {
  ctx.font = font;
  const w = ctx.measureText(pill.text).width + 12;
  const h = 18;
  const x = right - w;
  const y = pill.y - h / 2;
  roundRect(ctx, x, y, w, h, 5);
  ctx.fillStyle = pill.bg;
  ctx.fill();
  ctx.fillStyle = pill.fg;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(pill.text, x + 6, pill.y + 0.5);
}

export function paintDotMatrix(ctx: CanvasRenderingContext2D, input: DotPaint) {
  const { plot, candles, view, range, dpr } = input;
  const cols = gridXs(plot);
  const rows = priceRows(plot);
  ctx.clearRect(0, 0, plot.width, plot.height);
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, plot.width, plot.height);

  for (const x of cols) for (const y of rows) dot(ctx, x, y, 4.8, UNLIT, 0, undefined, dpr);

  const yOf = (price: number) => (range ? priceToY(price, range, plot) : 0);
  const closeAt = (index: number): number | null => {
    if (!range || candles.length === 0) return null;
    if (index < -0.25 || index > candles.length - 0.75) return null;
    const i = Math.max(0, Math.min(candles.length - 1, Math.floor(index)));
    const a = candles[i];
    const b = candles[i + 1];
    if (!a) return null;
    const ya = yOf(a.close);
    if (!b || i === candles.length - 1) return ya;
    const f = Math.max(0, Math.min(1, index - i));
    return ya + (yOf(b.close) - ya) * f;
  };

  if (range) {
    const base = plot.priceBottom;
    for (const x of cols) {
      const cy = closeAt(xToIndex(x, view, plot));
      if (cy === null) continue;
      for (const y of rows) {
        if (y < cy - 1 || y > base + 1) continue;
        const t = Math.max(0, Math.min(1, (base - y) / (base - cy || 1)));
        const b = 0.16 + 0.84 * Math.pow(t, 1.7);
        dot(ctx, x, y, 5.6, mix(UNLIT, AREA, b), t > 0.72 ? 5 : 0, "rgba(200,210,255,.4)", dpr);
      }
    }

    const i0 = Math.max(0, Math.floor(view.from) - 1);
    const i1 = Math.min(candles.length - 1, Math.ceil(view.to) + 1);
    for (let i = i0; i <= i1; i++) {
      const k = candles[i];
      if (!k) continue;
      const x = indexToX(i, view, plot);
      if (x < plot.left - 8 || x > plot.right + 8) continue;
      const yh = yOf(k.high);
      const yl = yOf(k.low);
      const up = k.close >= k.open;
      const steps = Math.max(1, Math.round(Math.abs(yl - yh) / 5.3));
      for (let s = 0; s <= steps; s++) dot(ctx, x, yh + ((yl - yh) * s) / steps, 2.6, "rgba(190,194,210,.42)", 0, undefined, dpr);
      const y1 = yOf(Math.max(k.open, k.close));
      const y2 = yOf(Math.min(k.open, k.close));
      if (Math.abs(y2 - y1) < 1) {
        dot(ctx, x, y1, 5.2, up ? "rgba(61,220,151,.9)" : "rgba(255,95,109,.9)", 0, undefined, dpr);
      } else {
        const bs = Math.max(1, Math.round((y2 - y1) / 5.3));
        for (let s = 0; s <= bs; s++) dot(ctx, x, y1 + ((y2 - y1) * s) / bs, 5.2, up ? "rgba(61,220,151,.9)" : "rgba(255,95,109,.9)", 0, undefined, dpr);
      }
    }

    for (let i = i0; i < i1; i++) {
      const a = candles[i];
      const b = candles[i + 1];
      if (!a || !b) continue;
      const x1 = indexToX(i, view, plot);
      const x2 = indexToX(i + 1, view, plot);
      const y1 = yOf(a.close);
      const y2 = yOf(b.close);
      const dist = Math.hypot(x2 - x1, y2 - y1);
      const n = Math.max(1, Math.round(dist / 7));
      for (let s = 1; s < n; s++) {
        const t = s / n;
        dot(ctx, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 2.8, "rgba(228,231,255,.55)", 0, undefined, dpr);
      }
    }
    for (let i = i0; i <= i1; i++) {
      const k = candles[i];
      if (!k) continue;
      const x = indexToX(i, view, plot);
      if (x < plot.left - 8 || x > plot.right + 8) continue;
      dot(ctx, x, yOf(k.close), 6.8, BONE, 6, "rgba(200,210,255,.6)", dpr);
    }
  }

  const vrows = volumeRows(plot);
  const volCols = cols.filter((x) => x >= plot.left && x <= plot.right);
  for (const x of volCols) for (const y of vrows) dot(ctx, x, y, 6, UNLIT_VOL, 0, undefined, dpr);

  if (range && candles.length && vrows.length) {
    const i0 = Math.max(0, Math.floor(view.from));
    const i1 = Math.min(candles.length - 1, Math.ceil(view.to));
    let vmax = 0;
    let vsum = 0;
    let vn = 0;
    let peakI = -1;
    for (let i = i0; i <= i1; i++) {
      const k = candles[i];
      if (!k) continue;
      vsum += k.volume;
      vn += 1;
      if (k.volume >= vmax) {
        vmax = k.volume;
        peakI = i;
      }
    }
    const vavg = vn ? vsum / vn : 0;
    const volH = plot.volBottom - plot.volTop || 1;
    for (let i = i0; i <= i1; i++) {
      const k = candles[i];
      if (!k) continue;
      const x = indexToX(i, view, plot);
      const h = vmax > 0 ? (volH * k.volume) / vmax : 0;
      const up = k.close >= k.open;
      const peak = i === peakI && vmax > 0;
      for (const y of vrows) {
        if (y < plot.volBottom - h - 10.6667 * 0.35) continue;
        dot(ctx, x, y, 6.2, peak ? BONE : up ? "rgba(61,220,151,.55)" : "rgba(255,95,109,.55)", peak ? 6 : 0, "rgba(242,240,240,.5)", dpr);
      }
    }
    if (vmax > 0 && vn > 0) {
      const yAvg = plot.volBottom - volH * (vavg / vmax);
      const xEnd = plot.right - 8;
      for (let x = cols[0] ?? plot.left; x <= xEnd; x += 7) dot(ctx, x, yAvg, 2.6, "rgba(255,95,1,.8)", 0, undefined, dpr);
      ctx.font = `500 ${Math.max(10, input.fontSize)}px ${input.fontFamily}`;
      ctx.fillStyle = EMBER;
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.fillText("avg", plot.right - 8, yAvg - 3);
    }
  }

  if (range) {
    for (const line of input.lines) {
      if (!(line.price > 0)) continue;
      const y = yOf(line.price);
      if (y < plot.top - 2 || y > plot.bottom + 2) continue;
      ctx.save();
      ctx.globalAlpha = line.alpha;
      for (let x = plot.left + 6; x <= plot.right - 2; x += line.gap) dot(ctx, x, y, line.diameter, line.color, 0, undefined, dpr);
      ctx.restore();
    }
    const last = candles[candles.length - 1];
    const live = input.livePrice && input.livePrice > 0 ? input.livePrice : last?.close;
    if (last && live && live > 0) {
      const x = indexToX(candles.length - 1, view, plot);
      const y = yOf(live);
      if (x >= plot.left - 4 && x <= plot.right + 4) {
        dot(ctx, x, y, plot.height < 300 ? 9 : 12, EMBER, 14, "rgba(255,95,1,.85)", dpr);
        dot(ctx, x, y, plot.height < 300 ? 4 : 5, "#ffd2b8", 0, undefined, dpr);
      }
    }
  }

  const font = `${input.fontSize}px ${input.fontFamily}`;
  const pillFont = `600 ${input.fontSize}px ${input.fontFamily}`;
  if (range) {
    const pills: Pill[] = [];
    for (const m of input.marks) {
      if (!(m.price > 0)) continue;
      const y = yOf(m.price);
      if (m.title === "BREACH") pills.push({ y, text: `BREACH  ${input.fmt(m.price)}`, bg: "#ff6b76", fg: "#2a0608" });
      else {
        if (m.title) pills.push({ y: y - 16, text: m.title, bg: "#e8e8ee", fg: "#141416" });
        pills.push({ y, text: input.fmt(m.price), bg: "#e8e8ee", fg: "#141416" });
      }
    }
    if (input.livePrice && input.livePrice > 0) pills.push({ y: yOf(input.livePrice), text: input.fmt(input.livePrice), bg: GREEN, fg: "#06210f" });
    const placed = separatePills(pills, plot.top + 12, plot.bottom - 8);
    const ticks = priceTicks(range, Math.max(4, Math.round((plot.priceBottom - plot.priceTop) / 64)));
    ctx.font = font;
    ctx.fillStyle = AXIS;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    for (const p of ticks) {
      const y = yOf(p);
      if (y < plot.priceTop - 4 || y > plot.priceBottom + 4) continue;
      if (placed.some((pill) => Math.abs(pill.y - y) < 16)) continue;
      ctx.fillText(input.fmt(p), plot.right + 8, y);
    }
    for (const pill of placed) drawPill(ctx, plot.width - 6, pill, pillFont);

    const labels = axisLabels(candles, view.from, view.to);
    ctx.font = font;
    ctx.fillStyle = AXIS;
    ctx.textAlign = "center";
    ctx.textBaseline = "alphabetic";
    for (const lab of labels) {
      const x = indexToX(lab.index, view, plot);
      if (x < plot.left + 12 || x > plot.right - 8) continue;
      ctx.fillText(lab.text, x, plot.height - 7);
    }
  }

  if (input.readout && input.readout.price && range) {
    const labelSize = Math.max(10, input.fontSize);
    let pitch = plot.height < 300 ? 2.6 : plot.height < 420 ? 3.15 : 3.55;
    const maxW = Math.max(80, (plot.right - plot.left) * 0.52);
    while (pitch > 2 && dotTextWidth(input.readout.price, pitch) > maxW) pitch *= 0.9;
    ctx.font = `600 ${labelSize + 1}px ${input.fontFamily}`;
    const changeW = input.readout.change ? ctx.measureText(input.readout.change).width + 12 : 0;
    const digitsW = dotTextWidth(input.readout.price, pitch);
    const blockW = digitsW + changeW;
    const x = plot.left + Math.max(8, (plot.right - plot.left - blockW) / 2);
    const blockH = labelSize + pitch * 7 + 8;
    const lineYs = input.lines.map((line) => yOf(line.price)).filter((y) => y > plot.top && y < plot.priceBottom);
    const span = Math.max(1, plot.priceBottom - plot.priceTop);
    const minY = plot.height < 380 ? 72 : 28;
    const spots = [0.16, 0.3, 0.44, 0.58].map((t) => plot.priceTop + span * t).filter((y) => y >= minY);
    if (!spots.length) spots.push(minY);
    let yDigits = spots[1] ?? plot.priceTop + 36;
    let plate = true;
    for (const y of spots) {
      if (!lineYs.some((ly) => Math.abs(ly - y) < blockH * 0.42)) {
        yDigits = y;
        plate = false;
        break;
      }
    }
    const yLabel = yDigits - labelSize - pitch * 2.4;
    if (plate) {
      roundRect(ctx, x - 12, yLabel - labelSize * 0.8, blockW + 24, yDigits - yLabel + pitch * 4.2, 12);
      ctx.fillStyle = "rgba(16,16,16,.92)";
      ctx.fill();
    }
    ctx.font = `500 ${labelSize}px ${input.fontFamily}`;
    ctx.fillStyle = MUTE;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(input.readout.label, x, yLabel);
    const w = dotText(ctx, input.readout.price, x, yDigits, pitch, BONE, pitch > 2.8 ? 4 : 0, dpr);
    if (input.readout.change) {
      ctx.font = `600 ${labelSize + 1}px ${input.fontFamily}`;
      ctx.fillStyle = input.readout.up ? GREEN : "#ff5f6d";
      ctx.textBaseline = "middle";
      ctx.fillText(input.readout.change, x + w + 12, yDigits + 1);
    }
  }

  if (range && input.hoverIndex !== null) {
    const k = candles[input.hoverIndex];
    if (k) {
      const x = indexToX(input.hoverIndex, view, plot);
      const y = yOf(k.close);
      if (x >= plot.left && x <= plot.right) {
        dot(ctx, x, y, 7, AREA, 6, "rgba(200,210,255,.6)", dpr);
        const time = formatHoverTime(k.time);
        const price = input.fmt(k.close);
        const size = Math.max(11, input.fontSize);
        ctx.font = `500 ${size}px ${input.fontFamily}`;
        const w1 = ctx.measureText(time).width;
        ctx.font = `600 ${size}px ${input.fontFamily}`;
        const w2 = ctx.measureText(price).width;
        const w = w1 + w2 + 28;
        const h = 26;
        let ty = y - 16 - h;
        let below = false;
        if (ty < 6) {
          ty = y + 16;
          below = true;
        }
        let tx = x - w / 2;
        tx = Math.max(6, Math.min(tx, plot.right - w - 4));
        roundRect(ctx, tx, ty, w, h, 10);
        ctx.fillStyle = "rgba(24,25,28,.96)";
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = "#2c2d30";
        ctx.stroke();
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.font = `500 ${size}px ${input.fontFamily}`;
        ctx.fillStyle = "#9a9ca6";
        ctx.fillText(time, tx + 10, ty + h / 2 + 0.5);
        ctx.font = `600 ${size}px ${input.fontFamily}`;
        ctx.fillStyle = BONE;
        ctx.fillText(price, tx + 10 + w1 + 10, ty + h / 2 + 0.5);
        const y0 = below ? y + 10 : ty + h + 4;
        const y1 = below ? ty - 3 : y - 8;
        const dir = y1 > y0 ? 1 : -1;
        for (let yy = y0; dir > 0 ? yy < y1 : yy > y1; yy += dir * 7) dot(ctx, x, yy, 2.4, "rgba(228,231,255,.55)", 0, undefined, dpr);
      }
    }
  }
}
