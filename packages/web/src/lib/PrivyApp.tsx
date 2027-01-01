import { Component, Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { PRIVY_APP_ID, PRIVY_PREVIEW } from "./config";
import { api } from "./api";
import { INACTIVE_PRIVY, PrivyCtx, type PrivyState } from "./privyState";

const Boundary = lazy(() => import("./PrivyBoundary"));

/** Inert Privy for screenshots (VITE_PRIVY_PREVIEW=1, no app id): shows the Privy sign-in UI, the buttons do nothing. */
const PREVIEW: PrivyState = {
  ...INACTIVE_PRIVY,
  enabled: true,
  fundWithCard: async () => ({ status: "confirmed" }),
};

/** If Privy cannot start (a malformed app id makes the SDK throw), fall back to wallet sign-in instead of a blank page. */
class Fallback extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(e: unknown) {
    this.props.onFail();
    console.error("[garuda] Privy failed to start, running on wallet sign-in only:", e instanceof Error ? e.message : e);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

/** Privy is on its way: sign-in is offered, but who the visitor is is not known yet. */
const LOADING: PrivyState = { ...INACTIVE_PRIVY, enabled: true, ready: false, walletsReady: false };

/** Nobody has signed in with this browser (and nobody is coming back from Google or Discord): "Sign in" can show at once. */
function isNew(): boolean {
  try {
    return !/privy_/.test(location.search) && !sessionStorage.getItem("garuda.session") && !/privy-(session|token)/.test(document.cookie) && !Object.keys(localStorage).some((k) => /^privy:(token|refresh_token|id_token)/.test(k));
  } catch {
    return false;
  }
}
/** The SDK takes the main thread for a moment: on the home page a new visitor gets the first screen before that. */
const LATER_MS = 1500;

/**
 * Wraps the app in Privy when a public app id is known: VITE_PRIVY_APP_ID at build time, otherwise GET /health
 * `privyAppId` at runtime (so a clean production checkout still picks up the API's PRIVY_APP_ID). The secret never
 * enters the web build. Otherwise children render on wallet sign-in only.
 * The SDK is large, so it loads beside the page, never in front of it: the page shows at once and gets the sign-in state later.
 */
export function PrivyApp({ children }: { children: ReactNode }) {
  const [appId, setAppId] = useState(PRIVY_APP_ID);
  const [fresh] = useState(isNew);
  const [started, setStarted] = useState(!fresh || location.pathname !== "/");
  const first = useRef<{ done: (s: PrivyState) => void; state: Promise<PrivyState> } | null>(null);
  if (!first.current) {
    let done: (s: PrivyState) => void = () => undefined;
    const ready = new Promise<PrivyState>((ok) => { done = ok; });
    first.current = { done, state: ready };
  }
  // A new visitor who presses a button before the SDK is here waits for it, then goes on with the same button.
  const [state, setState] = useState<PrivyState>(() => (fresh
    ? { ...LOADING, ready: true, walletsReady: true, login: () => void first.current!.state.then((s) => s.login()), loginWith: async (m) => { setStarted(true); return (await first.current!.state).loginWith(m); } }
    : LOADING));
  const take = useCallback((s: PrivyState) => {
    if (s.ready) first.current!.done(s);
    if (s.ready || !fresh) setState(s);
  }, [fresh]);
  const fail = useCallback(() => { first.current!.done(INACTIVE_PRIVY); setState(INACTIVE_PRIVY); }, []);
  useEffect(() => {
    if (started) return;
    const t = window.setTimeout(() => setStarted(true), LATER_MS);
    return () => window.clearTimeout(t);
  }, [started]);
  useEffect(() => {
    if (appId || PRIVY_PREVIEW) return;
    let live = true;
    void api.health().then(
      (h) => {
        const id = h.privyAppId?.trim();
        if (!live) return;
        if (id) setAppId(id);
        else fail();
      },
      () => { if (live) fail(); },
    );
    return () => {
      live = false;
    };
  }, [appId, fail]);

  // One tree, whether the id is known yet or not: another wrapper later would throw the whole page away and build it again.
  return (
    <PrivyCtx.Provider value={!appId && PRIVY_PREVIEW ? PREVIEW : state}>
      {children}
      <Fallback onFail={fail}>
        <Suspense fallback={null}>
          {started && appId && <Boundary appId={appId} onState={take} />}
        </Suspense>
      </Fallback>
    </PrivyCtx.Provider>
  );
}
