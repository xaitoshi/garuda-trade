import { useLocation, useNavigate } from "react-router-dom";
import { pageOf } from "../lib/nav";

/** Back to where the person came from. Opened by a direct link there is no "before", so it goes to Challenges. */
export function BackLink() {
  const nav = useNavigate();
  const { key, pathname } = useLocation();
  // Pages in a section have its tabs. This is for the ones outside: wallet, settings, invite, a shared account.
  if (pathname === "/" || pageOf(pathname) || /^\/(m|admin|early|preview|rev)(\/|$)/.test(pathname)) return null;
  return (
    <button className="back" type="button" onClick={() => (key === "default" ? nav("/challenges") : nav(-1))} data-testid="back">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>
      Back
    </button>
  );
}
