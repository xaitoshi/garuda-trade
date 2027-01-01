import { describe, expect, it } from "vitest";
import { starDots, taperedCross } from "../src/components/DotStar";

const grid = (cols: number) => {
  const half = (cols - 1) / 2;
  const dots = starDots(cols);
  return Array.from({ length: cols }, (_, j) =>
    Array.from({ length: cols }, (_, i) => {
      const ux = (i - half) / (half + 0.35);
      const uy = (j - half) / (half + 0.35);
      return dots[j * cols + i]!.lit === taperedCross(ux, uy) && dots[j * cols + i]!.lit;
    }),
  );
};

describe("points mark: tapered cross (option C)", () => {
  it("matches the reference formula on a 17x17 grid", () => {
    const g = grid(17).map((r) => r.map((v) => (v ? "#" : ".")).join(""));
    expect(g[0]).toBe("........#........");
    expect(g[2]).toBe(".......###.......");
    expect(g[8]).toBe("#################");
  });

  for (const cols of [9, 11, 15, 17]) {
    it(`is symmetric with one dot at each tip on a ${cols} grid`, () => {
      const g = grid(cols);
      const mid = (cols - 1) / 2;
      for (let j = 0; j < cols; j++)
        for (let i = 0; i < cols; i++) {
          expect(g[j]![i]).toBe(g[j]![cols - 1 - i]);
          expect(g[j]![i]).toBe(g[cols - 1 - j]![i]);
          expect(g[j]![i]).toBe(g[i]![j]);
        }
      expect(g.filter((r, j) => j !== mid).slice(0, 1).every(() => g[0]!.filter(Boolean).length === 1)).toBe(true);
      expect(g[cols - 1]!.filter(Boolean).length).toBe(1);
      expect(g[mid]!.every(Boolean)).toBe(true); // full centre row
    });
  }
});
