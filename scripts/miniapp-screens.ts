/**
 * Local screenshots of the Farcaster mini app at 424px.
 * Trade numbers come from the sim engine. The payout screen is the empty state.
 * Nothing here is a production stat.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { InMemoryPayoutStore, InMemoryTraderStore, PayoutService, buildApp } from "@garuda/api";
import { FakePayoutExecutor } from "@garuda/chain";
import { makeRig } from "../packages/api/test/helpers.js";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SCREENS_OUT ?? "/opt/cursor/artifacts/farcaster-miniapp");
mkdirSync(out, { recursive: true });
const port = 3217;
const webPort = 5197;
const origin = `http://127.0.0.1:${port}`;

const rig = makeRig();
rig.clock.t = Date.now();
const wallet = "ScreenWalletDoNotPrint11111111111111111111111111";
const listed = await rig.svc.create({ tier: "knight", stage: "funded", wallet, knight: "Pip" });
const evalAcct = await rig.svc.create({ tier: "squire", stage: "evaluation", wallet, knight: "Pip" });
const mark = (await rig.market.snapshot("SOL")).markPrice;
const buy = await rig.svc.placeOrder(listed.id, { symbol: "SOL", side: "buy", size: 8, type: "market", stopLoss: +(mark * 0.98).toFixed(2) });
if (!buy.accepted) throw new Error(buy.reason ?? "buy rejected");
rig.market.setMove("SOL", 0.012);
const sell = await rig.svc.placeOrder(listed.id, { symbol: "SOL", side: "sell", size: 8, type: "market", reduceOnly: true });
rig.market.setMove("SOL", 0);
if (!sell.accepted) throw new Error(sell.reason ?? "sell rejected");
const tradeId = sell.state.recentFills.find((f) => f.closedSize > 0)?.id;
if (!tradeId) throw new Error("no close");
await rig.svc.setListing(listed.id, { listed: true, showWallet: false });
await rig.svc.setListing(evalAcct.id, { listed: true, showWallet: false });
const b = await rig.svc.placeOrder(evalAcct.id, { symbol: "SOL", side: "buy", size: 5, type: "market" });
if (!b.accepted) throw new Error(b.reason ?? "eval buy rejected");
rig.market.setMove("SOL", 0.004);
await rig.svc.placeOrder(evalAcct.id, { symbol: "SOL", side: "sell", size: 5, type: "market", reduceOnly: true });
rig.market.setMove("SOL", 0);

const traders = new InMemoryTraderStore();
await traders.put({ handle: "pip", wallet, fid: null, updatedAt: rig.clock.t });
const payouts = new PayoutService({ service: rig.svc, store: new InMemoryPayoutStore(), executor: new FakePayoutExecutor(), now: () => rig.clock.t });
const app = buildApp({
  service: rig.svc,
  payouts,
  traders,
  rateLimits: false,
  now: () => rig.clock.t,
  miniapp: { origin },
});
await app.listen({ port, host: "127.0.0.1" });

const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as { chromium: { launch: (o?: { executablePath?: string }) => Promise<any> } };
let browser: any;
try {
  browser = await chromium.launch();
} catch {
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome" });
}
const page = await browser.newPage({ viewport: { width: 424, height: 720 }, deviceScaleFactor: 2 });

async function shot(name: string, path: string) {
  await page.goto(`${origin}${path}`, { waitUntil: "networkidle" });
  await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  console.log(`saved ${name}`);
}

await shot("home", "/m");
await shot("trade", `/m/trade/${tradeId}`);
await shot("trader", "/m/trader/pip");
await shot("payout", "/m/payout/not-in-the-ledger");
await shot("progress", `/m/challenge/${evalAcct.id}`);
await shot("leaderboard", "/m/leaderboard");
await shot("share", "/m/share?castHash=0xabc&castFid=3");
const img = await fetch(`${origin}/m/og/trade/${tradeId}.png`);
const bytes = Buffer.from(await img.arrayBuffer());
const { writeFileSync } = await import("node:fs");
writeFileSync(`${out}/share-trade.png`, bytes);
console.log("saved share-trade");

const child: ChildProcess = spawn("pnpm", ["exec", "vite", "--port", String(webPort), "--strictPort", "--host", "127.0.0.1"], {
  cwd: `${root}/packages/web`,
  env: { ...process.env, GARUDA_API_PROXY: origin, WEB_PORT: String(webPort) },
  stdio: "ignore",
});
const web = `http://127.0.0.1:${webPort}`;
const t0 = Date.now();
while (Date.now() - t0 < 40_000) {
  try {
    if ((await fetch(`${web}/m/start?tier=squire`)).ok) break;
  } catch { /* booting */ }
  await new Promise((r) => setTimeout(r, 300));
}
await page.goto(`${web}/m/start?tier=squire`, { waitUntil: "networkidle" });
await page.getByTestId("mini-start").waitFor({ timeout: 15_000 });
await page.screenshot({ path: `${out}/start.png`, fullPage: true });
console.log("saved start");

await browser.close();
child.kill("SIGTERM");
await app.close();
