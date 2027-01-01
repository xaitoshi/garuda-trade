import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { parseCodeArgs, parseValue } from "../src/codes.js";

// The whole bot, with a fake Telegram and a fake admin API behind fetch.
const SECRET = "admin-secret-token-0123456789", BOT = "999:bot-secret", START = "start-secret";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tgbot-"));
Object.assign(process.env, { TG_BOT_TOKEN: BOT, START_CODE: START, ALLOW: "", GARUDA_ADMIN_TOKEN: SECRET, API_URL: "http://api.test", SITE_URL: "https://garuda.markets", DATABASE_URL: "", STATE_FILE: path.join(dir, "state.json"), DRY: "" });
process.argv[1] = "vitest";

let sent = [], posts = [], store = [], fail = null;
const json = (status, body) => new Response(JSON.stringify(body), { status });
vi.stubGlobal("fetch", async (url, init = {}) => {
	const body = init.body ? JSON.parse(init.body) : undefined;
	if (url.startsWith("https://api.telegram.org/")) { sent.push({ method: url.split("/").pop(), ...body }); return json(200, { ok: true, result: {} }); }
	if (!url.startsWith("http://api.test/")) throw new Error(`unexpected request: ${url}`);
	expect(init.headers.authorization).toBe(`Bearer ${SECRET}`);
	if (init.method === "POST") posts.push({ path: url.slice(15), body });
	if (fail) return fail();
	const revoke = /claim-codes\/(\w+)\/revoke$/.exec(url);
	if (revoke) { const c = store.find((x) => x.code === revoke[1]); c.status = "revoked"; return json(200, { code: c }); }
	if (init.method === "POST") {
		const c = { ...body, code: `${body.kind === "free_squire" ? "SQ" : "DC"}TEST${String(store.length).padStart(4, "A")}`, uses: 0, status: "unused", createdAt: Date.now() + store.length };
		store.push(c);
		return json(201, { codes: [c] });
	}
	return json(200, { codes: store });
});
const { handleUpdate } = await import("../src/bot.js");
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

const ME = 7;
let n = 0;
const say = (text, chat = ME) => handleUpdate({ update_id: ++n, message: { chat: { id: chat }, text } });
const press = (data, chat = ME, text = "") => handleUpdate({ update_id: ++n, callback_query: { id: `q${n}`, data, message: { message_id: 5, chat: { id: chat }, text } } });
const screens = () => sent.filter((m) => m.text && m.method !== "answerCallbackQuery");
const last = () => screens().at(-1);
const toast = () => sent.filter((m) => m.method === "answerCallbackQuery").at(-1).text;
/** callback_data of the button with this label on the last screen that has it */
const button = (label) => {
	const all = screens().flatMap((m) => m.reply_markup?.inline_keyboard.flat() || []).filter((b) => b.text.includes(label));
	expect(all, label).not.toHaveLength(0);
	return (all.filter((b) => b.text === label).at(-1) || all.at(-1)).callback_data;
};
const tap = (label) => press(button(label));

await say(`/start ${START}`);
const welcome = sent.slice();
let everything = [];
beforeEach(() => { everything.push(...sent); sent = []; posts = []; store = []; fail = null; });

describe("codes from the bot", () => {
	it("has a Codes button on the welcome message", () => {
		expect(JSON.stringify(welcome)).toContain('"callback_data":"c:home"');
	});
	it("makes a free single-use Squire code in two taps", async () => {
		await say("/codes");
		await tap("Free Squire");
		expect(last().text).toContain("real account");
		expect(posts).toEqual([]);
		await tap("Create code");
		expect(posts).toEqual([{ path: "/admin/claim-codes", body: { count: 1, kind: "free_squire", maxUses: 1, label: "Telegram bot" } }]);
		expect(last().text).toContain("<code>SQTESTAAA0</code>");
		expect(last().text).toContain("https://garuda.markets/claim?code=SQTESTAAA0");
		await tap("Text to forward");
		expect(last().method).toBe("sendMessage");
		expect(last().text).toContain("https://garuda.markets/claim?code=SQTESTAAA0");
		expect(last().reply_markup).toBeUndefined();
	});
	it("makes one code on a double tap, one after the other or at once", async () => {
		await say("/codes"); await tap("Free Squire");
		const create = button("Create code");
		await Promise.all([press(create), press(create)]);
		await press(create);
		expect(posts).toHaveLength(1);
		expect(toast()).toMatch(/Already done/);
	});
	it("$ off: quick value, uses and expiry", async () => {
		await say("/code"); await tap("$ off"); await tap("$10"); await tap("5 uses"); await tap("24 hours");
		const before = Date.now();
		await tap("Create code");
		expect(posts[0].body).toMatchObject({ kind: "usd_off", value: 10, maxUses: 5 });
		expect(Math.abs(posts[0].body.expiresAt - before - 86_400_000)).toBeLessThan(5000);
		expect(last().text).toContain("$10 off");
		expect(last().text).toContain("https://garuda.markets/challenges");
		expect(last().text).not.toContain("claim?code=");
	});
	it("% off: own value and own uses, with bad numbers explained", async () => {
		await say("/code"); await tap("% off"); await tap("Own value");
		for (const bad of ["100", "0", "12.5", "abc", "$20"]) { await say(bad); expect(last().text).toContain("1 to 99"); }
		await say("15%"); await tap("Own");
		await say("0"); expect(last().text).toContain("1 to 1000");
		await say("40"); await tap("Create code");
		expect(posts).toHaveLength(1);
		expect(posts[0].body).toMatchObject({ kind: "pct_off", value: 15, maxUses: 40 });
	});
	it("a command cancels the value the bot was waiting for", async () => {
		await say("/code"); await tap("% off"); await tap("Own value");
		await say("/mute"); await say("/unmute"); await say("15");
		expect(last().text).toContain("GARUDA ADMIN BOT");
	});
	it("one-line shortcuts", async () => {
		await say("/code free"); expect(posts).toHaveLength(0); expect(last().text).toContain("NEW CODE · CHECK");
		await say("/code 10usd"); await say("/code 25% 5");
		expect(posts.map((p) => p.body)).toMatchObject([{ kind: "usd_off", value: 10, maxUses: 1 }, { kind: "pct_off", value: 25, maxUses: 5 }]);
		await say("/code 100%"); expect(last().text).toContain("only for Squire");
		await say("/code 25"); expect(last().text).toContain("/code 10usd");
		await say("/code 10usd 0"); expect(last().text).toContain("1 to 1000");
		expect(posts).toHaveLength(2);
	});
	it("shows counts and revokes after a confirm", async () => {
		await say("/code 5usd"); await say("/code 6usd");
		await say("/codes");
		expect(last().text).toMatch(/Unused\s+2/);
		await tap("DCTESTAAA0"); await tap("Revoke");
		expect(posts).toHaveLength(2);
		await tap("Yes, revoke");
		expect(posts[2].path).toBe("/admin/claim-codes/DCTESTAAA0/revoke");
		expect(last().text).toContain("CODE REVOKED");
		await say("/codes");
		expect(last().text).toMatch(/Unused\s+1\nUsed\s+0\nRevoked\s+1/);
	});
	it("refuses a chat that has not unlocked the bot", async () => {
		await say("/codes"); await tap("Free Squire");
		const create = button("Create code");
		sent = [];
		for (const t of ["/codes", "/code free", "/code 10usd"]) await say(t, 666);
		for (const d of ["c:home", "c:free", "c:rvy:SQTESTAAA0", create]) await press(d, 666);
		expect(posts).toEqual([]);
		expect(toast()).toBe("This bot is private.");
		expect(screens().every((m) => m.text === "Send /start <access code> first.")).toBe(true);
		await say(`/start ${START}`, 8); await press(create, 8); // another unlocked chat cannot use this one's screen
		expect(posts).toEqual([]);
	});
	it("explains API errors, and offers a retry only when nothing was created", async () => {
		await say("/code free");
		const retry = async (f) => { fail = f; await tap(screens().some((m) => m.text.includes("No code was created")) ? "Try again" : "Create code"); return last().text; };
		expect(await retry(() => json(400, { error: "bad_value", message: "Nope <b>" }))).toContain("Nope &lt;b&gt;");
		expect(await retry(() => json(401, { error: "unauthorized" }))).toContain("refused the bot's admin token");
		expect(await retry(() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } }); })).toContain("not answering");
		const unsure = await retry(() => { throw new Error("timeout"); });
		expect(unsure).toContain("may or may not exist");
		expect(JSON.stringify(last().reply_markup)).not.toContain("c:go:");
		await say("/codes"); expect(last().text).toContain("not answering");
		expect(store).toEqual([]);
	});
	it("says which setting is missing without a token", async () => {
		const { makeApi } = await import("../src/data.js"), { makeCodes } = await import("../src/codes.js"), out = [];
		const codes = makeCodes({ api: makeApi("http://api.test", ""), send: async (_c, t) => out.push(t), tg: async () => ({ ok: true }), allowed: () => true, save() {}, esc: String, site: "" });
		await codes.command(1, "/code", ["5usd"]);
		expect(out[0]).toContain("GARUDA_ADMIN_TOKEN");
		expect(posts).toEqual([]);
	});
	it("never sends a secret", () => {
		const text = JSON.stringify([...everything, ...sent]);
		expect(everything.length).toBeGreaterThan(50);
		for (const s of [SECRET, BOT, START]) expect(text).not.toContain(s);
	});
});

describe("reading what was typed", () => {
	it("values and lines", () => {
		expect([parseValue("usd_off", "$7.50"), parseValue("usd_off", "10001"), parseValue("usd_off", "10%"), parseValue("pct_off", "25%")]).toEqual([7.5, null, null, 25]);
		expect(parseCodeArgs(["25%", "5", "7d"])).toEqual({ kind: "pct_off", value: 25, uses: 5, ttl: 168 });
		expect(parseCodeArgs(["$10"])).toMatchObject({ kind: "usd_off", value: 10, uses: 1, ttl: 0 });
	});
});
