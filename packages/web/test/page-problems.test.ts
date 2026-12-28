// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { watchPageProblems } from "../src/lib/pageProblems";

afterEach(() => sessionStorage.clear());
const fail = (message: string) => window.dispatchEvent(new ErrorEvent("error", { message }));

describe("page problems", () => {
  it("reports an error once, without links, and ignores extensions", () => {
    const say = vi.fn(), stop = watchPageProblems(say);
    fail("x is undefined at https://garuda.markets/assets/a.js");
    fail("x is undefined at https://garuda.markets/assets/a.js");
    fail("chrome-extension://abc failed");
    expect(say.mock.calls).toEqual([["page_error", "x is undefined at"]]);
    stop();
  });
  it("tells on the next load that the tab died, but not after a normal exit", () => {
    const first = watchPageProblems(vi.fn());
    window.dispatchEvent(new Event("pagehide"));
    const calm = vi.fn(), second = watchPageProblems(calm);
    expect(calm).not.toHaveBeenCalled();
    // no pagehide this time: the mark stays, as after a crash
    const later = vi.fn(), third = watchPageProblems(later);
    expect(later).toHaveBeenCalledWith("page_crash", expect.stringContaining("The tab died on"));
    first(); second(); third();
  });
});
