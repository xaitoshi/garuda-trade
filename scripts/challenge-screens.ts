/**
 * 390px screenshots of the mini app challenge carousel.
 * Rules come from the API. The home embed PNG is copied beside them.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { copyFileSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { buildApp } from "@garuda/api";
import { makeRig } from "../packages/api/test/helpers.ts";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SCREENS_OUT ?? "/opt/cursor/artifacts/farcaster-miniapp");
mkdirSync(out, { recursive: true });
copyFileSync(resolve(root, "packages/web/public/miniapp-home.png"), resolve(out, "miniapp-home.png"));

const port = 3223;
const webPort = 5205;
const rig = makeRig();
const app = buildApp({ service: rig.svc, rateLimits: false, now: () => rig.clock.t, miniapp: { origin: "https://garuda.markets" } });
await app.listen({ port, host: "127.0.0.1" });
const child: ChildProcess = spawn("pnpm", ["exec", "vite", "--port", String(webPort), "--strictPort", "--host", "127.0.0.1"], {
  cwd: `${root}/packages/web`,
  env: { ...process.env, GARUDA_API_PROXY: `http://127.0.0.1:${port}`, WEB_PORT: String(webPort) },
  stdio: "inherit",
});
const web = `http://127.0.0.1:${webPort}`;
const t0 = Date.now();
let up = false;
while (Date.now() - t0 < 40_000) {
  try {
    if ((await fetch(`${web}/m/start`)).ok) { up = true; break; }
  } catch { /* booting */ }
  await new Promise((r) => setTimeout(r, 300));
}
if (!up) throw new Error("vite did not start");

const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as {
  chromium: { launch: (o?: { executablePath?: string }) => Promise<any> };
};
let browser: any;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
}
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
await page.goto(`${web}/m/start`, { waitUntil: "networkidle" });
await page.getByTestId("knight-stack").waitFor({ timeout: 20_000 });
await page.getByTestId("knight-card-squire").waitFor();
await page.screenshot({ path: `${out}/challenge-collapsed.png` });
console.log("saved challenge-collapsed");
await page.getByTestId("knight-card-squire").getByRole("button").first().click();
await page.getByTestId("mini-buy-squire").waitFor({ timeout: 10_000 });
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/challenge-expanded.png` });
console.log("saved challenge-expanded");
await page.setViewportSize({ width: 360, height: 780 });
await page.waitForTimeout(200);
await page.screenshot({ path: `${out}/challenge-expanded-360.png` });
console.log("saved challenge-expanded-360");
await browser.close();
child.kill("SIGTERM");
await app.close();
