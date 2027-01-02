import { SESSION_KEY, isTracked } from "./track";

/**
 * Visitor journeys (docs/prd/visitor-journeys.md): pages, scroll depth, where people stop, what they click and the sign-in
 * and checkout steps, each with its time. Same rules as track.ts: our API only, no cookies, the per-tab session id. Typed
 * text is never read, and labels are stripped of wallets, emails and handles before they leave the page.
 */

export type JourneyStep = "signin_open" | "signin_window" | "signin_done" | "pay_usdc" | "pay_card" | "card_window" | "usdc_arrived" | "wallet_prompt" | "paid" | "pay_failed" | "page_error" | "page_freeze" | "page_crash";

export interface JourneyItem {
  kind: "page" | "stop" | "leave" | "click" | "step";
  visit: number;
  path: string;
  at: number;
  target?: string;
  detail?: string;
  seconds?: number;
  depth?: number;
}

export interface JourneyEnv {
  url: string;
  now: () => number;
  storage: { getItem(k: string): string | null; setItem(k: string, v: string): void } | undefined;
  /** Fire and forget. */
  send: (url: string, body: string) => void;
}

/** With no scroll, click or key for this long, the person is counted as gone even if the tab is open. */
export const IDLE_MS = 60_000;
/** Shorter pauses are scrolling past, not stopping. */
export const MIN_STOP_S = 3;
/** One tab never reports more than this, so a stuck page cannot flood the API. */
export const MAX_ITEMS = 400;
const BATCH = 50;
const VISIT_KEY = "garuda.sid.visit";
const SIGNIN_KEY = "garuda.sid.signin";

/** Remove anything personal a label may show: emails, handles, wallets (full or shortened) and long ids. */
export function cleanLabel(raw: string, max = 60): string {
  return raw
    .slice(0, 400)
    .replace(/\S+@\S+\.\S+/g, "[email]")
    .replace(/@\w{2,}/g, "[handle]")
    .replace(/\b[1-9A-HJ-NP-Za-km-z]{3,8}(?:\.{2,3}|…)[1-9A-HJ-NP-Za-km-z]{3,8}\b/g, "[wallet]")
    .replace(/\b(?=\w*\d)[1-9A-HJ-NP-Za-km-z]{20,}\b/g, "[id]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();
}

/** A payment error as a short reason. The message itself may hold a wallet, so it is never sent. */
export function failReason(message: string): string {
  const rules: [RegExp, string][] = [
    [/not enough usdc|no solana usdc/i, "not enough USDC"],
    [/not enough sol|no sol for/i, "no SOL for the fee"],
    [/declined|reject.*wallet|user rejected/i, "declined in wallet"],
    [/card payment cancelled/i, "closed the card window"],
    [/stopped waiting/i, "stopped waiting for USDC"],
    [/usdc has not arrived/i, "USDC did not arrive"],
    [/took a little long|expired/i, "quote or approval expired"],
    [/refund/i, "refunded"],
    [/could not confirm|still processing/i, "unclear, still processing"],
    [/would fail|solana rejected/i, "Solana rejected it"],
    [/cannot reach|did not answer|could not check|timeout|fetch/i, "network problem"],
    [/must be authenticated|sign in|session/i, "not signed in"],
  ];
  return rules.find(([re]) => re.test(message))?.[1] ?? "other";
}

export function createJourney(env: JourneyEnv) {
  let queue: JourneyItem[] = [];
  let sent = 0;
  let page: { path: string; visit: number; activeMs: number; depth: number } | null = null;
  let stop: { section: string; ms: number } | null = null;
  let visible = true;
  let lastTick = env.now();
  let lastActivity = env.now();
  let lastClick: { label: string; at: number; out: boolean } | null = null;
  const mem = new Map<string, string>();

  const read = (k: string) => {
    try {
      return env.storage?.getItem(k) ?? mem.get(k) ?? null;
    } catch {
      return mem.get(k) ?? null;
    }
  };
  const write = (k: string, v: string) => {
    mem.set(k, v);
    try {
      env.storage?.setItem(k, v);
    } catch {
      /* memory copy is enough */
    }
  };
  const push = (i: Omit<JourneyItem, "visit" | "path" | "at">) => {
    if (!page || sent + queue.length >= MAX_ITEMS) return;
    queue.push({ ...i, visit: page.visit, path: page.path, at: env.now() });
    if (queue.length >= BATCH) flush();
  };
  const endStop = () => {
    if (stop && stop.ms >= MIN_STOP_S * 1000) push({ kind: "stop", target: stop.section, seconds: Math.round(stop.ms / 1000) });
    stop = null;
  };
  const leave = () => {
    endStop();
    if (page) push({ kind: "leave", seconds: Math.round(page.activeMs / 1000), depth: Math.round(page.depth) });
  };
  function flush() {
    const session = read(SESSION_KEY);
    // The page-view beacon creates the session id. Until then events wait.
    if (!queue.length || !session) return;
    const events = queue;
    queue = [];
    sent += events.length;
    try {
      env.send(env.url, JSON.stringify({ session, now: env.now(), events }));
    } catch {
      /* tracking never breaks a page */
    }
  }

  return {
    /** A route opened. Closes the previous one. */
    page(path: string): void {
      if (page?.path === path) return;
      leave();
      if (!isTracked(path)) {
        page = null;
        flush();
        return;
      }
      const visit = Number(read(VISIT_KEY) ?? 0) + 1;
      write(VISIT_KEY, String(visit));
      page = { path, visit, activeMs: 0, depth: 0 };
      lastTick = lastActivity = env.now();
      push({ kind: "page" });
    },
    /** Someone scrolled, moved, clicked or typed. */
    activity(): void {
      lastActivity = env.now();
    },
    /** Called about once a second with what is on screen. */
    tick(section: string | null, depthPct: number): void {
      const t = env.now();
      // A sleeping tab wakes with a huge gap: count at most two seconds of it.
      const dt = Math.min(2000, Math.max(0, t - lastTick));
      lastTick = t;
      if (!page || !visible) return;
      page.depth = Math.max(page.depth, Math.min(100, depthPct));
      if (t - lastActivity > IDLE_MS) return;
      page.activeMs += dt;
      const name = section ? cleanLabel(section) : "";
      if (stop?.section !== name) {
        endStop();
        if (name) stop = { section: name, ms: 0 };
      }
      if (stop) stop.ms += dt;
    },
    /** out: the control leads away from the site. */
    click(label: string, out = false): void {
      const target = cleanLabel(label);
      if (!target) return;
      lastClick = { label: target, at: env.now(), out };
      push({ kind: "click", target });
    },
    lastClick: () => lastClick,
    lastActivity: () => lastActivity,
    step(name: JourneyStep, detail?: string): void {
      if (name === "signin_open" || name === "signin_window") write(SIGNIN_KEY, "1");
      if (name === "signin_done") {
        // A returning trader is signed in from the start: that is not a sign-in. The flag survives the Google/Discord redirect.
        if (read(SIGNIN_KEY) !== "1") return;
        write(SIGNIN_KEY, "0");
      }
      push({ kind: "step", target: name, ...(detail ? { detail } : {}) });
      flush();
    },
    /** The tab was hidden or closed: report now, it may never come back. */
    hide(): void {
      if (!visible) return;
      leave();
      visible = false;
      flush();
    },
    show(): void {
      visible = true;
      lastTick = lastActivity = env.now();
    },
    flush,
  };
}

export type Journey = ReturnType<typeof createJourney>;
let active: Journey | undefined;
export const setActiveJourney = (j: Journey | undefined): void => {
  active = j;
};
/** The running tracker. Undefined while tracking is off. */
export const activeJourney = (): Journey | undefined => active;
/** Report a sign-in or checkout step from anywhere in the app. Does nothing when tracking is off. */
export const journeyStep = (name: JourneyStep, detail?: string): void => active?.step(name, detail);

/** The section being read: the last heading above the middle of the screen. */
export function sectionInView(headings: { top: number; text: string }[], viewport: number): string | null {
  let found: string | null = null;
  for (const h of headings) {
    if (h.top > viewport * 0.6) break;
    if (h.text.trim()) found = h.text;
  }
  return found;
}

export const depthPct = (scrollY: number, viewport: number, full: number): number => (full <= 0 ? 0 : Math.min(100, Math.round(((scrollY + viewport) / full) * 100)));
