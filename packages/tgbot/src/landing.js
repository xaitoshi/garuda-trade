// 🏠 How far people get on the home page: /landing with buttons for the period, the layout and the list of people.
// Numbers come ready from GET /admin/landing. Here they only become text. Every callback starts with "l:".
import { cols } from "./data.js";

const LAYOUTS = [["all", "All"], ["pc", "PC"], ["phone", "Phone"]];
const RANGES = [["7d", "7 days"], ["30d", "30 days"]];
const PER_PAGE = 10;
const WIDTH = 30;
const esc = (s) => String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const n0 = (v) => Number(v || 0).toLocaleString("en-US");
const dur = (s) => (s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`);
const ago = (ts, now) => { const s = (now - ts) / 1000; return s < 90 ? "just now" : s < 5400 ? `${Math.round(s / 60)}m ago` : s < 129_600 ? `${Math.round(s / 3600)}h ago` : `${Math.round(s / 86_400)}d ago`; };
const bar = (p) => { const n = Math.max(0, Math.min(10, Math.round(p / 10))); return "█".repeat(n) + "░".repeat(10 - n); };
const DOWN = "The admin API is unavailable or does not have this yet.";

/** What the buttons carry: range, layout and, for the list of people, its page. Anything odd falls back to the default. */
export function parseLanding(data) {
	const [, range, layout, page] = String(data || "").split(":"), m = /^p(\d{1,3})$/.exec(page || "");
	return { range: range === "30d" ? "30d" : "7d", layout: LAYOUTS.some(([k]) => k === layout) ? layout : "all", page: m ? Number(m[1]) : null };
}
/** /landing week|month pc|phone, in any order. */
export const landingArgs = (args) => ({ range: args.includes("month") || args.includes("30d") ? "30d" : "7d", layout: args.includes("pc") ? "pc" : args.includes("phone") ? "phone" : "all", page: null });

const head = (s, what) => `<b>🏠 ${what} · ${s.range === "30d" ? "30" : "7"} DAYS</b>${s.layout === "all" ? "" : s.layout === "pc" ? " · PC" : " · Phone"}`;

/** Where one person left, in words. */
export function exitText(e) {
	if (e.kind === "here") return `on the page now, at ${e.label}`;
	const by = e.via ? `, pressed "${e.via}"` : "";
	return e.kind === "next" ? `went on to ${e.path} from ${e.label}${by}` : `left the site at ${e.label}${by}`;
}
/** How far, how long and where they left: the line on a person's card. Plain text. */
export const progressText = (p) => `Reached ${p.deepest} (${p.reached} of ${p.of}) · ${dur(p.seconds)} · ${exitText(p.exit)}${p.returns ? ` · came back to the tab ${p.returns}×` : ""}`;
/** The same line for a Telegram message. Our page goes in <code>: a bare /challenges would become a command that a tap sends. */
export const progressHtml = (p) => { const t = esc(progressText(p)), to = `went on to ${esc(p.exit.path)}`; return p.exit.kind === "next" ? t.replace(to, () => `went on to <code>${esc(p.exit.path)}</code>`) : t; };

export function landingText(r, s) {
	const L = [head(s, "LANDING")];
	if (!r) return L.concat(DOWN).join("\n\n");
	const t = r.totals;
	if (!t.people) return L.concat("No visits recorded yet.").join("\n\n");
	L.push(`Unique visitors <b>${n0(t.people)}</b> · ${n0(t.visits)} visits · median ${dur(t.medianSeconds)}\nLeft the site <b>${n0(t.left)}</b> · went on <b>${n0(t.wentOn)}</b>${t.here ? ` · there now ${n0(t.here)}` : ""}`);
	L.push(`<pre>${esc(r.blocks.map((b) => `${cols(b.label, `${bar(b.reachedPct)} ${String(b.reachedPct).padStart(3)}%`, WIDTH)}\n${cols(`  ${n0(b.reached)} reached, ${n0(b.left)} left`, dur(b.medianSeconds), WIDTH)}`).join("\n"))}</pre>`);
	if (r.next.length) L.push(`<b>Went on to</b>\n${r.next.slice(0, 6).map((x) => `• <code>${esc(x.path)}</code>: ${n0(x.people)}`).join("\n")}`);
	L.push("<i>People, each counted once. Left: the block on screen on their latest visit. Time: median per person.</i>");
	return L.join("\n\n");
}

export function peopleText(r, s) {
	const L = [head(s, "LANDING VISITORS")];
	if (!r) return L.concat(DOWN).join("\n\n");
	if (!r.people.length) return L.concat("No visits recorded yet.").join("\n\n");
	const pages = Math.ceil(r.people.length / PER_PAGE), page = Math.min(s.page || 0, pages - 1);
	for (const p of r.people.slice(page * PER_PAGE, (page + 1) * PER_PAGE)) {
		L.push(`${p.layout === "phone" ? "📱" : "🖥"} <b>${esc(p.source)}</b> · ${ago(p.lastAt, r.generatedAt)}${p.visits > 1 ? ` · ${p.visits} visits` : ""}${p.traders.slice(0, 2).map((id) => ` · /t_${id}`).join("")}\n${progressHtml(p)}`);
	}
	L.push(`Page ${page + 1} of ${pages}${r.totals.people > r.people.length ? ` · the latest ${n0(r.people.length)} of ${n0(r.totals.people)}` : ""}`);
	return L.join("\n\n");
}

/** dash: the Mini App link, or null in a group, where Telegram does not allow it. */
export function landingKeyboard(r, s, dash) {
	const to = (x) => { const v = { ...s, ...x }; return `l:${v.range}:${v.layout}${v.page == null ? "" : `:p${v.page}`}`; };
	const pick = (list, key) => list.map(([k, text]) => ({ text: s[key] === k ? `• ${text}` : text, callback_data: to({ [key]: k, ...(s.page == null ? {} : { page: 0 }) }) }));
	const rows = [pick(RANGES, "range"), pick(LAYOUTS, "layout")];
	if (s.page == null) rows.push([{ text: "🔄 Refresh", callback_data: to({}) }, { text: "👤 Each visitor", callback_data: to({ page: 0 }) }]);
	else {
		const last = Math.max(0, Math.ceil((r ? r.people.length : 0) / PER_PAGE) - 1), page = Math.min(s.page, last), turn = [];
		if (page > 0) turn.push({ text: "‹ Newer", callback_data: to({ page: page - 1 }) });
		if (page < last) turn.push({ text: "Older ›", callback_data: to({ page: page + 1 }) });
		if (turn.length) rows.push(turn);
		rows.push([{ text: "🔄 Refresh", callback_data: to({}) }, { text: "🏠 All blocks", callback_data: to({ page: null }) }]);
	}
	if (dash) rows.push([{ text: "🧭 Open in the dashboard", web_app: { url: dash } }]);
	return { reply_markup: { inline_keyboard: rows } };
}
