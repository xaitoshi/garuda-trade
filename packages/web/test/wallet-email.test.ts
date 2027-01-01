import { describe, expect, it } from "vitest";
import { shouldPromptForEmail } from "../src/lib/walletEmail";

describe("wallet email prompt", () => {
  it("opens only when the owner has no email and has not skipped", () => {
    expect(shouldPromptForEmail(null)).toBe(false);
    expect(shouldPromptForEmail({ email: null, promptDismissed: false })).toBe(true);
    expect(shouldPromptForEmail({ email: null, promptDismissed: true })).toBe(false);
    expect(shouldPromptForEmail({ email: "ada@garuda.markets", promptDismissed: false })).toBe(false);
  });
});
