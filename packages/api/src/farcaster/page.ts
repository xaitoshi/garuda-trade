import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PAID_TIER_ORDER, TIERS, type TierId } from "@garuda/risk-engine";
import type { HomeView, PayoutCard, ProgressCard, PublicTrade, TraderSnapshot, WeekRow } from "./cards.js";
import { displayFontFace } from "./display-font.js";
import { FARCASTER_OWNER } from "./manifest.js";
import { brandImage, shareImage, type ShareCard } from "./png.js";

export const MINIAPP_NAME = "Garuda";

const SDK_URL = "https://esm.sh/@farcaster/miniapp-sdk@0.4.0";

export interface MiniappEmbed {
  version: "1";
  imageUrl: string;
  button: {
    title: string;
    action: {
      type: "launch_miniapp" | "launch_frame";
      name: string;
      url: string;
      splashImageUrl: string;
      splashBackgroundColor: string;
    };
  };
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

function decodeHtml(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
}

export function miniappEmbed(args: { origin: string; imagePath: string; title: string; url: string; legacy?: boolean; splashPath?: string }): MiniappEmbed {
  const title = args.title.slice(0, 32);
  const origin = args.origin.replace(/\/$/, "");
  const imageUrl = args.imagePath.startsWith("http") ? args.imagePath : `${origin}${args.imagePath}`;
  const splashPath = args.splashPath ?? "/m/splash.png";
  return {
    version: "1",
    imageUrl,
    button: {
      title,
      action: {
        type: args.legacy ? "launch_frame" : "launch_miniapp",
        name: MINIAPP_NAME,
        url: args.url.startsWith("http") ? args.url : `${origin}${args.url}`,
        splashImageUrl: splashPath.startsWith("http") ? splashPath : `${origin}${splashPath}`,
        splashBackgroundColor: "#08090a",
      },
    },
  };
}

export function parseMiniappEmbed(html: string): MiniappEmbed {
  const m = html.match(/<meta\s+name="fc:miniapp"\s+content="([^"]*)"\s*\/?>/i);
  if (!m?.[1]) throw new Error("missing fc:miniapp");
  const json = JSON.parse(decodeHtml(m[1])) as MiniappEmbed;
  if (json.version !== "1") throw new Error("version");
  if (typeof json.imageUrl !== "string" || json.imageUrl.length === 0 || json.imageUrl.length > 1024) throw new Error("imageUrl");
  if (!json.button?.title || json.button.title.length > 32) throw new Error("title");
  if (json.button.action?.type !== "launch_miniapp") throw new Error("action");
  if (!json.button.action.name) throw new Error("name");
  return json;
}

let markUri: string | undefined;
function mark(): string {
  if (markUri !== undefined) return markUri;
  try {
    const svg = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../../../web/public/brand/garuda-mark.svg"), "utf8");
    markUri = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  } catch {
    markUri = "";
  }
  return markUri;
}

const usd = (n: number) => {
  const sign = n < 0 ? "-" : n > 0 ? "+" : "";
  return `${sign}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
};
const rText = (r: number | null) => (r === null ? "—" : `${r > 0 ? "+" : ""}${r.toFixed(2)}R`);
const pct = (n: number | null) => (n === null ? "—" : `${(n * 100).toFixed(1)}%`);

function layout(args: { origin: string; path: string; title: string; button: string; imagePath: string; body: string; splashPath?: string }): string {
  const embed = miniappEmbed({ origin: args.origin, imagePath: args.imagePath, title: args.button, url: args.path, splashPath: args.splashPath });
  const frame = miniappEmbed({ origin: args.origin, imagePath: args.imagePath, title: args.button, url: args.path, splashPath: args.splashPath, legacy: true });
  const meta = (name: string, json: MiniappEmbed) => `<meta name="${name}" content="${esc(JSON.stringify(json))}" />`;
  const logo = mark() ? `<img class="mark" src="${mark()}" alt="" />` : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${esc(args.title)}</title>
${meta("fc:miniapp", embed)}
${meta("fc:frame", frame)}
<meta property="og:title" content="${esc(args.title)}" />
<meta property="og:image" content="${esc(embed.imageUrl)}" />
<meta name="twitter:card" content="summary_large_image" />
<meta name="twitter:image" content="${esc(embed.imageUrl)}" />
<style>
:root{--ink:#08090a;--ink2:#121314;--panel:#18181b;--line:#2c2d30;--mute:#9a9a9a;--bone:#f2f0ec;--fire:#ff5f01}
${displayFontFace()}
*{box-sizing:border-box}
html,body{margin:0;background:var(--ink);color:var(--bone)}
body,button,input{font-family:"Geist Pixel Circle",ui-monospace,monospace;font-size:15px;line-height:1.4;font-weight:400}
h1,.stat,.row b,ul.board b{letter-spacing:-1px}
a{color:inherit;text-decoration:none}
.wrap{max-width:424px;margin:0 auto;padding:16px 16px 40px}
.nav{display:flex;align-items:center;justify-content:space-between;gap:12px;padding-bottom:14px;border-bottom:1px solid var(--line);margin-bottom:18px}
.brand{display:flex;align-items:center;gap:8px;font-weight:600;font-size:14px}
.mark{height:28px;width:auto;display:block}
.nav a.quiet{color:var(--mute);font-size:14px}
.kicker{color:var(--fire);font-size:12px;margin:0 0 8px}
h1{font-size:36px;line-height:1.05;margin:0 0 8px}
.lede,.note{color:var(--mute);margin:0 0 16px}
.panel{background:var(--ink2);border:1px solid var(--line);border-radius:16px;padding:16px;margin:0 0 12px}
.stat{font-size:48px;line-height:1;margin:8px 0}
.row{display:flex;justify-content:space-between;gap:12px;padding:8px 0;border-top:1px solid var(--line);font-size:14px}
.row span{color:var(--mute)}
.actions{display:flex;flex-direction:column;gap:8px;margin-top:8px}
.btn{display:flex;align-items:center;justify-content:center;height:48px;border-radius:12px;font-weight:600;background:var(--fire);color:#08090a}
.btn.ghost{background:var(--panel);color:var(--bone);border:1px solid var(--line)}
.empty{color:var(--mute);padding:12px 0}
ul.board{list-style:none;padding:0;margin:0}
ul.board li{display:flex;justify-content:space-between;gap:12px;padding:12px 0;border-top:1px solid var(--line)}
ul.board a{font-weight:600}
.sub{color:var(--mute);font-size:13px}
</style>
</head>
<body>
<div class="wrap">
<nav class="nav"><a class="brand" href="/m">${logo}<span>Garuda</span></a><a class="quiet" href="/m/leaderboard">Board</a></nav>
${args.body}
</div>
<script type="module">
  import { sdk } from ${JSON.stringify(SDK_URL)};
  sdk.actions.ready().catch(function () {});
  var follow = document.querySelector("[data-fid]");
  if (follow) follow.addEventListener("click", function () {
    var fid = Number(follow.getAttribute("data-fid"));
    if (fid > 0) sdk.actions.viewProfile({ fid: fid }).catch(function () {});
  });
</script>
</body>
</html>`;
}

export function homeHtml(origin: string): string {
  const home = homeViewSafe();
  const links = home.links.map((l) => `<a class="${l.to.endsWith("/start") ? "btn" : "btn ghost"}" href="${esc(l.to)}">${esc(l.label)}</a>`).join("");
  return layout({
    origin,
    path: "/m",
    title: "Garuda",
    button: "Open Garuda",
    imagePath: "/miniapp-home.png",
    splashPath: "/splash.png",
    body: `<div data-testid="mini-home"><p class="kicker">Mini app</p><h1>${esc(home.title)}</h1><p class="lede">${esc(home.lede)}</p><div class="actions">${links}<button class="btn ghost" type="button" data-fid="${FARCASTER_OWNER.fid}">@${esc(FARCASTER_OWNER.username)}</button></div></div>`,
  });
}

function homeViewSafe(): HomeView {
  return {
    screen: "home",
    title: "Garuda",
    lede: "Verified results from Garuda accounts. Numbers come from the ledger. If a figure is missing, it is not published.",
    links: [
      { to: "/m/leaderboard", label: "Leaderboard" },
      { to: "/m/start", label: "Start a challenge" },
    ],
  };
}

export function tradeHtml(origin: string, id: string, trade: PublicTrade | undefined): string {
  const body = !trade
    ? `<p class="kicker">Trade</p><h1>No public trade</h1><p class="empty">This fill is not on a listed account, or it does not close a position. Nothing here is filled in.</p>`
    : `<p class="kicker">${esc(trade.knight)} · ${esc(trade.stageLabel)}</p><h1>${esc(trade.pair)} ${esc(trade.side)}</h1>
<div class="panel" data-testid="mini-trade">
<div class="stat">${esc(rText(trade.r))}</div>
<div class="row"><span>P&amp;L</span><b>${esc(usd(trade.pnlUsd))}</b></div>
<div class="row"><span>Account</span><b>${esc(usd(trade.accountSize).replace("+", ""))}</b></div>
<div class="row"><span>Status</span><b>${esc(trade.stageLabel)}</b></div>
<div class="row"><span>Proof</span><b>${trade.proof.kind === "venue" ? `<a href="${esc(trade.proof.explorerUrl)}">Venue fill</a>` : "Simulated"}</b></div>
${trade.proof.kind === "simulated" ? `<p class="note">${esc(trade.proof.note)}</p>` : ""}
${trade.r === null ? `<p class="note">R is unpublished. This fill has no stored stop.</p>` : ""}
</div>`;
  return layout({ origin, path: `/m/trade/${encodeURIComponent(id)}`, title: trade ? `${trade.pair} ${trade.side}` : "No public trade", button: "View this trade", imagePath: `/m/og/trade/${encodeURIComponent(id)}.png`, body });
}

export function traderHtml(origin: string, handle: string, trader: TraderSnapshot | undefined): string {
  const body = !trader
    ? `<p class="kicker">Trader</p><h1>No public trader</h1><p class="empty">No account has claimed this handle, or nothing of theirs is listed.</p>`
    : `<p class="kicker">Trader</p><h1>@${esc(trader.handle)}</h1>
<div class="panel" data-testid="mini-trader">
<div class="row"><span>Win rate</span><b>${trader.closedTrades === 0 ? "—" : esc(pct(trader.winRate))}</b></div>
<div class="row"><span>Closed trades</span><b>${trader.wins} of ${trader.closedTrades}</b></div>
<div class="row"><span>Avg R</span><b>${esc(rText(trader.avgR))}</b></div>
<div class="row"><span>Payouts</span><b>${trader.payoutsUsd === null ? "—" : esc(usd(trader.payoutsUsd).replace("+", ""))}</b></div>
<div class="row"><span>Funded accounts</span><b>${trader.fundedAccounts}</b></div>
${trader.payoutsNote ? `<p class="note">${esc(trader.payoutsNote)}</p>` : ""}
${trader.ratedTrades === 0 ? `<p class="note">Average R needs a stored stop on a closed trade.</p>` : ""}
</div>
<div class="actions">
${trader.fid ? `<button class="btn" type="button" data-fid="${trader.fid}">Follow</button>` : ""}
${trader.openOnGaruda ? `<a class="btn ghost" href="${esc(trader.openOnGaruda)}">Open on Garuda</a>` : ""}
</div>`;
  return layout({ origin, path: `/m/trader/${encodeURIComponent(handle)}`, title: trader ? `@${trader.handle}` : "No public trader", button: "View trader", imagePath: `/m/og/trader/${encodeURIComponent(handle)}.png`, body });
}

export function payoutHtml(origin: string, id: string, payout: PayoutCard | undefined): string {
  const body = !payout
    ? `<p class="kicker">Payout</p><h1>No public payout</h1><p class="empty">This id is not in the payout ledger.</p>`
    : `<p class="kicker">Payout${payout.knight ? ` · ${esc(payout.knight)}` : ""}</p><h1>${esc(usd(payout.amountUsd).replace("+", ""))}</h1>
<div class="panel" data-testid="mini-payout">
<div class="row"><span>Status</span><b>${esc(payout.status)}</b></div>
<div class="row"><span>Proof</span><b>${payout.explorerUrl ? `<a href="${esc(payout.explorerUrl)}">Transaction</a>` : "No transaction yet"}</b></div>
</div>`;
  return layout({ origin, path: `/m/payout/${encodeURIComponent(id)}`, title: payout ? `Payout ${usd(payout.amountUsd).replace("+", "")}` : "No public payout", button: "View payout", imagePath: `/m/og/payout/${encodeURIComponent(id)}.png`, body });
}

export function progressHtml(origin: string, id: string, card: ProgressCard | undefined): string {
  let inner = `<p class="kicker">Progress</p><h1>No public account</h1><p class="empty">This account is not listed.</p>`;
  if (card?.evaluation) {
    const e = card.evaluation;
    inner = `<p class="kicker">${esc(card.knight)} · Challenge</p><h1>${esc(card.tier)}</h1>
<div class="panel" data-testid="mini-progress">
<div class="row"><span>Closed profit</span><b>${esc(usd(e.closedProfit))} / ${esc(usd(e.targetProfit).replace("+", ""))}</b></div>
<div class="row"><span>Flat</span><b>${e.flat ? "Yes" : "No"}</b></div>
<div class="row"><span>Trading days</span><b>${e.tradingDays} / ${e.minTradingDays}</b></div>
${e.bestDayMaxShare >= 1 ? "" : `<div class="row"><span>Best day</span><b>${e.bestDayShare === null ? "—" : esc(pct(e.bestDayShare))}</b></div>`}
<div class="row"><span>Eligible</span><b>${e.eligible ? "Yes" : "Not yet"}</b></div>
</div>`;
  } else if (card?.funded) {
    const f = card.funded;
    inner = `<p class="kicker">${esc(card.knight)} · Funded</p><h1>${esc(f.label)}</h1>
<div class="panel" data-testid="mini-progress">
<div class="row"><span>Account</span><b>${esc(usd(card.accountSize).replace("+", ""))}</b></div>
<div class="row"><span>Profit since level</span><b>${esc(usd(f.profitSinceLevel))} / ${esc(usd(f.profitTarget).replace("+", ""))}</b></div>
<div class="row"><span>Payouts since level</span><b>${f.payoutsSinceLevel} / ${f.payoutsNeeded}</b></div>
<div class="row"><span>Next</span><b>${f.atCap ? "At cap" : esc(f.nextLabel ?? "—")}</b></div>
</div>`;
  } else if (card) {
    inner = `<p class="kicker">${esc(card.knight)}</p><h1>${esc(card.stageLabel)}</h1><div class="panel" data-testid="mini-progress"><div class="row"><span>Account</span><b>${esc(usd(card.accountSize).replace("+", ""))}</b></div></div>`;
  }
  return layout({ origin, path: `/m/challenge/${encodeURIComponent(id)}`, title: card ? `${card.knight} progress` : "No public account", button: "View progress", imagePath: `/m/og/challenge/${encodeURIComponent(id)}.png`, body: inner });
}

export function leaderboardHtml(origin: string, from: number, rows: WeekRow[]): string {
  const list = rows.length === 0
    ? `<p class="empty" data-testid="mini-leaderboard">No closed trades with a known R this week.</p>`
    : `<ul class="board" data-testid="mini-leaderboard">${rows.map((r) => `<li><div><a href="/m/challenge/${esc(r.accountId)}">${esc(r.knight)}</a><div class="sub">${esc(r.tier)} · ${r.trades} trade${r.trades === 1 ? "" : "s"}</div></div><b>${esc(rText(r.sumR))}</b></li>`).join("")}</ul>`;
  return layout({
    origin,
    path: "/m/leaderboard",
    title: "This week by R",
    button: "View leaderboard",
    imagePath: "/m/og/leaderboard.png",
    body: `<p class="kicker">Leaderboard</p><h1>This week by R</h1><p class="note">Rolling 7 days, ending ${esc(new Date(from + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10))}. Sum of R on closed trades that have a stored stop. A trade with no stop is left out. It is not scored as zero.</p>${list}`,
  });
}

const PAID: TierId[] = [...PAID_TIER_ORDER];

export function startHtml(origin: string): string {
  const tiers = PAID.map((id) => {
    const t = TIERS[id];
    return `<div class="row"><span>${esc(t.name)} · ${esc(usd(t.accountSize).replace("+", ""))}</span><b>${esc(usd(t.fee).replace("+", ""))}</b></div>`;
  }).join("");
  return layout({
    origin,
    path: "/m/start",
    title: "Start a challenge",
    button: "Start a challenge",
    imagePath: "/m/og/start.png",
    body: `<p class="kicker">Challenge</p><h1>Start a challenge</h1><p class="lede">Fees are the published USDC prices. Paying uses the same checkout as garuda.markets.</p><div class="panel" data-testid="mini-start-card">${tiers}</div><p class="note">The Farcaster Solana wallet is off unless this web build sets VITE_FARCASTER_WALLET=1. The pay button is the existing checkout.</p>`,
  });
}

export function homeShare(): Buffer {
  return shareImage({ kicker: "GARUDA", title: "Verified", stat: "LEDGER", rows: [{ k: "STATS", v: "FROM THE DB" }], foot: "EMPTY MEANS EMPTY" });
}

export function tradeShare(trade: PublicTrade | undefined): Buffer {
  if (!trade) return shareImage({ kicker: "TRADE", title: "NO TRADE", stat: "--", rows: [], foot: "NOTHING PUBLIC" });
  return shareImage({
    kicker: trade.stageLabel.toUpperCase(),
    title: `${trade.pair} ${trade.side}`,
    stat: rText(trade.r).replace("—", "--"),
    rows: [
      { k: "P AND L", v: usd(trade.pnlUsd) },
      { k: "ACCOUNT", v: usd(trade.accountSize).replace("+", "") },
      { k: "PROOF", v: trade.proof.kind === "venue" ? "VENUE FILL" : "SIMULATED" },
    ],
    foot: trade.knight,
  });
}

export function traderShare(trader: TraderSnapshot | undefined): Buffer {
  if (!trader) return shareImage({ kicker: "TRADER", title: "NO TRADER", stat: "--", rows: [], foot: "NOTHING PUBLIC" });
  return shareImage({
    kicker: "TRADER",
    title: `@${trader.handle}`.slice(0, 18),
    stat: trader.closedTrades === 0 ? "--" : pct(trader.winRate).replace("—", "--"),
    rows: [
      { k: "AVG R", v: rText(trader.avgR).replace("—", "--") },
      { k: "PAYOUTS", v: trader.payoutsUsd === null ? "--" : usd(trader.payoutsUsd).replace("+", "") },
      { k: "FUNDED", v: String(trader.fundedAccounts) },
    ],
    foot: "FROM THE LEDGER",
  });
}

export function payoutShare(payout: PayoutCard | undefined): Buffer {
  if (!payout) return shareImage({ kicker: "PAYOUT", title: "NO PAYOUT", stat: "--", rows: [], foot: "NOT IN THE LEDGER" });
  return shareImage({
    kicker: "PAYOUT",
    title: usd(payout.amountUsd).replace("+", ""),
    stat: payout.status.replace(/_/g, " "),
    rows: [{ k: "PROOF", v: payout.signature ? "TRANSACTION" : "NO TX YET" }],
    foot: payout.knight ?? "GARUDA LEDGER",
  });
}

export function progressShare(card: ProgressCard | undefined): Buffer {
  if (!card) return shareImage({ kicker: "PROGRESS", title: "NOT LISTED", stat: "--", rows: [], foot: "NOTHING PUBLIC" });
  if (card.evaluation) {
    return shareImage({
      kicker: "CHALLENGE",
      title: card.knight,
      stat: card.evaluation.eligible ? "ELIGIBLE" : "IN PROGRESS",
      rows: [
        { k: "PROFIT", v: usd(card.evaluation.closedProfit) },
        { k: "DAYS", v: `${card.evaluation.tradingDays}/${card.evaluation.minTradingDays}` },
      ],
      foot: card.tier,
    });
  }
  return shareImage({
    kicker: "FUNDED",
    title: card.knight,
    stat: card.funded?.label ?? card.stageLabel,
    rows: [{ k: "ACCOUNT", v: usd(card.accountSize).replace("+", "") }],
    foot: card.tier,
  });
}

export function leaderboardShare(rows: WeekRow[]): Buffer {
  const top = rows[0];
  if (!top) return shareImage({ kicker: "THIS WEEK", title: "NO R YET", stat: "--", rows: [], foot: "EMPTY MEANS EMPTY" });
  return shareImage({
    kicker: "THIS WEEK",
    title: top.knight,
    stat: rText(top.sumR).replace("—", "--"),
    rows: rows.slice(0, 3).map((r) => ({ k: r.knight, v: rText(r.sumR).replace("—", "--") })),
    foot: "SUM OF R",
  });
}

export function shareHtml(origin: string, cast: { hash?: string; fid?: string }): string {
  const bits = [cast.fid ? `FID ${cast.fid}` : "", cast.hash ?? ""].filter(Boolean);
  const line = bits.length ? `<p class="lede" data-testid="shared-cast">${esc(bits.join(" · "))}</p>` : `<p class="lede" data-testid="shared-cast"></p>`;
  return layout({
    origin,
    path: "/m/share",
    title: "Shared to Garuda",
    button: "Open Garuda",
    imagePath: "/m/og/share.png",
    body: `<div data-testid="mini-share"><p class="kicker">Share</p><h1>Shared to Garuda</h1>${line}<div class="actions"><a class="btn" href="/m">Home</a></div></div>
<script type="module">
  const line = document.querySelector("[data-testid=shared-cast]");
  import(${JSON.stringify("https://esm.sh/@farcaster/miniapp-sdk@0.4.0")}).then(async function (mod) {
    try {
      const ctx = await mod.sdk.context;
      const loc = ctx && ctx.location;
      if (loc && loc.type === "cast_share" && loc.cast && line) {
        const author = loc.cast.author || {};
        const who = author.username ? "@" + author.username : (author.fid ? "FID " + author.fid : "");
        line.textContent = [who, loc.cast.hash || ""].filter(Boolean).join(" · ");
      }
    } catch (e) {}
  }).catch(function () {});
</script>`,
  });
}

export function shareCastImage(): Buffer {
  return shareImage({ kicker: "SHARE", title: "Garuda", stat: "Tame the Phoenix", rows: [], foot: "SHARED CAST" });
}

export function startShare(): Buffer {
  return shareImage({ kicker: "CHALLENGE", title: "START", stat: "USDC", rows: PAID.slice(0, 3).map((id) => ({ k: TIERS[id].name.toUpperCase(), v: usd(TIERS[id].fee).replace("+", "") })), foot: "PUBLISHED FEES" });
}

export function iconPng(): Buffer {
  return brandImage(1024);
}

export function splashPng(): Buffer {
  return brandImage(200);
}

export type { ShareCard };
