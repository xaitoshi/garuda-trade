import { describe, expect, it } from "vitest";
import {
  clearLeverageLock,
  leverageLockKey,
  readLeverageLock,
  resolveTicketLeverage,
  sizeLeverageReadout,
  writeLeverageLock,
} from "../src/lib/leverageLock";

const mem = () => {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
  };
};

describe("per-pair leverage lock", () => {
  it("stores a positive integer per symbol and treats junk as unlocked", () => {
    const box = mem();
    expect(readLeverageLock("SOL", box)).toBeUndefined();
    expect(leverageLockKey("SOL")).toBe("garuda.leverageLock.SOL");
    writeLeverageLock("sol", 1, box);
    expect(box.getItem("garuda.leverageLock.SOL")).toBe("1");
    expect(readLeverageLock("SOL-PERP", box)).toBe(1);
    expect(readLeverageLock("BTC", box)).toBeUndefined();

    writeLeverageLock("BTC", 2, box);
    expect(readLeverageLock("BTC", box)).toBe(2);
    expect(readLeverageLock("SOL", box)).toBe(1);

    clearLeverageLock("SOL", box);
    expect(readLeverageLock("SOL", box)).toBeUndefined();
    expect(readLeverageLock("BTC", box)).toBe(2);

    for (const junk of ["", "0", "1.5", "nope", "-1", "01"]) {
      box.setItem(leverageLockKey("ETH"), junk);
      expect(readLeverageLock("ETH", box)).toBeUndefined();
    }
    writeLeverageLock("ETH", 0, box);
    expect(readLeverageLock("ETH", box)).toBeUndefined();
    writeLeverageLock("ETH", 4.2, box);
    expect(readLeverageLock("ETH", box)).toBe(4);
  });

  it("ignores a storage throw and still reports unlocked", () => {
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    };
    expect(readLeverageLock("SOL", blocked)).toBeUndefined();
    expect(() => writeLeverageLock("SOL", 1, blocked)).not.toThrow();
    expect(() => clearLeverageLock("SOL", blocked)).not.toThrow();
  });

  it("keeps the unlocked default at 5× and lets a lock replace it, both clamped to the cap", () => {
    expect(resolveTicketLeverage(5, undefined, 10)).toBe(5);
    expect(resolveTicketLeverage(5, undefined, 2)).toBe(2);
    expect(resolveTicketLeverage(8, undefined, 10)).toBe(8);
    expect(resolveTicketLeverage(8, 1, 10)).toBe(1);
    expect(resolveTicketLeverage(5, 1, 10)).toBe(1);
    expect(resolveTicketLeverage(5, 15, 10)).toBe(10);
    expect(resolveTicketLeverage(5, 8, 2)).toBe(2);
    expect(resolveTicketLeverage(Number.NaN, undefined, 10)).toBe(5);
    expect(resolveTicketLeverage(5, undefined, 0)).toBe(1);
  });

  it("describes the rail, a typed size, and the empty field", () => {
    expect(sizeLeverageReadout({ pct: null, notional: 0, equity: 10_000, ticketLeverage: 5 })).toBe("100% = 5.0× equity");
    expect(sizeLeverageReadout({ pct: 1, notional: 10_000, equity: 10_000, ticketLeverage: 1 })).toBe("100% = 1.0× equity");
    expect(sizeLeverageReadout({ pct: 1, notional: 50_000, equity: 10_000, ticketLeverage: 5 })).toBe("100% = 5.0× equity");
    expect(sizeLeverageReadout({ pct: 0.5, notional: 0, equity: 10_000, ticketLeverage: 5 })).toBe("50% = 2.5× equity");
    expect(sizeLeverageReadout({ pct: null, notional: 2_300, equity: 10_000, ticketLeverage: 5 })).toBe("≈ 0.2× equity");
    expect(sizeLeverageReadout({ pct: null, notional: 14_000, equity: 10_000, ticketLeverage: 1 })).toBe("≈ 1.4× equity");
    expect(sizeLeverageReadout({ pct: null, notional: 0, equity: 10_000, ticketLeverage: 1, sized: true })).toBe("≈ —");
  });
});
