/**
 * Frames of the real Squire checkout halftone, against the stub server and the Vite dev app.
 * A dev-only freeze (window.__checkoutFreeze) holds the transition clock after the payment
 * actually confirms. Nothing here is a placeholder amount or a Base transaction.
 *
 *   pnpm exec tsx scripts/checkout-transition-shots.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SHOTS_OUT ?? "/opt/cursor/artifacts");
const apiPort = Number(process.env.SHOTS_API_PORT ?? 3117);
const webPort = Number(process.env.SHOTS_WEB_PORT ?? 5189);
const base = `http://127.0.0.1:${webPort}`;
mkdirSync(out, { recursive: true });

const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as {
  chromium: { launch: (opts?: object) => Promise<any> };
};

const procs: ChildProcess[] = [];
const run = (cmd: string, args: string[], env: Record<string, string>, cwd = root) => {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  p.stdout?.on("data", (d: Buffer) => process.env.SHOTS_VERBOSE && process.stdout.write(d));
  p.stderr?.on("data", (d: Buffer) => process.stderr.write(d));
  procs.push(p);
  return p;
};
const stop = () => procs.forEach((p) => { try { process.kill(-p.pid!, "SIGTERM"); } catch { /* already gone */ } });
process.on("exit", stop);

async function waitFor(url: string, ms = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      if ((await fetch(url)).ok) return;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`timed out waiting for ${url}`);
}

run("npx", ["tsx", "scripts/web-stub-server.ts"], { PORT: String(apiPort) });
run(
  "npx",
  ["vite", "--port", String(webPort), "--strictPort", "--host", "127.0.0.1"],
  { VITE_DEV_WALLET: "1", GARUDA_API_PROXY: `http://127.0.0.1:${apiPort}`, WEB_PORT: String(webPort) },
  `${root}/packages/web`,
);
await waitFor(`http://127.0.0.1:${apiPort}/health`);
await waitFor(`${base}/api/health`);

const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome",
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist"],
});

async function signIn(page: any) {
  await page.goto(`${base}/challenges`, { waitUntil: "networkidle" });
  await page.getByTestId("connect").first().click();
  await page.locator('[data-testid^="wallet-"]').first().click();
  await page.getByTestId("wallet-pill").waitFor();
  await page.waitForFunction(() => sessionStorage.getItem("garuda.session") !== null);
  await page.goto(`${base}/challenges`, { waitUntil: "networkidle" });
  await page.getByTestId("tier-squire").waitFor();
}

async function armCheckout(page: any) {
  await page.getByTestId("pick-squire").click();
  await page.getByTestId("pay-panel").waitFor();
  await page.getByTestId("knight-name").fill("Sir Pudding");
  await page.getByTestId("agree").check({ force: true });
  await page.getByTestId("pay-panel").scrollIntoViewIfNeeded();
}

async function shot(page: any, name: string) {
  await page.evaluate(() => document.fonts.ready);
  await page.getByTestId("pay-panel").scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  const path = `${out}/${name}.png`;
  await page.getByTestId("pay-panel").screenshot({ path });
  const fx = await page.getByTestId("pay-panel").getAttribute("data-fx");
  const label = await page.getByTestId("pay-panel").innerText();
  console.log(`saved ${path} fx=${fx ?? "-"}`);
  if (/250\.00|0x7a3f|Sample merchant|\bBase\b|DEMO/.test(label)) throw new Error(`placeholder copy in ${name}`);
  return path;
}

async function recordClip() {
  const clip = await browser.newContext({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    recordVideo: { dir: out, size: { width: 1280, height: 800 } },
  });
  const clipPage = await clip.newPage();
  clipPage.setDefaultTimeout(20_000);
  await signIn(clipPage);
  await armCheckout(clipPage);
  await clipPage.evaluate(() => { (window as unknown as { __checkoutFreeze: null }).__checkoutFreeze = null; });
  await clipPage.getByTestId("pay-panel").scrollIntoViewIfNeeded();
  await clipPage.getByTestId("pay-btn").click();
  await clipPage.getByTestId("pay-receipt").waitFor({ timeout: 20_000 });
  await clipPage.waitForFunction(() => document.querySelector("[data-testid=pay-panel]")?.getAttribute("data-fx") === "clear", undefined, { timeout: 15_000 });
  await clipPage.waitForTimeout(700);
  const video = clipPage.video();
  await clip.close();
  const src = await video?.path();
  if (!src) throw new Error("no video");
  const dest = `${out}/checkout_halftone_transition.webm`;
  const { renameSync } = await import("node:fs");
  renameSync(src, dest);
  console.log(`saved ${dest}`);
}

const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await ctx.newPage();
page.setDefaultTimeout(20_000);
page.on("pageerror", (e: Error) => console.error("[page error]", e.message));
page.on("console", (m: { type(): string; text(): string }) => {
  if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) console.error("[console]", m.text());
});

const videoOnly = process.env.SHOTS_VIDEO_ONLY === "1";

try {
  if (videoOnly) {
    await recordClip();
    console.log("done");
  } else {
  await signIn(page);
  await armCheckout(page);

  let releaseConfirm: (() => void) | null = null;
  const gate = new Promise<void>((r) => { releaseConfirm = r; });
  await page.route("**/api/purchases/*/confirm", async (route: { continue: () => Promise<void> }) => {
    await gate;
    await route.continue();
  });

  await page.getByTestId("pay-btn").click();
  await page.getByRole("button", { name: "Confirming…" }).waitFor();
  await shot(page, "checkout_desktop_confirming");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "checkout_mobile_confirming");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.evaluate(() => { (window as unknown as { __checkoutFreeze: number }).__checkoutFreeze = 1.4; });
  releaseConfirm!();
  await page.waitForFunction(() => document.querySelector("[data-testid=pay-panel]")?.getAttribute("data-fx") === "hold");
  await shot(page, "checkout_desktop_peak");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => (window as unknown as { __checkoutT?: number }).__checkoutT === 1.4);
  await shot(page, "checkout_mobile_peak");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.evaluate(() => { (window as unknown as { __checkoutFreeze: number }).__checkoutFreeze = 3.95; });
  await page.waitForFunction(() => document.querySelector("[data-testid=pay-panel]")?.getAttribute("data-fx") === "dissolve");
  await page.getByTestId("pay-receipt").waitFor();
  await shot(page, "checkout_desktop_dissolve");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "checkout_mobile_dissolve");
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.evaluate(() => { (window as unknown as { __checkoutFreeze: number }).__checkoutFreeze = 6.8; });
  await page.waitForFunction(() => document.querySelector("[data-testid=pay-panel]")?.getAttribute("data-fx") === "clear");
  await shot(page, "checkout_desktop_receipt");
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, "checkout_mobile_receipt");

  const receipt = await page.getByTestId("pay-receipt").innerText();
  if (!receipt.includes("Payment confirmed")) throw new Error("receipt missing confirmation");
  if (!receipt.includes("USDC")) throw new Error("receipt missing USDC");
  if (!receipt.includes("Solana")) throw new Error("receipt missing Solana");
  if (!receipt.includes("Sir Pudding")) throw new Error("receipt missing the knight name");
  console.log("receipt ok");

  await recordClip();
  console.log("done");
  }
} catch (e) {
  await page.screenshot({ path: `${out}/checkout_shot_failure.png`, fullPage: true }).catch(() => undefined);
  console.error(e);
  process.exitCode = 1;
} finally {
  await browser.close().catch(() => undefined);
  stop();
}
