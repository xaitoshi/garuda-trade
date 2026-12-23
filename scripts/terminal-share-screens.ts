/// <reference lib="dom" />
/** Terminal "Share to Social" screenshots against the stub server. Throwaway dev wallet only. */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SCREENS_OUT ?? "/workspace/garuda-social-v1/screenshots");
const apiPort = 3131;
const webPort = 5199;
const base = `http://localhost:${webPort}`;
const api = `http://localhost:${apiPort}`;
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as { chromium: any };
const procs: ChildProcess[] = [];
const run = (cmd: string, args: string[], env: Record<string, string>, cwd = root) => {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  p.stderr?.on("data", (d: Buffer) => process.env.SCREENS_VERBOSE && process.stderr.write(d));
  procs.push(p);
};
const stop = () => procs.forEach((p) => { try { process.kill(-p.pid!, "SIGTERM"); } catch {} });
process.on("exit", stop);
async function waitFor(url: string, ms = 90_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try { if ((await fetch(url)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timed out waiting for ${url}`);
}

run("npx", ["tsx", "scripts/web-stub-server.ts"], { PORT: String(apiPort), STUB_STATIC: "1" });
run("npx", ["vite", "--port", String(webPort), "--strictPort"], { VITE_DEV_WALLET: "1", GARUDA_API_PROXY: api, WEB_PORT: String(webPort) }, `${root}/packages/web`);
await waitFor(`${api}/health`);
await waitFor(`${base}/api/health`);

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 2 });
await page.goto(`${base}/challenges`, { waitUntil: "networkidle" });
await page.getByTestId("connect").first().click();
await page.locator('[data-testid^="wallet-"]').first().click();
await page.waitForFunction(() => sessionStorage.getItem("garuda.session") !== null, undefined, { timeout: 15_000 });
const session = JSON.parse(await page.evaluate(() => sessionStorage.getItem("garuda.session")!)) as { token: string; wallet: string };
const seeded = await fetch(`${api}/dev/seed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ wallet: session.wallet, scenario: "funded" }) }).then((r) => r.json()) as any;
const fundedId = seeded.fundedId as string;
// Two stopped winning trades on the funded account.
// Different position sizes and moves so the realised P&L values have different lengths (e.g. +$2.10 and +$1,234.56).
for (const [symbol, size, move] of [["ETH", 0.2, 0.005], ["SOL", 5, 0.006], ["ETH", 4, 0.021], ["SOL", 700, 0.04]] as const) {
  const h = { "content-type": "application/json", authorization: `Bearer ${session.token}` };
  const m = await fetch(`${api}/markets/${symbol}?depth=1`).then((r) => r.json()) as any;
  const mark = Number(m.markPrice ?? m.mark ?? m.mid);
  await fetch(`${api}/challenges/${fundedId}/orders`, { method: "POST", headers: h, body: JSON.stringify({ symbol, side: "buy", size, type: "market", stopLoss: +(mark * 0.99).toFixed(2) }) });
  await fetch(`${api}/dev/level`, { method: "POST", headers: h, body: JSON.stringify({ symbol, move }) });
  await fetch(`${api}/challenges/${fundedId}/orders`, { method: "POST", headers: h, body: JSON.stringify({ symbol, side: "sell", size, type: "market", reduceOnly: true }) });
  await fetch(`${api}/dev/level`, { method: "POST", headers: h, body: JSON.stringify({ symbol, move: 0 }) });
}

await page.setViewportSize({ width: 1440, height: 960 });
await page.goto(`${base}/terminal/${fundedId}`, { waitUntil: "networkidle" });
for (let i = 0; i < 3 && (await page.getByTestId("ceremony-close").count()); i++) {
  await page.getByTestId("ceremony-close").first().click();
  await page.waitForTimeout(500);
}
await page.getByRole("button", { name: /^History/ }).click();
await page.waitForTimeout(1000);
const icons = await page.getByTestId("share-to-social").count();
const rows = await page.locator("table tbody tr").count();
console.log(`share icons ${icons}, history rows ${rows}`);
const panel = page.getByTestId("share-to-social").first().locator("xpath=ancestor::div[contains(@class,'panel') or contains(@class,'pos')][1]");
await page.screenshot({ path: `${out}/terminal-share.png`, fullPage: true });
void panel;

// Click the icon: goes to /social?attach=...; signed in but no handle yet, so the join card shows and keeps the attachment.
await page.getByTestId("share-to-social").first().click();
await page.waitForTimeout(1200);
console.log("url has attach:", page.url().includes("attach="));
const join = page.getByTestId("join");
if (await join.count()) {
  await join.locator("input").first().fill("kai");
  await join.getByRole("button", { name: "Join" }).click();
}
await page.locator("[data-testid=composer] [data-testid=trade-card]").first().waitFor({ timeout: 15_000 });
await page.waitForTimeout(800);
await page.setViewportSize({ width: 430, height: 932 });
await page.evaluate(() => window.scrollTo(0, 0));
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/composer-prefill.png` });
console.log("done");
await browser.close();
stop();
process.exit(0);
