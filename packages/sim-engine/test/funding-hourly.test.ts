import { describe, expect, it } from "vitest";
import { SimAccount, SimEngine } from "../src/index.js";
import { solBook } from "./helpers.js";

// Funding used to append one ledger row per market tick (~86k rows per position per day). It now keeps one open
// entry per symbol per UTC hour and writes it to the ledger when the hour closes or the position changes.
const H0 = Math.floor(1_700_000_000_000 / 3_600_000) * 3_600_000; // start of a UTC hour
const SEC = 1_000;
const HOUR = 3_600_000;

function open(size = 100) {
  const acct = new SimAccount({ id: "f", startingBalance: 25_000 });
  const eng = new SimEngine();
  eng.submit(acct, { symbol: "SOL", side: "buy", size, type: "market" }, solBook(H0), H0);
  return { acct, eng };
}

describe("hourly funding entries", () => {
  it("a tick every second for an hour leaves one open entry and charges the same total", () => {
    const { acct, eng } = open();
    const start = acct.balance;
    for (let t = H0 + SEC; t < H0 + HOUR; t += SEC) eng.accrueFunding(acct, "SOL", 100, 0.0001, t);
    expect(acct.fundingPayments).toHaveLength(0);
    expect(acct.pendingFunding.size).toBe(1);
    const expected = 100 * 100 * 0.0001 * ((HOUR - SEC) / HOUR);
    expect(acct.fundingPaid).toBeCloseTo(expected, 9);
    expect(acct.balance).toBeCloseTo(start - expected, 6);
    expect(acct.fundingLedger()).toHaveLength(1);
    expect(acct.fundingLedger()[0]!.amount).toBeCloseTo(expected, 9);
  });

  it("closes the entry into the ledger when the UTC hour turns", () => {
    const { acct, eng } = open();
    for (let t = H0 + 60 * SEC; t <= H0 + 3 * HOUR; t += 60 * SEC) eng.accrueFunding(acct, "SOL", 100, 0.0001, t);
    // hours 0, 1 and 2 closed; the tick exactly at H0+3h opened hour 3
    expect(acct.fundingPayments).toHaveLength(3);
    expect(acct.pendingFunding.size).toBe(1);
    const total = acct.fundingLedger().reduce((s, p) => s + p.amount, 0);
    expect(total).toBeCloseTo(100 * 100 * 0.0001 * 3, 9);
    expect(acct.fundingPaid).toBeCloseTo(total, 9);
  });

  it("starts a new entry when the position size changes, and flushes when flat", () => {
    const { acct, eng } = open();
    eng.accrueFunding(acct, "SOL", 100, 0.0001, H0 + 10 * SEC);
    eng.submit(acct, { symbol: "SOL", side: "buy", size: 50, type: "market" }, solBook(H0 + 20 * SEC), H0 + 20 * SEC);
    eng.accrueFunding(acct, "SOL", 100, 0.0001, H0 + 30 * SEC);
    expect(acct.fundingPayments).toHaveLength(1);
    expect(acct.pendingFunding.get("SOL")!.positionSize).toBe(150);
    eng.submit(acct, { symbol: "SOL", side: "sell", size: 150, type: "market" }, solBook(H0 + 40 * SEC), H0 + 40 * SEC);
    eng.accrueFunding(acct, "SOL", 100, 0.0001, H0 + 50 * SEC);
    expect(acct.pendingFunding.size).toBe(0);
    expect(acct.fundingPayments).toHaveLength(2);
  });

  it("restores the open entry from saved state without double counting", () => {
    const { acct, eng } = open();
    for (let t = H0 + SEC; t <= H0 + 90 * 60 * SEC; t += 5 * SEC) eng.accrueFunding(acct, "SOL", 100, 0.0001, t);
    const back = SimAccount.restore({
      id: "f",
      startingBalance: 25_000,
      orders: [...acct.orders.values()],
      fills: acct.fills,
      fundingPayments: acct.fundingPayments,
      pendingFunding: [...acct.pendingFunding.values()],
      fundingAccruedTo: Object.fromEntries(acct.fundingAccruedTo),
    });
    expect(back.balance).toBeCloseTo(acct.balance, 6);
    expect(back.fundingPaid).toBeCloseTo(acct.fundingPaid, 9);
    // accrual continues into the restored open entry
    eng.accrueFunding(back, "SOL", 100, 0.0001, H0 + 90 * 60 * SEC + 5 * SEC);
    expect(back.fundingPayments).toHaveLength(acct.fundingPayments.length);
  });
});
