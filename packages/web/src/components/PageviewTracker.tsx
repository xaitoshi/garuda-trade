import { useEffect, useMemo } from "react";
import { useLocation } from "react-router-dom";
import { API_URL } from "../lib/config";
import { useSession } from "../lib/session";
import { browserEnv, createTracker } from "../lib/track";

/** Counts a page view on first load and every in-app route change, and one connect event when a wallet signs in mid-session. Renders nothing. */
export function PageviewTracker() {
  const { pathname, search } = useLocation();
  const { signedIn, wallet } = useSession();
  const tracker = useMemo(() => createTracker(browserEnv(API_URL)), []);
  const signed = signedIn && wallet ? wallet : null;

  useEffect(() => {
    tracker.view({ pathname, search, wallet: signed });
    // The wallet is read at view time only; a later sign-in is the connect event below.
  }, [pathname]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (signed) tracker.connect({ pathname, search, wallet: signed });
  }, [signed]); // eslint-disable-line react-hooks/exhaustive-deps

  return null;
}
