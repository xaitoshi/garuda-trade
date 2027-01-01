import type { Candle } from "../../lib/types";

/**
 * Shapes the dots can take. A shape is one slot per particle: x, y, z (height of the picture = 1), light, heat, kind.
 * heat 0..1 is orange, -1..0 is orange that only burns when the eyes are lit.
 */
export const BODY = 0, DUST = 1, REVEAL = 2, BOSS = 3, KNIGHT = 4, STRIKE = 5, TOWER = 6, WORD = 7; // 8 and 9: the finer dots of a KNIGHT's or a STRIKE's head
/** Where the sword lands, measured from the middle of the Phoenix. */
export const HIT = { x: -0.05, y: 0.04 };
/** From here up a dot is the Phoenix's, and the rest of the number says how much larger it is than the others. */
const BIG = 10;
export const STRIDE = 6;
export interface Shape { data: Float32Array; pitch: number; ready: true }
interface Cell { x: number; y: number; z: number; l: number; h: number; k: number }

const ART = "/art/worlds/fusion/";
/** One picture holds three squares side by side: light, depth, heat (made by the art script). */
const SHEETS: Record<string, string> = { hero: "hero", squire: "squire", knight: "knight", paladin: "paladin", ascended: "ascended", pixel: "pixel", phoenix: "phoenix", strike: "strike" };

interface Sheet { w: number; h: number; d: Uint8ClampedArray }
const sheets = new Map<string, Promise<Sheet>>();
function sheet(name: string): Promise<Sheet> {
  let p = sheets.get(name);
  if (!p) {
    p = (async () => {
      // in the worker there is no document: the picture is fetched and read off screen
      const src = `${ART}${name}.webp?v=12`, off = typeof document === "undefined";
      const img = off ? await createImageBitmap(await (await fetch(src)).blob()) : Object.assign(new Image(), { src });
      if (img instanceof ImageBitmap === false) await (img as HTMLImageElement).decode();
      const W = off ? img.width : (img as HTMLImageElement).naturalWidth, H = off ? img.height : (img as HTMLImageElement).naturalHeight;
      const c = off ? new OffscreenCanvas(W, H) : Object.assign(document.createElement("canvas"), { width: W, height: H });
      const g = c.getContext("2d", { willReadFrequently: true }) as CanvasRenderingContext2D;
      g.drawImage(img, 0, 0);
      return { w: c.width / 3, h: c.height, d: g.getImageData(0, 0, c.width, c.height).data };
    })();
    p.catch(() => sheets.delete(name));
    sheets.set(name, p);
  }
  return p;
}

/** The head of a knight is drawn with dots this much smaller and closer, or the eyes and the helmet turn into blobs. */
export const FINE = 0.58;
/** Middle of the eyes in a sheet, as shares of its height. */
function face(s: Sheet): { x: number; y: number } | null {
  let n = 0, x = 0, y = 0;
  for (let r = 0; r < s.h; r += 2) for (let c = 0; c < s.w; c += 2) if (s.d[(r * s.w * 3 + c + 2 * s.w) * 4]! > 90) { n++; x += c; y += r; }
  return n ? { x: x / n / s.h, y: y / n / s.h } : null;
}

/** Pictures a worker can read by itself. Words and the logo need the page's fonts, so they stay on the page. */
export const away = (key: string) => !/^(split|mark)/.test(key);

/** Halftone: the picture read on a square grid. The grid is as fine as `max` dots allow. */
function sample(s: Sheet, max: number, kind: number, eyes: boolean, most: number, fine = false, floor = 0.07): { cells: Cell[]; pitch: number } {
  const W = s.w * 3, f = fine ? face(s) : null;
  const inFace = (x: number, y: number) => !!f && ((x - f.x) / 0.15) ** 2 + ((y - f.y + 0.015) / 0.165) ** 2 < 1;
  for (let rows = most; ; rows = Math.floor(rows * 0.94)) {
    const cells: Cell[] = [];
    for (const small of f ? [false, true] : [false]) {
    const step = (s.h / rows) * (small ? FINE : 1), cols = Math.floor(s.w / step);
    for (let r = 0; r * step < s.h - step; r++) for (let c = 0; c < cols; c++) {
      const px = (c + 0.5) * step, py = (r + 0.5) * step, x0 = Math.floor(px), y0 = Math.floor(py);
      if (f && inFace(px / s.h, py / s.h) !== small) continue;
      const at = (panel: number) => s.d[(y0 * W + x0 + panel * s.w) * 4]! / 255;
      const l = at(0);
      if (l < floor) continue;
      const heat = at(2);
      cells.push({ x: px / s.h - s.w / s.h / 2, y: 0.5 - py / s.h, z: (at(1) - 0.5) * 0.46, l: Math.min(1, l * 1.12), h: heat > 0.2 ? (eyes ? -heat : heat) : 0, k: small ? kind + 4 : kind });
    }
    }
    if (cells.length <= max || rows < 40) return { cells, pitch: 1 / rows };
  }
}

const noise = (i: number) => { const s = Math.sin(i * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };

/** Spread the picture over all particles, left to right, so that a change of shape is a flow and not a shuffle. */
function pack(n: number, cells: Cell[], pitch: number, dust: number): Shape {
  const data = new Float32Array(n * STRIDE);
  const order = cells.map((c, i) => [c.x + (noise(i) - 0.5) * 0.22, c] as const).sort((a, b) => a[0] - b[0]);
  const L = Math.min(order.length, n);
  let used = 0, dusty = 0;
  const every = Math.max(1, Math.floor((n - L) / Math.max(1, dust)));
  for (let i = 0; i < n; i++) {
    const o = i * STRIDE;
    if (Math.floor(((i + 1) * L) / n) > Math.floor((i * L) / n)) {
      const c = order[used++]![1];
      data.set([c.x, c.y, c.z, c.l, c.h, c.k], o);
    } else if (dusty % every === 0 && dusty / every < dust) {
      dusty++;
      data.set([noise(i * 3) - 0.5, noise(i * 7 + 1) - 0.5, noise(i * 5 + 2) - 0.5, 0.1 + noise(i * 11) * 0.3, noise(i * 13) > 0.93 ? 1 : 0, DUST], o);
    } else {
      dusty++;
      const c = order[Math.min(used, L - 1)]?.[1];
      data.set([c?.x ?? 0, c?.y ?? 0, c?.z ?? 0, 0, 0, BODY], o);
    }
  }
  return { data, pitch, ready: true };
}

/* ---- the example challenge, drawn by scrolling ---- */
export const RUN_LO = -0.075, RUN_HI = 0.115;
const POINTS: [number, number][] = [[0, 0], [0.07, 0.008], [0.13, -0.004], [0.2, 0.014], [0.27, 0.003], [0.33, -0.014], [0.4, -0.024], [0.46, -0.012], [0.53, 0.012], [0.6, 0.028], [0.66, 0.022], [0.73, 0.047], [0.8, 0.061], [0.86, 0.056], [0.93, 0.084], [1, 0.1]];
/** Result of the example account, as a share of its start, at x (0..1). */
export function equityAt(x: number): number {
  const v = Math.min(1, Math.max(0, x));
  let i = 1;
  while (i < POINTS.length - 1 && POINTS[i]![0] < v) i++;
  const [x0, y0] = POINTS[i - 1]!, [x1, y1] = POINTS[i]!;
  const t = (v - x0) / (x1 - x0), wob = Math.sin(v * 97) * 0.0016 + Math.sin(v * 41 + 1) * 0.0018;
  return y0 + (y1 - y0) * t + wob * Math.min(1, v * 12, (1 - v) * 12);
}
export const RUN_ASPECT = 1.72;
export const runY = (e: number) => (e - RUN_LO) / (RUN_HI - RUN_LO) - 0.5;

function runCells(target: number, floor: number, rows: number): { cells: Cell[]; pitch: number } {
  const p = 1 / rows, cols = Math.floor(RUN_ASPECT * rows), cells: Cell[] = [];
  const zero = runY(0), top = runY(target), bot = runY(-floor);
  for (let c = 0; c < cols; c++) {
    const u = c / (cols - 1), x = (u - 0.5) * RUN_ASPECT, y = runY(equityAt(u));
    if (c % 2 === 0) for (let j = 0; j < 2; j++) {
      cells.push({ x, y: top + j * p, z: 0, l: 0.95, h: 0, k: BODY });
      cells.push({ x, y: bot - j * p, z: 0, l: 0.95, h: 1, k: BODY });
    }
    if (c % 4 === 0) cells.push({ x, y: zero, z: 0, l: 0.35, h: 0, k: BODY });
    for (let z = 0; z < 4; z++) for (let j = -1; j < 2; j++) cells.push({ x, y: y + j * p, z: 0.02 - z * 0.028, l: z ? 0.5 - z * 0.1 : 1, h: 0, k: REVEAL });
    const from = Math.min(y, zero), to = Math.max(y, zero);
    for (let yy = from; yy < to; yy += p) {
      const near = 1 - Math.abs(yy - y) / 0.6;
      for (let z = 0; z < 2; z++) cells.push({ x, y: yy, z: -z * 0.05, l: Math.max(0.1, 0.5 * near * near) * (z ? 0.6 : 1), h: y < zero ? 1 : 0, k: REVEAL });
    }
  }
  return { cells, pitch: p };
}

/* ---- candles, solid bars you can look round ---- */
export const CANDLE_ASPECT = 1.9;
function candleCells(cs: Candle[], rows: number, layers: number): { cells: Cell[]; pitch: number } {
  const p = 1 / rows, cols = Math.floor(CANDLE_ASPECT * rows), slot = cols / cs.length, body = Math.max(3, Math.round(slot * 0.62));
  const lo = Math.min(...cs.map((c) => c.low)), hi = Math.max(...cs.map((c) => c.high)), R = (v: number) => Math.round(((v - lo) / (hi - lo || 1)) * rows * 0.96 + rows * 0.02);
  const cells: Cell[] = [];
  cs.forEach((c, i) => {
    const up = c.close >= c.open, a = R(Math.min(c.open, c.close)), b = Math.max(a + 2, R(Math.max(c.open, c.close))), x0 = Math.round(i * slot);
    const put = (cx: number, cy: number, z: number, l: number) => cells.push({ x: cx * p - CANDLE_ASPECT / 2, y: cy * p - 0.5, z: z * p * 1.6, l, h: up ? 0 : 1, k: BODY });
    for (let z = 0; z < layers; z++) for (let q = 0; q < body; q++) for (let r = a; r < b; r++) {
      const edge = q === 0 || q === body - 1 || r === a || r === b - 1;
      if (z > 0 && z < layers - 1 && !edge) continue; // hollow: only what can be seen
      put(x0 + q, r, layers / 2 - z, (z === 0 ? (edge ? 1 : 0.9) : 0.4) * (0.7 + (0.3 * i) / cs.length));
    }
    for (let r = R(c.low); r < R(c.high); r++) if (r < a || r >= b) for (let q = 0; q < 2; q++) put(x0 + Math.floor(body / 2) - q + 0.5, r, 0, 0.62);
  });
  return { cells, pitch: p };
}
/** Only for a chart that never arrived: marked "Sample" beside it. */
export const SAMPLE: Candle[] = Array.from({ length: 28 }, (_, i) => {
  const f = (k: number) => 100 + Math.sin(k * 0.42) * 5 + Math.sin(k * 0.17 + 1) * 7 + Math.sin(k * 1.9) * 1.6 + k * 0.32;
  const open = f(i), close = f(i + 1);
  return { time: i, open, close, high: Math.max(open, close) + 1 + noise(i) * 1.5, low: Math.min(open, close) - 1 - noise(i + 50) * 1.5, volume: 1 };
});

/* ---- big digits ---- */
async function textCells(text: string, max: number, hot: string, most: number): Promise<{ cells: Cell[]; pitch: number }> {
  await Promise.race([document.fonts?.load('200px "Geist Pixel Circle"', text), new Promise((r) => setTimeout(r, 1500))]);
  const H = 420, c = document.createElement("canvas"), g = c.getContext("2d", { willReadFrequently: true })!, font = `600 ${H}px Inter,sans-serif`;
  g.font = font;
  const W = Math.ceil(g.measureText(text).width) + 20;
  c.width = W; c.height = H;
  g.font = font; g.textBaseline = "alphabetic"; g.fillStyle = "#fff";
  const cold = text.replace(hot, "");
  g.fillText(text, 10, H * 0.86);
  const edge = 10 + g.measureText(cold).width, d = g.getImageData(0, 0, W, H).data;
  for (let rows = most; ; rows = Math.floor(rows * 0.94)) {
    const cells: Cell[] = [], s = H / rows, on = (r: number, q: number) => (d[(Math.floor((r + 0.5) * s) * W + Math.floor((q + 0.5) * s)) * 4 + 3] ?? 0) > 120;
    for (let r = 0; r < rows; r++) for (let q = 0; q * s < W - s; q++) if (on(r, q)) {
      const rim = !on(r - 1, q) || !on(r + 1, q) || !on(r, q - 1) || !on(r, q + 1);
      for (let z = 0; z < 5; z++) if (z === 0 || rim) cells.push({ x: (q * s - W / 2) / H, y: 0.5 - (r + 0.5) / rows, z: 0.05 - z * 0.035, l: z ? 0.42 - z * 0.06 : rim ? 1 : 0.88, h: q * s > edge ? 1 : 0, k: BODY });
    }
    if (cells.length <= max) return { cells, pitch: 1 / rows };
  }
}

async function markCells(max: number, rows: number): Promise<{ cells: Cell[]; pitch: number }> {
  const img = new Image();
  img.src = "/logo-white.svg";
  await img.decode();
  const H = 480, W = Math.round((H * (img.naturalWidth || 1)) / (img.naturalHeight || 1)), c = document.createElement("canvas");
  c.width = W; c.height = H;
  const g = c.getContext("2d", { willReadFrequently: true })!;
  g.drawImage(img, 0, 0, W, H);
  const d = g.getImageData(0, 0, W, H).data;
  for (; ; rows = Math.floor(rows * 0.94)) {
    const s = H / rows, flat: [number, number][] = [];
    for (let r = 0; r < rows; r++) for (let q = 0; q * s < W - s; q++) if (d[(Math.floor((r + 0.5) * s) * W + Math.floor((q + 0.5) * s)) * 4 + 3]! / 255 > 0.3) flat.push([r, q]);
    // few dots: the mark gets thinner, then coarser, but is never cut off
    const deep = Math.min(4, Math.floor(max / Math.max(1, flat.length)));
    if (deep < 1 && rows > 20) continue;
    const cells: Cell[] = [];
    for (const [r, q] of flat) for (let z = 0; z < deep; z++) cells.push({ x: (q * s - W / 2) / H, y: 0.5 - (r + 0.5) / rows, z: 0.05 - z * 0.035, l: z ? 0.4 - z * 0.07 : 0.9, h: 0, k: BODY });
    return { cells, pitch: 1 / rows };
  }
}

export interface Facts { target: number; floor: number; split: number }

export async function build(key: string, n: number, candles: Candle[] | null, facts: Facts): Promise<Shape> {
  const small = key.endsWith("@s"), name = small ? key.slice(0, -2) : key, max = Math.floor(n * 0.95);
  if (name === "dust") return pack(n, [], 1 / 220, 420);
  if (name === "candles") {
    const cs = candles ?? SAMPLE;
    for (let rows = small ? 84 : 150; ; rows = Math.floor(rows * 0.92)) {
      const r = candleCells(cs, rows, 6);
      if (r.cells.length <= max) return pack(n, r.cells, r.pitch, 260);
    }
  }
  if (name === "run") { const r = runCells(facts.target, facts.floor, small ? 84 : 120); return pack(n, thin(r.cells, max), r.pitch, 200); }
  if (name === "split") { const r = await textCells(`${Math.round(facts.split * 100)}%`, max, "%", small ? 72 : 120); return pack(n, r.cells, r.pitch, 320); }
  if (name === "mark") { const r = await markCells(max, small ? 84 : 110); return pack(n, r.cells, r.pitch, 320); }
  if (name.startsWith("duel:")) {
    const [k, b] = await Promise.all([sheet(SHEETS[name.slice(5)] ?? "hero"), sheet("phoenix")]);
    const kn = sample(k, max * 0.42, KNIGHT, true, small ? 100 : 170, true), bo = sample(b, max * 0.56, BOSS, false, small ? 84 : 112);
    // the same Phoenix as in the fight, in dots of the same size; the knight keeps his finer ones
    const big = BIG + (Math.max(1, bo.pitch / (kn.pitch * 0.86)) - 1) / 2;
    const cells = [
      ...kn.cells.map((c) => ({ ...c, x: c.x * 0.86 - 0.66, y: c.y * 0.86 - 0.05, z: c.z * 0.86 })),
      ...[...bo.cells.map((c) => ({ ...c, k: big })), ...words(bo.cells, small ? 8 : 14)].map((c) => ({ ...c, x: c.x * 0.98 + 0.46, y: c.y * 0.98 + 0.02 })),
    ];
    return pack(n, cells, kn.pitch * 0.86, 200);
  }
  if (name === "clash") return clash(max);
  if (name === "fight") return fight(n, max, small, candles);
  const boss = name === "phoenix", r = sample(await sheet(SHEETS[name] ?? "hero"), max, boss ? BOSS : KNIGHT, !boss, small ? 112 : boss ? 158 : 176, !boss && name !== "pixel");
  return pack(n, r.cells, r.pitch, 420);
}
const thin = (cells: Cell[], max: number) => (cells.length <= max ? cells : cells.filter((c, i) => c.k > 7.5 || noise(i) < max / cells.length)); // a face keeps every dot

/** Prices that ride on the wings. They keep a distance from each other, or they cover one another. */
function words(bird: Cell[], most: number): Cell[] {
  const wing = bird.filter((c) => Math.abs(c.x) > 0.2 && c.y > -0.05), seats: Cell[] = [];
  for (let i = 0; i < 400 && seats.length < most; i++) {
    const c = wing[Math.floor(noise(i * 9 + 4) * wing.length)];
    if (c && seats.every((q) => Math.abs(q.x - c.x) > 0.15 || Math.abs(q.y - c.y) > 0.075)) seats.push(c);
  }
  return seats.map((c) => ({ ...c, l: 1, h: 0.62, k: WORD }));
}

/** The boss fight in one picture: the Phoenix, prices riding on its wings, hours of the market as towers behind it, and the knight, who waits outside. */
async function fight(n: number, max: number, small: boolean, candles: Candle[] | null): Promise<Shape> {
  const [b, k] = await Promise.all([sheet("phoenix"), sheet("strike")]), scale = small ? 0.5 : 0.72, rows = small ? 84 : 112;
  const bo = sample(b, max * 0.55, BOSS, false, rows), kn = sample(k, max * 0.34, STRIKE, true, Math.round(rows * scale * (small ? 1.5 : 1.7)), true);
  // the tip of the sword is the point furthest right
  const tipX = kn.cells.reduce((m, c) => Math.max(m, c.x), -9), tip = kn.cells.filter((c) => c.x > tipX - 0.05), tipY = tip.reduce((a, c) => a + c.y, 0) / Math.max(1, tip.length);
  const cells: Cell[] = [...bo.cells, ...kn.cells.map((c) => ({ ...c, x: (c.x - tipX) * scale + HIT.x + 0.07, y: (c.y - tipY) * scale + HIT.y, z: c.z * scale + 0.12 }))];
  cells.push(...words(bo.cells, small ? 8 : 18));
  const cs = (candles ?? SAMPLE).slice(-13), lo = Math.min(...cs.map((c) => c.low)), hi = Math.max(...cs.map((c) => c.high)), Y = (v: number) => ((v - lo) / (hi - lo || 1)) * 1.25 - 0.6, st = 1 / 54;
  cs.forEach((c, i) => {
    const x0 = -0.95 + i * 0.2, a = Y(Math.min(c.open, c.close)), t = Math.max(a + 0.06, Y(Math.max(c.open, c.close))), up = c.close >= c.open;
    for (let x = 0; x < 0.13; x += st) for (let y = -0.72; y < t; y += st) {
      const solid = y > a;
      if (solid || noise(Math.round(x * 460) + Math.round(y * 460) * 7) > 0.62) cells.push({ x: x0 + x, y, z: -0.62, l: solid ? 0.36 : 0.1, h: up ? 0 : 0.8, k: TOWER });
    }
  });
  return pack(n, thin(cells, max), bo.pitch, small ? 160 : 320);
}

/** The fight on a phone: only the two of them, the Phoenix first, so that the knight is drawn over it. */
async function clash(max: number): Promise<Shape> {
  const [b, k] = await Promise.all([sheet("phoenix"), sheet("strike")]), scale = 0.64;
  const bo = sample(b, max * 0.47, BOSS, false, 112), kn = sample(k, max * 0.53, STRIKE, true, 110, true), pitch = kn.pitch * scale;
  const tipX = kn.cells.reduce((m, c) => Math.max(m, c.x), -9), tip = kn.cells.filter((c) => c.x > tipX - 0.05), tipY = tip.reduce((a, c) => a + c.y, 0) / Math.max(1, tip.length), big = BIG + (Math.max(1, bo.pitch / pitch) - 1) / 2;
  const cells = [...bo.cells.map((c) => ({ ...c, k: big })), ...kn.cells.map((c) => ({ ...c, x: (c.x - tipX) * scale + HIT.x + 0.1, y: (c.y - tipY) * scale + HIT.y, z: 0 }))];
  return { data: Float32Array.from(cells.flatMap((c) => [c.x, c.y, c.z, c.l, c.h, c.k])), pitch, ready: true };
}

/** Small characters for the field: 32 words (prices of the last hours, tickers), then 32 single signs. Red is the letter, green a dark edge round it. */
export function atlas(candles: Candle[] | null): HTMLCanvasElement {
  const words = [...(candles ?? []).slice(-22).map((c) => c.close.toFixed(2)), "SOL", "BTC", "LONG", "SHORT", "USDC", "PERP", "ETH", "GOLD", "+10%"], c = document.createElement("canvas"), g = c.getContext("2d")!;
  c.width = c.height = 1024;
  g.textAlign = "center"; g.textBaseline = "middle"; g.lineJoin = "round"; g.globalCompositeOperation = "lighter";
  const signs = "0123456789$%+-.#/=<>*SOLBTCUDPX:";
  for (let i = 0; i < 64; i++) {
    const w = i < 32 ? words[i % words.length]! : signs[i - 32]!, x = (i % 8) * 128 + 64, y = Math.floor(i / 8) * 128 + 66;
    g.font = `700 ${i < 32 ? 36 : 104}px ui-monospace,SFMono-Regular,Consolas,monospace`;
    g.strokeStyle = "#0f0"; g.lineWidth = i < 32 ? 12 : 16; g.strokeText(w, x, y, 116);
    g.fillStyle = "#f00"; g.fillText(w, x, y, 116);
  }
  return c;
}
