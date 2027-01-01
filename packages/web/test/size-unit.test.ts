import { describe, expect, it } from "vitest";
import { roundSize, sizeStep } from "../src/lib/trade";
import { baseFromUsd, baseUnitLabel, convertSizeInput, formatSizeInput, readSizeUnit, sizePrice, stepDecimals, usdPerBase, writeSizeUnit, SIZE_UNIT_KEY } from "../src/lib/sizeUnit";

const mem = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
};

describe("USD size conversion", () => {
  it("floors SOL, ETH and BTC so the notional never exceeds the typed dollars", () => {
    // Near $100 the SOL step is 0.01 (the existing sizeStep example). 2000 / 93 = 21.505… → 21.50.
    expect(sizeStep(93)).toBeCloseTo(0.01, 10);
    expect(baseFromUsd(2000, 93, "SOL")).toBe(21.5);
    expect(21.5 * 93).toBeLessThanOrEqual(2000);

    // At $140 the step is 0.001. 2000 / 140 = 14.285714… → 14.285, notional $1,999.90.
    expect(sizeStep(140)).toBeCloseTo(0.001, 10);
    expect(baseFromUsd(2000, 140, "SOL")).toBe(14.285);
    expect(14.285 * 140).toBeLessThanOrEqual(2000);

    // ETH step 0.0001. 2000 / 3200 = 0.625 exactly.
    expect(baseFromUsd(2000, 3200, "ETH")).toBe(0.625);
    expect(0.625 * 3200).toBeLessThanOrEqual(2000);

    // BTC step 0.00001. 2000 / 78000 = 0.02564102… → 0.02564.
    expect(baseFromUsd(2000, 78_000, "BTC")).toBe(0.02564);
    expect(0.02564 * 78_000).toBeLessThanOrEqual(2000);
  });

  it("floors partial steps and returns zero below one step", () => {
    // 2.799 / 140 = 0.019992…, step 0.001 → 0.019. Notional $2.66, under $2.799.
    expect(baseFromUsd(2.799, 140, "SOL")).toBe(0.019);
    expect(0.019 * 140).toBeLessThanOrEqual(2.799);
    // One step of SOL at $93 is $0.93. Less than that cannot be ordered.
    expect(baseFromUsd(0.5, 93, "SOL")).toBe(0);
    expect(baseFromUsd(0.92, 93, "SOL")).toBe(0);
    expect(baseFromUsd(0.93, 93, "SOL")).toBe(0.01);
  });

  it("stays under the typed dollars across prices and amounts", () => {
    const prices = [0.4, 1.08, 93, 140.05, 999.99, 3200, 78_432.1];
    const amounts = [1, 2.8, 10, 200, 2000, 50_000];
    for (const price of prices) {
      for (const usd of amounts) {
        const base = baseFromUsd(usd, price, "SOL");
        expect(base).toBe(roundSize(base, price));
        expect(base * price).toBeLessThanOrEqual(usd + 1e-6);
      }
    }
  });

  it("treats USDJPY size as already in dollars, and EURUSD as dollars per euro", () => {
    expect(usdPerBase("USDJPY", 161.871)).toBe(1);
    expect(baseFromUsd(2000, 161.871, "USDJPY")).toBe(2000);
    expect(baseFromUsd(2000, 161.871, "USDJPY-PERP")).toBe(2000);

    expect(usdPerBase("EURUSD", 1.08)).toBe(1.08);
    const eur = baseFromUsd(2000, 1.08, "EURUSD");
    expect(eur).toBe(roundSize(2000 / 1.08, 1.08));
    expect(eur * 1.08).toBeLessThanOrEqual(2000 + 1e-6);
    expect(baseUnitLabel("SOL")).toBe("SOL");
    expect(baseUnitLabel("EURUSD")).toBe("EUR");
    expect(baseUnitLabel("USDJPY")).toBe("USDJPY");
  });

  it("uses the limit for a limit and the trigger for a stop, else the mark", () => {
    expect(sizePrice("market", 140, 0, 0)).toBe(140);
    expect(sizePrice("limit", 140, 135.5, 0)).toBe(135.5);
    expect(sizePrice("limit", 140, 0, 0)).toBe(140);
    expect(sizePrice("stop", 140, 0, 150)).toBe(150);
    expect(sizePrice("stop", 140, 0, 0)).toBe(140);
    expect(sizePrice("market", 0, 0, 0)).toBe(0);
    // A limit far from the mark sizes off the limit, still floored.
    const base = baseFromUsd(2000, sizePrice("limit", 140, 150, 0), "SOL");
    expect(sizeStep(150)).toBeCloseTo(0.001, 10);
    expect(base).toBe(13.333);
    expect(base * 150).toBeLessThanOrEqual(2000);
  });

  it("converts the typed field both ways and leaves it alone when it cannot", () => {
    expect(convertSizeInput("14.28", "base", "usd", 140, "SOL")).toBe("1999.2");
    expect(convertSizeInput("2000", "usd", "base", 140, "SOL")).toBe("14.285");
    expect(convertSizeInput("2000", "usd", "usd", 140, "SOL")).toBe("2000");
    expect(convertSizeInput("", "base", "usd", 140, "SOL")).toBe("");
    expect(convertSizeInput("2000", "usd", "base", 0, "SOL")).toBe("2000");
    expect(convertSizeInput("0.10", "usd", "base", 140, "SOL")).toBe("0");
    expect(formatSizeInput(2000, 2)).toBe("2000");
    expect(formatSizeInput(0.02564, stepDecimals(78_000))).toBe("0.02564");
    expect(formatSizeInput(0, 2)).toBe("");
  });

  it("remembers usd and treats anything else as the base asset", () => {
    const box = mem();
    expect(readSizeUnit(box)).toBe("base");
    writeSizeUnit("usd", box);
    expect(box.getItem(SIZE_UNIT_KEY)).toBe("usd");
    expect(readSizeUnit(box)).toBe("usd");
    writeSizeUnit("base", box);
    expect(readSizeUnit(box)).toBe("base");
    box.setItem(SIZE_UNIT_KEY, "sol");
    expect(readSizeUnit(box)).toBe("base");
    expect(readSizeUnit({ getItem: () => { throw new Error("blocked"); }, setItem: () => undefined })).toBe("base");
    expect(() => writeSizeUnit("usd", { getItem: () => null, setItem: () => { throw new Error("blocked"); } })).not.toThrow();
  });
});
