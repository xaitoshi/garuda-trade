import { readFileSync } from "node:fs";
import { describe, expect, it, beforeEach } from "vitest";
import {
  CHART_THEME_KEY,
  chartThemeFromStored,
  getChartTheme,
  readChartTheme,
  resetChartThemeMemory,
  setChartTheme,
  subscribeChartTheme,
  writeChartTheme,
} from "../src/lib/chartTheme";

function mem(initial: string | null = null) {
  const box = { value: initial };
  return {
    box,
    getItem(key: string) {
      return key === CHART_THEME_KEY ? box.value : null;
    },
    setItem(key: string, value: string) {
      if (key === CHART_THEME_KEY) box.value = value;
    },
  };
}

describe("chart theme preference", () => {
  beforeEach(() => {
    resetChartThemeMemory();
  });

  it("defaults to the candlestick chart unless dotted or ascii is stored", () => {
    expect(chartThemeFromStored(null)).toBe("default");
    expect(chartThemeFromStored(undefined)).toBe("default");
    expect(chartThemeFromStored("")).toBe("default");
    expect(chartThemeFromStored("candles")).toBe("default");
    expect(chartThemeFromStored("default")).toBe("default");
    expect(chartThemeFromStored("dotted")).toBe("dotted");
    expect(chartThemeFromStored("ascii")).toBe("ascii");
  });

  it("reads and writes garuda.chartTheme, and treats a dead store as default", () => {
    const store = mem();
    expect(readChartTheme(store)).toBe("default");
    writeChartTheme("dotted", store);
    expect(store.box.value).toBe("dotted");
    expect(readChartTheme(store)).toBe("dotted");
    writeChartTheme("ascii", store);
    expect(readChartTheme(store)).toBe("ascii");
    writeChartTheme("default", store);
    expect(readChartTheme(store)).toBe("default");

    expect(readChartTheme(null)).toBe("default");
    expect(() => writeChartTheme("dotted", null)).not.toThrow();
    const broken = {
      getItem() {
        throw new Error("private");
      },
      setItem() {
        throw new Error("private");
      },
    };
    expect(readChartTheme(broken)).toBe("default");
    expect(() => writeChartTheme("ascii", broken)).not.toThrow();
  });

  it("notifies subscribers when the theme changes", () => {
    const store = mem();
    const seen: string[] = [];
    const stop = subscribeChartTheme(() => seen.push(getChartTheme()));
    setChartTheme("dotted", store);
    setChartTheme("ascii", store);
    setChartTheme("default", store);
    stop();
    setChartTheme("dotted", store);
    expect(seen).toEqual(["dotted", "ascii", "default"]);
    expect(store.box.value).toBe("dotted");
  });
});

describe("chart style toggle wiring", () => {
  it("puts the Default / Dotted / ASCII control in Account and Social profile settings", () => {
    const account = readFileSync(new URL("../src/components/AccountMenu.tsx", import.meta.url), "utf8");
    const social = readFileSync(new URL("../src/pages/Social.tsx", import.meta.url), "utf8");
    const toggle = readFileSync(new URL("../src/components/ChartStyleToggle.tsx", import.meta.url), "utf8");
    const theme = readFileSync(new URL("../src/lib/chartTheme.ts", import.meta.url), "utf8");
    const chart = readFileSync(new URL("../src/components/Chart.tsx", import.meta.url), "utf8");
    expect(account).toContain("ChartStyleToggle");
    expect(account).toContain("account-chart-style");
    expect(account).toContain("Chart style");
    expect(social).toContain("ChartStyleToggle");
    expect(social).toContain("profile-settings");
    expect(social).toContain("Profile settings");
    expect(toggle).toContain('data-testid="chart-style"');
    expect(toggle).toContain("chart-style-${id}");
    expect(theme).toContain('label: "Default"');
    expect(theme).toContain('label: "Dotted"');
    expect(theme).toContain('label: "ASCII"');
    expect(chart).toContain("paintDotted");
    expect(chart).toContain("paintAscii");
    expect(chart).toContain("chart-theme-layer");
    expect(chart).toContain("useChartTheme");
  });
});
