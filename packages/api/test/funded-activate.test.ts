import { describe, expect, it } from "vitest";
import { buildApp } from "../src/app.js";
import type { FundedLivePort, FundedSubaccountView } from "../src/funded-live-port.js";
import { makeRig } from "./helpers.js";

const TOKEN = "admin-token-for-tests-0123456789abcdef";
const headers = { authorization: `Bearer ${TOKEN}` };

function account(over: Partial<FundedSubaccountView> = {}): FundedSubaccountView {
  return {
    challengeId: "ch_wait",
    subaccountIndex: 0,
    traderPdaIndex: 0,
    status: "awaiting_activation",
    onchain: true,
    accountSizeUsd: 5000,
    collateralUsd: 0,
    halted: false,
    drift: false,
    positions: [],
    ...over,
  };
}

function port(opts: { accountMode?: "main" | "subaccount"; rows?: FundedSubaccountView[] } = {}): FundedLivePort {
  const rows = new Map((opts.rows ?? [account()]).map((r) => [r.challengeId, { ...r }]));
  const accountMode = opts.accountMode ?? "main";
  const view = (id: string) => rows.get(id);
  return {
    mode: "dry_run",
    healthLabel: () => "dry_run",
    halted: () => false,
    async submit() {
      return { ok: false, reason: "unused" };
    },
    async recordDryRun() {},
    async notePnl() {},
    async publicFills() {
      return [];
    },
    async status() {
      return {
        mode: "dry_run",
        halted: false,
        markets: ["SOL"],
        dailyPnlUsd: 0,
        exposureUsd: 0,
        accountMode,
        accounts: [...rows.values()],
      };
    },
    async halt() {},
    async resume() {},
    async haltAccount(id) {
      const row = view(id);
      if (!row) throw new Error("missing");
      row.halted = true;
    },
    async resumeAccount(id) {
      const row = view(id);
      if (!row) throw new Error("missing");
      row.halted = false;
    },
    async fundAccount(id) {
      return { ok: false, reason: "funding_manual", status: view(id)?.status ?? "missing" };
    },
    async activateAccount(id) {
      const row = view(id);
      if (!row) throw new Error("subaccount_missing");
      const ready = accountMode === "main" ? row.status === "awaiting_activation" || row.status === "deposit_confirmed" : row.status === "deposit_confirmed";
      if (!ready) throw new Error(accountMode === "main" ? "not_ready_to_activate" : "deposit_not_confirmed");
      row.status = "funded";
      return { ...row };
    },
    async pauseAccount(id) {
      const row = view(id);
      if (!row) throw new Error("subaccount_missing");
      if (row.status !== "funded") throw new Error("not_active");
      row.status = "paused";
      return { ...row };
    },
    async unpauseAccount(id) {
      const row = view(id);
      if (!row) throw new Error("subaccount_missing");
      if (row.status !== "paused") throw new Error("not_paused");
      row.status = "funded";
      return { ...row };
    },
  };
}

describe("admin funded-live activate", () => {
  it("exposes account mode and activates a main-mode awaiting_activation account to funded", async () => {
    const { svc } = makeRig();
    const app = buildApp({ service: svc, fundedLive: port(), adminToken: TOKEN, rateLimits: false });
    const listed = await app.inject({ method: "GET", url: "/admin/funded-live", headers });
    expect(listed.json().accountMode).toBe("main");
    expect(listed.json().accounts[0].status).toBe("awaiting_activation");
    const activated = await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch_wait/activate", headers });
    expect(activated.statusCode).toBe(200);
    expect(activated.json().account.status).toBe("funded");
    expect(activated.json().accounts[0].status).toBe("funded");
  });

  it("returns not_ready_to_activate when a main-mode account is already funded", async () => {
    const { svc } = makeRig();
    const app = buildApp({
      service: svc,
      fundedLive: port({ rows: [account({ status: "funded" })] }),
      adminToken: TOKEN,
      rateLimits: false,
    });
    const res = await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch_wait/activate", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "not_ready_to_activate" });
  });

  it("returns deposit_not_confirmed in subaccount mode until the deposit is confirmed", async () => {
    const { svc } = makeRig();
    const app = buildApp({
      service: svc,
      fundedLive: port({ accountMode: "subaccount", rows: [account({ status: "awaiting_deposit", subaccountIndex: 3, onchain: true })] }),
      adminToken: TOKEN,
      rateLimits: false,
    });
    const res = await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch_wait/activate", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "deposit_not_confirmed" });
  });

  it("fund always reports funding_manual and does not change status", async () => {
    const { svc } = makeRig();
    const app = buildApp({ service: svc, fundedLive: port(), adminToken: TOKEN, rateLimits: false });
    const res = await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch_wait/fund", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().fund).toMatchObject({ ok: false, reason: "funding_manual", status: "awaiting_activation" });
  });

  it("pause of a non-active account returns not_active", async () => {
    const { svc } = makeRig();
    const app = buildApp({ service: svc, fundedLive: port(), adminToken: TOKEN, rateLimits: false });
    const res = await app.inject({ method: "POST", url: "/admin/funded-live/accounts/ch_wait/pause", headers });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "not_active" });
  });
});
