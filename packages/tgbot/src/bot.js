// 🦅 Garuda admin Telegram bot (modelled on the Nuke TD stats bot): instant alerts, a daily digest, commands and a
// Telegram Mini App dashboard. Admin API with the server's GARUDA_ADMIN_TOKEN + SQL in a read-only session.
// Read-only except for challenge codes (codes.js), which are made and revoked through the admin API.
//   alerts: purchases, refunds owed, passes, breaches, funded daily locks, funded accounts, funded claims, payouts
//           (awaiting approval / paid / failed), wallet milestones, waitlist joins, API down, market feed stale
//   commands: /stats [day|week|month|all] /today /week /month /all /money /funnel /accounts /risk /payouts /health
//             /landing /refs /a <account id> /dash /mute /unmute /help
//             /codes /code free|10usd|25% [uses] [24h|7d]
//             /traders /t <id, wallet or name> /positions, and /watch_<id> for a message on every trade of one person
// Config (env or packages/tgbot/.env, then the repo .env for DATABASE_URL / GARUDA_ADMIN_TOKEN / PORT):
//   TG_BOT_TOKEN, START_CODE (subscribe with /start <code>), ALLOW (chat ids that may /start without the code),
//   API_URL (default http://127.0.0.1:$PORT), DASH_PORT (8798), DASH_URL (https://garuda.markets/tgdash/), TZ_NAME (Europe/Kyiv),
//   DIGEST_HOUR (9), ALERT_DEMO (1 = also alert demo passes/breaches)
// Try without Telegram:  node src/bot.js --now stats week   (prints instead of sending; state is not saved)
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import {
	DAY, PERIODS, PERIOD_LABEL, loadEnvFiles, makeApi, makeDb, readOrders, readChallenges, readRiskEvents, readPayouts, readWallets, readClaims,
	readWaitlist, readActiveTraders, readFillStats, readFills, buildTraders, sortTraders, findTraders, traderId, positionExtras, cols, readActions, actionText, windowStats, liveStats, dailySeries, breakdowns, originOf, shortWallet, OPEN_PAYOUTS, REVENUE_STATUSES,
} from "./data.js";
import { landingArgs, landingKeyboard, landingText, parseLanding, peopleText, progressHtml, progressText } from "./landing.js";
import { makeCodes } from "./codes.js";

const DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const fileEnv = loadEnvFiles([path.join(DIR, ".env"), path.join(DIR, "..", "..", ".env")]);
const env = { ...fileEnv, ...process.env };
const DRY = process.argv.includes("--now") || Boolean(env.DRY);
const TOKEN = env.TG_BOT_TOKEN || env.TG_TOKEN || "";
const CODE = env.START_CODE || "";
const ALLOW = new Set(String(env.ALLOW || "").split(",").map((s) => Number(s.trim())).filter(Boolean));
const TZ = env.TZ_NAME || "Europe/Kyiv";
const DIGEST_HOUR = Number(env.DIGEST_HOUR ?? 9);
const DASH_PORT = Number(env.DASH_PORT || 8798);
const DASH_URL = env.DASH_URL || "https://garuda.markets/tgdash/";
const ALERT_DEMO = env.ALERT_DEMO === "1";
const SITE = (env.SITE_URL || "https://garuda.markets").replace(/\/+$/, "");
const api = makeApi(env.API_URL || `http://127.0.0.1:${env.PORT || 4500}`, env.GARUDA_ADMIN_TOKEN);
const db = makeDb(env.DATABASE_URL);
const MILES = [10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 25000, 50000, 100000];

// ------------------------------------------------------------------ state
const stateFile = env.STATE_FILE || path.join(DIR, "state.json");
let state = { subs: [], muted: [], offset: 0, cursor: 0, seen: {}, watch: {}, fillCursor: 0, feed: [], walletMile: 0, health: { down: 0, alerted: false, stale: {} }, lastDigest: "" };
try { state = Object.assign(state, JSON.parse(fs.readFileSync(stateFile, "utf8"))); } catch {}
const save = () => { if (DRY) return; fs.writeFileSync(stateFile + ".tmp", JSON.stringify(state)); fs.renameSync(stateFile + ".tmp", stateFile); };

// ------------------------------------------------------------------ Telegram
async function tg(method, body) {
	if (!TOKEN) return {};
	try {
		const r = await fetch(`https://api.telegram.org/bot${TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body || {}), signal: AbortSignal.timeout(40_000) });
		return await r.json();
	} catch (e) { return { ok: false, description: String(e.message || e) }; }
}
const plainLen = (t) => t.replace(/<[^>]+>/g, "").length;
async function sendTo(chat, text, extra) {
	if (plainLen(text) > 3900 && text.includes("\n\n")) { // Telegram's limit is 4096: split between blocks
		let part = "";
		for (const b of text.split("\n\n")) {
			if (part && plainLen(part) + plainLen(b) > 3800) { await sendPart(chat, part); part = b; } else part = part ? `${part}\n\n${b}` : b;
		}
		return sendPart(chat, part, extra);
	}
	return sendPart(chat, text, extra);
}
async function sendPart(chat, text, extra) {
	if (DRY) { console.log(text, extra ? `\n[buttons: ${JSON.stringify(extra.reply_markup)}]` : "", "\n"); return; }
	const r = await tg("sendMessage", { chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true, ...(extra || {}) });
	if (!r || !r.ok) {
		console.log("send failed:", r && r.description);
		await tg("sendMessage", { chat_id: chat, text: text.replace(/<[^>]+>/g, ""), disable_web_page_preview: true });
	}
}
async function broadcast(text, extra) {
	if (DRY) return sendTo(0, text, extra);
	for (const chat of state.subs) if (!state.muted.includes(chat)) await sendTo(chat, text, extra);
}
const dashKeyboard = (label = "📊 Open dashboard", hash = "") => ({ reply_markup: { inline_keyboard: [[{ text: label, web_app: { url: DASH_URL + hash } }]] } });
/** Dashboard, Codes and Landing. Telegram allows web_app buttons only in private chats, so a group goes without the dashboard. */
const menuKeyboard = (chat) => ({ reply_markup: { inline_keyboard: [...(chat < 0 ? [] : dashKeyboard().reply_markup.inline_keyboard), [{ text: "🎟 Codes", callback_data: "c:home" }, { text: "🏠 Landing", callback_data: "l:7d:all" }]] } });

const REFRESH = "🔄 Refresh";
const positionsKeyboard = () => ({ reply_markup: { inline_keyboard: [[{ text: REFRESH, callback_data: "positions" }, { text: "📌 Dashboard", web_app: { url: `${DASH_URL}#traders` } }]] } });
const traderKeyboard = (id) => ({ reply_markup: { inline_keyboard: [[{ text: REFRESH, callback_data: `t_${id}` }, { text: "⚔️ Full page", web_app: { url: `${DASH_URL}#trader-${id}` } }]] } });

// ------------------------------------------------------------------ formatting
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const usd = (v, d) => (v == null ? "—" : `$${Number(v).toLocaleString("en-US", { maximumFractionDigits: d ?? (Math.abs(v) >= 100 ? 0 : 2), minimumFractionDigits: 0 })}`);
const big = (v) => (v == null ? "—" : Math.abs(v) >= 1e6 ? `$${(v / 1e6).toFixed(2)}M` : Math.abs(v) >= 1e4 ? `$${(v / 1e3).toFixed(1)}k` : usd(v));
const n0 = (v) => (v == null ? "—" : Number(v).toLocaleString("en-US"));
const pct = (v) => (v == null || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`);
const nowStr = () => new Date().toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", day: "2-digit", month: "short" });
const TIER_NAME = { demo: "Demo", pixel_knight: "Pixel Knight", squire: "Squire", knight: "Knight", paladin: "Paladin", ascended: "Ascended" };
const tierName = (t) => TIER_NAME[t] || t || "?";
const RULE_NAME = { daily_loss: "daily loss", max_drawdown: "max drawdown" };
const ORIGIN_NAME = { paid: "paid", code: "code", revive: "revive", funded: "funded", demo: "demo" };
function arw(cur, prev) {
	if (cur == null || prev == null) return "";
	if (prev === 0) return cur > 0 ? " ▲" : "";
	const d = (cur - prev) / Math.abs(prev);
	return Math.abs(d) < 0.05 ? " ▸" : d > 0 ? ` ▲${Math.round(d * 100)}%` : ` ▼${Math.round(-d * 100)}%`;
}
const listObj = (o, map, fmt) => Object.entries(o || {}).sort((a, b) => (fmt ? b[1].usd - a[1].usd : b[1] - a[1])).map(([k, v]) => (fmt ? fmt(k, v) : `${esc((map && map[k]) || k)} <b>${v}</b>`)).join(" · ") || "—";

// ------------------------------------------------------------------ challenge codes
const codes = makeCodes({ api, send: sendTo, tg, save, esc, site: SITE, dry: DRY, allowed: (chat) => DRY || state.subs.includes(chat) });

// ------------------------------------------------------------------ data snapshot (shared by commands, digest and dashboard; 20 s cache)
let snapCache = null;
async function snapshot() {
	if (snapCache && Date.now() - snapCache.at < 20_000) return snapCache.v;
	if (!db) return (snapCache = { at: Date.now(), v: {} }).v;
	const [orders, challenges, risk, payouts, wallets, waitlist] = await Promise.all([readOrders(db, 0), readChallenges(db), readRiskEvents(db, 0), readPayouts(db), readWallets(db), readWaitlist(db, 0)]);
	snapCache = { at: Date.now(), v: { orders, challenges, risk, payouts, wallets, waitlist } };
	return snapCache.v;
}
function windows(snap, period, now) {
	const days = PERIODS[period];
	const until = now + 1;
	const since = days == null ? 0 : now - days * DAY;
	const cur = windowStats({ ...snap, since, until });
	const prev = days == null ? null : windowStats({ ...snap, since: since - days * DAY, until: since });
	return { cur, prev, since };
}
const startOfTodayTs = (now) => { const d = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date(now)); let t = now - DAY; while (new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date(t)) !== d) t += 60_000; return t; };

async function healthLine() {
	const [h, m] = await Promise.all([api.health(), api.metrics()]);
	if (!h || h.ok !== true) return { text: `🔴 API is not responding (${esc((h && (h.error || h.httpStatus)) || "?")})`, h, m };
	const ages = m && m.ageMs ? Object.entries(m.ageMs) : [];
	const worst = ages.reduce((a, b) => (b[1] > a[1] ? b : a), ["", 0]);
	const parts = [`API ✓`, h.worker ? "worker ✓" : "worker ✗", h.marketDataReachable ? "market ✓" : "market ✗"];
	if (worst[0]) parts.push(`feed ${esc(worst[0])} ${(worst[1] / 1000).toFixed(1)}s`);
	if (m && m.latencyMs) parts.push(`p99 ${(m.latencyMs.p99 / 1000).toFixed(1)}s`);
	if (m && m.haltedSymbols && m.haltedSymbols.length) parts.push(`⛔ halted: ${esc(m.haltedSymbols.join(","))}`);
	if (h.routing && h.routing !== "disabled") parts.push(`routing ${esc(h.routing)}`);
	return { text: `⚙️ ${parts.join(" · ")}`, h, m };
}

// ------------------------------------------------------------------ reports
async function statsText(period = "day") {
	if (!PERIODS.hasOwnProperty(period)) period = "day";
	const now = Date.now(), snap = await snapshot();
	const { cur, prev, since } = windows(snap, period, now);
	const live = liveStats(snap);
	const [traders, apiStats, hl] = await Promise.all([db ? readActiveTraders(db, since) : null, api.stats(), healthLine()]);
	const L = [`<b>🦅 GARUDA · ${PERIOD_LABEL[period].toUpperCase()}</b>  <i>${nowStr()}</i>`];
	const p = prev || {};
	const opened = (a) => (a ? (a.byOrigin.paid || 0) + (a.byOrigin.code || 0) + (a.byOrigin.revive || 0) : null);
	if (cur.revenue) {
		const r = cur.revenue;
		L.push(`💰 Revenue <b>${usd(r.usd)}</b>${arw(r.usd, p.revenue && p.revenue.usd)} · ${r.orders} orders · ${r.accounts} accounts${r.discountUsd ? ` · discounts ${usd(r.discountUsd)}` : ""}${r.pointsUsd ? ` · points ${usd(r.pointsUsd)}` : ""}`);
		if (r.orders) L.push(`      ${listObj(r.byTier, null, (k, v) => `${esc(tierName(k))} ${v.n}×${usd(v.usd)}`)}`);
		if (r.refunds.n) L.push(`↩️ Refunds ${r.refunds.n} · ${usd(r.refunds.usd)}`);
	}
	if (cur.wallets) L.push(`👥 Wallets <b>+${cur.wallets.new}</b>${arw(cur.wallets.new, p.wallets && p.wallets.new)} new · ${n0(cur.wallets.active)} active · ${n0(cur.wallets.total)} total`);
	if (cur.accounts) {
		const o = cur.accounts.byOrigin;
		const extra = ["code", "revive"].filter((k) => o[k]).map((k) => `${ORIGIN_NAME[k]} ${o[k]}`).join(" · ");
		L.push(`🎯 Challenges <b>+${opened(cur.accounts)}</b>${arw(opened(cur.accounts), opened(p.accounts))}${extra ? ` (${extra})` : ""} · demo +${o.demo || 0}${o.funded ? ` · funded +${o.funded}` : ""}`);
	}
	if (cur.outcomes) {
		const oc = cur.outcomes;
		L.push(`⚔️ Passed <b>${oc.passes}</b> · failed <b>${oc.breaches}</b>${oc.breaches ? ` (${listObj(oc.byRule, RULE_NAME)})` : ""} · pass rate ${pct(oc.passRate)}${oc.dailyLocks ? ` · daily locks ${oc.dailyLocks}${oc.fundedLocks ? ` (funded ${oc.fundedLocks})` : ""}` : ""}${oc.fundedBreaches ? ` · funded failed ${oc.fundedBreaches}` : ""}`);
		if (oc.demoPasses + oc.demoBreaches) L.push(`      demo: passed ${oc.demoPasses} · failed ${oc.demoBreaches}`);
	}
	if (live.live) L.push(`🛡 Live now: ${live.live.evaluation} evaluation · <b>${live.live.funded} funded</b> (${big(live.live.fundedCapitalUsd)}) · ${live.live.demo} demo · ${live.live.dormant} dormant`);
	if (cur.payouts) {
		const q = cur.payouts, op = live.openPayouts || { n: 0, usd: 0, awaiting: 0 };
		L.push(`💸 Payouts: requested ${q.requested.n}×${usd(q.requested.usd)} · paid <b>${q.paid.n}×${usd(q.paid.usd)}</b> (firm share ${usd(q.paid.firmUsd)})${op.n ? ` · open ${op.n}×${usd(op.usd)}${op.awaiting ? `, <b>${op.awaiting} awaiting approval</b>` : ""}` : ""}`);
	}
	if (cur.netUsd != null) L.push(`🧾 Revenue − payouts: <b>${usd(cur.netUsd)}</b>`);
	if (traders) {
		const t = traders.reduce((a, r) => ({ accounts: a.accounts + r.accounts, vol: a.vol + r.volumeUsd, fees: a.fees + r.feesUsd }), { accounts: 0, vol: 0, fees: 0 });
		L.push(`📈 ${t.accounts} accounts traded · volume ${big(t.vol)} · sim fees ${big(t.fees)}`);
	}
	if (cur.waitlist) L.push(`📝 Waitlist +${cur.waitlist}`);
	if (live.refundsOwed) L.push(`⚠️ Refunds owed: <b>${live.refundsOwed}</b> (/money)`);
	if (!db) L.push("<i>DATABASE_URL is not set: API data only</i>");
	if (!api.hasAdmin) L.push("<i>GARUDA_ADMIN_TOKEN is not set: no admin aggregates</i>");
	else if (!apiStats) L.push("<i>admin API did not answer</i>");
	L.push(hl.text);
	return L.join("\n");
}

async function moneyText() {
	const snap = await snapshot(), now = Date.now();
	const L = ["<b>💰 MONEY</b>"];
	const series = dailySeries(snap, { now, days: 7, tz: TZ });
	L.push("<code>" + series.map((d) => `${d.date.slice(5)}  ${usd(d.revenueUsd).padStart(8)}  ${String(d.sales).padStart(3)} sold  ${d.payoutsUsd ? `-${usd(d.payoutsUsd)}` : ""}`).join("\n") + "</code>");
	for (const per of ["week", "month", "all"]) {
		const { cur } = windows(snap, per, now);
		if (cur.revenue) L.push(`${PERIOD_LABEL[per]}: <b>${usd(cur.revenue.usd)}</b> · ${listObj(cur.revenue.byTier, null, (k, v) => `${esc(tierName(k))} ${v.n}×${usd(v.usd)}`)}${cur.payouts ? ` · paid out ${usd(cur.payouts.paid.usd)}` : ""}`);
	}
	const b = breakdowns(snap, { tz: TZ });
	if (b.aovUsd != null) L.push(`Avg order ${usd(b.aovUsd)} · ${b.buyers} buyers · ${b.repeatBuyers} repeat`);
	const codes = Object.entries(b.codes).sort((a, c) => c[1].usd - a[1].usd).slice(0, 6);
	if (codes.length) L.push("Codes: " + codes.map(([k, v]) => `${esc(k)} ${v.n}×${usd(v.usd)} (−${usd(v.discountUsd)})`).join(" · "));
	const owed = (snap.orders || []).filter((o) => ["refund_pending", "refund_failed", "refund_due"].includes(o.status));
	if (owed.length) L.push(`<b>⚠️ Refunds owed (${owed.length}):</b>\n` + owed.slice(0, 15).map((o) => `• ${esc(o.status)} · ${usd(o.amountUsd)} · ${esc(tierName(o.tier))} · ${esc(shortWallet(o.wallet))}${o.failure ? ` · ${esc(o.failure.slice(0, 60))}` : ""}`).join("\n"));
	const live = liveStats(snap);
	if (live.paidAllTime) L.push(`Paid to traders all time: <b>${live.paidAllTime.n} · ${usd(live.paidAllTime.usd)}</b>`);
	return L.join("\n\n");
}

async function funnelText() {
	const snap = await snapshot(), now = Date.now(), since = now - 30 * DAY;
	const tr = await api.traffic("30d");
	const inW = (ts) => ts != null && ts >= since;
	const ch = (snap.challenges || []).filter((c) => inW(c.createdAt));
	const walletsNew = (snap.wallets || []).filter((w) => inW(w.firstSeen)).map((w) => w.wallet);
	const newSet = new Set(walletsNew);
	const demoW = new Set(ch.filter((c) => c.tier === "demo" && newSet.has(c.wallet)).map((c) => c.wallet));
	const paidW = new Set(ch.filter((c) => originOf(c) === "paid" && newSet.has(c.wallet)).map((c) => c.wallet));
	const passIds = new Set((snap.risk || []).filter((e) => e.type === "pass" && inW(e.ts)).map((e) => e.challengeId));
	const passW = new Set(ch.filter((c) => passIds.has(c.id) && c.tier !== "demo").map((c) => c.wallet));
	const fundedW = new Set(ch.filter((c) => c.stage === "funded").map((c) => c.wallet));
	const paidOut = new Set((snap.payouts || []).filter((p) => p.status === "paid" && inW(p.updatedAt)).map((p) => p.wallet));
	const steps = [
		["Unique visitors", tr ? tr.totals.visitors : null],
		["Connected a wallet", tr && tr.conversion ? tr.conversion.connectedVisitors : null],
		["New wallets (signed in)", walletsNew.length],
		["…opened a demo", demoW.size],
		["…bought a challenge", paidW.size],
		["Passed evaluation", passW.size],
		["Got funded", fundedW.size],
		["Got a payout", paidOut.size],
	];
	const top = steps.find((s) => s[1])?.[1] || 1;
	const L = ["<b>🔻 FUNNEL · 30 DAYS</b>", steps.map(([k, v], i) => `${i + 1}. ${k}: <b>${v == null ? "—" : n0(v)}</b>${v != null && i ? ` · ${pct(v / top)}` : ""}`).join("\n")];
	if (tr) {
		L.push(`Sources: ${tr.topReferrers.slice(0, 6).map((r) => `${esc(r.host)} ${r.sessions}`).join(" · ") || "—"} · direct ${tr.directSessions}`);
		if (tr.topUtmSources.length) L.push(`UTM: ${tr.topUtmSources.slice(0, 6).map((r) => `${esc(r.source)} ${r.sessions}`).join(" · ")}`);
		L.push(`Devices: ${tr.devices.map((d) => `${esc(d.device)} ${d.sharePct}%`).join(" · ")}`);
	}
	return L.join("\n\n");
}

const dur = (s) => (s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`);
async function pathsText(range) {
	const j = await api.journeys(range);
	const L = [`<b>🧭 VISITOR PATHS · ${range === "30d" ? "30" : "7"} DAYS</b>`];
	if (!j || !j.totals.sessions) return L.concat("No visits recorded yet.").join("\n\n");
	L.push(`Unique visitors <b>${n0(j.totals.people)}</b> · ${n0(j.totals.sessions)} visits · median ${dur(j.totals.medianSeconds)} · left at once ${j.totals.bouncePct}%`);
	const top = j.funnel[0].people;
	L.push(j.funnel.map((s, i) => `${i + 1}. ${esc(s.label)}: <b>${n0(s.people)}</b>${i ? ` · ${pct(s.people / top)}` : ""}`).join("\n"));
	if (j.failures.length) L.push("<b>Why payments fail</b>\n" + j.failures.slice(0, 6).map((f) => `• ${esc(f.reason)}: ${n0(f.people)}`).join("\n"));
	if (j.stops.length) L.push("<b>Where they stop</b>\n" + j.stops.slice(0, 6).map((s) => `• ${esc(s.section)} (${esc(s.path)}): ${dur(s.medianSeconds)} · ${n0(s.people)} people`).join("\n"));
	if (j.clicks.length) L.push("<b>What they click</b>\n" + j.clicks.slice(0, 8).map((c) => `• ${esc(c.label)} (${esc(c.path)}): ${n0(c.clicks)}`).join("\n"));
	return L.join("\n\n");
}

/** s: range, layout, and page for the list of people (null: the blocks). */
async function landingScreen(chat, s) {
	const r = await api.landing(s.range, s.layout);
	return { text: s.page == null ? landingText(r, s) : peopleText(r, s), keys: landingKeyboard(r, s, chat < 0 ? null : `${DASH_URL}#paths`) };
}

async function accountsText(kind) {
	const q = kind === "risk" ? { scope: "live", sort: "drawdownUsedPct", dir: "desc", pageSize: "12" } : { scope: "live", sort: "pnlPct", dir: "desc", pageSize: "12" };
	const r = await api.accounts(q);
	const list = r && (r.accounts || r.rows);
	if (!list) return "Admin API unavailable (needs GARUDA_ADMIN_TOKEN).";
	const head = kind === "risk" ? "<b>🩸 CLOSEST TO BREACH</b> (live)" : "<b>🏅 TOP PnL</b> (live)";
	const rows = list.map((a) =>
		`• <code>${esc(a.id.slice(0, 10))}</code> ${esc(tierName(a.tier))}${a.stage === "funded" ? " 🏆" : ""} · ${usd(a.equity)} · PnL ${a.pnlPct >= 0 ? "+" : ""}${(a.pnlPct * 100).toFixed(1)}% · day ${pct(a.dailyUsedPct)} · DD ${pct(a.drawdownUsedPct)}${a.targetProgressPct != null ? ` · target ${pct(a.targetProgressPct)}` : ""}${a.openPositions ? ` · pos ${a.openPositions}` : ""} · ${esc(a.wallet || "")}`);
	return `${head}\n${rows.join("\n") || "—"}\n\nDetails: /a &lt;id&gt;`;
}

async function accountText(id) {
	if (!id) return "Usage: /a &lt;account id&gt;";
	const a = await api.account(id.trim());
	if (!a) return "Not found (or no admin access).";
	const s = a.account || a;
	const lines = [`<b>Account ${esc(id)}</b>`, `${esc(tierName(s.tier))} · ${esc(s.stage)} · ${esc(s.statusLabel || s.status)} · ${esc(s.wallet || "")}`];
	if (s.equity != null) lines.push(`Equity ${usd(s.equity)} · start ${usd(s.startBalance)} · PnL ${((s.pnlPct || 0) * 100).toFixed(2)}%`);
	if (s.dailyUsedPct != null) lines.push(`Daily limit used ${pct(s.dailyUsedPct)} · drawdown ${pct(s.drawdownUsedPct)}${s.targetProgressPct != null ? ` · target ${pct(s.targetProgressPct)}` : ""}`);
	if (a.money) lines.push(`Realized ${usd(a.money.realizedPnl)} · unrealized ${usd(a.money.unrealizedPnl)} · fees ${usd(a.money.feesPaid)} · funding ${usd(a.money.fundingPaid)}`);
	const pos = a.positions || [];
	if (pos.length) lines.push("Positions: " + pos.slice(0, 8).map((p) => `${esc(p.symbol)} ${esc(p.side)} ${p.size} @ ${p.entryPrice} (${usd(p.unrealizedPnl)}, ${Number(p.leverage || 0).toFixed(1)}x)`).join(" · "));
	const fills = a.recentFills || [];
	if (fills.length) lines.push(`Recent fills: ${fills.length} · last ${new Date(fills[0].ts || 0).toLocaleString("en-GB", { timeZone: TZ })}`);
	if (a.closedTrades && a.closedTrades.length) lines.push(`Closed trades: ${a.closedTrades.length}`);
	return lines.join("\n");
}

// ------------------------------------------------------------------ one trader, in full
let traderCache = null;
async function traders() {
	if (traderCache && Date.now() - traderCache.at < 15_000) return traderCache.v;
	if (!db) return [];
	const [snap, stats] = await Promise.all([snapshot(), readFillStats(db)]);
	const v = buildTraders(snap, stats);
	traderCache = { at: Date.now(), v };
	return v;
}
async function inChunks(list, size, fn) { const out = []; for (let i = 0; i < list.length; i += size) out.push(...await Promise.all(list.slice(i, i + size).map(fn))); return out; }
const isLive = (c) => c.status === "active" && c.lifecycle === "active";

const landingCache = new Map();
/** A trader's visits to the home page. Kept for a minute: an open trader page asks again every 15 seconds. */
async function landingOf(id) {
	const hit = landingCache.get(id);
	if (hit && Date.now() - hit.at < 60_000) return hit.v;
	const r = await api.landing("30d", "all", id), v = (r && r.people && r.people[0]) || null;
	if (landingCache.size > 200) landingCache.clear();
	landingCache.set(id, { at: Date.now(), v });
	return v;
}
/** Everything known about one trader: live accounts with positions and orders, ended accounts, trades, money, events. */
async function traderDetail(id) {
	const t = (await traders()).find((x) => x.id === id);
	if (!t) return null;
	const snap = await snapshot();
	const mine = (snap.challenges || []).filter((c) => c.wallet === t.wallet).sort((a, b) => b.createdAt - a.createdAt);
	const live = mine.filter(isLive).slice(0, 24);
	const ids = new Set(mine.map((c) => c.id));
	const [home, found, acts, details, fills] = await Promise.all([landingOf(id), flags(), readActions(db, { wallet: t.wallet, limit: 100 }), inChunks(live, 6, (c) => api.account(c.id)), readFills(db, [...ids], 0, 300)]);
	const label = new Map(mine.map((c) => [c.id, { tier: c.tier, stage: c.stage, knight: c.knight }]));
	return {
		trader: t,
		landing: home && { ...home, text: progressText(home) },
		actions: (acts || []).map((a) => ({ ts: a.ts, ok: a.ok, text: actionText(a), reason: a.ok ? null : a.reason || String(a.status) })),
		flags: (found || []).filter((f) => f.wallets.includes(t.wallet)).map((f) => ({ severity: f.severity, text: f.text, lastAt: f.lastAt })),
		liveAccounts: live.map((c, i) => ({ id: c.id, tier: c.tier, stage: c.stage, knight: c.knight, createdAt: c.createdAt, detail: details[i] && { ...details[i], positions: details[i].positions.map((p) => ({ ...p, ...positionExtras(p, details[i].openOrders, details[i].risk.bufferRemaining) })) } })),
		ended: mine.filter((c) => !isLive(c)).map((c) => ({ id: c.id, tier: c.tier, stage: c.stage, status: c.status, lifecycle: c.lifecycle, knight: c.knight, createdAt: c.createdAt, startingBalance: c.startingBalance, balance: c.balance })),
		fills: (fills || []).map((f) => ({ ...f, ...label.get(f.challengeId) })),
		events: (snap.risk || []).filter((r) => ids.has(r.challengeId)).sort((a, b) => b.ts - a.ts).slice(0, 40).map((r) => ({ type: r.type, ts: r.ts, rule: r.data.rule || null, ...label.get(r.challengeId) })),
		orders: (snap.orders || []).filter((o) => o.wallet === t.wallet).sort((a, b) => b.createdAt - a.createdAt).slice(0, 40).map((o) => ({ id: o.id, tier: o.tier, status: o.status, amountUsd: o.amountUsd, quantity: o.quantity, discountCode: o.discountCode, createdAt: o.createdAt })),
		payouts: (snap.payouts || []).filter((p) => p.wallet === t.wallet).sort((a, b) => b.createdAt - a.createdAt).map((p) => ({ id: p.id, status: p.status, amountUsd: p.amountUsd, createdAt: p.createdAt })),
	};
}

/** All positions open right now on paid accounts, the largest first. */
let posCache = null;
async function openPositions() {
	if (posCache && Date.now() - posCache.at < 10_000) return posCache.v;
	const r = await api.accounts({ scope: "live", sort: "openPositions", dir: "desc", pageSize: "100" });
	if (!r) return null;
	const snap = await snapshot(), owner = new Map((snap.challenges || []).map((c) => [c.id, c]));
	const open = r.accounts.filter((a) => a.openPositions > 0);
	const details = await inChunks(open.slice(0, 60), 6, (a) => api.account(a.id));
	const rows = details.flatMap((d, i) => {
		const c = owner.get(open[i].id) || {};
		return ((d && d.positions) || []).map((p) => ({ traderId: c.wallet ? traderId(c.wallet) : null, wallet: open[i].wallet, accountId: open[i].id, knight: c.knight, tier: open[i].tier, stage: open[i].stage, equity: open[i].equity, drawdownUsedPct: open[i].drawdownUsedPct, dailyUsedPct: open[i].dailyUsedPct,
			symbol: p.symbol, side: p.side, size: p.size, entryPrice: p.entryPrice, markPrice: p.markPrice, notional: p.notional, unrealizedPnl: p.unrealizedPnl, leverage: p.leverage, ...positionExtras(p, d.openOrders, d.risk.bufferRemaining) }));
	}).sort((a, b) => Math.abs(b.notional) - Math.abs(a.notional));
	const v = { rows, accounts: open.length, shownAccounts: Math.min(60, open.length), missing: details.filter((d) => !d).length };
	posCache = { at: Date.now(), v };
	return v;
}

const signed = (v) => `${v >= 0 ? "+" : "-"}${usd(Math.abs(v))}`;
const agoText = (ts) => { if (!ts) return "never"; const s = (Date.now() - ts) / 1000; return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 129600 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86400)}d ago`; };
const price = (v) => Number(Number(v).toPrecision(6)).toLocaleString("en-US", { maximumFractionDigits: 8 });
const traderName = (t) => esc(t.names[0] || shortWallet(t.wallet));
const money = (v) => `$${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const plus = (v) => `${v < 0 ? "-" : "+"}${money(v)}`;
const plusPct = (v) => `${v < 0 ? "-" : "+"}${Math.abs(v * 100).toFixed(2)}%`;
const bar = (v) => { const n = Math.max(0, Math.min(10, Math.round((v || 0) * 10))); return "█".repeat(n) + "░".repeat(10 - n); };
const RULER = "─".repeat(30);
const mono = (lines) => `<pre>${esc(lines.filter(Boolean).join("\n"))}</pre>`;
/** One position as the terminal's row, turned on its side to fit a phone. */
const posBlock = (p) => [
	cols(`${p.symbol}-PERP`, `${p.side.toUpperCase()} ${Number(p.leverage || 0).toFixed(1)}x`),
	cols("PnL", `${plus(p.unrealizedPnl)} ${plusPct(p.pnlPct)}`),
	cols("Size", `${Number(Math.abs(p.size).toPrecision(5))} = ${usd(Math.abs(p.notional))}`),
	cols("Entry", price(p.entryPrice)), cols("Mark", price(p.markPrice)),
	cols("TP / SL", `${p.tp ? price(p.tp) : "none"} / ${p.sl ? price(p.sl) : "none"}`),
	p.failPrice && cols("Account fails at", price(p.failPrice)),
];
const orderRow = (o) => cols(`${o.side.toUpperCase()} ${o.symbol} ${o.type}`, o.limitPrice || o.triggerPrice ? price(o.limitPrice || o.triggerPrice) : "market");
const shortTime = (ts) => new Date(ts).toLocaleString("en-GB", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).replace(",", "");
const tradeRow = (f) => [cols(`${shortTime(f.ts)} ${f.side.toUpperCase()} ${f.symbol}`, f.closedSize > 0 ? plus(f.realizedPnl) : "open"), cols(`  ${usd(f.notional)} @ ${price(f.price)}`, f.forced ? "forced" : "")];
const fillLine = (f) => `${f.side === "buy" ? "🟢" : "🔴"} ${esc(f.side)} ${esc(f.symbol)} ${usd(f.notional)} @ ${price(f.price)}${f.closedSize > 0 ? ` · closed ${signed(f.realizedPnl)}` : ""}${f.forced ? " · forced" : ""}`;

async function tradersText() {
	const rows = sortTraders((await traders()).filter((t) => t.accounts || t.demos), "active").slice(0, 15);
	if (!rows.length) return "No traders yet.";
	return `<b>⚔️ TRADERS</b> (last to trade first)\n${rows.map((t) => `• <b>${traderName(t)}</b> · ${t.live} live${t.funded ? " 🏆" : ""}${!t.accounts ? " · demo only" : ` · ${n0(t.trades)} trades · ${signed(t.realizedUsd)}`} · ${agoText(t.lastTradeAt)} /t_${t.id}`).join("\n")}\n\nFind anyone: /t &lt;name or part of the wallet&gt;`;
}
async function traderText(text) {
	if (!text) return "Usage: /t &lt;name, part of the wallet, or id&gt;. List: /traders";
	const found = findTraders(await traders(), text);
	if (!found.length) return "No such trader.";
	if (found.length > 1) return `${found.length} match:\n${sortTraders(found, "active").slice(0, 15).map((t) => `• ${traderName(t)} · ${esc(shortWallet(t.wallet))} /t_${t.id}`).join("\n")}`;
	const d = await traderDetail(found[0].id), t = d.trader, out = [];
	out.push(`<b>⚔️ ${traderName(t)}</b> · ${esc(shortWallet(t.wallet))}\nLast trade ${agoText(t.lastTradeAt)}`);
	for (const a of d.liveAccounts.slice(0, 5)) {
		const x = a.detail, name = `<b>${esc(tierName(a.tier))} ${a.tier === "demo" ? "account" : a.stage === "funded" ? "funded" : "challenge"}</b>`;
		if (!x) { out.push(`${name}\nData unavailable`); continue; }
		const s = x.account, r = x.risk, pnl = s.equity - s.startBalance;
		out.push(`${name}\n${mono([
			cols("Equity", money(s.equity)), cols("PnL", `${plus(pnl)} ${plusPct(s.pnlPct)}`), RULER,
			cols(`Day loss ${bar(s.dailyUsedPct)}`, pct(s.dailyUsedPct)), cols(`Max loss ${bar(s.drawdownUsedPct)}`, pct(s.drawdownUsedPct)),
			s.targetProgressPct != null && cols(`Target   ${bar(s.targetProgressPct)}`, pct(s.targetProgressPct)),
			cols("Left before it fails", money(r.bufferRemaining)),
		])}`);
		out.push(x.positions.length ? `Positions (${x.positions.length})\n${mono(x.positions.slice(0, 6).flatMap((p, k) => (k ? [RULER, ...posBlock(p)] : posBlock(p))))}` : "No open positions");
		if (x.openOrders.length) out.push(`Open orders (${x.openOrders.length})\n${mono(x.openOrders.slice(0, 8).map(orderRow))}`);
	}
	if (d.flags.length) out.splice(1, 0, d.flags.slice(0, 5).map((f) => `${FLAG[f.severity]} ${esc(f.text)}`).join("\n"));
	if (!d.liveAccounts.length) out.push("No live accounts");
	if (d.landing) out.push(`🏠 Landing, ${agoText(d.landing.lastAt)}${d.landing.visits > 1 ? `, ${d.landing.visits} visits` : ""}\n${progressHtml(d.landing)}`);
	if (d.fills.length) out.push(`Last trades\n${mono(d.fills.slice(0, 6).flatMap(tradeRow))}`);
	out.push(`All time\n${mono([
		cols("Trades", n0(t.trades)), cols("Win rate", pct(t.winRate)), cols("Realized", plus(t.realizedUsd)), cols("Volume", big(t.volumeUsd)), RULER,
		cols("Accounts", `${t.live} live, ${t.passed} won, ${t.failed} lost`), cols("Paid us / we paid", `${usd(t.spentUsd)} / ${usd(t.paidOutUsd)}`),
	])}`);
	out.push((state.watch[t.id] || []).length ? `👁 Watched. Stop: /unwatch_${t.id}` : `Get every trade as a message: /watch_${t.id}`);
	return out.join("\n\n");
}
async function positionsText() {
	const r = await openPositions();
	if (!r) return "Admin API unavailable (needs GARUDA_ADMIN_TOKEN).";
	const pnl = r.rows.reduce((a, p) => a + p.unrealizedPnl, 0);
	const head = `<b>📌 OPEN POSITIONS</b>\n${mono([cols("Positions", r.rows.length), cols("Total size", big(r.rows.reduce((a, p) => a + Math.abs(p.notional), 0))), cols("Total PnL", plus(pnl))])}`;
	const rows = r.rows.slice(0, 12).map((p) => `<b>${esc(p.knight || p.wallet || "")}</b> · ${esc(tierName(p.tier))}${p.stage === "funded" ? " funded" : ""}${p.traderId ? ` /t_${p.traderId}` : ""}\n${mono(posBlock(p))}`);
	return [head, ...(rows.length ? rows : ["Nobody holds a position."]), r.rows.length > 12 && `${r.rows.length - 12} more in the dashboard.`, r.missing && `${r.missing} accounts did not answer.`].filter(Boolean).join("\n\n");
}
async function watchText(chat, id, on) {
	const t = (await traders()).find((x) => x.id === id);
	if (!t) return "No such trader. List: /traders";
	const chats = new Set(state.watch[id] || []);
	if (on) chats.add(chat); else chats.delete(chat);
	if (chats.size) state.watch[id] = [...chats]; else delete state.watch[id];
	if (!state.fillCursor) state.fillCursor = Date.now();
	save();
	return on ? `👁 Watching ${traderName(t)}. Every trade comes here. Stop: /unwatch_${id}` : `Stopped watching ${traderName(t)}.`;
}
/** Tells whoever watches a trader about each new fill. */
async function scanWatched() {
	const ids = Object.keys(state.watch);
	if (!db || !ids.length) { state.fillCursor = Date.now(); return; }
	const from = state.fillCursor || Date.now(), snap = await snapshot(), of = new Map();
	for (const c of snap.challenges || []) if (c.wallet) { const id = traderId(c.wallet); if (state.watch[id]) of.set(c.id, { id, c }); }
	const next = Date.now();
	const fills = await readFills(db, [...of.keys()], from - 60_000, 200);
	if (!fills) return; // the database did not answer: the same window is read again next time
	for (const f of fills.reverse()) {
		if (f.ts < state.fillCursor - 60_000 || seen(`f:${f.challengeId}:${f.seq}`, f.ts)) continue;
		const { id, c } = of.get(f.challengeId);
		for (const chat of state.watch[id]) if (!state.muted.includes(chat)) await sendTo(chat, `👁 <b>${esc(c.knight || shortWallet(c.wallet))}</b> · ${esc(tierName(c.tier))}${c.stage === "funded" ? " funded" : ""}\n${fillLine(f)}\n/t_${id}`);
	}
	state.fillCursor = next;
	save();
}

// ------------------------------------------------------------------ hedging and linked accounts (found by the API)
const FLAG = { high: "🚨", medium: "⚠️", low: "🔗" };
let flagCache = null;
async function flags() {
	if (flagCache && Date.now() - flagCache.at < 60_000) return flagCache.v;
	const r = await api.integrity(), v = r && Array.isArray(r.findings) ? r.findings : null;
	if (v) flagCache = { at: Date.now(), v };
	return v;
}
const flagLine = (f) => `${FLAG[f.severity] || "•"} ${esc(f.text)}\n${agoText(f.lastAt)}${f.wallets.map((w) => ` · /t_${traderId(w)}`).join("")}`;
async function flagsText() {
	const v = await flags();
	if (!v) return "The check is unavailable right now.";
	const real = v.filter((f) => f.severity !== "low"), hints = v.length - real.length;
	return `<b>🕵️ SUSPICIOUS TRADING</b> · 45 days\n\n${real.slice(0, 20).map(flagLine).join("\n\n") || "Nothing found."}${hints ? `\n\n🔗 ${hints} pairs of wallets share a network. That alone proves nothing.` : ""}\n\nPayouts of these accounts wait for your approval. Hedges on other firms cannot be seen from here.`;
}
async function scanFlags() {
	const v = await flags();
	if (!v) return;
	const first = !state.flagsSeen; // the first run learns what is already there, without a burst of messages
	for (const f of v.filter((x) => x.severity === "high")) {
		const known = seen(`flag:${f.key}`, Date.now());
		state.seen[`flag:${f.key}`] = Date.now(); // stays known while the finding lasts
		if (!known && !first) await alert("risk", `${FLAG.high} <b>Possible hedging</b>\n${flagLine(f)}`);
	}
	state.flagsSeen = true;
	save();
}

async function logText(text) {
	let wallet = null, title = "everyone";
	if (text) {
		const found = findTraders(await traders(), text);
		if (found.length !== 1) return found.length ? "Several people match. Use the id from /traders." : "No such trader.";
		wallet = found[0].wallet; title = found[0].names[0] || shortWallet(wallet);
	}
	const rows = db ? await readActions(db, { wallet, limit: 25 }) : null;
	if (!rows) return "The log is unavailable right now.";
	const who = new Map((await traders()).map((t) => [t.wallet, t]));
	const line = (a) => { const t = a.wallet && who.get(a.wallet); return `${a.ok ? "▫️" : "❌"} ${shortTime(a.ts)} ${wallet ? "" : `<b>${t ? traderName(t) : a.wallet ? esc(shortWallet(a.wallet)) : "guest"}</b> · `}${esc(actionText(a))}${a.ok ? "" : ` · ${esc(a.reason || a.status)}`}`; };
	return `<b>📜 ACTIONS</b> · ${esc(title)}\n\n${rows.map(line).join("\n") || "Nothing recorded yet."}`;
}

async function payoutsText() {
	const snap = await snapshot();
	const open = (snap.payouts || []).filter((p) => OPEN_PAYOUTS.has(p.status)).sort((a, b) => a.createdAt - b.createdAt);
	const recent = (snap.payouts || []).filter((p) => !OPEN_PAYOUTS.has(p.status)).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 8);
	const row = (p) => `• ${esc(p.status)} · <b>${usd(p.amountUsd)}</b> (sweep ${usd(p.sweepUsd)}) · <code>${esc(p.challengeId.slice(0, 10))}</code> · ${esc(shortWallet(p.wallet))}${p.lastError ? ` · ${esc(p.lastError.slice(0, 50))}` : ""}`;
	return [`<b>💸 PAYOUTS</b>`, `Open (${open.length}):\n${open.map(row).join("\n") || "—"}`, `Recent:\n${recent.map(row).join("\n") || "—"}`, `Approve or reject in the site admin (${SITE}/admin). The bot is read-only.`].join("\n\n");
}

async function refsText() {
	const r = await api.referrals();
	if (!r) return "Admin API unavailable.";
	const rates = (r.rates || []).slice(0, 15).map((x) => `• ${esc(x.code || "—")} · ${(x.rateBps / 100).toFixed(1)}% · ${esc(shortWallet(x.wallet))}`);
	return `<b>🤝 REFERRALS</b>\nStandard rate: ${((r.standardRateBps || 0) / 100).toFixed(1)}%\nAffiliates:\n${rates.join("\n") || "—"}`;
}

async function healthText() {
	const hl = await healthLine();
	const [ov, fl, launch] = await Promise.all([api.overview(), api.fundedLive(), api.launch()]);
	const L = ["<b>⚙️ SYSTEM</b>", hl.text];
	if (hl.h && hl.h.ok) L.push(`storage ${esc(hl.h.storage)} · market ${esc(hl.h.marketData || hl.h.market)} · chain ${esc(typeof hl.h.chain === "string" ? hl.h.chain : hl.h.chain ? hl.h.chain.cluster : "?")} · early ${esc(hl.h.early)} · auth ${hl.h.privyAuth ? "Privy" : "wallet"}`);
	if (hl.m) L.push(`worker: ${n0(hl.m.liveChallenges)} live · ${n0(hl.m.breachesCaught)} breaches caught · ${n0(hl.m.errors)} errors · symbols ${esc((hl.m.watchedSymbols || []).join(","))}`);
	if (fl) L.push(`Funded live routing: ${esc(fl.mode)}${fl.halted ? " ⛔ HALTED" : ""} · daily PnL ${usd(fl.dailyPnlUsd)} · exposure ${big(fl.exposureUsd)}`);
	if (launch && launch.squire) { const s = launch.squire; L.push(`Squire sale: ${esc(s.state)} · sold ${s.sold}/${s.cap} · claimed ${s.claimed}${s.checkout ? " · checkout on" : ""}`); }
	if (ov && ov.codes) L.push(`Codes: issued ${ov.codes.issued} · claimed ${ov.codes.claimed} · unused ${ov.codes.unused}`);
	return L.join("\n\n");
}

const HELP = [
	"<b>🦅 GARUDA ADMIN BOT</b>",
	"/stats [day|week|month|all] — summary (default 24h)",
	"/today /week /month /all — same, shortcut",
	"/money — revenue by day and tier, codes, refunds owed",
	"/funnel — 30-day funnel: traffic → wallet → challenge → funded → payout",
	"/paths [week|month] — where visitors go, stop, click and drop off",
	"/landing [week|month] [pc|phone] — how far people scroll the home page, and where they leave",
	"/risk — live accounts closest to breach · /accounts — top PnL",
	"/traders — everyone, last to trade first · /positions — all open positions",
	"/t &lt;name or wallet&gt; — one trader: accounts, positions, orders, trades",
	"/watch_id · /unwatch_id — a message on every trade of one person",
	"/a &lt;id&gt; — one account",
	"/log [name] — what people did: orders, sign-ins, purchases, refusals",
	"/suspicious — hedging, copied trades and linked accounts",
	"/payouts — open and recent payouts",
	"/codes — challenge codes: list, create, revoke · /code free, /code 10usd, /code 25% 5",
	"/refs — referrals · /health — API, feed and routing status",
	"/dash — dashboard (Mini App) · /mute /unmute — alerts",
	`Daily digest at ${DIGEST_HOUR}:00 (${TZ}). Every purchase is posted here instantly.`,
].join("\n");

// ------------------------------------------------------------------ alerts
const LOOKBACK = 10 * 60_000; // rows can land a little after their timestamp; dedupe by key
function seen(key, ts) { if (state.seen[key]) return true; state.seen[key] = ts || Date.now(); return false; }
function pushFeed(kind, text, ts) { state.feed.unshift({ ts: ts || Date.now(), kind, text: text.replace(/<[^>]+>/g, "") }); state.feed.length = Math.min(state.feed.length, 200); }
async function alert(kind, text, extra, ts) { pushFeed(kind, text, ts); await broadcast(text, extra); }

async function scanAlerts() {
	if (!db) return;
	const now = Date.now();
	if (!state.cursor) { state.cursor = now; save(); return; } // first run: start from now, do not replay history
	const from = state.cursor - LOOKBACK;
	const [orders, risk, payouts, claims, waitlist, wallets] = await Promise.all([readOrders(db, from), readRiskEvents(db, from), readPayouts(db), readClaims(db, from), readWaitlist(db, from), readWallets(db)]);
	const challenges = await readChallenges(db);
	const byId = new Map((challenges || []).map((c) => [c.id, c]));
	const acct = (c) => (c ? `${esc(tierName(c.tier))} ${big(c.startingBalance)}${c.knight ? ` · ${esc(c.knight)}` : ""} · ${esc(shortWallet(c.wallet))}` : "?");

	let todayRev = null;
	const revenueToday = async () => {
		if (todayRev != null) return todayRev;
		const t0 = startOfTodayTs(now), rows = (await readOrders(db, t0)) || [];
		const paid = rows.filter((o) => REVENUE_STATUSES.has(o.status) && o.createdAt >= t0);
		return (todayRev = { usd: paid.reduce((a, o) => a + o.amountUsd, 0), n: paid.reduce((a, o) => a + o.quantity, 0) });
	};
	for (const o of orders || []) {
		if (o.updatedAt < from) continue;
		if ((o.status === "fulfilled" || o.status === "paid") && !seen(`order:${o.id}:sold`, o.updatedAt)) {
			const t = await revenueToday();
			const size = { pixel_knight: 1000, squire: 5000, knight: 10000, paladin: 15000, ascended: 25000 }[o.tier];
			await alert("sale", [
				`🛒 <b>NEW PURCHASE · ${usd(o.amountUsd)}</b>`,
				`${esc(tierName(o.tier))}${size ? ` ${big(size)}` : ""}${o.quantity > 1 ? ` ×${o.quantity}` : ""}${o.kind === "revive" ? " · revive" : ""}`,
				`${o.discountCode ? `code ${esc(o.discountCode)} −${usd(o.discountUsd)} · ` : ""}${o.pointsUsd ? `points −${usd(o.pointsUsd)} · ` : ""}buyer ${esc(shortWallet(o.wallet))}`,
				`Today: <b>${usd(t.usd)}</b> · ${t.n} accounts sold`,
			].join("\n"), null, o.updatedAt);
		}
		if (["refund_pending", "refund_failed", "refund_due"].includes(o.status) && !seen(`order:${o.id}:${o.status}`, o.updatedAt)) {
			await alert("refund", `⚠️ <b>Refund owed</b> (${esc(o.status)}) · ${usd(o.amountUsd)} · ${esc(tierName(o.tier))} · ${esc(shortWallet(o.wallet))}${o.failure ? `\n${esc(o.failure.slice(0, 200))}` : ""}`, null, o.updatedAt);
		}
	}
	for (const e of risk || []) {
		const c = byId.get(e.challengeId);
		if (!c || (c.tier === "demo" && !ALERT_DEMO) || seen(`risk:${e.challengeId}:${e.seq}`, e.ts)) continue;
		if (e.type === "daily_lock") { if (c.stage === "funded") await alert("lock", `🔒 Funded account hit the daily lock (−3%) · ${acct(c)}\nequity ${usd(e.data.equity)} · unlocks 00:00 UTC`, null, e.ts); continue; }
		if (e.type === "pass") await alert("pass", `⚔️ <b>Evaluation passed</b> · ${acct(c)}\nbalance ${usd(e.data.balance ?? e.data.equity)} / target ${usd(e.data.targetEquity)}`, null, e.ts);
		else await alert("breach", `💀 <b>Breach${c.stage === "funded" ? " · FUNDED" : ""}</b> · ${acct(c)}\n${esc(RULE_NAME[e.data.rule] || e.data.rule)}${e.data.alsoBreached ? ` + ${esc(RULE_NAME[e.data.alsoBreached] || e.data.alsoBreached)}` : ""} · equity ${usd(e.data.equity)} ≤ ${usd(e.data.floor)}`, null, e.ts);
	}
	for (const c of challenges || []) {
		if (c.createdAt < from) continue;
		const o = originOf(c);
		if (o === "funded" && !seen(`funded:${c.id}`, c.createdAt)) await alert("funded", `🏆 <b>Funded account opened</b> · ${acct(c)}`, null, c.createdAt);
		if ((o === "code" || o === "revive") && !seen(`open:${c.id}`, c.createdAt)) await alert("open", `🎟 New challenge (${ORIGIN_NAME[o]}) · ${acct(c)}`, null, c.createdAt);
	}
	for (const x of claims || []) {
		if (!x.claim || seen(`claim:${x.id}:${x.claim.status}`, x.claim.claimedAt)) continue;
		await alert("claim", `📝 <b>Funded claim</b> (${esc(x.claim.status)}) · ${esc(tierName(x.tier))}${x.knight ? ` · ${esc(x.knight)}` : ""} · ${esc(shortWallet(x.wallet))}\nReview: ${SITE}/admin`, null, x.claim.claimedAt);
	}
	for (const p of payouts || []) {
		if (p.updatedAt < from) continue;
		if (p.status === "pending_approval" && !seen(`payout:${p.id}:pending`, p.updatedAt)) await alert("payout", `🔔 <b>Payout awaiting approval</b> · ${usd(p.amountUsd)} · <code>${esc(p.challengeId)}</code> · ${esc(shortWallet(p.wallet))}\nApprove: ${SITE}/admin`, null, p.updatedAt);
		if (p.status === "paid" && !seen(`payout:${p.id}:paid`, p.updatedAt)) await alert("payout", `✅ Payout sent · <b>${usd(p.amountUsd)}</b> (firm share ${usd(p.firmShareUsd)}) · ${esc(shortWallet(p.wallet))}`, null, p.updatedAt);
		if (p.status === "failed" && !seen(`payout:${p.id}:failed:${p.lastError || ""}`, p.updatedAt)) await alert("payout", `❌ <b>Payout failed</b> · ${usd(p.amountUsd)} · ${esc(shortWallet(p.wallet))}${p.lastError ? `\n${esc(p.lastError.slice(0, 200))}` : ""}`, null, p.updatedAt);
	}
	const wl = (waitlist || []).filter((w) => Number(w.created_at) >= from);
	for (const w of wl) if (!seen(`wl:${w.tier}:${w.created_at}`, Number(w.created_at))) await alert("waitlist", `📝 Waitlist +1 for ${esc(tierName(w.tier))}`, null, Number(w.created_at));
	if (wallets) {
		const total = wallets.length, mile = MILES.filter((m) => total >= m).pop() || 0;
		if (mile > (state.walletMile || 0)) { if (state.walletMile) await alert("milestone", `🎉 <b>${n0(mile)} wallets</b> have signed in to Garuda`); state.walletMile = mile; }
	}
	const cutoff = now - 3 * DAY;
	for (const [k, ts] of Object.entries(state.seen)) if (ts < cutoff) delete state.seen[k];
	state.cursor = now;
	save();
}

async function watchHealth() {
	const hl = await healthLine();
	const H = state.health;
	if (!hl.h || hl.h.ok !== true) {
		H.down++;
		if (H.down >= 2 && !H.alerted) { H.alerted = true; await alert("health", `🔴 <b>Garuda API is down</b> (${H.down} checks in a row)\n${esc((hl.h && (hl.h.error || hl.h.httpStatus)) || "")}`); }
	} else {
		if (H.alerted) await alert("health", "🟢 Garuda API is back up");
		H.down = 0; H.alerted = false;
		const stale = {};
		for (const [sym, age] of Object.entries((hl.m && hl.m.ageMs) || {})) if (age > 30_000) stale[sym] = age;
		for (const s of (hl.m && hl.m.haltedSymbols) || []) stale[s] = stale[s] || -1;
		const was = Object.keys(H.stale || {}), now = Object.keys(stale);
		const fresh = now.filter((s) => !was.includes(s));
		if (fresh.length) await alert("health", `🟠 <b>Feed stale / halted</b>: ${fresh.map((s) => `${esc(s)} ${stale[s] > 0 ? `${Math.round(stale[s] / 1000)}s` : "halt"}`).join(", ")} — orders on these markets are refused`);
		const back = was.filter((s) => !now.includes(s));
		if (back.length) await alert("health", `🟢 Feed recovered: ${back.map(esc).join(", ")}`);
		H.stale = stale;
		if (hl.h.marketDataReachable === false && !H.marketDown) { H.marketDown = true; await alert("health", "🟠 Phoenix market data is unreachable"); }
		if (hl.h.marketDataReachable !== false && H.marketDown) { H.marketDown = false; await alert("health", "🟢 Phoenix market data is reachable again"); }
	}
	save();
}

async function digest() {
	const key = new Intl.DateTimeFormat("sv-SE", { timeZone: TZ }).format(new Date());
	if (state.lastDigest === key) return;
	state.lastDigest = key; save();
	await broadcast(`☀️ <b>DAILY DIGEST</b>\n\n${await statsText("day")}`, dashKeyboard());
}

// ------------------------------------------------------------------ commands (long polling)
const CMDS = [
	["stats", "Summary: /stats day|week|month|all"], ["today", "Last 24 hours"], ["week", "Last 7 days"], ["month", "Last 30 days"],
	["money", "Revenue, codes and refunds"], ["funnel", "30-day funnel"], ["landing", "Home page: how far people get"], ["risk", "Accounts closest to breach"], ["traders", "All traders"], ["positions", "Open positions now"], ["suspicious", "Hedging and linked accounts"], ["log", "What people did"], ["accounts", "Top PnL"], ["payouts", "Payouts"], ["codes", "Challenge codes: list and create"], ["code", "New code: /code free, 10usd, 25% 5"],
	["health", "API and feed status"], ["refs", "Referrals"], ["dash", "Open the dashboard"], ["mute", "Mute alerts"], ["unmute", "Unmute alerts"], ["help", "Help"],
];
async function runCommand(chat, raw) {
	const [cmd0, ...args] = raw.trim().split(/\s+/);
	const cmd = cmd0.split("@")[0].toLowerCase();
	// /t_<id>, /watch_<id> and /unwatch_<id> are written with an underscore so Telegram makes them tappable
	const link = /^\/(t|watch|unwatch)_([0-9a-f]{8})$/.exec(cmd);
	if (link) return link[1] === "t" ? sendTo(chat, await traderText(link[2]), traderKeyboard(link[2])) : sendTo(chat, await watchText(chat, link[2], link[1] === "watch"));
	switch (cmd) {
		case "/traders": return sendTo(chat, await tradersText(), dashKeyboard("⚔️ Traders in the dashboard", "#traders"));
		case "/positions": case "/pos": return sendTo(chat, await positionsText(), positionsKeyboard());
		case "/t": case "/trader": {
			const hit = findTraders(await traders(), args.join(" "));
			return sendTo(chat, await traderText(args.join(" ")), hit.length === 1 ? traderKeyboard(hit[0].id) : undefined);
		}
		case "/stats": return sendTo(chat, await statsText(args[0] || "day"), dashKeyboard());
		case "/today": case "/day": return sendTo(chat, await statsText("day"));
		case "/week": return sendTo(chat, await statsText("week"));
		case "/month": return sendTo(chat, await statsText("month"));
		case "/all": return sendTo(chat, await statsText("all"));
		case "/money": return sendTo(chat, await moneyText(), dashKeyboard("💰 Revenue charts"));
		case "/funnel": return sendTo(chat, await funnelText());
		case "/paths": return sendTo(chat, await pathsText(args[0] === "month" ? "30d" : "7d"), dashKeyboard("🧭 Open visitor paths", "#paths"));
		case "/landing": { const v = await landingScreen(chat, landingArgs(args)); return sendTo(chat, v.text, v.keys); }
		case "/risk": return sendTo(chat, await accountsText("risk"));
		case "/accounts": case "/top": return sendTo(chat, await accountsText("top"));
		case "/a": return sendTo(chat, await accountText(args[0]));
		case "/payouts": return sendTo(chat, await payoutsText(), dashKeyboard("💸 Payouts in the dashboard", "#payouts"));
		case "/suspicious": case "/flags": return sendTo(chat, await flagsText(), dashKeyboard("⚔️ Traders in the dashboard", "#traders"));
		case "/log": return sendTo(chat, await logText(args.join(" ")), dashKeyboard("📜 Full log", "#log"));
		case "/codes": case "/code": return codes.command(chat, cmd, args);
		case "/refs": return sendTo(chat, await refsText());
		case "/health": return sendTo(chat, await healthText());
		case "/dash": return sendTo(chat, "📊 Garuda dashboard", menuKeyboard(chat));
		case "/mute": state.muted = [...new Set([...state.muted, chat])]; save(); return sendTo(chat, "🔕 Alerts muted for this chat. The digest and commands still work. /unmute to turn them back on.");
		case "/unmute": state.muted = state.muted.filter((c) => c !== chat); save(); return sendTo(chat, "🔔 Alerts on.");
		default: return sendTo(chat, HELP, menuKeyboard(chat));
	}
}
/** A button of the Landing screens: the same message, redrawn. */
async function landingTap(q) {
	const chat = q.message && q.message.chat.id;
	await tg("answerCallbackQuery", { callback_query_id: q.id });
	if (!state.subs.includes(chat)) return;
	const v = await landingScreen(chat, parseLanding(q.data));
	const r = await tg("editMessageText", { chat_id: chat, message_id: q.message.message_id, text: v.text, parse_mode: "HTML", disable_web_page_preview: true, ...v.keys });
	if ((!r || !r.ok) && !/not modified/.test((r && r.description) || "")) await sendTo(chat, v.text, v.keys);
}
/** The Refresh button under a trader or the positions list: the same message with fresh numbers. */
async function refresh(q) {
	const chat = q.message && q.message.chat.id, ok = state.subs.includes(chat), id = /^t_([0-9a-f]{8})$/.exec(q.data || "");
	await tg("answerCallbackQuery", { callback_query_id: q.id });
	if (!ok || !(id || q.data === "positions")) return;
	const text = id ? await traderText(id[1]) : await positionsText(), keys = id ? traderKeyboard(id[1]) : positionsKeyboard();
	if (plainLen(text) > 3900) return sendTo(chat, text, keys); // too long for one message: it was sent in parts, so send it again
	const r = await tg("editMessageText", { chat_id: chat, message_id: q.message.message_id, text: `${text}\n\nUpdated ${new Date().toLocaleTimeString("en-GB", { timeZone: TZ })}`, parse_mode: "HTML", disable_web_page_preview: true, ...keys });
	if (!r || !r.ok) console.log("edit failed:", r && r.description);
}
export async function handleUpdate(u) {
	state.offset = u.update_id + 1;
	const q = u.callback_query;
	if (q) return (String(q.data).startsWith("c:") ? codes.tap(q) : String(q.data).startsWith("l:") ? landingTap(q) : refresh(q)).catch((e) => console.log("button failed", e && e.message));
	const m = u.message;
	if (!m || !m.text) return;
	const chat = m.chat.id, text = m.text.trim();
	try {
		if (text.startsWith("/start")) {
			const arg = text.split(/\s+/)[1] || "";
			if (ALLOW.has(chat) || (CODE && arg === CODE)) {
				if (!state.subs.includes(chat)) state.subs.push(chat);
				save();
				await sendTo(chat, `✅ Subscribed to Garuda alerts. Every purchase will be posted here.\n\n${HELP}`, menuKeyboard(chat));
				await menuButton(chat);
			} else if (!state.subs.includes(chat)) await tg("sendMessage", { chat_id: chat, text: `🦅 Garuda admin bot is private. Send /start <access code>.\n(your chat id: ${chat})` });
			else await sendTo(chat, HELP, menuKeyboard(chat));
		} else if (!state.subs.includes(chat)) await tg("sendMessage", { chat_id: chat, text: "Send /start <access code> first." });
		else if (text.startsWith("/")) { codes.forget(chat); await runCommand(chat, text); }
		else if (!(await codes.typed(chat, text))) await runCommand(chat, text);
	} catch (err) { console.log("cmd failed", text, err && err.message); }
}
async function poll() {
	const r = await tg("getUpdates", { offset: state.offset, timeout: 25, allowed_updates: ["message", "callback_query"] });
	for (const u of (r && r.result) || []) await handleUpdate(u);
	save();
	setTimeout(poll, r && r.ok ? 0 : 5000);
}
async function menuButton(chat) {
	if (!(chat > 0) || DRY) return;
	const r = await tg("setChatMenuButton", { chat_id: chat, menu_button: { type: "web_app", text: "Dashboard", web_app: { url: DASH_URL } } });
	console.log("menu button", chat, r && r.ok ? "ok" : r && r.description);
}

// ------------------------------------------------------------------ Mini App dashboard (nginx /tgdash/ -> 127.0.0.1:DASH_PORT)
// GET / -> dashboard.html, /assets/* -> brand fonts and logo; GET /api/* needs header X-Tg-Init = Telegram.WebApp.initData
// (HMAC with the bot token), and the Telegram user must be subscribed (/start with the code) or in ALLOW.
export function verifyInitData(init, token, nowSec = Date.now() / 1000) {
	if (!init || init.length > 8192 || !token) return null;
	const p = new URLSearchParams(init), hash = p.get("hash");
	if (!hash || !/^[0-9a-f]{64}$/.test(hash)) return null;
	p.delete("hash");
	const dcs = [...p.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("\n");
	const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
	const h = crypto.createHmac("sha256", secret).update(dcs).digest();
	if (!crypto.timingSafeEqual(h, Buffer.from(hash, "hex"))) return null;
	const age = nowSec - Number(p.get("auth_date") || 0);
	if (!(age < 86_400 && age > -300)) return null;
	try { return JSON.parse(p.get("user") || "null"); } catch { return null; }
}
const allowed = (id) => ALLOW.has(Number(id)) || state.subs.includes(Number(id));

async function summaryJSON(period, days) {
	if (!PERIODS.hasOwnProperty(period)) period = "day";
	const span = [30, 90, 365].includes(Number(days)) ? Number(days) : 30;
	const now = Date.now(), snap = await snapshot();
	const { cur, prev, since } = windows(snap, period, now);
	const [traders, stats, overview, hl] = await Promise.all([db ? readActiveTraders(db, since) : null, api.stats(), api.overview(), healthLine()]);
	return {
		generatedAt: now, tz: TZ, period, days: span, cur, prev, live: liveStats(snap), traders,
		series: dailySeries(snap, { now, days: span, tz: TZ }),
		breakdowns: breakdowns(snap, { tz: TZ }),
		apiStats: stats, overview, health: { text: hl.text.replace(/<[^>]+>/g, ""), ok: Boolean(hl.h && hl.h.ok), metrics: hl.m ? { latencyMs: hl.m.latencyMs, ageMs: hl.m.ageMs, haltedSymbols: hl.m.haltedSymbols, liveChallenges: hl.m.liveChallenges } : null },
		feed: state.feed.slice(0, 80), sources: { db: Boolean(db), admin: api.hasAdmin },
	};
}
async function payoutsJSON() {
	const snap = await snapshot();
	const rows = (snap.payouts || []).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 100).map((p) => ({ ...p, wallet: shortWallet(p.wallet), open: OPEN_PAYOUTS.has(p.status) }));
	const refunds = (snap.orders || []).filter((o) => ["refund_pending", "refund_failed", "refund_due"].includes(o.status)).map((o) => ({ id: o.id, status: o.status, amountUsd: o.amountUsd, tier: o.tier, wallet: shortWallet(o.wallet), failure: o.failure, updatedAt: o.updatedAt }));
	const sales = (snap.orders || []).filter((o) => REVENUE_STATUSES.has(o.status)).sort((a, b) => b.createdAt - a.createdAt).slice(0, 60).map((o) => ({ id: o.id, tier: o.tier, kind: o.kind, amountUsd: o.amountUsd, quantity: o.quantity, discountCode: o.discountCode, wallet: shortWallet(o.wallet), createdAt: o.createdAt }));
	return { rows, refunds, sales };
}

const ASSETS = { "/assets/GeistPixel-Circle.woff2": "font/woff2", "/assets/Inter-400.woff2": "font/woff2", "/assets/Inter-600.woff2": "font/woff2", "/assets/logo-white.svg": "image/svg+xml" };
const hits = {};
function dashServer() {
	const page = path.join(DIR, "dashboard.html");
	const srv = http.createServer(async (req, res) => {
		const out = (code, type, body, extra) => { res.writeHead(code, { "Content-Type": type, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", ...(extra || {}) }); res.end(body); };
		try {
			const u = new URL(req.url, "http://x"), ip = String(req.headers["x-real-ip"] || req.socket.remoteAddress);
			const m = Math.floor(Date.now() / 60_000);
			if (!hits[ip] || hits[ip].m !== m) hits[ip] = { m, n: 0 };
			if (++hits[ip].n > 150) return out(429, "text/plain", "slow down");
			if (req.method !== "GET" && req.method !== "HEAD") return out(405, "text/plain", "method");
			if (u.pathname === "/" || u.pathname === "/index.html") {
				return out(200, "text/html; charset=utf-8", fs.readFileSync(page), { "Cache-Control": "no-cache",
					"Content-Security-Policy": "default-src 'self'; script-src 'self' 'unsafe-inline' https://telegram.org; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'" });
			}
			if (ASSETS[u.pathname]) return out(200, ASSETS[u.pathname], fs.readFileSync(path.join(DIR, u.pathname)), { "Cache-Control": "public, max-age=604800" });
			if (u.pathname === "/health") return out(200, "text/plain", "ok");
			if (u.pathname.startsWith("/api/")) {
				const user = verifyInitData(String(req.headers["x-tg-init"] || ""), TOKEN);
				if (!user) return out(401, "application/json", JSON.stringify({ error: "unauthorized" }));
				if (!allowed(user.id)) return out(403, "application/json", JSON.stringify({ error: "forbidden" }));
				const sp = u.searchParams, json = (o) => out(o ? 200 : 404, "application/json; charset=utf-8", JSON.stringify(o || { error: "not found" }));
				if (u.pathname === "/api/summary") return json(await summaryJSON(String(sp.get("period") || "day"), sp.get("days")));
				if (u.pathname === "/api/payouts") return json(await payoutsJSON());
				if (u.pathname === "/api/traffic") return json(await api.traffic(String(sp.get("range") || "7d")));
				if (u.pathname === "/api/journeys") return json(await api.journeys(String(sp.get("range") || "7d")));
				if (u.pathname === "/api/landing") return json(await api.landing(String(sp.get("range") || "7d"), String(sp.get("layout") || "all")));
				if (u.pathname === "/api/accounts") {
					const q = { scope: sp.get("scope") === "all" ? "all" : "live", sort: String(sp.get("sort") || "drawdownUsedPct").replace(/[^a-zA-Z]/g, ""), dir: sp.get("dir") === "asc" ? "asc" : "desc", pageSize: "50", page: String(Math.max(1, Number(sp.get("page")) || 1)) };
					for (const k of ["stage", "status", "tier"]) if (sp.get(k)) q[k] = String(sp.get(k)).replace(/[^a-z_]/g, "");
					return json(await api.accounts(q));
				}
				if (u.pathname === "/api/traders") {
					const found = sp.get("q") ? findTraders(await traders(), sp.get("q")) : await traders();
					const rows = sortTraders(found, String(sp.get("sort") || "active"));
					return json({ total: rows.length, rows: rows.slice(0, 100).map((t) => ({ ...t, wallet: shortWallet(t.wallet), watching: (state.watch[t.id] || []).includes(user.id) })) });
				}
				if (u.pathname === "/api/trader") { const id = String(sp.get("id") || ""); const d = /^[0-9a-f]{8}$/.test(id) ? await traderDetail(id) : null; return json(d && { ...d, watching: (state.watch[id] || []).includes(user.id) }); }
				if (u.pathname === "/api/actions") {
					const rows = db ? await readActions(db, { before: Number(sp.get("before")) || undefined, limit: 50 }) : null, who = new Map((await traders()).map((t) => [t.wallet, t]));
					return json(rows && { rows: rows.map((a) => { const t = a.wallet && who.get(a.wallet); return { ts: a.ts, ok: a.ok, text: actionText(a), reason: a.ok ? null : a.reason || String(a.status), who: t ? t.names[0] || shortWallet(t.wallet) : a.wallet ? shortWallet(a.wallet) : "guest", traderId: t ? t.id : null }; }) });
				}
				if (u.pathname === "/api/positions") return json(await openPositions());
				if (u.pathname === "/api/account") { const id = String(sp.get("id") || ""); return json(/^[\w:-]{3,80}$/.test(id) ? await api.account(id) : null); }
				return json(null);
			}
			out(404, "text/plain", "not found");
		} catch (e) { console.log("dash", e.message); out(500, "application/json", JSON.stringify({ error: "server" })); }
	});
	srv.on("error", (e) => console.log("dash server", e.message));
	srv.listen(DASH_PORT, env.DASH_HOST || "127.0.0.1", () => console.log(`dash on ${env.DASH_HOST || "127.0.0.1"}:${DASH_PORT}`));
	return srv;
}
setInterval(() => { for (const k of Object.keys(hits)) delete hits[k]; }, 3_600_000).unref();

// ------------------------------------------------------------------ main
const SELF = fileURLToPath(import.meta.url);
// pm2 runs scripts through its own wrapper (argv[1] is pm2's container), so also accept pm2's pm_exec_path
const isMain = [process.argv[1], process.env.pm_exec_path].some((p) => p && path.resolve(p) === SELF);
if (isMain) {
	if (process.argv.includes("--now")) {
		const i = process.argv.indexOf("--now"), cmd = process.argv[i + 1] || "stats", rest = process.argv.slice(i + 2).join(" ");
		await runCommand(0, `/${cmd} ${rest}`);
		if (db) await db.end();
		process.exit(0);
	}
	if (process.argv.includes("--json")) { console.log(JSON.stringify(await summaryJSON(process.argv[process.argv.indexOf("--json") + 1] || "day"), null, 1)); process.exit(0); }
	if (!TOKEN) { console.log("TG_BOT_TOKEN missing (packages/tgbot/.env)"); process.exit(1); }
	if (!CODE && !ALLOW.size) console.log("warning: neither START_CODE nor ALLOW is set: nobody can subscribe");
	const me = await tg("getMe");
	console.log("telegram:", me && me.ok ? `@${me.result.username}` : me && me.description);
	await tg("setMyCommands", { commands: CMDS.map(([command, description]) => ({ command, description })) });
	await tg("setMyDescription", { description: "Private admin bot for Garuda: purchases, payouts, risk and analytics." });
	poll();
	dashServer();
	const safe = (name, fn) => () => fn().catch((e) => console.log(name, e && e.message));
	setInterval(safe("alerts", scanAlerts), 30_000); safe("alerts", scanAlerts)();
	setInterval(safe("watch", scanWatched), 15_000);
	setInterval(safe("flags", scanFlags), 120_000); safe("flags", scanFlags)();
	setInterval(safe("health", watchHealth), 60_000); safe("health", watchHealth)();
	setInterval(() => {
		const hour = Number(new Date().toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }));
		if (hour === DIGEST_HOUR) safe("digest", digest)();
	}, 60_000);
	for (const c of new Set([...ALLOW, ...state.subs])) await menuButton(c);
	console.log(`garuda tgbot up | api ${api.root} admin ${api.hasAdmin ? "on" : "OFF"} | db ${db ? "on" : "OFF"} | tz ${TZ}`);
}
