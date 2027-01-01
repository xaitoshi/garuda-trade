// 🎟 Challenge codes from the bot: /codes and /code. The one part of the bot that changes something, and only through the
// admin API (POST /admin/claim-codes and /:code/revoke), never the database.
// Buttons: every callback starts with "c:". A code that is being set up is a draft in memory, and Create uses it up before
// the request goes out, so a double tap cannot make two codes.
import crypto from "node:crypto";
import { cols } from "./data.js";

const HOUR = 3_600_000;
const KINDS = {
	usd_off: { quick: [5, 10, 20], unit: (v) => `$${v}`, title: "DOLLARS OFF", ask: "Send the amount in dollars, for example 7.50", bad: "Send an amount from 0.01 to 10000, for example 7.50" },
	pct_off: { quick: [10, 25, 50], unit: (v) => `${v}%`, title: "PERCENT OFF", ask: "Send the percent, a whole number from 1 to 99", bad: "Send a whole number from 1 to 99" },
};
const USES = [1, 5, 25];
const EXPIRY = [[0, "Never"], [24, "24 hours"], [168, "7 days"]];
const FREE_ONLY = "A fully free code exists only for Squire: the API refuses a $0 paid order.";
const USAGE = "One line does it:\n<code>/code free</code>\n<code>/code 10usd</code>\n<code>/code 25% 5</code> (5 uses)\nAdd <code>24h</code> or <code>7d</code> for an expiry. Buttons: /codes";

/** What the owner typed as a value for this kind, or null when the API would refuse it. */
export function parseValue(kind, text) {
	const m = /^\$?\s*(\d{1,6}(?:\.\d{1,2})?)\s*(?:\$|%|usd)?$/i.exec(String(text).trim()), v = m ? Number(m[1]) : NaN;
	if (kind === "usd_off") return v >= 0.01 && v <= 10_000 && !/%/.test(text) ? v : null;
	return Number.isInteger(v) && v >= 1 && v <= 99 && !/[$u]/i.test(text) ? v : null;
}
const parseUses = (text) => (/^\d{1,4}$/.test(text) && Number(text) >= 1 && Number(text) <= 1000 ? Number(text) : null);

/** The words after /code. Returns { kind, value, uses, ttl } or { error }. */
export function parseCodeArgs(args) {
	const [what = "", ...rest] = args.map((a) => a.toLowerCase()), d = { kind: "free_squire", value: undefined, uses: 1, ttl: 0 };
	if (what !== "free") {
		d.kind = what.endsWith("%") ? "pct_off" : /^\$|\$$|usd$/.test(what) ? "usd_off" : null;
		if (!d.kind) return { error: USAGE };
		d.value = parseValue(d.kind, what);
		if (d.value == null) return { error: `${KINDS[d.kind].bad}.${d.kind === "pct_off" ? ` ${FREE_ONLY}` : ""}` };
	}
	for (const a of rest) {
		const ttl = { never: 0, "24h": 24, "1d": 24, "7d": 168 }[a];
		if (ttl !== undefined) { d.ttl = ttl; continue; }
		if (!/^x?-?[\d.]+$/.test(a)) return { error: USAGE };
		d.uses = parseUses(a.replace(/^x/, ""));
		if (!d.uses) return { error: "Uses must be a whole number from 1 to 1000." };
	}
	return d;
}

const gives = (c) => (c.kind === "free_squire" ? "Free $5,000 Squire" : `${KINDS[c.kind].unit(c.value)} off`);
const when = (ts) => (ts ? `${new Date(ts).toLocaleString("en-GB", { timeZone: "UTC", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} UTC` : "never");
const isLive = (c) => c.uses < c.maxUses && c.status !== "revoked" && c.status !== "expired";
const statusText = (c) => (c.status === "claimed" ? (c.uses < c.maxUses ? "partly used" : "used") : c.status);

/**
 * deps: api (makeApi), send(chat, html, extra), tg(method, body), allowed(chat), save(), esc, site, dry.
 * Every entry point checks allowed(chat) itself.
 */
export function makeCodes({ api, send, tg, allowed, save, esc, site, dry = false }) {
	const drafts = new Map(); // id -> { id, chat, kind, value, uses, ttl, at }
	const asking = new Map(); // chat -> { kind } or { uses: draft id }: the next plain message is this value
	const link = (c) => (c.kind === "free_squire" ? `${site}/claim?code=${c.code}` : `${site}/challenges`);
	const btn = (text, data) => ({ text, callback_data: `c:${data}` });
	const table = (rows) => `<pre>${esc(rows.map(([a, b]) => cols(a, b)).join("\n"))}</pre>`;
	const NEW = btn("➕ New code", "new"), HOME = btn("🎟 All codes", "home");

	/** Draws a screen: over the tapped message, or as a new one. */
	async function show(at, text, keys = [[HOME]]) {
		const extra = { reply_markup: { inline_keyboard: keys } };
		if (!at.mid) return send(at.chat, text, extra);
		const r = await tg("editMessageText", { chat_id: at.chat, message_id: at.mid, text, parse_mode: "HTML", disable_web_page_preview: true, ...extra });
		if ((!r || !r.ok) && !/not modified/.test((r && r.description) || "")) await send(at.chat, text, extra);
	}
	function why(r) {
		if (r.error === "no_token") return "The bot has no admin token. Set <code>GARUDA_ADMIN_TOKEN</code> in the server's .env and restart the bot.";
		if (r.error) return "The Garuda API is not answering. See /health.";
		if (r.status === 401 || r.status === 403) return "The API refused the bot's admin token. Check <code>GARUDA_ADMIN_TOKEN</code> on the server.";
		if (r.status === 429) return "Too many requests. Wait a minute and try again.";
		if (r.status === 404 && r.data?.error !== "code_not_found") return "Codes are not switched on in the API.";
		if (r.status >= 500) return `The API failed (${r.status}).`;
		return `The API refused it: ${esc(String(r.data?.message || r.data?.error || r.status).slice(0, 200))}`;
	}
	async function find(at, code) {
		const r = await api.codes(), hit = r.ok && (r.data?.codes || []).find((c) => c.code === code);
		if (!hit) await show(at, `⚠️ ${r.ok ? "No such code." : why(r)}`);
		return hit;
	}

	// ---------------------------------------------------------------- screens
	async function home(at) {
		const r = await api.codes();
		if (!r.ok) return show(at, `<b>🎟 CODES</b>\n\n⚠️ ${why(r)}`, [[btn("🔄 Try again", "home")]]);
		const list = [...(r.data?.codes || [])].sort((a, b) => b.createdAt - a.createdAt), n = (s) => list.filter((c) => c.status === s).length, last = list.slice(0, 6);
		const rows = [["Unused", n("unused")], ["Used", n("claimed")], ["Revoked", n("revoked")]];
		if (n("expired")) rows.push(["Expired", n("expired")]);
		const text = `<b>🎟 CODES</b>\n${table(rows)}\n${last.map((c) => `<code>${esc(c.code)}</code> ${esc(gives(c))} · ${c.uses}/${c.maxUses} · ${statusText(c)}`).join("\n") || "No codes yet."}`;
		const open = last.filter(isLive).map((c) => btn(c.code, `o:${c.code}`)), keys = [[btn("🎁 Free Squire", "free"), NEW]];
		for (let i = 0; i < open.length; i += 2) keys.push(open.slice(i, i + 2));
		return show(at, text, [...keys, [btn("🔄 Refresh", "home")]]);
	}
	const pickKind = (at) => show(at, `<b>🎟 NEW CODE</b>\n\nWhat should it give?\n\n${FREE_ONLY}`, [[btn("🎁 Free Squire ($5,000, normally $39)", "free")], [btn("$ off", "k:usd_off"), btn("% off", "k:pct_off")], [HOME]]);
	const pickValue = (at, kind) => show(at, `<b>🎟 NEW CODE · ${KINDS[kind].title}</b>\n\nTaken once off one checkout order, on any paid tier.\n${FREE_ONLY}`,
		[KINDS[kind].quick.map((v) => btn(KINDS[kind].unit(v), `v:${kind}:${v}`)), [btn("✏️ Own value", `own:${kind}`)], [btn("‹ Back", "new")]]);
	function draft(chat, d) {
		for (const [id, x] of drafts) if (Date.now() - x.at > HOUR) drafts.delete(id);
		const full = { uses: 1, ttl: 0, ...d, id: crypto.randomBytes(5).toString("hex"), chat, at: Date.now() };
		drafts.set(full.id, full);
		return full;
	}
	function confirm(at, d) {
		const free = d.kind === "free_squire", mark = (on, t) => (on ? `● ${t}` : t);
		const text = `<b>🎟 NEW CODE · CHECK</b>\n${table([["Gives", gives(d)], ...(free ? [["Normal price", "$39"]] : []), ["Uses", d.uses], ["Expires", EXPIRY.find(([h]) => h === d.ttl)[1].toLowerCase()]])}\n${free ? `⚠️ Gives away ${d.uses === 1 ? "a real account" : `<b>${d.uses} real accounts</b>`} for free. ` : d.kind === "usd_off" ? `Works on orders above ${gives(d).replace(" off", "")}. ` : ""}Nothing is created until you press Create.`;
		return show(at, text, [
			[...USES.map((n) => btn(mark(d.uses === n, n === 1 ? "1 use" : `${n} uses`), `u:${d.id}:${n}`)), btn(USES.includes(d.uses) ? "✏️ Own" : `● ${d.uses}`, `u:${d.id}:own`)],
			EXPIRY.map(([h, t]) => btn(mark(d.ttl === h, t), `e:${d.id}:${h}`)),
			[btn("✅ Create code", `go:${d.id}`)],
			[btn("✖️ Cancel", "home")],
		]);
	}
	function detail(at, c, head) {
		const free = c.kind === "free_squire";
		const text = `<b>${head}</b>\n\n<code>${esc(c.code)}</code>\n${free ? link(c) : `Entered at checkout under "Have a code?": ${link(c)}`}\n${table([["Gives", gives(c)], ["Uses", `${c.uses} of ${c.maxUses}`], ["Expires", when(c.expiresAt)], ["Status", statusText(c)]])}`;
		return show(at, text, [...(isLive(c) ? [[btn("📋 Text to forward", `copy:${c.code}`)], [btn("🗑 Revoke", `rv:${c.code}`), NEW]] : [[NEW]]), [HOME]]);
	}
	const forwardText = (c) => [
		c.kind === "free_squire" ? "🦅 A free $5,000 Garuda Squire challenge (normally $39)" : `🦅 ${gives(c)} a Garuda challenge`,
		`Code: <code>${esc(c.code)}</code>\n${c.kind === "free_squire" ? `Claim it: ${link(c)}\nYou only pay the Solana network fee. One per wallet.` : `Enter it at checkout under "Have a code?": ${link(c)}`}`,
		...(c.expiresAt ? [`Valid until ${when(c.expiresAt)}`] : []),
	].join("\n\n");

	// ---------------------------------------------------------------- changes
	/** The caller has already taken the draft out of `drafts`. It goes back only when nothing can have been created. */
	async function create(at, d) {
		if (dry) return show(at, "Dry run: no code was created.");
		save(); // keeps the Telegram offset, so a restart does not replay this message
		const r = await api.createCode({ count: 1, kind: d.kind, ...(d.value !== undefined ? { value: d.value } : {}), maxUses: d.uses, ...(d.ttl ? { expiresAt: Date.now() + d.ttl * HOUR } : {}), label: "Telegram bot" });
		const made = r.ok && r.data?.codes?.[0];
		if (made) return detail(at, made, "✅ CODE CREATED");
		if (r.ok || r.status >= 500 || r.error === "no_answer") return show(at, `⚠️ ${r.ok ? "The API sent an answer the bot cannot read." : why(r)}\n\nThe code may or may not exist. Look at the list before you make another one.`);
		drafts.set(d.id, d);
		return show(at, `⚠️ ${why(r)}\n\nNo code was created.`, [[btn("🔄 Try again", `go:${d.id}`)], [HOME]]);
	}
	async function revoke(at, code) {
		const r = await api.revokeCode(code);
		return r.ok && r.data?.code ? detail(at, r.data.code, "🗑 CODE REVOKED") : show(at, `⚠️ ${r.ok ? "Could not read the answer." : why(r)}\n\nThe code may still work.`, [[btn("🔄 Try again", `rvy:${code}`)], [HOME]]);
	}

	// ---------------------------------------------------------------- entry points
	/** /codes and /code */
	async function command(chat, cmd, args) {
		if (!allowed(chat)) return;
		asking.delete(chat);
		if (cmd === "/codes") return home({ chat });
		if (!args.length) return pickKind({ chat });
		const d = parseCodeArgs(args);
		if (d.error) return send(chat, d.error);
		const full = draft(chat, d);
		if (d.kind === "free_squire") return confirm({ chat }, full);
		drafts.delete(full.id);
		return create({ chat }, full);
	}
	/** A plain message. True when it was the value a screen asked for. */
	async function typed(chat, text) {
		const q = asking.get(chat);
		if (!q || !allowed(chat)) return false;
		if (q.kind) {
			const v = parseValue(q.kind, text);
			if (v == null) { await send(chat, `⚠️ ${KINDS[q.kind].bad}.${q.kind === "pct_off" ? ` ${FREE_ONLY}` : ""}`); return true; }
			asking.delete(chat);
			await confirm({ chat }, draft(chat, { kind: q.kind, value: v }));
			return true;
		}
		const d = drafts.get(q.uses), n = parseUses(text);
		if (d && !n) { await send(chat, "⚠️ Uses must be a whole number from 1 to 1000."); return true; }
		asking.delete(chat);
		if (!d) return false;
		d.uses = n;
		await confirm({ chat }, d);
		return true;
	}
	/** A tapped button whose data starts with "c:". */
	async function tap(q) {
		const chat = q.message && q.message.chat.id, answer = (text) => tg("answerCallbackQuery", { callback_query_id: q.id, ...(text ? { text } : {}) });
		if (!allowed(chat)) return answer("This bot is private.");
		const at = { chat, mid: q.message.message_id }, [, act, a, b] = String(q.data).split(":");
		asking.delete(chat);
		if (["u", "e", "go"].includes(act)) {
			const d = drafts.get(a);
			if (!d || d.chat !== chat) return answer("Already done, or this screen is too old. Open /codes.");
			if (act === "go") { drafts.delete(a); await answer("Creating…"); return create(at, d); }
			await answer();
			if (act === "u" && b === "own") { asking.set(chat, { uses: a }); return send(chat, "How many times can it be used? Send a number from 1 to 1000."); }
			if (act === "u" && USES.includes(Number(b))) d.uses = Number(b);
			if (act === "e" && EXPIRY.some(([h]) => h === Number(b))) d.ttl = Number(b);
			return confirm(at, d);
		}
		await answer();
		const next = q.message.text?.includes("CODE CREATED") ? { chat } : at; // a fresh code stays on screen, also after a double tap
		if (act === "home") return home(next);
		if (act === "new") return pickKind(next);
		if (act === "free") return confirm(at, draft(chat, { kind: "free_squire" }));
		if (KINDS[a]) {
			if (act === "k") return pickValue(at, a);
			if (act === "own") { asking.set(chat, { kind: a }); return send(chat, KINDS[a].ask); }
			const v = act === "v" ? parseValue(a, b) : null;
			if (v != null) return confirm(at, draft(chat, { kind: a, value: v }));
			return;
		}
		if (!/^[A-Z0-9-]{4,40}$/i.test(a || "")) return;
		if (act === "rvy") return revoke(at, a);
		const c = ["o", "copy", "rv"].includes(act) && await find(act === "copy" ? { chat } : at, a);
		if (!c) return;
		if (act === "copy") return isLive(c) ? send(chat, forwardText(c)) : send(chat, `⚠️ <code>${esc(c.code)}</code> no longer works (${statusText(c)}).`);
		if (act === "rv") return show(at, `<b>🗑 REVOKE THIS CODE?</b>\n\n<code>${esc(c.code)}</code> ${esc(gives(c))}\n\nNobody can use it after that, and it cannot be turned back on. Accounts already opened with it stay.`, [[btn("🗑 Yes, revoke", `rvy:${c.code}`), btn("‹ Keep it", `o:${c.code}`)]]);
		return detail(at, c, "🎟 CODE");
	}
	return { command, typed, tap, forget: (chat) => asking.delete(chat) };
}
