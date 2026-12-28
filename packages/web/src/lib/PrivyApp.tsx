import { Component, Suspense, lazy, useEffect, useState, type ReactNode } from "react";
import { PRIVY_APP_ID, PRIVY_PREVIEW } from "./config";
import { api } from "./api";
import { Logo } from "../components/Art";
import { INACTIVE_PRIVY, PrivyCtx, type PrivyState } from "./privyState";

const Boundary = lazy(() => import("./PrivyBoundary"));

/** Inert Privy for screenshots (VITE_PRIVY_PREVIEW=1, no app id): shows the Privy sign-in UI, the buttons do nothing. */
const PREVIEW: PrivyState = {
  ...INACTIVE_PRIVY,
  enabled: true,
  fundWithCard: async () => ({ status: "confirmed" }),
};

/** If Privy cannot start (a malformed app id makes the SDK throw), fall back to wallet sign-in instead of a blank page. */
class Fallback extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(e: unknown) {
    console.error("[garuda] Privy failed to start, running on wallet sign-in only:", e instanceof Error ? e.message : e);
  }
  override render() {
    return this.state.failed ? <PrivyCtx.Provider value={INACTIVE_PRIVY}>{this.props.children}</PrivyCtx.Provider> : this.props.children;
  }
}

/**
 * Wraps the app in Privy when a public app id is known: VITE_PRIVY_APP_ID at build time, otherwise GET /health
 * `privyAppId` at runtime (so a clean production checkout still picks up the API's PRIVY_APP_ID). The secret never
 * enters the web build. Otherwise children render on wallet sign-in only.
 */
export function PrivyApp({ children }: { children: ReactNode }) {
  const [appId, setAppId] = useState(PRIVY_APP_ID);
  useEffect(() => {
    if (appId || PRIVY_PREVIEW) return;
    let live = true;
    void api.health().then(
      (h) => {
        const id = h.privyAppId?.trim();
        if (live && id) setAppId(id);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [appId]);

  if (!appId) return PRIVY_PREVIEW ? <PrivyCtx.Provider value={PREVIEW}>{children}</PrivyCtx.Provider> : <>{children}</>;
  return (
    <Fallback>
      <Suspense fallback={<div className="boot" role="status" aria-label="Loading"><Logo /></div>}>
        <Boundary appId={appId}>{children}</Boundary>
      </Suspense>
    </Fallback>
  );
}
