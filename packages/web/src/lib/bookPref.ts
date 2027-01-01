/** Side order book on the trading terminal. Missing, or anything other than "hidden", stays open (today's layout). */
export const ORDER_BOOK_KEY = "garuda.orderbook";

export function bookOpenFromStored(raw: string | null | undefined): boolean {
  return raw !== "hidden";
}

export function storedBookValue(open: boolean): "shown" | "hidden" {
  return open ? "shown" : "hidden";
}

type GetStore = { getItem(key: string): string | null };
type SetStore = { setItem(key: string, value: string): void };

function safeLocal(): (GetStore & SetStore) | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export function readBookOpen(storage?: GetStore | null): boolean {
  try {
    const store = storage === undefined ? safeLocal() : storage;
    if (!store) return true;
    return bookOpenFromStored(store.getItem(ORDER_BOOK_KEY));
  } catch {
    return true;
  }
}

export function writeBookOpen(open: boolean, storage?: SetStore | null): void {
  try {
    const store = storage === undefined ? safeLocal() : storage;
    store?.setItem(ORDER_BOOK_KEY, storedBookValue(open));
  } catch {
    /* private mode */
  }
}
