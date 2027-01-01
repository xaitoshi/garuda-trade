import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import { windowStats, liveStats, dailySeries, originOf, shortWallet, buildTraders, sortTraders, findTraders, traderId, positionExtras, cols, actionText } from "../src/data.js";

process.argv[1] = "vitest"; // bot.js runs its main block only when it is the entry script
const { verifyInitData } = await import("../src/bot.js");

const DAY = 86_400_000, now = Date.UTC(2026, 11, 28, 12);
const ch = (id, tier, extra = {}) => ({ id, tier, stage: "evaluation", status: "active", lifecycle: "active", wallet: "W" + id, createdAt: now - 3600_000, startingBalance: 10_000, ...extra });

describe("windowStats", () => {
	const orders = [
		{ id: "o1", status: "fulfilled", tier: "knight", amountUsd: 79, quantity: 1, discountUsd: 0, pointsUsd: 0, createdAt: now - 1000 },
		{ id: "o2", status: "paid", tier: "squire", amountUsd: 78, quantity: 2, discountUsd: 0, pointsUsd: 0, createdAt: now - 2000 },
		{ id: "o3", status: "expired", tier: "squire", amountUsd: 39, quantity: 1, createdAt: now - 3000 },
		{ id: "o4", status: "refund_pending", tier: "paladin", amountUsd: 119, quantity: 1, createdAt: now - 4000 },
		{ id: "o5", status: "fulfilled", tier: "knight", amountUsd: 79, quantity: 1, createdAt: now - 3 * DAY },
	];
	const challenges = [ch("a", "knight"), ch("b", "demo"), ch("c", "squire", { paymentRef: "claim:FREE" }), ch("d", "knight", { stage: "funded" }), ch("e", "knight", { reviveOf: "a" })];
	const risk = [
		{ challengeId: "a", seq: 1, type: "breach", ts: now - 100, data: { rule: "daily_loss" } },
		{ challengeId: "b", seq: 1, type: "breach", ts: now - 100, data: { rule: "max_drawdown" } },
		{ challengeId: "c", seq: 1, type: "pass", ts: now - 100, data: {} },
		{ challengeId: "d", seq: 1, type: "breach", ts: now - 100, data: { rule: "max_drawdown" } },
	];
	const payouts = [
		{ id: "p1", status: "paid", amountUsd: 160, firmShareUsd: 40, createdAt: now - 5000, updatedAt: now - 4000 },
		{ id: "p2", status: "pending_approval", amountUsd: 600, firmShareUsd: 150, createdAt: now - 500, updatedAt: now - 500 },
	];
	const s = windowStats({ orders, challenges, risk, payouts, wallets: [{ firstSeen: now - 10, lastSeen: now - 5 }, { firstSeen: now - 5 * DAY, lastSeen: now - 1000 }], waitlist: null, since: now - DAY, until: now + 1 });

	it("counts only paid and fulfilled orders as revenue", () => {
		expect(s.revenue.usd).toBe(157);
		expect(s.revenue.orders).toBe(2);
		expect(s.revenue.accounts).toBe(3);
		expect(s.revenue.byTier.squire).toEqual({ n: 2, usd: 78 });
		expect(s.revenue.refunds).toEqual({ n: 1, usd: 119 });
	});
	it("splits accounts by origin and leaves demo out of the opened count", () => {
		expect(s.accounts.byOrigin).toEqual({ paid: 1, demo: 1, code: 1, funded: 1, revive: 1 });
		expect(s.accounts.opened).toBe(4);
	});
	it("pass rate ignores demo and funded breaches", () => {
		expect(s.outcomes.passes).toBe(1);
		expect(s.outcomes.breaches).toBe(2);
		expect(s.outcomes.fundedBreaches).toBe(1);
		expect(s.outcomes.demoBreaches).toBe(1);
		expect(s.outcomes.passRate).toBe(0.5);
	});
	it("payouts and net", () => {
		expect(s.payouts.paid).toEqual({ n: 1, usd: 160, firmUsd: 40 });
		expect(s.payouts.requested.n).toBe(2);
		expect(s.netUsd).toBe(-3);
		expect(s.wallets).toEqual({ new: 1, active: 2, total: 2 });
	});
	it("live state", () => {
		const l = liveStats({ challenges, payouts, orders });
		expect(l.live.funded).toBe(1);
		expect(l.live.demo).toBe(1);
		expect(l.openPayouts).toEqual({ n: 1, usd: 600, awaiting: 1, failed: 0 });
		expect(l.refundsOwed).toBe(1);
	});
	it("daily series has one row per day and buckets revenue", () => {
		const rows = dailySeries({ orders, challenges, risk, wallets: [] }, { now, days: 7, tz: "Europe/Kyiv" });
		expect(rows).toHaveLength(7);
		expect(rows[6].revenueUsd).toBe(157);
		expect(rows[3].revenueUsd).toBe(79);
		expect(rows[6].breaches).toBe(2); // demo breach left out
	});
});

describe("helpers", () => {
	it("originOf / shortWallet", () => {
		expect(originOf({ tier: "demo", stage: "evaluation" })).toBe("demo");
		expect(originOf({ tier: "knight", stage: "evaluation", paymentRef: "claim:X" })).toBe("code");
		expect(shortWallet("ABCDEFGHIJKLMNOP")).toBe("ABCD…MNOP");
	});
});

describe("verifyInitData", () => {
	const token = "123:TEST";
	const sign = (fields) => {
		const dcs = Object.keys(fields).sort().map((k) => `${k}=${fields[k]}`).join("\n");
		const secret = crypto.createHmac("sha256", "WebAppData").update(token).digest();
		return new URLSearchParams({ ...fields, hash: crypto.createHmac("sha256", secret).update(dcs).digest("hex") }).toString();
	};
	const nowSec = 1_800_000_000;
	it("accepts a valid signature and returns the user", () => {
		expect(verifyInitData(sign({ auth_date: String(nowSec - 60), user: JSON.stringify({ id: 42 }) }), token, nowSec)).toEqual({ id: 42 });
	});
	it("rejects a tampered, foreign or stale payload", () => {
		const good = sign({ auth_date: String(nowSec - 60), user: JSON.stringify({ id: 42 }) });
		expect(verifyInitData(good.replace("42", "43"), token, nowSec)).toBeNull();
		expect(verifyInitData(good, "999:OTHER", nowSec)).toBeNull();
		expect(verifyInitData(sign({ auth_date: String(nowSec - 90_000), user: "{}" }), token, nowSec)).toBeNull();
		expect(verifyInitData("", token, nowSec)).toBeNull();
	});
});

describe("traders", () => {
	const challenges = [
		{ ...ch("a", "knight"), wallet: "WalletOne11", knight: "Sir Lag" },
		{ ...ch("b", "squire", { status: "wounded" }), wallet: "WalletOne11", knight: "Sir Lag" },
		{ ...ch("c", "demo"), wallet: "WalletTwo22" },
	];
	const orders = [{ status: "fulfilled", wallet: "WalletOne11", amountUsd: 79 }, { status: "expired", wallet: "WalletOne11", amountUsd: 39 }];
	const payouts = [{ status: "paid", wallet: "WalletOne11", amountUsd: 40 }, { status: "failed", wallet: "WalletOne11", amountUsd: 90 }];
	const stats = [
		{ challengeId: "a", fills: 4, volumeUsd: 1000, realizedUsd: 30, closes: 2, wins: 1, lastAt: 50 },
		{ challengeId: "b", fills: 2, volumeUsd: 500, realizedUsd: -80, closes: 2, wins: 1, lastAt: 40 },
		{ challengeId: "c", fills: 9, volumeUsd: 9000, realizedUsd: 700, closes: 5, wins: 5, lastAt: 90 },
	];
	const rows = buildTraders({ challenges, orders, payouts, wallets: [{ wallet: "WalletThree", firstSeen: 1, lastSeen: 2 }] }, stats);
	it("adds up one wallet's accounts, and counts only money that moved", () => {
		const t = rows.find((r) => r.wallet === "WalletOne11");
		expect(t).toMatchObject({ accounts: 2, live: 1, failed: 1, trades: 6, volumeUsd: 1500, realizedUsd: -50, winRate: 0.5, spentUsd: 79, paidOutUsd: 40, lastTradeAt: 50, names: ["Sir Lag"] });
	});
	it("keeps demo trading out of volume and PnL", () => {
		expect(rows.find((r) => r.wallet === "WalletTwo22")).toMatchObject({ accounts: 0, demos: 1, trades: 0, volumeUsd: 0, realizedUsd: 0, demoTrades: 9, winRate: null });
	});
	it("lists a wallet that only signed in, and finds people by name, wallet part or id", () => {
		expect(rows).toHaveLength(3);
		expect(findTraders(rows, "sir l").map((r) => r.wallet)).toEqual(["WalletOne11"]);
		expect(findTraders(rows, "two2").map((r) => r.wallet)).toEqual(["WalletTwo22"]);
		expect(findTraders(rows, traderId("WalletThree")).map((r) => r.wallet)).toEqual(["WalletThree"]);
		expect(findTraders(rows, "")).toEqual([]);
		expect(sortTraders(rows, "active")[0].wallet).toBe("WalletTwo22");
	});
});

describe("position rows", () => {
	const p = { symbol: "BTC", side: "long", size: 0.2, entryPrice: 48000, markPrice: 48500, unrealizedPnl: 100 };
	const orders = [
		{ symbol: "BTC", side: "sell", type: "limit", reduceOnly: true, limitPrice: 49000 },
		{ symbol: "BTC", side: "sell", type: "stop", reduceOnly: true, triggerPrice: 47000 },
		{ symbol: "ETH", side: "sell", type: "stop", reduceOnly: true, triggerPrice: 1 },
		{ symbol: "BTC", side: "buy", type: "stop", reduceOnly: false, triggerPrice: 50000 },
	];
	it("finds this position's take profit, stop loss and the price where the account fails", () => {
		const x = positionExtras(p, orders, 200);
		expect(x).toMatchObject({ tp: 49000, sl: 47000, failPrice: 47500 });
		expect(x.pnlPct).toBeCloseTo(0.0104, 4);
		expect(positionExtras({ ...p, side: "short" }, [], 200)).toMatchObject({ tp: null, sl: null, failPrice: 49500 });
		expect(positionExtras(p, [], 1e6).failPrice).toBeNull(); // cannot fall that far
	});
	it("lines up two columns", () => {
		expect(cols("Entry", "48,000", 20)).toBe("Entry         48,000");
		expect(cols("A long label here", "123456", 10)).toBe("A long label here 123456");
	});
});

describe("action names", () => {
	it("says what was done, and shows an unknown route as it is", () => {
		expect(actionText({ action: "POST /challenges/:id/orders", detail: { side: "buy", size: 2, symbol: "SOL", type: "limit", limitPrice: 60, stopLoss: 55 } })).toBe("Buy 2 SOL limit @ 60 SL 55");
		expect(actionText({ action: "POST /challenges/:id/orders", detail: null })).toBe("Buy");
		expect(actionText({ action: "POST /purchases/challenge", detail: { tier: "squire", quantity: 3 } })).toBe("Started buying 3 × squire");
		expect(actionText({ action: "POST /something/new", detail: {} })).toBe("POST /something/new");
	});
});
