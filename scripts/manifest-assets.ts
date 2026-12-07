/**
 * Build the four Farcaster manifest images into packages/web/public.
 * Mark: packages/web/public/brand/garuda-mark.svg
 * Type: packages/web/public/fonts/GeistPixel-Circle.woff2 (the site's dotted display face)
 * Ink: #08090a. icon.png is RGB with no alpha channel.
 *
 *   pnpm exec tsx scripts/manifest-assets.ts
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { inflateSync } from "node:zlib";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { encodePng } from "../packages/api/src/farcaster/png.ts";

const root = resolve(import.meta.dirname, "..");
const pub = resolve(root, "packages/web/public");
const markPath = resolve(pub, "brand/garuda-mark.svg");
const fontPath = resolve(pub, "fonts/GeistPixel-Circle.woff2");
const outDir = resolve(process.env.SCREENS_OUT ?? "/opt/cursor/artifacts/manifest-assets");

const INK = { r: 0x08, g: 0x09, b: 0x0a };

function markSvg(): string {
  const raw = readFileSync(markPath, "utf8");
  const kill = ".r,.d,.p,.p0,.p1,.p2,.p3,.p4{animation:none!important;opacity:1!important;transform:none!important}";
  return raw.replace("</style>", `${kill}</style>`);
}

function page(width: number, height: number, body: string): string {
  const font = readFileSync(fontPath).toString("base64");
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<style>
@font-face{font-family:"Geist Pixel Circle";src:url("data:font/woff2;base64,${font}") format("woff2");font-weight:400;font-display:block}
html,body{margin:0;width:${width}px;height:${height}px;background:#08090a;overflow:hidden}
.stage{width:${width}px;height:${height}px;display:flex;align-items:center;justify-content:center;background:#08090a}
.stack{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;text-align:center}
.row{display:flex;align-items:center;justify-content:center;gap:48px}
h1,p{margin:0;font-family:"Geist Pixel Circle",monospace;font-weight:400;letter-spacing:-1px;line-height:1}
h1{color:#f2f0ec}
p{color:#9a9a9a}
svg.mark{display:block}
</style>
</head>
<body><div class="stage">${body}</div></body>
</html>`;
}

type Spec = { name: string; width: number; height: number; html: string };

const svg = markSvg();
const specs: Spec[] = [
  {
    name: "icon.png",
    width: 1024,
    height: 1024,
    html: page(1024, 1024, svg.replace("<svg ", '<svg class="mark" style="height:680px;width:auto" ')),
  },
  {
    name: "splash.png",
    width: 200,
    height: 200,
    html: page(200, 200, svg.replace("<svg ", '<svg class="mark" style="height:132px;width:auto" ')),
  },
  {
    name: "miniapp-embed.png",
    width: 1200,
    height: 800,
    html: page(
      1200,
      800,
      `<div class="stack">${svg.replace("<svg ", '<svg class="mark" style="height:300px;width:auto" ')}<h1 style="font-size:92px">Garuda</h1><p style="font-size:36px">Tame the Phoenix</p></div>`,
    ),
  },
  {
    name: "og.png",
    width: 1200,
    height: 630,
    html: page(
      1200,
      630,
      `<div class="row">${svg.replace("<svg ", '<svg class="mark" style="height:420px;width:auto" ')}<div class="stack" style="align-items:flex-start;gap:14px"><h1 style="font-size:84px">Garuda</h1><p style="font-size:32px">Tame the Phoenix</p></div></div>`,
    ),
  },
];

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

/** Decode a non-interlaced 8-bit RGB or RGBA PNG and composite onto ink. Returns packed RGB. */
function flattenToRgb(png: Buffer, width: number, height: number): Buffer {
  if (png.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error("not a png");
  let o = 8;
  const idat: Buffer[] = [];
  let colorType = -1;
  while (o < png.length) {
    const len = png.readUInt32BE(o);
    o += 4;
    const type = png.subarray(o, o + 4).toString("ascii");
    o += 4;
    const data = png.subarray(o, o + len);
    o += len + 4;
    if (type === "IHDR") {
      if (data.readUInt32BE(0) !== width || data.readUInt32BE(4) !== height) throw new Error(`size ${data.readUInt32BE(0)}x${data.readUInt32BE(4)}`);
      if (data[8] !== 8) throw new Error("bit depth");
      colorType = data[9]!;
    } else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "IEND") break;
  }
  if (colorType !== 2 && colorType !== 6) throw new Error(`color type ${colorType}`);
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  const prev = Buffer.alloc(stride);
  const row = Buffer.alloc(stride);
  const rgb = Buffer.alloc(width * height * 3);
  let src = 0;
  for (let y = 0; y < height; y++) {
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
    for (let x = 0; x < width; x++) {
      const p = x * bpp;
      const r = row[p]!;
      const g = row[p + 1]!;
      const b = row[p + 2]!;
      const alpha = bpp === 4 ? row[p + 3]! / 255 : 1;
      const o3 = (y * width + x) * 3;
      rgb[o3] = Math.round(r * alpha + INK.r * (1 - alpha));
      rgb[o3 + 1] = Math.round(g * alpha + INK.g * (1 - alpha));
      rgb[o3 + 2] = Math.round(b * alpha + INK.b * (1 - alpha));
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
mkdirSync(outDir, { recursive: true });
mkdirSync(dirname(resolve(pub, "icon.png")), { recursive: true });

for (const spec of specs) {
  await browserPage.setViewportSize({ width: spec.width, height: spec.height });
  await browserPage.setContent(spec.html, { waitUntil: "load" });
  const loaded = await browserPage.evaluate(async () => {
    await document.fonts.ready;
    return document.fonts.check('64px "Geist Pixel Circle"');
  });
  if (!loaded && spec.name !== "icon.png" && spec.name !== "splash.png") throw new Error(`Geist Pixel Circle did not load for ${spec.name}`);
  const shot = await browserPage.screenshot({ type: "png", clip: { x: 0, y: 0, width: spec.width, height: spec.height }, omitBackground: false });
  const rgb = flattenToRgb(shot, spec.width, spec.height);
  const png = encodePng(spec.width, spec.height, rgb);
  if (png[25] !== 2) throw new Error(`${spec.name} color type ${png[25]}`);
  const dest = resolve(pub, spec.name);
  writeFileSync(dest, png);
  writeFileSync(resolve(outDir, spec.name), png);
  console.log(`${spec.name} ${spec.width}x${spec.height} type ${png[25]}`);
}

await browser.close();
