import { describe, expect, it } from "vitest";
import { closeNotice, reverseNotice } from "../src/lib/positionActions";

describe("position action notices", () => {
  it("names the new side after a reverse", () => {
    expect(reverseNotice({ accepted: true, closed: true, reversed: true, toSide: "short", symbol: "SOL" })).toEqual({
      ok: true,
      text: "Reversed SOL to short.",
    });
  });

  it("says the book is closed when the opposite side did not open", () => {
    expect(reverseNotice({ accepted: false, closed: true, reversed: false, reason: "leverage_cap_exceeded", symbol: "SOL" }).text).toBe(
      "Closed SOL, but the reverse did not open: leverage cap exceeded.",
    );
  });

  it("reports a close fill and a close rejection", () => {
    expect(closeNotice("SOL", true).text).toBe("Closed SOL.");
    expect(closeNotice("SOL", false, "reduce_only_no_position").ok).toBe(false);
  });
});
