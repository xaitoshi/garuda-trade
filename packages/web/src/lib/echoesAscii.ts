/**
 * ASCII / braille chart helpers for Garuda Echoes.
 * Pure string grids so Select, Grid, and Mirror can share one plotter.
 */
import { echoSeriesDomain } from "./echoesChart";

export const ASCII_FONT = 'ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace';
export const ASCII_ORANGE = "#ff5a1f";
export const ASCII_ORANGE_BRIGHT = "#ff8a3d";
export const ASCII_GREEN = "#3ce362";
/** Falling / negative returns: Garuda red, kept distinct from the orange user window. */
export const ASCII_EMBER = "#ff4953";
export const ASCII_BONE = "#f4f1ea";
export const ASCII_MUTED = "#9a9ca6";
export const ASCII_DIM = "#ffffff38";

export const BOX = {
  tl: "┌",
  tr: "┐",
  bl: "└",
  br: "┘",
  h: "─",
  v: "│",
  ltee: "├",
  rtee: "┤",
  handleL: "▐",
  handleR: "▌",
  dot: "·",
  shade: "░",
  blank: "⠀",
} as const;

const BRAILLE_BASE = 0x2800;
/** Braille dot bits for a 2×4 cell: [row][col]. */
const DOT = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
] as const;

export interface AsciiCell {
  ch: string;
  color: string;
}

export type AsciiGrid = AsciiCell[][];

export interface AsciiPlot {
  cols: number;
  rows: number;
  glyphs: string[];
  bits: number[][];
}

export function asciiBarLabel(bars: number): string {
  const n = Math.max(0, Math.round(bars));
  return `${BOX.rtee} ${n} bars ${BOX.ltee}`;
}

export function asciiSelectHint(bars: number): string {
  return `${BOX.tl}${BOX.h} ${asciiBarLabel(bars)} ${BOX.h}${BOX.tr}`;
}

export function fitAsciiGrid(width: number, height: number, cellW: number, cellH: number): { cols: number; rows: number } {
  const cols = Math.max(4, Math.floor(Math.max(0, width) / Math.max(1, cellW)));
  const rows = Math.max(3, Math.floor(Math.max(0, height) / Math.max(1, cellH)));
  return { cols, rows };
}

export function emptyGrid(cols: number, rows: number, color = ASCII_DIM, ch = " "): AsciiGrid {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => ({ ch, color })));
}

export function gridToLines(grid: AsciiGrid): string[] {
  return grid.map((row) => row.map((c) => c.ch).join(""));
}

function setDot(bits: number[][], x: number, y: number, cols: number, rows: number) {
  if (!(x >= 0 && y >= 0 && x < cols * 2 && y < rows * 4)) return; // also drops NaN
  const cx = Math.floor(x / 2);
  const cy = Math.floor(y / 4);
  const bit = DOT[y % 4]![x % 2]!;
  bits[cy]![cx]! |= bit;
}

function bresenham(bits: number[][], x0: number, y0: number, x1: number, y1: number, cols: number, rows: number) {
  // The walk ends only when it lands exactly on the end point: a missing price (NaN) would loop forever and freeze the tab.
  if (![x0, y0, x1, y1].every(Number.isInteger)) return;
  let x = x0;
  let y = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;
  for (;;) {
    setDot(bits, x, y, cols, rows);
    if (x === x1 && y === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      x += sx;
    }
    if (e2 < dx) {
      err += dx;
      y += sy;
    }
  }
}

function sampleSeries(series: readonly number[], pxW: number): number[] {
  if (!series.length || pxW <= 0) return [];
  if (series.length === 1) return Array.from({ length: pxW }, () => series[0]!);
  const out: number[] = [];
  for (let x = 0; x < pxW; x++) {
    const t = pxW === 1 ? 0 : x / (pxW - 1);
    const f = t * (series.length - 1);
    const i = Math.min(series.length - 2, Math.floor(f));
    const u = f - i;
    out.push(series[i]! * (1 - u) + series[i + 1]! * u);
  }
  return out;
}

/** Rasterize a series into a braille grid fitted to `[min, max]` with padding. */
export function plotBraille(
  series: readonly number[],
  cols: number,
  rows: number,
  domainValues: readonly number[] = series,
): AsciiPlot {
  const c = Math.max(1, cols);
  const r = Math.max(1, rows);
  const bits = Array.from({ length: r }, () => Array.from({ length: c }, () => 0));
  if (series.length) {
    const { lo, hi } = echoSeriesDomain(domainValues.length ? domainValues : series);
    const span = hi - lo || 1;
    const pxW = c * 2;
    const pxH = r * 4;
    const samples = sampleSeries(series, pxW);
    let prevX = 0;
    let prevY = 0;
    for (let x = 0; x < samples.length; x++) {
      const v = samples[x]!;
      const y = Math.round(((hi - v) / span) * (pxH - 1));
      if (x === 0) setDot(bits, x, y, c, r);
      else bresenham(bits, prevX, prevY, x, y, c, r);
      prevX = x;
      prevY = y;
    }
  }
  const glyphs = bits.map((row) => row.map((b) => String.fromCharCode(BRAILLE_BASE + b)).join(""));
  return { cols: c, rows: r, glyphs, bits };
}

/**
 * Rasterize already-scaled canvas points into braille.
 * `points` are relative to the plot box so the first/last samples can sit on the box edges.
 */
export function plotBrailleXY(
  points: readonly { x: number; y: number }[],
  width: number,
  height: number,
  cols: number,
  rows: number,
): AsciiPlot {
  const c = Math.max(1, cols);
  const r = Math.max(1, rows);
  const bits = Array.from({ length: r }, () => Array.from({ length: c }, () => 0));
  const pxW = c * 2;
  const pxH = r * 4;
  const w = Math.max(1e-6, width);
  const h = Math.max(1e-6, height);
  const mapped = points
    .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
    .map((p) => ({
      x: Math.max(0, Math.min(pxW - 1, Math.round((p.x / w) * (pxW - 1)))),
      y: Math.max(0, Math.min(pxH - 1, Math.round((p.y / h) * (pxH - 1)))),
    }));
  for (let i = 0; i < mapped.length; i++) {
    const cur = mapped[i]!;
    if (i === 0) setDot(bits, cur.x, cur.y, c, r);
    else {
      const prev = mapped[i - 1]!;
      bresenham(bits, prev.x, prev.y, cur.x, cur.y, c, r);
    }
  }
  const glyphs = bits.map((row) => row.map((b) => String.fromCharCode(BRAILLE_BASE + b)).join(""));
  return { cols: c, rows: r, glyphs, bits };
}

export function plotGrid(plot: AsciiPlot, color: string): AsciiGrid {
  const grid = emptyGrid(plot.cols, plot.rows, color, " ");
  paintPlot(grid, plot, color);
  return grid;
}

export function paintPlot(grid: AsciiGrid, plot: AsciiPlot, color: string, x0 = 0, y0 = 0) {
  for (let y = 0; y < plot.rows; y++) {
    const dest = grid[y0 + y];
    if (!dest) continue;
    for (let x = 0; x < plot.cols; x++) {
      const cell = dest[x0 + x];
      if (!cell) continue;
      const bits = plot.bits[y]![x]!;
      if (!bits) continue;
      cell.ch = String.fromCharCode(BRAILLE_BASE + bits);
      cell.color = color;
    }
  }
}

export function overlayPlot(grid: AsciiGrid, plot: AsciiPlot, color: string, x0 = 0, y0 = 0) {
  for (let y = 0; y < plot.rows; y++) {
    const dest = grid[y0 + y];
    if (!dest) continue;
    for (let x = 0; x < plot.cols; x++) {
      const cell = dest[x0 + x];
      if (!cell) continue;
      const bits = plot.bits[y]![x]!;
      if (!bits) continue;
      const prev = cell.ch.charCodeAt(0);
      const merged = prev >= BRAILLE_BASE && prev <= BRAILLE_BASE + 0xff ? (prev - BRAILLE_BASE) | bits : bits;
      cell.ch = String.fromCharCode(BRAILLE_BASE + merged);
      cell.color = color;
    }
  }
}

function writeText(grid: AsciiGrid, x: number, y: number, text: string, color: string) {
  const row = grid[y];
  if (!row) return;
  for (let i = 0; i < text.length; i++) {
    const cell = row[x + i];
    if (!cell) break;
    cell.ch = text[i]!;
    cell.color = color;
  }
}

function hLine(grid: AsciiGrid, x0: number, x1: number, y: number, color: string, ch: string = BOX.h) {
  const row = grid[y];
  if (!row) return;
  for (let x = x0; x <= x1; x++) {
    const cell = row[x];
    if (cell) {
      cell.ch = ch;
      cell.color = color;
    }
  }
}

/** Spark card plot: optional split so the forward path can take a second color. */
export function sparkGrid(
  series: readonly number[],
  cols: number,
  rows: number,
  opts: { color: string; splitAt?: number; fwdColor?: string } = { color: ASCII_BONE },
): AsciiGrid {
  const grid = emptyGrid(cols, rows, ASCII_DIM, " ");
  if (series.length < 2 || cols < 2 || rows < 1) return grid;
  const splitAt = opts.splitAt;
  if (splitAt === undefined || splitAt <= 0 || splitAt >= series.length - 1) {
    paintPlot(grid, plotBraille(series, cols, rows), opts.color);
    return grid;
  }
  const splitCol = Math.max(1, Math.min(cols - 2, Math.round((splitAt / (series.length - 1)) * (cols - 1))));
  const left = series.slice(0, splitAt + 1);
  const right = series.slice(splitAt);
  paintPlot(grid, plotBraille(left, splitCol + 1, rows, series), opts.color, 0, 0);
  overlayPlot(grid, plotBraille(right, cols - splitCol, rows, series), opts.fwdColor ?? ASCII_GREEN, splitCol, 0);
  for (let y = 0; y < rows; y++) {
    const cell = grid[y]![splitCol];
    if (cell && (cell.ch === " " || cell.ch === BOX.blank)) {
      cell.ch = BOX.dot;
      cell.color = ASCII_DIM;
    }
  }
  return grid;
}

export function mirrorGrid(
  reference: readonly number[],
  matched: readonly number[],
  forward: readonly number[],
  cols: number,
  rows: number,
  opts: { forwardUp: boolean; similarity: number; forwardReturn: string },
): AsciiGrid {
  const c = Math.max(16, cols);
  const r = Math.max(8, rows);
  const grid = emptyGrid(c, r, ASCII_MUTED, " ");
  const mid = Math.floor(c / 2);
  const plotTop = 2;
  const plotRows = Math.max(3, r - 4);
  const leftCols = Math.max(4, mid - 1);
  const rightCols = Math.max(4, c - mid - 1);
  const domain = [...reference, ...matched, ...forward, 0];

  const leftTitle = leftCols >= 16 ? "MATCHED WINDOW" : "MATCHED";
  const rightTitle = rightCols >= 19 ? "WHAT HAPPENED NEXT" : rightCols >= 8 ? "NEXT MOVE" : "NEXT";
  writeText(grid, 1, 0, leftTitle, ASCII_MUTED);
  writeText(grid, mid + 2, 0, rightTitle, ASCII_MUTED);
  hLine(grid, 0, c - 1, 1, ASCII_DIM, BOX.dot);

  paintPlot(grid, plotBraille(matched, leftCols, plotRows, domain), ASCII_GREEN, 0, plotTop);
  overlayPlot(grid, plotBraille(reference, leftCols, plotRows, domain), ASCII_ORANGE, 0, plotTop);
  paintPlot(grid, plotBraille(forward, rightCols, plotRows, domain), opts.forwardUp ? ASCII_GREEN : ASCII_EMBER, mid + 1, plotTop);

  const { lo, hi } = echoSeriesDomain(domain);
  const span = hi - lo || 1;
  const zeroY = plotTop + Math.round(((hi - 0) / span) * (plotRows - 1));
  if (zeroY >= plotTop && zeroY < plotTop + plotRows) {
    for (let x = 0; x < c; x++) {
      const cell = grid[zeroY]![x]!;
      if (cell.ch === " " || cell.ch === BOX.blank) {
        cell.ch = BOX.dot;
        cell.color = ASCII_DIM;
      }
    }
    writeText(grid, 0, zeroY, "0%", ASCII_MUTED);
  }

  for (let y = 0; y < r; y++) {
    const cell = grid[y]![mid]!;
    cell.ch = y === 1 ? "┼" : BOX.v;
    cell.color = ASCII_DIM;
  }

  const foot = r - 1;
  hLine(grid, 0, c - 1, foot - 1, ASCII_DIM, BOX.dot);
  const legend = `YOU ${BOX.h}${BOX.h}  ECHO ${BOX.h}${BOX.h}  ${Math.round(opts.similarity * 100)}%  ${opts.forwardReturn}`;
  writeText(grid, 1, foot, legend.slice(0, c - 2), ASCII_BONE);
  return grid;
}

export function selectFrameMetrics(x0: number, x1: number, top: number, bottom: number, cellW: number, cellH: number) {
  const left = Math.min(x0, x1);
  const right = Math.max(x0, x1);
  const w = Math.max(cellW * 4, right - left);
  const h = Math.max(cellH * 3, bottom - top);
  const cols = Math.max(4, Math.round(w / Math.max(1, cellW)));
  const rows = Math.max(3, Math.round(h / Math.max(1, cellH)));
  return { left, top, cols, rows, cellW, cellH, width: cols * cellW, height: rows * cellH };
}

/** Box-drawing frame for the Select window, including handles and a bar-count label. */
export function selectFrameGrid(cols: number, rows: number, bars: number): AsciiGrid {
  const c = Math.max(4, cols);
  const r = Math.max(3, rows);
  const grid = emptyGrid(c, r, ASCII_ORANGE, " ");
  for (let x = 1; x < c - 1; x++) {
    grid[0]![x] = { ch: BOX.h, color: ASCII_ORANGE };
    grid[r - 1]![x] = { ch: BOX.h, color: ASCII_ORANGE };
  }
  for (let y = 1; y < r - 1; y++) {
    grid[y]![0] = { ch: BOX.v, color: ASCII_ORANGE };
    grid[y]![c - 1] = { ch: BOX.v, color: ASCII_ORANGE };
  }
  grid[0]![0] = { ch: BOX.tl, color: ASCII_ORANGE };
  grid[0]![c - 1] = { ch: BOX.tr, color: ASCII_ORANGE };
  grid[r - 1]![0] = { ch: BOX.bl, color: ASCII_ORANGE };
  grid[r - 1]![c - 1] = { ch: BOX.br, color: ASCII_ORANGE };
  const mid = Math.floor(r / 2);
  grid[mid]![0] = { ch: BOX.handleL, color: ASCII_ORANGE };
  grid[mid]![c - 1] = { ch: BOX.handleR, color: ASCII_ORANGE };
  const label = asciiBarLabel(bars);
  if (label.length + 2 < c) {
    const x = Math.max(1, Math.floor((c - label.length) / 2));
    writeText(grid, x, 0, label, ASCII_ORANGE);
  }
  return grid;
}
