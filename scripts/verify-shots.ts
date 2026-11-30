/** Screenshots of /verify, /stats, and the level-up preview. Local only. */
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";

const { chromium } = createRequire(new URL("../packages/web/package.json", import.meta.url))("playwright") as {
  chromium: { launch: (o?: { executablePath?: string }) => Promise<{ newContext: (o: object) => Promise<Pw>; close: () => Promise<void> }> };
};
type Pw = {
  newPage: () => Promise<Page>;
  close: () => Promise<void>;
};
type Page = {
  goto: (u: string, o?: object) => Promise<unknown>;
  screenshot: (o: { path: string; fullPage?: boolean }) => Promise<unknown>;
  waitForSelector: (s: string) => Promise<unknown>;
  video: () => { path: () => Promise<string> } | null;
};

const out = "/opt/cursor/artifacts";
mkdirSync(out, { recursive: true });
const base = process.env.SHOT_BASE ?? "http://localhost:5188";

let browser;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
}
const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
const page = await ctx.newPage();

async function shot(path: string, file: string, sel: string) {
  await page.goto(`${base}${path}`, { waitUntil: "networkidle" });
  await page.waitForSelector(sel);
  await page.screenshot({ path: `${out}/${file}`, fullPage: true });
  console.log(file);
}

await shot("/verify", "verify.png", "[data-testid=verify]");
await shot("/stats", "stats.png", "[data-testid=stats]");
await shot("/leaderboard", "leaderboard.png", "[data-testid=leaderboard-empty]");
await shot("/preview/level-up", "level-up.png", "[data-testid=ceremony]");
await new Promise((r) => setTimeout(r, 900));
await page.screenshot({ path: `${out}/level-up-settled.png` });
await ctx.close();
await browser.close();
console.log("done");
