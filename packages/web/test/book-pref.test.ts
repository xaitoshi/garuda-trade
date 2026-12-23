import { describe, expect, it } from "vitest";
import { ORDER_BOOK_KEY, bookOpenFromStored, readBookOpen, storedBookValue, writeBookOpen } from "../src/lib/bookPref";

function mem(initial: string | null = null) {
  const box = { value: initial };
  return {
    box,
    getItem(key: string) {
      return key === ORDER_BOOK_KEY ? box.value : null;
    },
    setItem(key: string, value: string) {
      if (key === ORDER_BOOK_KEY) box.value = value;
    },
  };
}

describe("order book visibility", () => {
  it("stays open unless the stored value is hidden", () => {
    expect(bookOpenFromStored(null)).toBe(true);
    expect(bookOpenFromStored(undefined)).toBe(true);
    expect(bookOpenFromStored("shown")).toBe(true);
    expect(bookOpenFromStored("1")).toBe(true);
    expect(bookOpenFromStored("")).toBe(true);
    expect(bookOpenFromStored("hidden")).toBe(false);
    expect(storedBookValue(true)).toBe("shown");
    expect(storedBookValue(false)).toBe("hidden");
  });

  it("reads and writes garuda.orderbook, and treats a dead store as open", () => {
    const store = mem();
    expect(readBookOpen(store)).toBe(true);
    writeBookOpen(false, store);
    expect(store.box.value).toBe("hidden");
    expect(readBookOpen(store)).toBe(false);
    writeBookOpen(true, store);
    expect(readBookOpen(store)).toBe(true);

    expect(readBookOpen(null)).toBe(true);
    expect(() => writeBookOpen(false, null)).not.toThrow();
    const broken = {
      getItem() {
        throw new Error("private");
      },
      setItem() {
        throw new Error("private");
      },
    };
    expect(readBookOpen(broken)).toBe(true);
    expect(() => writeBookOpen(false, broken)).not.toThrow();
  });
});
