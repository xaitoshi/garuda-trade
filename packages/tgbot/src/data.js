// Data layer of the Garuda admin bot: config, the admin API (aggregates the API already computes) and read-only SQL
// (revenue, outcomes, payouts and the event streams behind the alerts). Every reader returns null on failure so one
// missing table or a down API blanks one block instead of killing a report.
import crypto from "node:crypto";
import fs from "node:fs";
import pg from "pg";

export const DAY = 86_400_000;
export const PERIODS = { day: 1, week: 7, month: 30, all: null };
export const PERIOD_LABEL = { day: "24h", week: "7 days", month: "30 days", all: "all time" };

/** KEY=value files, first file wins per key (process.env beats all of them; the caller merges). */
export function loadEnvFiles(files) {
	const out = {};
	for (const f of files) {
		let text;
		try { text = fs.readFileSync(f, "utf8"); } catch { continue; }
		for (const line of text.split(/\r?\n/)) {
			const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
			if (!m || m[1] in out) continue;
			let v = m[2].trim();
			if (/^(["']).*\1$/.test(v)) v = v.slice(1, -1);
			out[m[1]] = v;
		}
	}
	return out;
}

// ------------------------------------------------------------------ admin API (bearer token never leaves this process)
export function makeApi(base, adminToken) {
	const root = String(base || "http://127.0.0.1:4500").replace(/\/+$/, "");
	async function get(p, admin) {
		if (admin && !adminToken) return null;
		try {
			const r = await fetch(root + p, { headers: admin ? { authorization: `Bearer ${adminToken}` } : {}, signal: AbortSignal.timeout(15_000) });
			if (!r.ok) return admin ? null : { ok: false, httpStatus: r.status };
			return await r.json();
		} catch (e) {
			return admin ? null : { ok: false, error: String((e && e.message) || e) };
		}
	}
	/** Admin call that keeps the reason of a failure: { ok, status, data } or { ok: false, error: no_token | down | no_answer }. */
	async function call(method, p, body) {
		if (!adminToken) return { ok: false, error: "no_token" };
		try {
			const r = await fetch(root + p, { method, headers: { authorization: `Bearer ${adminToken}`, "x-admin-actor": "telegram-bot", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) });
			return { ok: r.ok, status: r.status, data: await r.json().catch(() => null) };
		} catch (e) {
			return { ok: false, error: e?.cause?.code === "ECONNREFUSED" ? "down" : "no_answer" }; // no_answer: the request may have gone through
		}
	}
	return {
		root,
		hasAdmin: Boolean(adminToken),
		codes: () => call("GET", "/admin/claim-codes"),
		createCode: (body) => call("POST", "/admin/claim-codes", body),
		revokeCode: (code) => call("POST", `/admin/claim-codes/${encodeURIComponent(code)}/revoke`, {}),
		health: () => get("/health", false),
		metrics: () => get("/metrics", false),
		stats: () => get("/admin/stats", true),
		overview: () => get("/admin/overview", true),
		traffic: (range = "7d") => get(`/admin/traffic?range=${range === "30d" ? "30d" : "7d"}`, true),
		integrity: () => get("/admin/integrity", true),
		journeys: (range = "7d") => get(`/admin/journeys?range=${range === "30d" ? "30d" : "7d"}`, true),
		landing: (range, layout, trader) => get(`/admin/landing?range=${range === "30d" ? "30d" : "7d"}&layout=${layout === "pc" || layout === "phone" ? layout : "all"}${trader ? `&trader=${encodeURIComponent(trader)}` : ""}`, true),
		launch: () => get("/admin/launch", true),
		referrals: () => get("/admin/referrals", true),
		fundedLive: () => get("/admin/funded-live", true),
		refundsDue: () => get("/admin/orders/refund-due", true),
		payouts: (status) => get(`/admin/payouts${status ? `?status=${encodeURIComponent(status)}` : ""}`, true),
		accounts: (q) => get(`/admin/accounts?${new URLSearchParams(q || {})}`, true),
		account: (id) => get(`/admin/accounts/${encodeURIComponent(id)}`, true),
	};
}

// ------------------------------------------------------------------ read-only SQL
export function makeDb(url) {
	if (!url) return null;
	// default_transaction_read_only: the bot cannot write even by mistake; statement_timeout keeps a slow query off the API's back.
	const pool = new pg.Pool({ connectionString: url, max: 3, idleTimeoutMillis: 30_000, options: "-c default_transaction_read_only=on -c statement_timeout=15000" });
	pool.on("error", (e) => console.log("pg pool", e.message));
	const q = async (sql, params) => {
		try { return (await pool.query(sql, params)).rows; } catch (e) { console.log("sql", e.message.split("\n")[0]); return null; }
	};
	return { q, end: () => pool.end() };
}

const num = (v) => (v == null ? null : Number(v));
const parse = (s) => { if (s && typeof s === "object") return s; try { return JSON.parse(s); } catch { return {}; } };

export async function readOrders(db, sinceMs) {
	const rows = await db.q("SELECT id, kind, status, wallet, data, created_at, updated_at FROM payment_orders WHERE created_at >= $1 OR updated_at >= $1", [sinceMs]);
	return rows && rows.map((r) => {
		const d = parse(r.data);
		return { id: r.id, kind: r.kind, status: r.status, wallet: r.wallet, tier: d.tier, amountUsd: Number(d.amountUsd) || 0, listUsd: Number(d.listUsd) || 0, quantity: Number(d.quantity) || 1,
			discountCode: d.discountCode || null, discountUsd: Number(d.discountUsd) || 0, pointsUsd: Number(d.pointsUsd) || 0, failure: d.failure || null,
			createdAt: num(r.created_at), updatedAt: num(r.updated_at) };
	});
}

export async function readChallenges(db) {
	const rows = await db.q("SELECT id, tier, stage, status, lifecycle, wallet, knight, created_at, breach_at, payment_ref, revive_of, funded_level, starting_balance, balance FROM challenges");
	return rows && rows.map((r) => ({ id: r.id, tier: r.tier, stage: r.stage, status: r.status, lifecycle: r.lifecycle, wallet: r.wallet, knight: r.knight,
		createdAt: num(r.created_at), breachAt: num(r.breach_at), paymentRef: r.payment_ref, reviveOf: r.revive_of, fundedLevel: num(r.funded_level),
		startingBalance: num(r.starting_balance), balance: num(r.balance) }));
}

export async function readRiskEvents(db, sinceMs) {
	const rows = await db.q("SELECT challenge_id, seq, type, ts, data FROM risk_events WHERE type IN ('breach', 'pass', 'daily_lock') AND ts >= $1", [sinceMs]);
	return rows && rows.map((r) => ({ challengeId: r.challenge_id, seq: r.seq, type: r.type, ts: num(r.ts), data: parse(r.data) }));
}

export async function readPayouts(db) {
	const rows = await db.q("SELECT id, challenge_id, wallet, status, data, created_at, updated_at FROM payouts");
	return rows && rows.map((r) => {
		const d = parse(r.data);
		return { id: r.id, challengeId: r.challenge_id, wallet: r.wallet, status: r.status, amountUsd: Number(d.amountUsd) || 0, sweepUsd: Number(d.sweepUsd) || 0,
			firmShareUsd: Number(d.firmShareUsd) || 0, autoApproved: Boolean(d.autoApproved), lastError: d.lastError || null, createdAt: num(r.created_at), updatedAt: num(r.updated_at) };
	});
}

export async function readWallets(db) {
	const rows = await db.q("SELECT wallet, MIN(created_at) AS first, MAX(created_at) AS last, COUNT(*) AS n FROM sessions GROUP BY wallet");
	return rows && rows.map((r) => ({ wallet: r.wallet, firstSeen: num(r.first), lastSeen: num(r.last), sessions: num(r.n) }));
}

export async function readClaims(db, sinceMs) {
	const rows = await db.q("SELECT id, tier, wallet, knight, state->'claim' AS claim FROM challenges WHERE state ? 'claim' AND (state->'claim'->>'claimedAt')::bigint >= $1", [sinceMs]);
	return rows && rows.map((r) => ({ id: r.id, tier: r.tier, wallet: r.wallet, knight: r.knight, claim: parse(r.claim) }));
}

export async function readWaitlist(db, sinceMs) {
	return db.q("SELECT tier, created_at FROM tier_waitlist WHERE created_at >= $1", [sinceMs]);
}

export async function readActiveTraders(db, sinceMs) {
	const rows = await db.q(
		"SELECT c.tier, c.stage, COUNT(DISTINCT f.challenge_id) AS n, COALESCE(SUM(f.notional), 0) AS vol, COALESCE(SUM(f.fee), 0) AS fees FROM fills f JOIN challenges c ON c.id = f.challenge_id WHERE f.ts >= $1 GROUP BY c.tier, c.stage",
		[sinceMs],
	);
	return rows && rows.map((r) => ({ tier: r.tier, stage: r.stage, accounts: num(r.n), volumeUsd: num(r.vol), feesUsd: num(r.fees) }));
}

/** Every fill ever, summed per account. */
export async function readFillStats(db) {
	const rows = await db.q("SELECT challenge_id, COUNT(*) AS n, SUM(notional) AS vol, SUM(fee) AS fees, SUM(realized_pnl) AS pnl, COUNT(*) FILTER (WHERE closed_size > 0) AS closes, COUNT(*) FILTER (WHERE closed_size > 0 AND realized_pnl > 0) AS wins, MAX(ts) AS last FROM fills GROUP BY challenge_id");
	return rows && rows.map((r) => ({ challengeId: r.challenge_id, fills: num(r.n), volumeUsd: num(r.vol), feesUsd: num(r.fees), realizedUsd: num(r.pnl), closes: num(r.closes), wins: num(r.wins), lastAt: num(r.last) }));
}

/** Newest first. `sinceMs` is for the watcher, 0 for a trader's history. */
export async function readFills(db, challengeIds, sinceMs, limit) {
	if (!challengeIds.length) return [];
	const rows = await db.q("SELECT challenge_id, seq, symbol, side, price, size, notional, fee, realized_pnl, closed_size, closed_direction, position_after, forced, ts FROM fills WHERE challenge_id = ANY($1) AND ts >= $2 ORDER BY ts DESC, seq DESC LIMIT $3", [challengeIds, sinceMs, limit]);
	return rows && rows.map((r) => ({ challengeId: r.challenge_id, seq: r.seq, symbol: r.symbol, side: r.side, price: num(r.price), size: num(r.size), notional: num(r.notional), fee: num(r.fee),
		realizedPnl: num(r.realized_pnl), closedSize: num(r.closed_size), closedDirection: r.closed_direction, positionAfter: num(r.position_after), forced: r.forced, ts: num(r.ts) }));
}

/** The action log, newest first. One wallet, or everyone. */
export async function readActions(db, { wallet = null, before = Number.MAX_SAFE_INTEGER, limit = 50 } = {}) {
	const rows = await db.q("SELECT ts, wallet, action, target, ok, status, reason, detail FROM action_log WHERE ts < $1 AND ($2::text IS NULL OR wallet = $2) ORDER BY ts DESC LIMIT $3", [before, wallet, limit]);
	return rows && rows.map((r) => ({ ts: num(r.ts), wallet: r.wallet, action: r.action, target: r.target, ok: r.ok, status: num(r.status), reason: r.reason, detail: r.detail ? parse(r.detail) : null }));
}

const ACTION_NAMES = [
	["POST /challenges/:id/orders", (d) => `${d.reduceOnly ? "Close" : d.side === "sell" ? "Sell" : "Buy"} ${d.size ?? ""} ${d.symbol ?? ""}${d.type && d.type !== "market" ? ` ${d.type} @ ${d.limitPrice ?? d.triggerPrice ?? "?"}` : ""}${d.takeProfit ? ` TP ${d.takeProfit}` : ""}${d.stopLoss ? ` SL ${d.stopLoss}` : ""}`],
	["DELETE /challenges/:id/orders/:orderId", "Cancelled an order"], ["PATCH /challenges/:id/orders/:orderId/bracket", (d) => `Changed TP / SL to ${d.takeProfit ?? "–"} / ${d.stopLoss ?? "–"}`],
	["POST /challenges/:id/positions/:market/reverse", "Reversed a position"], ["POST /challenges/:id/payouts", "Asked for a payout"], ["POST /challenges/:id/claim", "Claimed a funded account"],
	["POST /challenges/:id/revive", "Revived an account"], ["PUT /challenges/:id/listing", (d) => (d.optedOut ? "Hid the account from the leaderboard" : "Showed the account on the leaderboard")],
	["POST /challenges", (d) => (d.tier === "demo" || !d.tier ? "Opened a demo" : `Opened ${d.tier}`)], ["POST /purchases/challenge", (d) => `Started buying ${d.quantity > 1 ? `${d.quantity} × ` : ""}${d.tier ?? ""}`], ["POST /purchases/revive", "Started paying for a revive"], ["POST /purchases/:id/sponsor", "Asked us to cover the network fee"],
	["POST /auth/privy", "Signed in with Google, Discord or email"], ["POST /auth/verify", "Signed in with a wallet"], ["POST /auth/logout", "Signed out"],
	["PUT /account/email", "Saved an email"], ["POST /account/email/dismiss", "Skipped the email question"], ["PUT /account/handle", "Set a public name"], ["POST /account/api-keys", "Created an API key"], ["DELETE /account/api-keys/:id", "Deleted an API key"], ["POST /account/referral/code", "Created an invite link"], ["POST /account/referral/bind", "Joined by invite"],
	["POST /claim/redeem", "Used a free code"], ["POST /claim/prepare", "Started a free claim"], ["POST /claim/submit", "Sent a free claim"], ["POST /waitlist", (d) => `Joined the ${d.tier ?? ""} waitlist`], ["POST /social/posts", "Posted in Social"], ["DELETE /social/posts/:id", "Deleted a post"],
];
/** An action in words. An unknown one shows as its route, so nothing is hidden. */
export function actionText(a) {
	const hit = ACTION_NAMES.find(([k]) => k === a.action), name = hit ? hit[1] : a.action;
	return (typeof name === "function" ? name(a.detail || {}) : name).replace(/\s+/g, " ").trim();
}

// ------------------------------------------------------------------ pure aggregation (tested in test/summary.test.js)
export const REVENUE_STATUSES = new Set(["paid", "fulfilled"]);
export const REFUND_STATUSES = new Set(["refund_pending", "refund_failed", "refund_due", "refunded"]);
export const OPEN_PAYOUTS = new Set(["pending_approval", "approved", "sending", "submitted", "failed"]);
const inc = (o, k, n = 1) => { o[k] = (o[k] || 0) + n; };
const r2 = (x) => Math.round(x * 100) / 100;

export function dayKeyFn(tz) {
	const f = new Intl.DateTimeFormat("sv-SE", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
	return (ts) => f.format(new Date(ts));
}

/** How the account was opened: a paid order, a claim code, a revive, graduation to funded, or demo. */
export function originOf(c) {
	if (c.tier === "demo") return "demo";
	if (c.stage === "funded") return "funded";
	if (c.reviveOf) return "revive";
	if (String(c.paymentRef || "").startsWith("claim:")) return "code";
	return "paid";
}

/** One window [since, until) of the business. Rows are whatever the readers returned (null = unknown). */
export function windowStats({ orders, challenges, risk, payouts, wallets, waitlist, since, until }) {
	const inW = (ts) => ts != null && ts >= since && ts < until;
	const out = {};
	if (orders) {
		const rev = { usd: 0, orders: 0, accounts: 0, byTier: {}, discountUsd: 0, pointsUsd: 0, refunds: { n: 0, usd: 0 } };
		for (const o of orders) {
			if (!inW(o.createdAt)) continue;
			if (REVENUE_STATUSES.has(o.status)) {
				rev.usd += o.amountUsd; rev.orders++; rev.accounts += o.quantity; rev.discountUsd += o.discountUsd; rev.pointsUsd += o.pointsUsd;
				const t = (rev.byTier[o.tier || "?"] ||= { n: 0, usd: 0 }); t.n += o.quantity; t.usd += o.amountUsd;
			} else if (REFUND_STATUSES.has(o.status)) { rev.refunds.n++; rev.refunds.usd += o.amountUsd; }
		}
		rev.usd = r2(rev.usd); rev.refunds.usd = r2(rev.refunds.usd);
		for (const t of Object.values(rev.byTier)) t.usd = r2(t.usd);
		out.revenue = rev;
	}
	if (challenges) {
		const acc = { opened: 0, byOrigin: {}, byTier: {} };
		for (const c of challenges) {
			if (!inW(c.createdAt)) continue;
			const o = originOf(c);
			inc(acc.byOrigin, o);
			if (o !== "demo") { acc.opened++; if (o !== "funded") inc(acc.byTier, c.tier); }
		}
		out.accounts = acc;
	}
	if (risk && challenges) {
		const byId = new Map(challenges.map((c) => [c.id, c]));
		const oc = { passes: 0, breaches: 0, fundedBreaches: 0, byRule: {}, demoPasses: 0, demoBreaches: 0, byTier: {}, dailyLocks: 0, fundedLocks: 0 };
		for (const e of risk) {
			if (!inW(e.ts)) continue;
			const c = byId.get(e.challengeId);
			const demo = !c || c.tier === "demo";
			if (e.type === "daily_lock") { if (!demo) { oc.dailyLocks++; if (c.stage === "funded") oc.fundedLocks++; } continue; }
			if (e.type === "pass") { if (demo) oc.demoPasses++; else { oc.passes++; (oc.byTier[c.tier] ||= { pass: 0, breach: 0 }).pass++; } }
			if (e.type === "breach") {
				if (demo) { oc.demoBreaches++; continue; }
				oc.breaches++; inc(oc.byRule, e.data.rule || "?");
				if (c.stage === "funded") oc.fundedBreaches++;
				else (oc.byTier[c.tier] ||= { pass: 0, breach: 0 }).breach++;
			}
		}
		const decided = oc.passes + (oc.breaches - oc.fundedBreaches);
		oc.passRate = decided ? oc.passes / decided : null;
		out.outcomes = oc;
	}
	if (payouts) {
		const p = { requested: { n: 0, usd: 0 }, paid: { n: 0, usd: 0, firmUsd: 0 }, rejected: 0 };
		for (const x of payouts) {
			if (inW(x.createdAt)) { p.requested.n++; p.requested.usd += x.amountUsd; }
			if (x.status === "paid" && inW(x.updatedAt)) { p.paid.n++; p.paid.usd += x.amountUsd; p.paid.firmUsd += x.firmShareUsd; }
			if (x.status === "rejected" && inW(x.updatedAt)) p.rejected++;
		}
		p.requested.usd = r2(p.requested.usd); p.paid.usd = r2(p.paid.usd); p.paid.firmUsd = r2(p.paid.firmUsd);
		out.payouts = p;
	}
	if (wallets) out.wallets = { new: wallets.filter((w) => inW(w.firstSeen)).length, active: wallets.filter((w) => inW(w.lastSeen)).length, total: wallets.filter((w) => w.firstSeen < until).length };
	if (waitlist) out.waitlist = waitlist.filter((w) => inW(Number(w.created_at))).length;
	if (out.revenue && out.payouts) out.netUsd = r2(out.revenue.usd - out.payouts.paid.usd);
	return out;
}

/** Current state, not a window: what is open right now. */
export function liveStats({ challenges, payouts, orders }) {
	const out = {};
	if (challenges) {
		const live = { evaluation: 0, funded: 0, demo: 0, dormant: 0, byTier: {} };
		for (const c of challenges) {
			if (c.status !== "active" || c.lifecycle === "archived") continue;
			if (c.lifecycle === "dormant") { live.dormant++; continue; }
			if (c.tier === "demo") { live.demo++; continue; }
			live[c.stage === "funded" ? "funded" : "evaluation"]++;
			inc(live.byTier, c.tier);
		}
		live.fundedCapitalUsd = r2(challenges.filter((c) => c.stage === "funded" && c.status === "active" && c.lifecycle !== "archived").reduce((s, c) => s + (c.startingBalance || 0), 0));
		out.live = live;
	}
	if (payouts) {
		const open = payouts.filter((p) => OPEN_PAYOUTS.has(p.status));
		out.openPayouts = { n: open.length, usd: r2(open.reduce((s, p) => s + p.amountUsd, 0)), awaiting: open.filter((p) => p.status === "pending_approval").length, failed: open.filter((p) => p.status === "failed").length };
		const paid = payouts.filter((p) => p.status === "paid");
		out.paidAllTime = { n: paid.length, usd: r2(paid.reduce((s, p) => s + p.amountUsd, 0)) };
	}
	if (orders) out.refundsOwed = orders.filter((o) => o.status === "refund_pending" || o.status === "refund_failed" || o.status === "refund_due").length;
	return out;
}

/** Per-day series for the dashboard charts (last `days` days in tz). */
export function dailySeries({ orders, challenges, risk, wallets, payouts }, { now, days, tz }) {
	const key = dayKeyFn(tz), keys = [];
	for (let i = days - 1; i >= 0; i--) { const k = key(now - i * DAY); if (keys[keys.length - 1] !== k) keys.push(k); }
	const rows = Object.fromEntries(keys.map((k) => [k, { date: k, revenueUsd: 0, sales: 0, byTier: {}, payoutsUsd: 0, newWallets: 0, opened: 0, demo: 0, passes: 0, breaches: 0, locks: 0 }]));
	const at = (ts) => (ts == null ? null : rows[key(ts)]);
	for (const o of orders || []) { const r = at(o.createdAt); if (r && REVENUE_STATUSES.has(o.status)) { r.revenueUsd = r2(r.revenueUsd + o.amountUsd); r.sales += o.quantity; r.byTier[o.tier || "?"] = r2((r.byTier[o.tier || "?"] || 0) + o.amountUsd); } }
	for (const p of payouts || []) { if (p.status !== "paid") continue; const r = at(p.updatedAt); if (r) r.payoutsUsd = r2(r.payoutsUsd + p.amountUsd); }
	for (const w of wallets || []) { const r = at(w.firstSeen); if (r) r.newWallets++; }
	const demoIds = new Set();
	for (const c of challenges || []) {
		if (c.tier === "demo") demoIds.add(c.id);
		const r = at(c.createdAt); if (!r) continue;
		if (c.tier === "demo") r.demo++; else if (c.stage !== "funded") r.opened++;
	}
	for (const e of risk || []) {
		if (demoIds.has(e.challengeId)) continue;
		const r = at(e.ts); if (!r) continue;
		if (e.type === "pass") r.passes++; else if (e.type === "daily_lock") r.locks++; else r.breaches++;
	}
	return keys.map((k) => rows[k]);
}

/** All-time breakdowns for the dashboard: outcomes by tier, sales by hour of day, discount codes, order sizes. */
export function breakdowns({ orders, challenges, risk }, { tz }) {
	const out = { tiers: {}, hours: Array.from({ length: 24 }, () => ({ n: 0, usd: 0 })), codes: {}, aovUsd: null, buyers: 0, repeatBuyers: 0 };
	const hourOf = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", hour12: false });
	const paid = (orders || []).filter((o) => REVENUE_STATUSES.has(o.status));
	const perWallet = {};
	for (const o of paid) {
		const h = Number(hourOf.format(new Date(o.createdAt))) % 24; out.hours[h].n++; out.hours[h].usd = r2(out.hours[h].usd + o.amountUsd);
		if (o.discountCode) { const c = (out.codes[o.discountCode] ||= { n: 0, usd: 0, discountUsd: 0 }); c.n++; c.usd = r2(c.usd + o.amountUsd); c.discountUsd = r2(c.discountUsd + o.discountUsd); }
		perWallet[o.wallet] = (perWallet[o.wallet] || 0) + 1;
	}
	out.aovUsd = paid.length ? r2(paid.reduce((a, o) => a + o.amountUsd, 0) / paid.length) : null;
	out.buyers = Object.keys(perWallet).length; out.repeatBuyers = Object.values(perWallet).filter((n) => n > 1).length;
	const byId = new Map((challenges || []).map((c) => [c.id, c]));
	for (const c of challenges || []) {
		if (c.tier === "demo" || c.stage === "funded") continue;
		const t = (out.tiers[c.tier] ||= { opened: 0, passed: 0, failed: 0, active: 0, locks: 0 });
		t.opened++;
		if (c.status === "passed") t.passed++; else if (c.status === "wounded") t.failed++; else t.active++;
	}
	for (const e of risk || []) { const c = byId.get(e.challengeId); if (e.type === "daily_lock" && c && out.tiers[c.tier]) out.tiers[c.tier].locks++; }
	return out;
}

/** A trader is a wallet. This short id is what commands and dashboard links carry, so a wallet never has to be pasted. */
export const traderId = (wallet) => crypto.createHash("sha256").update(String(wallet)).digest("hex").slice(0, 8);

/** One row per wallet that has signed in, bought or opened an account. Demo trading is counted apart: it is not money. */
export function buildTraders({ challenges, orders, payouts, wallets }, fillStats) {
	const by = new Map();
	const at = (wallet) => {
		if (!wallet) return null;
		if (!by.has(wallet)) by.set(wallet, { id: traderId(wallet), wallet, names: [], accounts: 0, live: 0, funded: 0, failed: 0, passed: 0, demos: 0, orders: 0, spentUsd: 0, paidOutUsd: 0, trades: 0, closes: 0, wins: 0, volumeUsd: 0, realizedUsd: 0, demoTrades: 0, lastTradeAt: null, firstSeen: null, lastSeen: null });
		return by.get(wallet);
	};
	const fills = new Map((fillStats || []).map((f) => [f.challengeId, f]));
	for (const w of wallets || []) { const t = at(w.wallet); if (t) { t.firstSeen = w.firstSeen; t.lastSeen = w.lastSeen; } }
	for (const c of challenges || []) {
		const t = at(c.wallet);
		if (!t) continue;
		const demo = c.tier === "demo", f = fills.get(c.id);
		if (f && f.lastAt > (t.lastTradeAt || 0)) t.lastTradeAt = f.lastAt;
		if (demo) { t.demos++; if (f) t.demoTrades += f.fills; continue; }
		t.accounts++;
		if (c.knight && !t.names.includes(c.knight)) t.names.push(c.knight);
		if (c.status === "active" && c.lifecycle === "active") t.live++;
		if (c.stage === "funded") t.funded++;
		if (c.status === "wounded") t.failed++;
		if (c.status === "passed" && c.stage === "evaluation") t.passed++;
		if (f) { t.trades += f.fills; t.closes += f.closes; t.wins += f.wins; t.volumeUsd += f.volumeUsd; t.realizedUsd += f.realizedUsd; }
	}
	for (const o of orders || []) { const t = REVENUE_STATUSES.has(o.status) && at(o.wallet); if (t) { t.orders++; t.spentUsd += o.amountUsd; } }
	for (const p of payouts || []) { const t = p.status === "paid" && at(p.wallet); if (t) t.paidOutUsd += p.amountUsd; }
	return [...by.values()].map((t) => ({ ...t, winRate: t.closes ? t.wins / t.closes : null }));
}

export const TRADER_SORTS = {
	active: (t) => t.lastTradeAt || 0, volume: (t) => t.volumeUsd, pnl: (t) => t.realizedUsd, spent: (t) => t.spentUsd, newest: (t) => t.firstSeen || 0,
};
export const sortTraders = (rows, key) => { const f = TRADER_SORTS[key] || TRADER_SORTS.active; return [...rows].sort((a, b) => f(b) - f(a) || (b.lastSeen || 0) - (a.lastSeen || 0)); };

/** What a terminal shows beside a position: its take profit, stop loss, and the price at which the account fails if nothing else moves. */
export function positionExtras(p, orders, bufferRemaining) {
	const long = p.side === "long", exits = (orders || []).filter((o) => o.symbol === p.symbol && o.reduceOnly && (o.side === "sell") === long);
	const stop = exits.find((o) => o.type === "stop"), take = exits.find((o) => o.type === "limit" && o.limitPrice && (long ? o.limitPrice > p.entryPrice : o.limitPrice < p.entryPrice));
	const size = Math.abs(p.size);
	const fail = bufferRemaining != null && size > 0 ? p.markPrice - (long ? 1 : -1) * (bufferRemaining / size) : null;
	return { tp: take ? take.limitPrice : null, sl: stop ? stop.triggerPrice ?? null : null, failPrice: fail != null && fail > 0 ? fail : null, pnlPct: p.entryPrice * size > 0 ? p.unrealizedPnl / (p.entryPrice * size) : 0 };
}

/** Two columns in a fixed width, for Telegram's monospace blocks. */
export const cols = (left, right, width = 30) => { const l = String(left), r = String(right); return l + " ".repeat(Math.max(1, width - l.length - r.length)) + r; };

/** By id, by any part of the wallet, or by a knight's name. */
export function findTraders(rows, text) {
	const q = String(text || "").trim().toLowerCase();
	if (!q) return [];
	const exact = rows.filter((t) => t.id === q);
	return exact.length ? exact : rows.filter((t) => t.wallet.toLowerCase().includes(q) || t.names.some((n) => n.toLowerCase().includes(q)));
}

export const shortWallet = (w) => (!w ? "—" : w.length < 10 ? "••••" : `${w.slice(0, 4)}…${w.slice(-4)}`);
export const maskEmail = (e) => { const [u, d] = String(e || "").split("@"); return d ? `${u.slice(0, 2)}•••@${d}` : "•••"; };
