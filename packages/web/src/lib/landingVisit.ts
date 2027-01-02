import { useEffect, useRef } from "react";
import { API_URL } from "./config";
import { IDLE_MS, activeJourney } from "./journey";
import { SESSION_KEY, browserEnv } from "./track";

/**
 * How far this person gets on the home page (docs/prd/visitor-journeys.md): the deepest block, seconds on each block, and
 * where they left. One visit is one page view; every send carries the full totals, so the server keeps one row. Runs only
 * while the journey tracker does, so it has the same session id and the same opt-outs.
 */

/** How often time is added up. A visit is saved on the first tick and then every third one, if something changed. */
export const TICK_MS = 5_000;
const SAVE_EVERY = 3;
/** A sleeping tab wakes with a huge gap: never count more than this of it. */
const MAX_GAP_MS = 10_000;
const MAX_SECONDS = 14_400;
const MAX_SENDS = 500;
/** A press this recent is why they left. */
const PRESS_MS = 5_000;

export interface LandingVisitEnv {
  url: string;
  id: string;
  now: () => number;
  session: () => string | null;
  send: (url: string, body: string) => void;
  /** Time of the last scroll, move, press or key. */
  lastActivity: () => number;
  /** The last button or link pressed. out: it leads away from the site. */
  lastClick: () => { label: string; at: number; out: boolean } | null;
}

export function createLandingVisit(env: LandingVisitEnv, startVisible: boolean) {
  const began = env.now();
  const ms = new Map<string, number>();
  const seen = new Set<string>();
  let layout = "";
  let order: string[] = [];
  let last: string | null = null;
  let visible = startVisible, everVisible = startVisible;
  let mark = began, seq = 0, returns = 0, ticks = 0;
  let next: string | undefined, via: string | undefined;
  let sentKey = "";

  /** Time since the last look goes to the block on screen. */
  const credit = () => {
    const t = env.now(), gap = Math.min(MAX_GAP_MS, Math.max(0, t - mark));
    mark = t;
    if (visible && last && t - env.lastActivity() <= IDLE_MS) ms.set(last, (ms.get(last) ?? 0) + gap);
  };
  const save = () => {
    const session = env.session();
    if (!session || !last || !everVisible || seq >= MAX_SENDS) return;
    const state = {
      layout,
      blocks: order.map((b) => [b, Math.min(MAX_SECONDS, Math.round((ms.get(b) ?? 0) / 1000))]),
      deep: order.reduce((d, b, i) => (seen.has(b) ? i : d), 0),
      last,
      gone: !visible || next !== undefined,
      returns,
      ...(next === undefined ? {} : { next }),
      ...(via ? { via } : {}),
    };
    const key = JSON.stringify(state);
    if (key === sentKey) return;
    sentKey = key;
    try {
      env.send(env.url, JSON.stringify({ session, now: env.now(), events: [], landing: { id: env.id, seq: ++seq, at: began, ...state } }));
    } catch {
      /* tracking never breaks a page */
    }
  };
  const pressed = (outOnly: boolean) => {
    const c = env.lastClick();
    return c && env.now() - c.at <= PRESS_MS && (c.out || !outOnly) ? c.label : undefined;
  };

  return {
    /** The blocks of the page in page order. Called again when a turned phone changes the layout. */
    page(name: string, blocks: string[]): void {
      credit();
      layout = name;
      order = blocks;
      if (last && !order.includes(last)) last = null;
    },
    /** This block is now in the middle of the screen. */
    at(block: string): void {
      if (block === last || !order.includes(block)) return;
      credit();
      last = block;
      seen.add(block);
    },
    tick(): void {
      if (!visible) return;
      credit();
      if (ticks++ % SAVE_EVERY === 0) save();
    },
    /** The tab was hidden or closed: it may never come back. */
    hide(): void {
      if (!visible) return;
      credit();
      visible = false;
      via = pressed(true);
      save();
    },
    show(): void {
      if (visible) return;
      visible = true;
      mark = env.now();
      via = undefined;
      if (everVisible) returns++;
      everVisible = true;
    },
    /** They opened another page of the site. */
    leave(path: string): void {
      credit();
      next = path;
      via = pressed(false);
      save();
    },
  };
}

/** Follows the blocks of the home page (`main section[id]`). Never renders anything. */
export function useLandingVisit(layout: "pc" | "phone"): void {
  const visit = useRef<ReturnType<typeof createLandingVisit> | null>(null);

  useEffect(() => {
    if (!activeJourney()) return;
    const e = browserEnv(API_URL), home = location.pathname;
    const v = (visit.current = createLandingVisit({
      url: `${API_URL}/track/journey`, id: e.randomId(), now: e.now, send: e.send,
      session: () => {
        try {
          return e.storage?.getItem(SESSION_KEY) ?? null;
        } catch {
          return null;
        }
      },
      lastActivity: () => activeJourney()?.lastActivity() ?? 0,
      lastClick: () => activeJourney()?.lastClick() ?? null,
    }, !document.hidden));
    const visibility = () => (document.hidden ? v.hide() : v.show());
    const hide = () => v.hide(), show = () => v.show();
    const timer = setInterval(() => v.tick(), TICK_MS);
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      visit.current = null;
      // The address has already changed when the page is taken down.
      if (location.pathname !== home) v.leave(location.pathname);
    };
  }, []);

  useEffect(() => {
    const v = visit.current;
    if (!v || typeof IntersectionObserver === "undefined") return;
    const blocks = [...document.querySelectorAll<HTMLElement>("main section[id]")];
    v.page(layout, blocks.map((b) => b.id));
    // Only the block that crosses the middle line of the screen counts, whatever its height.
    const on = new Set<Element>();
    const io = new IntersectionObserver((entries) => {
      for (const x of entries) on[x.isIntersecting ? "add" : "delete"](x.target);
      const now = blocks.filter((b) => on.has(b)).pop();
      if (now) v.at(now.id);
    }, { rootMargin: "-50% 0px -50% 0px" });
    for (const b of blocks) io.observe(b);
    return () => io.disconnect();
  }, [layout]);
}
