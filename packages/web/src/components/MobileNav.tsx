import { Link, useLocation } from "react-router-dom";
import { pageOf } from "../lib/nav";

/**
 * Phone navigation: an app-style tab bar floating at the bottom of the screen. Hidden above 820px (the top nav is used).
 * Each icon has named parts; pilot-theme.css plays a short scene on the active one (candles print, the flag is raised,
 * the shield lands, the podium rises, the coin flips).
 */
const I = { width: 24, height: 24, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round", strokeLinejoin: "round" } as const;

export const NAV_ITEMS = [
  // The order a trader meets them: pick a challenge, see the account, trade it, get paid.
  ["/challenges", "Challenges", <svg {...I} key="c"><path className="ni-pole" d="M5 21V4" /><path className="ni-flag" d="M5 4h12l-2.5 4L17 12H5" /></svg>],
  ["/barracks", "Accounts", <svg {...I} key="b"><path className="ni-shield" d="M12 3 4.5 6v6c0 4.4 3.2 7.8 7.5 9 4.3-1.2 7.5-4.6 7.5-9V6Z" /><path className="ni-cross" d="M9 11h6M12 8v7" /></svg>],
  ["/terminal", "Trade", <svg {...I} key="t"><g className="ni-wicks"><path d="M6 3v18M12 3v18M18 3v18" strokeOpacity=".35" /></g><rect className="ni-c1" x="4" y="7" width="4" height="8" rx="1" /><rect className="ni-c2" x="10" y="10" width="4" height="7" rx="1" /><rect className="ni-c3" x="16" y="5" width="4" height="9" rx="1" /></svg>],
  ["/payouts", "Payouts", <svg {...I} key="p"><g className="ni-coin"><circle cx="12" cy="12" r="8.5" /><path d="M14.8 9.2c-.6-.8-1.6-1.2-2.8-1.2-1.6 0-2.8.8-2.8 2s1.2 1.7 2.8 2 2.8.8 2.8 2-1.2 2-2.8 2c-1.2 0-2.3-.4-2.9-1.3M12 6.5V8M12 16v1.5" /></g></svg>],
  ["/leaderboard", "Community", <svg {...I} key="l"><path className="ni-p2" d="M3 21v-7h6v7" /><path className="ni-p1" d="M9 21V9h6v12" /><path className="ni-p3" d="M15 21v-9h6v9" /><path d="M2 21h20" /><path className="ni-star" d="M12 3.2l.9 1.8 2 .3-1.45 1.4.35 2-1.8-.95-1.8.95.35-2L9.1 5.3l2-.3Z" strokeWidth="1.2" /></svg>],
] as const;

export function MobileNav() {
  const here = pageOf(useLocation().pathname)?.section.pages[0]![0];
  return (
    <nav className="mnav" aria-label="Main">
      {NAV_ITEMS.map(([to, label, icon]) => (
        <Link key={to} to={to} className={to === here ? "on" : ""} aria-current={to === here ? "true" : undefined}>
          {icon}
          <span>{label}</span>
        </Link>
      ))}
    </nav>
  );
}
