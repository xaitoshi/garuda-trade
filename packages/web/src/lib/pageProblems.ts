import { journeyStep } from "./journey";

const OPEN = "garuda.open";
const FREEZE_MS = 2000;
/** Browser and wallet extensions throw into our page. Theirs is not ours to fix. */
const NOISE = /extension:|ResizeObserver loop|^Script error\.?$|AbortError|user rejected|cancelled/i;

/**
 * Notices when the page breaks: an uncaught error, a freeze of two seconds or more, and a tab that died (the mark left
 * in the tab's own storage is still there on the next load). Each message is sent once per visit.
 */
export function watchPageProblems(report: typeof journeyStep = journeyStep): () => void {
  const sent = new Set<string>();
  const say = (kind: "page_error" | "page_freeze" | "page_crash", text: string) => {
    const t = text.replace(/https?:\/\/\S+/g, "").replace(/\s+/g, " ").trim().slice(0, 90);
    if (!t || NOISE.test(text) || sent.has(kind + t) || sent.size >= 8) return;
    sent.add(kind + t);
    report(kind, t);
  };
  const store = { get: () => { try { return sessionStorage.getItem(OPEN); } catch { return null; } }, set: (v: string | null) => { try { if (v === null) sessionStorage.removeItem(OPEN); else sessionStorage.setItem(OPEN, v); } catch { /* storage off */ } } };
  const died = store.get();
  if (died) say("page_crash", `The tab died on ${died}`);
  const mark = () => store.set(location.pathname.replace(/\/(terminal|barracks|revive|a)\/[^/]+/, "/$1/:id"));
  const unmark = () => store.set(null);
  mark();
  const beat = window.setInterval(mark, 5000);
  const error = (e: ErrorEvent) => say("page_error", e.message || "error");
  const rejection = (e: PromiseRejectionEvent) => { if (e.reason instanceof TypeError || e.reason instanceof ReferenceError || e.reason instanceof RangeError) if (!/fetch|network|load failed/i.test(e.reason.message)) say("page_error", e.reason.message); };
  let slow: PerformanceObserver | undefined;
  try {
    slow = new PerformanceObserver((l) => {
      for (const x of l.getEntries()) if (x.duration >= FREEZE_MS && !document.hidden) say("page_freeze", `Froze for ${Math.round(x.duration / 1000)} s`);
    });
    slow.observe({ entryTypes: ["longtask"] });
  } catch {
    /* Safari has no long task entries */
  }
  window.addEventListener("error", error);
  window.addEventListener("unhandledrejection", rejection);
  window.addEventListener("pagehide", unmark);
  window.addEventListener("pageshow", mark);
  return () => {
    clearInterval(beat);
    slow?.disconnect();
    window.removeEventListener("error", error);
    window.removeEventListener("unhandledrejection", rejection);
    window.removeEventListener("pagehide", unmark);
    window.removeEventListener("pageshow", mark);
    unmark();
  };
}
