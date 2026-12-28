import { describe, expect, it } from "vitest";
import { onlyLastBarMoved } from "../src/components/Chart";

const bar = (time: number, close: number) => ({ time, open: 1, high: 2, low: 0.5, close, volume: 3 });

describe("chart price tick", () => {
  const a = [bar(1, 1), bar(2, 1.1), bar(3, 1.2)];
  it("a tick on the newest bar is an update, not a redraw", () => {
    expect(onlyLastBarMoved(a, [...a.slice(0, 2), bar(3, 1.4)])).toBe(true);
  });
  it("a new bar, older history or a revised old bar redraws", () => {
    expect(onlyLastBarMoved(a, [...a, bar(4, 1)])).toBe(false);
    expect(onlyLastBarMoved(a, [bar(0, 1), bar(1, 1), bar(2, 1.1)])).toBe(false);
    expect(onlyLastBarMoved(a, [bar(1, 1), bar(2, 9), bar(3, 1.2)])).toBe(false);
    expect(onlyLastBarMoved([], [])).toBe(false);
  });
});
