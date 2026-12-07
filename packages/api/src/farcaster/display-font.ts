import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const fontkit = require("fontkit") as {
  create: (buf: Buffer) => DisplayFont;
};

interface PathCmd {
  command: string;
  args: number[];
}

interface Glyph {
  advanceWidth: number;
  path: { commands: PathCmd[] };
}

interface DisplayFont {
  unitsPerEm: number;
  ascent: number;
  glyphForCodePoint: (cp: number) => Glyph;
}

const FONT_PATH = join(dirname(fileURLToPath(import.meta.url)), "../../../web/public/fonts/GeistPixel-Circle.woff2");

let font: DisplayFont | undefined;
function face(): DisplayFont {
  if (!font) {
    const buf = readFileSync(FONT_PATH);
    font = fontkit.create(buf);
    if (!font.unitsPerEm) throw new Error("Geist Pixel Circle did not load");
  }
  return font;
}

/** CSS for pages served by the API. The woff2 is inlined so the type does not depend on the web host. */
export function displayFontFace(): string {
  const b64 = readFileSync(FONT_PATH).toString("base64");
  return `@font-face{font-family:"Geist Pixel Circle";src:url("data:font/woff2;base64,${b64}") format("woff2");font-weight:400;font-display:swap}`;
}

type Pt = { x: number; y: number };

function flatten(cmds: PathCmd[], scale: number): Pt[][] {
  const contours: Pt[][] = [];
  let cur: Pt[] = [];
  let cx = 0;
  let cy = 0;
  let sx = 0;
  let sy = 0;
  const push = (x: number, y: number) => cur.push({ x: x * scale, y: -y * scale });
  const steps = 8;
  for (const c of cmds) {
    if (c.command === "moveTo") {
      if (cur.length) contours.push(cur);
      cx = c.args[0]!;
      cy = c.args[1]!;
      sx = cx;
      sy = cy;
      cur = [];
      push(cx, cy);
    } else if (c.command === "lineTo") {
      cx = c.args[0]!;
      cy = c.args[1]!;
      push(cx, cy);
    } else if (c.command === "quadraticCurveTo" || c.command === "bezierCurveTo") {
      const cubic = c.command === "bezierCurveTo";
      const x1 = c.args[0]!;
      const y1 = c.args[1]!;
      const x2 = cubic ? c.args[2]! : c.args[0]!;
      const y2 = cubic ? c.args[3]! : c.args[1]!;
      const x = cubic ? c.args[4]! : c.args[2]!;
      const y = cubic ? c.args[5]! : c.args[3]!;
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        const px = cubic
          ? u * u * u * cx + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x
          : u * u * cx + 2 * u * t * x1 + t * t * x;
        const py = cubic
          ? u * u * u * cy + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y
          : u * u * cy + 2 * u * t * y1 + t * t * y;
        push(px, py);
      }
      cx = x;
      cy = y;
    } else if (c.command === "closePath") {
      push(sx, sy);
      if (cur.length) contours.push(cur);
      cur = [];
    }
  }
  if (cur.length) contours.push(cur);
  return contours;
}

function fillContours(contours: Pt[][], paint: (x: number, y: number) => void) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of contours) for (const p of c) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minY)) return;
  const y0 = Math.floor(minY);
  const y1 = Math.ceil(maxY);
  for (let y = y0; y <= y1; y++) {
    const hits: number[] = [];
    const scan = y + 0.5;
    for (const c of contours) {
      for (let i = 0; i < c.length - 1; i++) {
        const a = c[i]!;
        const b = c[i + 1]!;
        if ((a.y <= scan && b.y > scan) || (b.y <= scan && a.y > scan)) {
          const t = (scan - a.y) / (b.y - a.y);
          hits.push(a.x + t * (b.x - a.x));
        }
      }
    }
    hits.sort((a, b) => a - b);
    for (let i = 0; i + 1 < hits.length; i += 2) {
      const x0 = Math.ceil(hits[i]!);
      const x1 = Math.floor(hits[i + 1]!);
      for (let x = x0; x <= x1; x++) paint(x, y);
    }
  }
}

/**
 * Draw a string in Geist Pixel Circle. `y` is the top of the em box.
 * Returns the advance width in pixels.
 */
export function drawDisplay(
  text: string,
  originX: number,
  originY: number,
  fontSize: number,
  paint: (x: number, y: number) => void,
): number {
  const f = face();
  const scale = fontSize / f.unitsPerEm;
  const baseline = originY + f.ascent * scale;
  let pen = originX;
  for (const ch of text) {
    if (ch === " ") {
      pen += fontSize * 0.33;
      continue;
    }
    const glyph = f.glyphForCodePoint(ch.codePointAt(0)!);
    const contours = flatten(glyph.path.commands, scale);
    fillContours(contours, (x, y) => paint(Math.round(pen + x), Math.round(baseline + y)));
    pen += glyph.advanceWidth * scale;
  }
  return pen - originX;
}
