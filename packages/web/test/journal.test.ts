import { describe, expect, it } from "vitest";
import { flagLabel, recapText, shareHref, type JournalEntry } from "../src/lib/journal";

const entry: JournalEntry = {
  id: "j1",
  wallet: "w",
  challengeId: "ch1",
  tradeRef: "fill_9",
  symbol: "SOL",
  side: "long",
  entryPrice: 100,
  exitPrice: 104,
  size: 10,
  realizedPnl: 42.3,
  openedAt: 1,
  closedAt: 2,
  thesis: "Reclaim of the open",
  setupTags: ["Breakout"],
  mistakeTags: [],
  autoFlags: ["no_sl"],
  note: "Held to target",
  tagged: true,
};

describe("journal helpers", () => {
  it("labels auto-flags in trader language", () => {
    expect(flagLabel("no_sl")).toBe("No SL");
    expect(flagLabel("revenge_10m")).toBe("Revenge");
    expect(flagLabel("sized_up_after_loss")).toBe("Sized up");
  });

  it("builds a social recap and share href from a closed trade", () => {
    expect(recapText(entry)).toContain("SOL Long +$42.30");
    expect(recapText(entry)).toContain("Reclaim of the open");
    expect(shareHref(entry)).toContain("attach=");
    expect(shareHref(entry)).toContain("recap=");
  });
});
