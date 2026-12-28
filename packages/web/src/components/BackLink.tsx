import { useLocation, useNavigate } from "react-router-dom";

/** Pages with their own button in the phone's bottom bar, or standing alone. They need no way back. */
const MAIN = new Set(["/", "/terminal", "/challenges", "/barracks", "/leaderboard", "/payouts", "/early"]);
/** Also in the top nav, so only a phone needs the link. */
const IN_TOP_NAV = new Set(["/social", "/sandbox", "/competition"]);

/** Back to where the person came from. Opened by a direct link there is no "before", so it goes to Challenges. */
export function BackLink() {
  const nav = useNavigate();
  const { key, pathname } = useLocation();
  const path = pathname.replace(/\/+$/, "") || "/";
  // A single account in the terminal or barracks already has its own switcher.
  if (MAIN.has(path) || /^\/(terminal|barracks|m|admin)(\/|$)/.test(path)) return null;
  return (
    <button className={`back${IN_TOP_NAV.has(path) ? " back-phone" : ""}`} type="button" onClick={() => (key === "default" ? nav("/challenges") : nav(-1))} data-testid="back">
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>
      Back
    </button>
  );
}
