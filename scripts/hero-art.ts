/// <reference lib="dom" />
/**
 * Prepares the landing hero for the web from its source, art/landing/hero-knight-dotted.png:
 *   hero-knight.webp   the same picture, about a sixth of the weight
 *   hero-eyes.png      only the dots of the helmet's opening, in Phoenix orange (components/HeroFx.tsx lights them)
 * Working the dots out takes a phone a second or two, so it is done here once and not on every visit.
 *
 *   node node_modules/tsx/dist/cli.mjs scripts/hero-art.ts      after the source picture or heroOpening.ts changes
 */
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { openingPixels } from "../packages/web/src/components/heroOpening";

const EYES = [214, 112, 40]; // the Phoenix orange, toned down so it smoulders instead of glaring
const root = resolve(import.meta.dirname, "..");
const dir = `${root}/packages/web/public/art/landing`;
const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as { chromium: any };

const browser = await chromium.launch({ channel: "chrome" });
const page = await browser.newPage();
const src = `data:image/png;base64,${readFileSync(`${dir}/hero-knight-dotted.png`).toString("base64")}`;
const read = await page.evaluate(`(async () => {
  const im = new Image(); im.src = ${JSON.stringify(src)}; await im.decode();
  const c = document.createElement("canvas"); c.width = im.naturalWidth; c.height = im.naturalHeight;
  const g = c.getContext("2d"); g.drawImage(im, 0, 0);
  return { w: c.width, h: c.height, px: Array.from(g.getImageData(0, 0, c.width, c.height).data), webp: c.toDataURL("image/webp", 0.82) };
})()`) as { w: number; h: number; px: number[]; webp: string };
const alpha = openingPixels(new Uint8ClampedArray(read.px), read.w, read.h);
const eyes = await page.evaluate(`(() => {
  const a = ${JSON.stringify([...alpha])}, c = document.createElement("canvas"); c.width = ${read.w}; c.height = ${read.h};
  const g = c.getContext("2d"), o = g.createImageData(c.width, c.height);
  a.forEach((v, k) => { if (v) o.data.set([${EYES.join(",")}, v], k * 4); });
  g.putImageData(o, 0, 0);
  return c.toDataURL("image/png");
})()`) as string;
await browser.close();
const save = (name: string, url: string) => {
  const b = Buffer.from(url.slice(url.indexOf(",") + 1), "base64");
  writeFileSync(`${dir}/${name}`, b);
  console.log(name, `${read.w}x${read.h}`, b.length);
};
save("hero-knight.webp", read.webp);
save("hero-eyes.png", eyes);
