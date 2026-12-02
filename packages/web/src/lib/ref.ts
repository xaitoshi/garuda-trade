import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { api } from "./api";

const CODE_KEY = "garuda.ref";
const AT_KEY = "garuda.refAt";
const VISITOR_KEY = "garuda.visitor";
const COOKIE = "garuda_ref";
const CODE_RE = /^[A-Z0-9]{4,16}$/;

function readCookie(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const row = document.cookie.split("; ").find((s) => s.startsWith(`${COOKIE}=`));
  if (!row) return undefined;
  try {
    return decodeURIComponent(row.slice(COOKIE.length + 1));
  } catch {
    return undefined;
  }
}

function writeCookie(code: string) {
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${COOKIE}=${encodeURIComponent(code)}; Max-Age=${60 * 60 * 24 * 90}; Path=/; SameSite=Lax${secure}`;
}

export function visitorId(): string {
  let id = localStorage.getItem(VISITOR_KEY);
  if (!id || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) {
    id = (crypto.randomUUID?.() ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`).replace(/-/g, "");
    localStorage.setItem(VISITOR_KEY, id);
  }
  return id;
}

/** Copy a cookie-only code into localStorage so a new tab still has the first touch. */
export function hydrateRef() {
  try {
    const cookie = readCookie();
    if (cookie && CODE_RE.test(cookie.toUpperCase()) && !localStorage.getItem(CODE_KEY)) localStorage.setItem(CODE_KEY, cookie.toUpperCase());
  } catch {
    /* private mode */
  }
}

/** First `?ref=` wins. Later codes do not replace it. A new code records one click. */
export function captureRef(raw: string) {
  const code = raw.trim().toUpperCase();
  if (!CODE_RE.test(code)) return;
  try {
    hydrateRef();
    if (localStorage.getItem(CODE_KEY) || readCookie()) return;
    localStorage.setItem(CODE_KEY, code);
    localStorage.setItem(AT_KEY, String(Date.now()));
    writeCookie(code);
  } catch {
    return;
  }
  void api.referralClick(code, visitorId()).catch(() => undefined);
}

export function storedRef(): { code: string; capturedAt?: number } | undefined {
  try {
    hydrateRef();
    const code = localStorage.getItem(CODE_KEY) || readCookie();
    if (!code || !CODE_RE.test(code.toUpperCase())) return undefined;
    const at = Number(localStorage.getItem(AT_KEY));
    return { code: code.toUpperCase(), capturedAt: Number.isFinite(at) && at > 0 ? at : undefined };
  } catch {
    return undefined;
  }
}

export function shareLink(code: string): string {
  const host = location.hostname === "localhost" || location.hostname === "127.0.0.1" ? location.origin : "https://garuda.markets";
  return `${host}/?ref=${code}`;
}

/** Watches the URL for `?ref=` and stores the first code. */
export function ReferralCapture() {
  const { search } = useLocation();
  useEffect(() => {
    hydrateRef();
    const ref = new URLSearchParams(search).get("ref");
    if (ref) captureRef(ref);
  }, [search]);
  return null;
}
