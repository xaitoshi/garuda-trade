/**
 * 424px screenshots of /m/desk. The API has auth off and the trading flag on
 * only in this process. Numbers come from the sim. Nothing here is a production stat.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { buildApp } from "@garuda/api";
import { makeRig } from "../packages/api/test/helpers.ts";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SCREENS_OUT ?? "/opt/cursor/artifacts/farcaster-miniapp");
mkdirSync(out, { recursive: true });
const port = 3221;
const webPort = 5199;
const origin = `http://127.0.0.1:${port}`;

const rig = makeRig();
rig.clock.t = Date.now();
const wallet = "DeskScreenWalletDoNotPrint11111111111111111111";
const demo = await rig.svc.create({ tier: "demo", wallet, knight: "Pip" });
const evalAcct = await rig.svc.create({ tier: "squire", stage: "evaluation", wallet, knight: "Pip" });
const funded = await rig.svc.create({ tier: "knight", stage: "funded", wallet, knight: "Pip" });
if (!demo.id || !evalAcct.id || !funded.id) throw new Error("seed accounts missing");
const buy = await rig.svc.placeOrder(evalAcct.id, { symbol: "SOL", side: "buy", size: 5, type: "market" });
if (!buy.accepted) throw new Error(buy.reason ?? "eval buy rejected");

const app = buildApp({
  service: rig.svc,
  rateLimits: false,
  now: () => rig.clock.t,
  miniapp: { origin, trading: true },
});
await app.listen({ port, host: "127.0.0.1" });

const child: ChildProcess = spawn("pnpm", ["exec", "vite", "--port", String(webPort), "--strictPort", "--host", "127.0.0.1"], {
  cwd: `${root}/packages/web`,
  env: { ...process.env, GARUDA_API_PROXY: origin, WEB_PORT: String(webPort), VITE_MINIAPP_TRADING: "1" },
  stdio: "inherit",
});
const web = `http://127.0.0.1:${webPort}`;
const t0 = Date.now();
let up = false;
while (Date.now() - t0 < 40_000) {
  try {
    if ((await fetch(`${web}/m/desk`)).ok) {
      up = true;
      break;
    }
  } catch { /* booting */ }
  await new Promise((r) => setTimeout(r, 300));
}
if (!up) throw new Error("vite did not start");

const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as { chromium: { launch: (o?: { executablePath?: string }) => Promise<any> } };
let browser: any;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
}
const page = await browser.newPage({ viewport: { width: 424, height: 780 }, deviceScaleFactor: 2 });

async function shot(name: string) {
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  console.log(`saved ${name}`);
}

await page.goto(`${web}/m/desk`, { waitUntil: "networkidle" });
await page.getByTestId("desk-picker").waitFor({ timeout: 20_000 });
await shot("desk-picker");

await page.goto(`${web}/m/desk/${evalAcct.id}`, { waitUntil: "networkidle" });
await page.getByTestId("desk").waitFor({ timeout: 20_000 });
await page.getByTestId("price-chart").waitFor({ timeout: 20_000 });
await page.waitForTimeout(600);
await shot("desk-chart");
await page.getByTestId("mobile-trade").click();
await page.locator(".tk-wrap.open").waitFor({ timeout: 10_000 });
await shot("desk-ticket");

await page.goto(`${web}/m/desk/${evalAcct.id}`, { waitUntil: "networkidle" });
await page.getByTestId("positions-panel").waitFor({ timeout: 20_000 });
await shot("desk-positions");

await page.goto(`${web}/m/desk/${funded.id}`, { waitUntil: "networkidle" });
await page.getByTestId("desk-funded").waitFor({ timeout: 20_000 });
await shot("desk-funded");

const missing = await browser.newPage({ viewport: { width: 424, height: 780 }, deviceScaleFactor: 2 });
await missing.addInitScript(() => {
  (window as unknown as { __GARUDA_DESK_WALLET__?: string }).__GARUDA_DESK_WALLET__ = "missing";
});
await missing.goto(`${web}/m/desk`, { waitUntil: "networkidle" });
await missing.getByTestId("wallet-missing").waitFor({ timeout: 20_000 });
await missing.screenshot({ path: `${out}/desk-wallet-missing.png`, fullPage: true });
console.log("saved desk-wallet-missing");

await browser.close();
child.kill("SIGTERM");
await app.close();
