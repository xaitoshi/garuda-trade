import { describe, expect, it } from "vitest";
import { plotBraille } from "../src/lib/echoesAscii";

describe("echoes drawing", () => {
  it("draws a line", () => expect(plotBraille([1, 3, 2], 6, 3).bits.flat().some((b) => b > 0)).toBe(true));
  // Each of these froze the tab: the line walk waited to land on a point that is not a number.
  it.each([[[1, NaN, 2]], [[NaN, NaN]], [[1, Infinity, 2]]])("returns on missing prices: %j", (series) => {
    expect(plotBraille(series, 6, 3).rows).toBe(3);
  });
});
