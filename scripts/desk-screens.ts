/**
 * 424px screenshots of /m/desk. The API has auth off and the trading flag on
 * only in this process. Numbers come from the sim. Nothing here is a production stat.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { buildApp } from "@garuda/api";
import { makeRig } from "../packages/api/test/helpers.js";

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
const hot = await rig.svc.create({ tier: "squire", stage: "evaluation", wallet, knight: "Pip" });
const calm = await rig.svc.getState(hot.id, { refresh: false });
const mark = (await rig.market.snapshot("SOL")).markPrice;
const hotMove = -0.03;
const hotSize = Math.max(1, Math.round((calm.risk.dailyLossLimit * 0.92) / (mark * Math.abs(hotMove))));
const hotBuy = await rig.svc.placeOrder(hot.id, { symbol: "SOL", side: "buy", size: hotSize, type: "market" });
if (!hotBuy.accepted) throw new Error(hotBuy.reason ?? "hot buy rejected");
rig.market.setMove("SOL", hotMove);
const stressed = await rig.svc.getState(hot.id);
if (stressed.status !== "active") throw new Error(`hot account is ${stressed.status}`);
console.log(`hot daily ${(stressed.risk.dailyUsedPct * 100).toFixed(1)}%`);
rig.market.setMove("SOL", 0);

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
const page = await browser.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });

async function shot(name: string) {
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  console.log(`saved ${name}`);
}

await page.goto(`${web}/m/desk`, { waitUntil: "networkidle" });
await page.getByTestId("desk-picker").waitFor({ timeout: 20_000 });
await shot("desk-picker");

await page.goto(`${web}/m/desk/${evalAcct.id}`, { waitUntil: "networkidle" });
await page.getByTestId("desk").waitFor({ timeout: 20_000 });
await page.getByTestId("desk-status").waitFor({ timeout: 20_000 });
await page.getByTestId("price-chart").waitFor({ timeout: 20_000 });
await page.waitForFunction(() => {
  const host = document.querySelector("[data-testid='price-chart']");
  const canvas = host?.querySelector("canvas");
  const n = Number(host?.getAttribute("data-candles") ?? "0");
  return !!canvas && canvas.clientHeight > 40 && n > 0 && !document.querySelector("[data-testid='chart-loader']");
}, undefined, { timeout: 20_000 });
await page.waitForTimeout(250);
const painted = await page.evaluate(() => {
  const canvas = document.querySelector("[data-testid='price-chart'] canvas") as HTMLCanvasElement | null;
  if (!canvas) return 0;
  const ctx = canvas.getContext("2d");
  if (!ctx) return 0;
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const seen = new Set<string>();
  for (let i = 0; i < data.length; i += 16 * 4) seen.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  return seen.size;
});
if (painted < 8) throw new Error(`chart canvas looks blank (${painted} colors)`);
if (await page.getByTestId("path-to-funded").count()) throw new Error("large path card is still on the desk");
const aligned = await page.evaluate(() => {
  const bar = document.querySelector(".t-tradebar")?.getBoundingClientRect();
  const card = document.querySelector(".cc-body")?.getBoundingClientRect();
  if (!bar || !card) return "missing";
  const dl = Math.abs(bar.left - card.left);
  const dr = Math.abs(bar.right - card.right);
  return dl < 1.5 && dr < 1.5 ? "ok" : `bar ${bar.left.toFixed(1)}-${bar.right.toFixed(1)} card ${card.left.toFixed(1)}-${card.right.toFixed(1)}`;
});
if (aligned !== "ok") throw new Error(`chart card does not match the trade bar: ${aligned}`);
await page.screenshot({ path: `${out}/desk-long-short.png` });
console.log("saved desk-long-short");
await page.screenshot({ path: `${out}/desk-candles.png` });
console.log("saved desk-candles");
await shot("desk-full");
await shot("desk-chart");
await page.getByTestId("desk-stats-open").click();
await page.getByTestId("desk-stats-sheet").waitFor({ timeout: 10_000 });
await page.screenshot({ path: `${out}/desk-sheet.png` });
console.log("saved desk-sheet");
await page.getByRole("dialog", { name: "Stats" }).getByRole("button", { name: "Close" }).click();
await page.getByTestId("desk-short").click();
await page.locator(".tk-wrap.open").waitFor({ timeout: 10_000 });
await page.locator("[data-testid=side-short].on").waitFor({ timeout: 10_000 });
await page.waitForTimeout(350);
const sheetBg = await page.locator(".tk-sheet").evaluate((el: Element) => getComputedStyle(el).backgroundColor);
if (sheetBg !== "rgb(17, 17, 18)") throw new Error(`sheet background is ${sheetBg}`);
await page.screenshot({ path: `${out}/desk-short-sheet.png` });
console.log("saved desk-short-sheet");
await page.screenshot({ path: `${out}/desk-trade-sheet.png` });
console.log("saved desk-trade-sheet");
await shot("desk-ticket");

await page.goto(`${web}/m/desk/${evalAcct.id}`, { waitUntil: "networkidle" });
await page.getByTestId("positions-panel").waitFor({ timeout: 20_000 });
await shot("desk-positions");

rig.market.setMove("SOL", hotMove);
await page.goto(`${web}/m/desk/${hot.id}`, { waitUntil: "networkidle" });
await page.getByTestId("desk-status").waitFor({ timeout: 20_000 });
const tone = await page.getByTestId("desk-meter-daily").getAttribute("data-tone");
if (tone !== "red" && tone !== "amber") throw new Error(`expected a near-limit daily meter, got ${tone}`);
await page.screenshot({ path: `${out}/desk-strip-hot.png` });
console.log(`saved desk-strip-hot (${tone})`);
rig.market.setMove("SOL", 0);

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
