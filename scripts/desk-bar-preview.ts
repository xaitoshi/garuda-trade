/**
 * Screenshots of the /m/desk status-bar mockups. No API and no change to the live desk.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SCREENS_OUT ?? "/opt/cursor/artifacts/farcaster-miniapp");
mkdirSync(out, { recursive: true });
const webPort = 5203;
const child: ChildProcess = spawn("pnpm", ["exec", "vite", "--port", String(webPort), "--strictPort", "--host", "127.0.0.1"], {
  cwd: `${root}/packages/web`,
  env: { ...process.env, WEB_PORT: String(webPort) },
  stdio: "inherit",
});
const web = `http://127.0.0.1:${webPort}`;
const t0 = Date.now();
let up = false;
while (Date.now() - t0 < 40_000) {
  try {
    if ((await fetch(`${web}/m/desk-preview?v=a`)).ok) { up = true; break; }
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
const page = await browser.newPage({ viewport: { width: 424, height: 720 }, deviceScaleFactor: 2 });
const shots: [string, string][] = [
  ["bar-a-normal", "/m/desk-preview?v=a"],
  ["bar-a-hot", "/m/desk-preview?v=a&state=hot"],
  ["bar-b-normal", "/m/desk-preview?v=b"],
  ["bar-b-hot", "/m/desk-preview?v=b&state=hot"],
  ["bar-sheet", "/m/desk-preview?v=a&state=hot&sheet=1"],
];
for (const [name, path] of shots) {
  await page.setViewportSize({ width: 424, height: name === "bar-sheet" ? 980 : 720 });
  await page.goto(`${web}${path}`, { waitUntil: "networkidle" });
  await page.getByTestId("desk-bar-preview").waitFor({ timeout: 15_000 });
  if (name === "bar-b-hot") {
    await page.locator(".proto-b").evaluate((el) => { el.scrollLeft = el.scrollWidth; });
  }
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log(`saved ${name}`);
}
await browser.close();
child.kill("SIGTERM");
