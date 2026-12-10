/// <reference lib="dom" />
/**
 * Garuda Social screenshots against the stub server (scripts/web-stub-server.ts) and Vite.
 * Seeds throwaway test wallets, real stub trades, posts and follows through the public API, then captures the feed and a profile.
 *
 *   npx tsx scripts/social-screens.ts      writes SCREENS_OUT (default /workspace/garuda-social-v1/screenshots)
 */
import { spawn, type ChildProcess } from "node:child_process";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { base58Encode } from "../packages/api/src/base58.ts";

const root = resolve(import.meta.dirname, "..");
const out = resolve(process.env.SCREENS_OUT ?? "/workspace/garuda-social-v1/screenshots");
const apiPort = Number(process.env.SCREENS_API_PORT ?? 3121);
const webPort = Number(process.env.SCREENS_WEB_PORT ?? 5198);
const base = `http://localhost:${webPort}`;
const api = `http://localhost:${apiPort}`;
mkdirSync(out, { recursive: true });
const { chromium } = createRequire(`${root}/packages/web/package.json`)("playwright") as { chromium: any };

const procs: ChildProcess[] = [];
const run = (cmd: string, args: string[], env: Record<string, string>, cwd = root) => {
  const p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"], detached: true });
  p.stderr?.on("data", (d: Buffer) => process.env.SCREENS_VERBOSE && process.stderr.write(d));
  procs.push(p);
  return p;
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

async function req(method: string, path: string, body?: unknown, token?: string) {
  const r = await fetch(api + path, { method, headers: { ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as any;
  if (!r.ok) throw new Error(`${method} ${path}: ${r.status} ${j.error ?? ""}`);
  return j;
}

function wallet() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const address = base58Encode(Buffer.from(publicKey.export({ format: "jwk" }).x!, "base64url"));
  return { address, sign: (m: string) => base58Encode(sign(null, Buffer.from(m, "utf8"), privateKey)) };
}
async function signIn(w: ReturnType<typeof wallet>) {
  const n = await req("POST", "/auth/nonce", { wallet: w.address });
  return (await req("POST", "/auth/verify", { wallet: w.address, nonce: n.nonce, signature: w.sign(n.message) })).token as string;
}

run("npx", ["tsx", "scripts/web-stub-server.ts"], { PORT: String(apiPort), STUB_STATIC: "1" });
run("npx", ["vite", "--port", String(webPort), "--strictPort"], { GARUDA_API_PROXY: api, WEB_PORT: String(webPort) }, `${root}/packages/web`);
await waitFor(`${api}/health`);
await waitFor(`${base}/api/health`);

const kai = wallet(), ria = wallet(), noah = wallet();
const tk = await signIn(kai), tr = await signIn(ria), tn = await signIn(noah);
const seeded = await req("POST", "/dev/seed", { wallet: kai.address, scenario: "funded" });
const fundedId = seeded.fundedId as string;
// Two stopped trades on the funded account so avg RR comes from real stops.
for (const [symbol, size, move] of [["ETH", 4, 0.021], ["SOL", 60, 0.024]] as const) {
  const m = await req("GET", `/markets/${symbol}?depth=1`);
  const mark = Number(m.markPrice ?? m.mark ?? m.mid);
  await req("POST", `/challenges/${fundedId}/orders`, { symbol, side: "buy", size, type: "market", stopLoss: +(mark * 0.99).toFixed(2) }, tk);
  await req("POST", "/dev/level", { symbol, move });
  await req("POST", `/challenges/${fundedId}/orders`, { symbol, side: "sell", size, type: "market", reduceOnly: true }, tk);
  await req("POST", "/dev/level", { symbol, move: 0 });
}
const riaSeed = await req("POST", "/dev/seed", { wallet: ria.address, scenario: "progress" });

// Empty-feed pass: handles exist but nobody has posted yet.
await req("POST", "/social/me", { handle: "kai", displayName: "Kai", bio: "Crypto perps. Asia open through New York. Sized to the book, never the ego." }, tk);
await req("POST", "/social/me", { handle: "ria", displayName: "Ria" }, tr);
await req("POST", "/social/me", { handle: "noah", displayName: "Noah" }, tn);
{
  const browser0 = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
  const page0 = await browser0.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  const shot0 = async (path: string, file: string, w: number, h: number) => {
    await page0.setViewportSize({ width: w, height: h });
    await page0.goto(base + path, { waitUntil: "networkidle" });
    await page0.evaluate("window.scrollTo(0,0)");
    await page0.waitForTimeout(900);
    const m = await page0.evaluate(`(() => { const o = {}; for (const [k, s] of [["side","[data-testid=social-sidenav]"],["col",".so-layout>.so-col"],["rail","[data-testid=social-rail]"]]) { const e = document.querySelector(s); if (!e) { o[k] = null; continue; } const r = e.getBoundingClientRect(); o[k] = [Math.round(r.x), Math.round(r.width)]; } o.scrollW = document.documentElement.scrollWidth; o.vw = window.innerWidth; return o; })()`);
    await page0.screenshot({ path: `${out}/${file}` });
    console.log(`${out}/${file}`, JSON.stringify(m));
  };
  await shot0("/social", "empty-1440-feed.png", 1440, 900);
  await shot0("/social/u/noah", "empty-1440-profile-noah.png", 1440, 900);
  await shot0("/social/notifications", "empty-1440-notifications.png", 1440, 900);
  await shot0("/social/search?q=zzqqxx", "empty-1440-search-noresults.png", 1440, 900);
  await shot0("/social", "empty-820-feed.png", 820, 1000);
  await shot0("/social/notifications", "empty-820-notifications.png", 820, 1000);
  await shot0("/social/search?q=zzqqxx", "empty-820-search-noresults.png", 820, 1000);
  await browser0.close();
}


const kaiTrades = (await req("GET", "/social/me/attachable", undefined, tk)).trades as any[];
const riaTrades = (await req("GET", "/social/me/attachable", undefined, tr)).trades as any[];
const card = (t: any) => ({ kind: "trade", accountId: t.source.accountId, id: t.source.fillId });

const funded = kaiTrades.filter((t) => t.stage === "funded");
const evalT = kaiTrades.filter((t) => t.stage === "evaluation");
if (evalT[0]) await req("POST", "/social/posts", { body: "Ten days, one rule: flat by the close. Challenge passed.", card: card(evalT[evalT.length - 1]) }, tk);
await req("POST", "/social/posts", { body: "Challenge two, day nine. Still inside the box." }, tn);
if (riaTrades[0]) await req("POST", "/social/posts", { body: "Booked SOL and stepping away. No late-session heroics.", card: card(riaTrades[0]) }, tr);
const p1 = funded[0] ? await req("POST", "/social/posts", { body: "Asia session took out the lows, then snapped back. Waited for the reclaim and took the long.", card: card(funded[0]) }, tk) : null;
if (funded[1]) await req("POST", "/social/posts", { body: "Held the ETH long through the New York open. Target hit, no adds.", card: card(funded[1]) }, tk);

for (const t of [tr, tn]) await req("POST", "/social/follows/kai", {}, t);
await req("POST", "/social/follows/ria", {}, tk);
if (p1) {
  for (const t of [tr, tn]) await req("POST", `/social/posts/${p1.id}/like`, {}, t);
  await req("POST", `/social/posts/${p1.id}/repost`, {}, tr);
  await req("POST", "/social/posts", { body: "Clean reclaim. What was your stop?", parentId: p1.id }, tn);
}
void riaSeed;

const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {});
const page = await browser.newPage({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 2 });
const shot = async (path: string, file: string, after?: () => Promise<void>) => {
  await page.goto(base + path, { waitUntil: "networkidle" });
  await page.waitForTimeout(800);
  if (after) await after();
  await page.screenshot({ path: `${out}/${file}` });
  console.log(`${out}/${file}`);
};
await shot("/social", "feed-for-you.png");
await shot("/social/u/kai", "profile-kai-posts.png");
await shot("/social/u/kai", "profile-kai-payouts.png", async () => {
  await page.getByRole("tab", { name: "Payouts" }).click();
  await page.waitForTimeout(600);
});
// Desktop and phone layouts (2026-12-10 desktop pass).
const postPath = p1 ? `/social/p/${p1.id}` : "/social";
await page.setViewportSize({ width: 1440, height: 900 });
await shot("/social", "desktop-1440-feed.png");
await shot("/social/u/kai", "desktop-1440-profile.png");
await shot(postPath, "desktop-1440-post.png");
await page.setViewportSize({ width: 390, height: 844 });
await shot("/social", "phone-390-feed.png");
await page.setViewportSize({ width: 820, height: 1000 });
await shot("/social", "tablet-820-feed.png");
await browser.close();
stop();
process.exit(0);
