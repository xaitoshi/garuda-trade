/**
 * Static Farcaster home embed: Ascended knight on #08090a, Geist Pixel Circle headline.
 * Art: packages/web/public/art/knights/4-active.png (tier 4, Ascended).
 * Type: packages/web/public/fonts/GeistPixel-Circle.woff2
 * Mark: packages/web/public/brand/garuda-mark.svg
 *
 *   pnpm exec tsx scripts/miniapp-home.ts
 *
 * Writes packages/web/public/miniapp-home.png (1200x800 RGB, under 1MB).
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { encodePng } from "../packages/api/src/farcaster/png.ts";

const root = resolve(import.meta.dirname, "..");
const pub = resolve(root, "packages/web/public");
const knightPath = resolve(pub, "art/knights/4-active.png");
const fontPath = resolve(pub, "fonts/GeistPixel-Circle.woff2");
const markPath = resolve(pub, "brand/garuda-mark.svg");
const width = 1200;
const height = 800;
const INK = { r: 0x08, g: 0x09, b: 0x0a };

function markSvg(): string {
  const raw = readFileSync(markPath, "utf8");
  const kill = ".r,.d,.p,.p0,.p1,.p2,.p3,.p4{animation:none!important;opacity:1!important;transform:none!important}";
  return raw.includes("</style>") ? raw.replace("</style>", `${kill}</style>`) : raw;
}

function page(): string {
  const font = readFileSync(fontPath).toString("base64");
  const knight = readFileSync(knightPath).toString("base64");
  const mark = markSvg().replace("<svg ", '<svg class="mark" ');
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
@font-face{font-family:"Geist Pixel Circle";src:url("data:font/woff2;base64,${font}") format("woff2");font-weight:400;font-display:block}
html,body{margin:0;width:${width}px;height:${height}px;background:#08090a;overflow:hidden}
.stage{position:relative;width:${width}px;height:${height}px;background:#08090a;overflow:hidden}
.bust{position:absolute;top:0;right:0;width:62%;height:100%;overflow:hidden}
.knight{position:absolute;top:18px;left:50%;height:162%;width:auto;max-width:none;transform:translateX(-50%);filter:brightness(2.15) contrast(1.55)}
.veil{position:absolute;inset:0;background:linear-gradient(90deg,#08090a 0%,#08090a 18%,rgba(8,9,10,.88) 32%,rgba(8,9,10,.28) 48%,rgba(8,9,10,0) 62%)}
.copy{position:absolute;left:64px;top:0;bottom:0;width:460px;display:flex;flex-direction:column;justify-content:center}
.brand{display:flex;align-items:center;gap:18px;margin:0 0 28px}
.brand span,h1,p{margin:0;font-family:"Geist Pixel Circle",monospace;font-weight:400;letter-spacing:-1px;line-height:1.05}
.brand span{font-size:36px;color:#f2f0ec}
h1{font-size:68px;color:#f2f0ec;max-width:11ch}
p{margin-top:28px;font-size:28px;color:#9a9a9a;letter-spacing:0}
svg.mark{height:72px;width:auto;display:block}
</style>
</head>
<body>
<div class="stage">
  <div class="bust"><img class="knight" src="data:image/png;base64,${knight}" alt="" /></div>
  <div class="veil"></div>
  <div class="copy">
    <div class="brand">${mark}<span>Garuda</span></div>
    <h1>First gamified onchain prop firm</h1>
    <p>garuda.markets</p>
  </div>
</div>
</body>
</html>`;
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function flattenToRgb(png: Buffer): Buffer {
  if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a png");
  let o = 8;
  const idat: Buffer[] = [];
  let colorType = -1;
  let w = 0;
  let h = 0;
  while (o < png.length) {
    const len = png.readUInt32BE(o);
    o += 4;
    const type = png.subarray(o, o + 4).toString("ascii");
    o += 4;
    const data = png.subarray(o, o + len);
    o += len + 4;
    if (type === "IHDR") {
      w = data.readUInt32BE(0);
      h = data.readUInt32BE(4);
      if (w !== width || h !== height) throw new Error(`size ${w}x${h}`);
      if (data[8] !== 8) throw new Error("bit depth");
      colorType = data[9]!;
    } else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "IEND") break;
  }
  if (colorType !== 2 && colorType !== 6) throw new Error(`color type ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = w * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const prev = Buffer.alloc(stride);
  const row = Buffer.alloc(stride);
  const rgb = Buffer.alloc(w * h * 3);
  let src = 0;
  for (let y = 0; y < h; y++) {
    const filter = raw[src++]!;
    const scan = raw.subarray(src, src + stride);
    src += stride;
    for (let i = 0; i < stride; i++) {
      const x = scan[i]!;
      const a = i >= bpp ? row[i - bpp]! : 0;
      const b = prev[i]!;
      const c = i >= bpp ? prev[i - bpp]! : 0;
      let v = x;
      if (filter === 1) v = (x + a) & 255;
      else if (filter === 2) v = (x + b) & 255;
      else if (filter === 3) v = (x + Math.floor((a + b) / 2)) & 255;
      else if (filter === 4) v = (x + paeth(a, b, c)) & 255;
      else if (filter !== 0) throw new Error(`filter ${filter}`);
      row[i] = v;
    }
    row.copy(prev);
    for (let x = 0; x < w; x++) {
      const p = x * bpp;
      const alpha = bpp === 4 ? row[p + 3]! / 255 : 1;
      const o3 = (y * w + x) * 3;
      rgb[o3] = Math.round(row[p]! * alpha + INK.r * (1 - alpha));
      rgb[o3 + 1] = Math.round(row[p + 1]! * alpha + INK.g * (1 - alpha));
      rgb[o3 + 2] = Math.round(row[p + 2]! * alpha + INK.b * (1 - alpha));
    }
  }
  return rgb;
}

const { chromium } = createRequire(resolve(root, "packages/web/package.json"))("playwright") as {
  chromium: { launch: (o?: { executablePath?: string }) => Promise<{ newPage: () => Promise<any>; close: () => Promise<void> }> };
};
let browser: Awaited<ReturnType<typeof chromium.launch>>;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
}
const browserPage = await browser.newPage();
await browserPage.setViewportSize({ width, height });
await browserPage.setContent(page(), { waitUntil: "load" });
const loaded = await browserPage.evaluate(async () => {
  await document.fonts.ready;
  return document.fonts.check('64px "Geist Pixel Circle"');
});
if (!loaded) throw new Error("Geist Pixel Circle did not load");
const shot = await browserPage.screenshot({ type: "png", clip: { x: 0, y: 0, width, height }, omitBackground: false });
await browser.close();
const rgb = flattenToRgb(shot);
for (let i = 0; i < rgb.length; i++) rgb[i] = Math.min(255, Math.round(rgb[i]! / 8) * 8);
const png = encodePng(width, height, rgb);
if (png[25] !== 2) throw new Error(`color type ${png[25]}`);
if (png.length >= 1_000_000) throw new Error(`png is ${png.length} bytes`);
const dest = resolve(pub, "miniapp-home.png");
writeFileSync(dest, png);
const artifact = resolve(process.env.SCREENS_OUT ?? "/opt/cursor/artifacts", "miniapp-home.png");
mkdirSync(resolve(artifact, ".."), { recursive: true });
writeFileSync(artifact, png);
console.log(`miniapp-home.png ${width}x${height} ${png.length} bytes`);
