import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { landingArgs, landingKeyboard, landingText, parseLanding, peopleText, progressText } from "../src/landing.js";

// The whole bot, with a fake Telegram and a fake admin API behind fetch.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgbot-landing-"));
Object.assign(process.env, { TG_BOT_TOKEN: "999:bot-secret", START_CODE: "start-secret", ALLOW: "", GARUDA_ADMIN_TOKEN: "admin-secret", API_URL: "http://api.test", DATABASE_URL: "", STATE_FILE: path.join(dir, "state.json"), DRY: "" });
process.argv[1] = "vitest";
const NOW = Date.UTC(2027, 0, 2, 12);
const person = (i, x = {}) => ({ id: `p${i}`, traders: [], source: "direct", visits: 1, lastAt: NOW - i * 600_000, blocks: [], deepest: "Payouts", reached: 6, of: 8, seconds: 80, layout: "pc", returns: 0, exit: { kind: "left", block: "boss", label: "The boss" }, ...x });
const report = {
	generatedAt: NOW, range: "7d", days: 7, layout: "all", totals: { people: 23, visits: 30, medianSeconds: 42, left: 15, wentOn: 7, here: 1 },
	blocks: [{ key: "top", label: "Start", reached: 23, reachedPct: 100, left: 9, wentOn: 5, medianSeconds: 12 }, { key: "how", label: "How it works", reached: 10, reachedPct: 43, left: 6, wentOn: 2, medianSeconds: 75 }],
	next: [{ path: "/challenges", people: 7 }],
	people: [person(1, { source: "<b>x.com", layout: "phone", visits: 3, traders: ["ab12cd34"], returns: 2, exit: { kind: "next", block: "top", label: "Start", path: "/challenges", via: "Start your challenge" } }), ...Array.from({ length: 22 }, (_, i) => person(i + 2))],
};
let sent = [], asked = [], api = report;
vi.stubGlobal("fetch", async (url, init = {}) => {
	if (url.startsWith("https://api.telegram.org/")) { sent.push({ method: url.split("/").pop(), ...JSON.parse(init.body) }); return new Response('{"ok":true,"result":{}}'); }
	asked.push(url.slice("http://api.test".length));
	return new Response(JSON.stringify(api), { status: api ? 200 : 500 });
});
const { handleUpdate } = await import("../src/bot.js");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));
let n = 0;
const say = (text, chat = 7) => handleUpdate({ update_id: ++n, message: { chat: { id: chat }, text } });
const press = (data, chat = 7) => handleUpdate({ update_id: ++n, callback_query: { id: `q${n}`, data, message: { message_id: 5, chat: { id: chat } } } });
const keys = () => sent.at(-1).reply_markup.inline_keyboard.flat();
await say("/start start-secret");
beforeEach(() => { sent = []; asked = []; api = report; });

describe("the landing screen", () => {
	it("shows each block with reached, left and time, in lines that fit a phone", () => {
		const t = landingText(report, parseLanding("l:7d:all"));
		expect(t).toContain("LANDING · 7 DAYS");
		expect(t).toContain("Unique visitors <b>23</b> · 30 visits · median 42s");
		const rows = /<pre>([\s\S]+)<\/pre>/.exec(t)[1].split("\n");
		expect(rows).toEqual(["Start          ██████████ 100%", "  23 reached, 9 left       12s", "How it works   ████░░░░░░  43%", "  10 reached, 6 left    1m 15s"]);
		expect(t).toContain("• <code>/challenges</code>: 7");
		expect(t).not.toContain("—");
	});
	it("says so when there is nothing or no API", () => {
		expect(landingText(null, parseLanding("l"))).toContain("unavailable");
		expect(landingText({ ...report, totals: { people: 0 } }, parseLanding("l"))).toContain("No visits recorded yet.");
		expect(peopleText({ ...report, people: [] }, parseLanding("l:7d:all:p0"))).toContain("No visits recorded yet.");
	});
	it("lists every person: how far, how long, where they left", () => {
		const s = parseLanding("l:30d:phone:p0"), t = peopleText(report, s);
		expect(t).toContain("LANDING VISITORS · 30 DAYS</b> · Phone");
		expect(t).toContain('📱 <b>&lt;b&gt;x.com</b> · 10m ago · 3 visits · /t_ab12cd34\nReached Payouts (6 of 8) · 1m 20s · went on to <code>/challenges</code> from Start, pressed "Start your challenge" · came back to the tab 2×');
		expect(t).toContain("left the site at The boss");
		expect(t).toContain("Page 1 of 3");
		expect(peopleText(report, { ...s, page: 99 })).toContain("Page 3 of 3");
		expect(progressText(person(1, { exit: { kind: "here", label: "FAQ" } }))).toBe("Reached Payouts (6 of 8) · 1m 20s · on the page now, at FAQ");
	});
	it("reads commands and buttons, and ignores junk in them", () => {
		expect(landingArgs(["phone", "month"])).toEqual({ range: "30d", layout: "phone", page: null });
		expect(parseLanding("l:30d:pc:p2")).toEqual({ range: "30d", layout: "pc", page: 2 });
		expect(parseLanding("l:1y:<x>:p-1")).toEqual({ range: "7d", layout: "all", page: null });
		const k = landingKeyboard(report, parseLanding("l:7d:pc:p1"), null).reply_markup.inline_keyboard.flat();
		expect(k.find((b) => b.text === "• PC")).toBeTruthy();
		expect(k.find((b) => b.text === "Phone").callback_data).toBe("l:7d:phone:p0");
		expect(k.find((b) => b.text === "Older ›").callback_data).toBe("l:7d:pc:p2");
		expect(k.every((b) => !b.web_app)).toBe(true);
	});
	it("works from the command to the list, and only for the team", async () => {
		await say("/landing month phone");
		expect(asked).toEqual(["/admin/landing?range=30d&layout=phone"]);
		expect(sent.at(-1).text).toContain("LANDING · 30 DAYS");
		await press(keys().find((b) => b.text.includes("Each visitor")).callback_data);
		expect(sent.at(-1)).toMatchObject({ method: "editMessageText", message_id: 5 });
		expect(sent.at(-1).text).toContain("LANDING VISITORS");
		await press(keys().find((b) => b.text === "7 days").callback_data);
		expect(asked.at(-1)).toBe("/admin/landing?range=7d&layout=phone");
		api = null;
		await say("/landing");
		expect(sent.at(-1).text).toContain("unavailable");
		sent = []; asked = [];
		await press("l:7d:all", 666);
		await say("/landing", 666);
		expect(asked).toEqual([]);
		expect(sent.some((m) => /LANDING/.test(m.text || ""))).toBe(false);
	});
});
