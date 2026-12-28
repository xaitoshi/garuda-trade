import { useCallback, useEffect, useRef, useState } from "react";

export interface Polled<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => Promise<void>;
  /** Replace the cached value (e.g. with a fresher state returned by a POST). */
  set: (v: T) => void;
}

const FIRST_RETRY_MS = 5_000;

/** Last answers by name, so a page opened again shows them at once instead of a placeholder. Belongs to one signed-in wallet. */
const memory = new Map<string, unknown>();
let owner = 0;
export const forgetPolls = () => {
  owner++;
  memory.clear();
};
/** Loads an answer before its page is opened, so the page draws once. A failure is silent: the page asks again itself. */
export function warm(name: string, fn: () => Promise<unknown>): void {
  if (memory.has(name)) return;
  const mine = owner;
  void fn().then((v) => { if (mine === owner && !memory.has(name)) memory.set(name, v); }, () => undefined);
}

/** Run `fn` now and every `ms`; pauses while the tab is hidden. `key` restarts it. `remember` names the answer in `memory`. */
export function usePoll<T>(fn: () => Promise<T>, ms: number, key: unknown, enabled = true, remember?: string): Polled<T> {
  const [data, setData] = useState<T | undefined>(() => (remember ? (memory.get(remember) as T | undefined) : undefined));
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(enabled && data === undefined);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const nameRef = useRef(remember);
  nameRef.current = remember;
  const alive = useRef(true);
  // Requests belong to one run of the effect (one `key`): a late answer from a previous key is dropped, and a tick is
  // skipped while this run's previous request is still open, so a slow API never piles requests up.
  const gen = useRef(0);
  const inFlight = useRef(false);
  // Nothing loaded yet for this key: a failed first request is tried again soon instead of after a whole interval.
  const loaded = useRef(false);

  const run = useCallback(async (g: number) => {
    inFlight.current = true;
    try {
      const v = await fnRef.current();
      if (alive.current && g === gen.current) {
        loaded.current = true;
        if (nameRef.current) memory.set(nameRef.current, v);
        setData(v);
        setError(undefined);
      }
    } catch (e) {
      if (alive.current && g === gen.current) setError(e);
    } finally {
      if (g === gen.current) {
        inFlight.current = false;
        if (alive.current) setLoading(false);
      }
    }
  }, []);

  /** Fetch now, even if a poll is open (after an order the caller wants the fresh state). */
  const reload = useCallback(() => run(gen.current), [run]);

  useEffect(() => {
    alive.current = true;
    const g = ++gen.current;
    inFlight.current = false;
    loaded.current = false;
    if (!enabled) {
      setLoading(false);
      return () => void (alive.current = false);
    }
    const known = nameRef.current ? (memory.get(nameRef.current) as T | undefined) : undefined;
    if (known !== undefined) setData(known);
    setLoading(known === undefined);
    void run(g);
    const t = setInterval(() => {
      if (document.visibilityState !== "hidden" && !inFlight.current) void run(g);
    }, ms);
    const first = setInterval(() => {
      if (loaded.current || ms <= FIRST_RETRY_MS) clearInterval(first);
      else if (document.visibilityState !== "hidden" && !inFlight.current) void run(g);
    }, FIRST_RETRY_MS);
    return () => {
      alive.current = false;
      clearInterval(t);
      clearInterval(first);
    };
  }, [ms, key, enabled, run]);

  return { data, error, loading, reload, set: setData };
}

export function useNow(ms = 1000): number {
  const [n, setN] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setN(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return n;
}

/** True while a media query matches; follows changes (rotation, resizing). */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => typeof window !== "undefined" && window.matchMedia(query).matches);
  useEffect(() => {
    const q = window.matchMedia(query);
    const update = () => setOn(q.matches);
    update();
    q.addEventListener("change", update);
    return () => q.removeEventListener("change", update);
  }, [query]);
  return on;
}
