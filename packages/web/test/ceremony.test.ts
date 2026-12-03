import { describe, expect, it } from "vitest";
import { PREVIEW_CEREMONY, ceremonyCopy, ceremonyShareText, unseenCeremony, xIntentUrl } from "../src/lib/ceremony";

describe("ceremony", () => {
  it("describes a graduation and builds an X intent without posting", () => {
    expect(ceremonyCopy(PREVIEW_CEREMONY).eyebrow).toBe("Graduation");
    const text = ceremonyShareText(PREVIEW_CEREMONY);
    expect(text).toMatch(/Knight Lv\.1/);
    expect(text).toMatch(/\$10,000/);
    const url = xIntentUrl(text);
    expect(url.startsWith("https://x.com/intent/tweet?text=")).toBe(true);
    expect(url).not.toMatch(/api\.x\.com/);
  });

  it("shows a ceremony once", () => {
    const a = { ...PREVIEW_CEREMONY, id: "a" };
    const b = { ...PREVIEW_CEREMONY, id: "b", seenAt: 1 };
    expect(unseenCeremony([b, a])?.id).toBe("a");
    expect(unseenCeremony([b])).toBeUndefined();
  });
});
