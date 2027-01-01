/**
 * First-party page-view beacon (docs/prd/admin-traffic.md). Our own API only: no cookies, no localStorage ids, no third party.
 * A random id in sessionStorage counts sessions; it dies with the tab. Pure and injectable so it runs under node tests.
 */

export type Device = "mobile" | "tablet" | "desktop";

export interface Beacon {
  event: "view" | "connect";
  path: string;
  session: string;
  device: Device;
  referrer?: string;
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  wallet?: string;
}

export const SESSION_KEY = "garuda.sid";
const ENTRY_KEY = "garuda.sid.entry";

export const deviceBucket = (width: number): Device => (width < 640 ? "mobile" : width < 1024 ? "tablet" : "desktop");

/** Admin pages are never tracked. */
export const isTracked = (pathname: string): boolean => pathname !== "/admin" && !pathname.startsWith("/admin/");

/** The host of a referrer URL, or undefined when it is empty, unparsable or our own site. */
export function referrerHost(referrer: string, ownHost: string): string | undefined {
  if (!referrer) return undefined;
  try {
    const h = new URL(referrer).hostname.replace(/^www\./, "");
    return h && h !== ownHost.replace(/^www\./, "") ? h : undefined;
  } catch {
    return undefined;
  }
}

export interface TrackerEnv {
  /** Where beacons go, e.g. "/api/track/pageview". */
  url: string;
  width: () => number;
  referrer: () => string;
  host: () => string;
  /** sessionStorage-like. May throw (private mode): the tracker falls back to memory. */
  storage: { getItem(k: string): string | null; setItem(k: string, v: string): void } | undefined;
  randomId: () => string;
  /** Fire and forget. Never throws. */
  send: (url: string, body: string) => void;
  now: () => number;
}

export interface PageInfo {
  pathname: string;
  search: string;
  /** The signed-in wallet, or null. */
  wallet: string | null;
}

export function createTracker(env: TrackerEnv) {
  let memSid: string | undefined;
  let memEntry = false;
  let lastPath = "";
  let lastAt = 0;
  let walletSeen = false;

  const read = (k: string): string | null => {
    try {
      return env.storage?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  const write = (k: string, v: string) => {
    try {
      env.storage?.setItem(k, v);
    } catch {
      /* memory fallback below */
    }
  };
  const sid = (): string => {
    const saved = read(SESSION_KEY);
    if (saved && /^[A-Za-z0-9_-]{8,64}$/.test(saved)) return saved;
    memSid ??= env.randomId();
    write(SESSION_KEY, memSid);
    return memSid;
  };
  /** True once per session: the entry view carries the referrer and utm values. */
  const takeEntry = (): boolean => {
    if (read(ENTRY_KEY) === "1" || memEntry) return false;
    memEntry = true;
    write(ENTRY_KEY, "1");
    return true;
  };

  const emit = (b: Beacon) => {
    try {
      env.send(env.url, JSON.stringify(b));
    } catch {
      /* tracking never breaks a page */
    }
  };

  return {
    /** Page view: first load and every route change. */
    view(p: PageInfo): void {
      if (!isTracked(p.pathname)) return;
      const t = env.now();
      // React strict mode runs effects twice in dev; never count the same path twice within a second.
      if (p.pathname === lastPath && t - lastAt < 1000) return;
      lastPath = p.pathname;
      lastAt = t;
      const b: Beacon = { event: "view", path: p.pathname, session: sid(), device: deviceBucket(env.width()) };
      if (p.wallet) {
        b.wallet = p.wallet;
        walletSeen = true;
      }
      if (takeEntry()) {
        const ref = referrerHost(env.referrer(), env.host());
        if (ref) b.referrer = ref;
        const q = new URLSearchParams(p.search);
        for (const k of ["utm_source", "utm_medium", "utm_campaign"] as const) {
          const v = q.get(k);
          if (v) b[k] = v.slice(0, 64);
        }
      }
      emit(b);
    },
    /** A wallet signed in after the page was already counted: one connect event, not a second view. */
    connect(p: PageInfo): void {
      if (!p.wallet || walletSeen || !isTracked(p.pathname)) return;
      walletSeen = true;
      emit({ event: "connect", path: p.pathname, session: sid(), device: deviceBucket(env.width()), wallet: p.wallet });
    },
  };
}

/** The real browser wiring: sendBeacon, falling back to fetch keepalive. The body is JSON as text/plain, so there is no CORS preflight. */
export function browserEnv(apiUrl: string): TrackerEnv {
  const sessionStore = (): TrackerEnv["storage"] => {
    try {
      return window.sessionStorage;
    } catch {
      return undefined;
    }
  };
  return {
    url: `${apiUrl}/track/pageview`,
    width: () => window.innerWidth,
    referrer: () => document.referrer,
    host: () => location.hostname,
    storage: sessionStore(),
    randomId: () => (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, ""),
    now: () => Date.now(),
    send: (url, body) => {
      const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
      if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function" && navigator.sendBeacon(url, blob)) return;
      void fetch(url, { method: "POST", body: blob, keepalive: true, mode: "no-cors", credentials: "omit" }).catch(() => {});
    },
  };
}
