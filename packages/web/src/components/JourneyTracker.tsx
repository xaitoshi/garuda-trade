import { useEffect } from "react";
import { useLocation } from "react-router-dom";
import { API_URL } from "../lib/config";
import { createJourney, depthPct, journeyStep, sectionInView, setActiveJourney, type Journey } from "../lib/journey";
import { watchPageProblems } from "../lib/pageProblems";
import { useSession } from "../lib/session";
import { browserEnv } from "../lib/track";

/** People who ask browsers not to be tracked get page counts only, not journeys. */
const optedOut = () => (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true || navigator.doNotTrack === "1";

let journey: Journey | undefined;
const get = (): Journey | undefined => {
  if (journey || optedOut()) return journey;
  const e = browserEnv(API_URL);
  journey = createJourney({ url: `${API_URL}/track/journey`, now: e.now, storage: e.storage, send: e.send });
  setActiveJourney(journey);
  return journey;
};

const CLICKABLE = "button, a, summary, [role=button], [role=tab], [role=menuitem]";
/** What the person saw on the control. Form fields are never read. */
function labelOf(el: Element): string {
  return (el.getAttribute("aria-label") || (el as HTMLElement).innerText || el.getAttribute("title") || el.getAttribute("data-testid") || "").trim();
}

/** Records the path through the site. Renders nothing. Must come after PageviewTracker, which creates the session id. */
export function JourneyTracker() {
  const { pathname } = useLocation();
  const { signedIn, via, walletLabel } = useSession();

  useEffect(() => get()?.page(pathname), [pathname]);
  useEffect(() => (get() ? watchPageProblems() : undefined), []);
  useEffect(() => {
    if (signedIn) journeyStep("signin_done", via === "privy" ? (walletLabel?.startsWith("Embedded") ? "Privy" : "wallet via Privy") : "wallet");
  }, [signedIn]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const j = get();
    if (!j) return;
    const active = () => j.activity();
    const click = (e: MouseEvent) => {
      const el = (e.target as Element | null)?.closest?.(CLICKABLE);
      if (el) j.click(labelOf(el), el instanceof HTMLAnchorElement && el.host !== location.host);
    };
    const visibility = () => (document.hidden ? j.hide() : j.show());
    const hide = () => j.hide();
    const show = () => j.show();
    const tick = setInterval(() => {
      const headings = [...document.querySelectorAll<HTMLElement>("main h1, main h2, main h3, h1, h2, h3")]
        .map((h) => ({ top: h.getBoundingClientRect().top, text: h.textContent ?? "" }))
        .sort((a, b) => a.top - b.top);
      j.tick(sectionInView(headings, window.innerHeight), depthPct(window.scrollY, window.innerHeight, document.documentElement.scrollHeight));
    }, 1000);
    const send = setInterval(() => j.flush(), 15_000);
    const acts = ["scroll", "pointermove", "pointerdown", "keydown"] as const;
    for (const a of acts) window.addEventListener(a, active, { passive: true, capture: true });
    // Capture: a control that stops propagation or unmounts on click is still counted.
    document.addEventListener("click", click, { capture: true, passive: true });
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      clearInterval(tick);
      clearInterval(send);
      for (const a of acts) window.removeEventListener(a, active, { capture: true });
      document.removeEventListener("click", click, { capture: true });
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
    };
  }, []);

  return null;
}
