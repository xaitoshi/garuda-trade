import { useEffect, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { SECTIONS, pageOf } from "../../lib/nav";
import { useSession } from "../../lib/session";
import { HeaderAccount } from "../../components/TopBar";
import { Icon, type IconName } from "../../components/Icon";
import { Logo } from "../../components/Art";
import { field } from "./field";
import { usePhone } from "./kit";

const HOME = [["#how", "How it works"], ["#knights", "Knights"], ["#payouts", "Payouts"], ["#faq", "FAQ"]] as const;

export function Top({ landing }: { landing: boolean }) {
  const { pathname, key } = useLocation();
  const nav = useNavigate();
  const here = pageOf(pathname);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    // the Phoenix is taller than the window: it stands behind the header, not in the links
    const over = (e: HTMLElement | null) => { const r = e?.getBoundingClientRect(); return !!r && r.top < innerHeight * 0.5 && r.bottom > innerHeight * 0.5; };
    const f = () => {
      ref.current?.classList.toggle("moved", scrollY > 30);
      if (innerWidth < 821) return; // on a phone the header has its own ground
      // the questions scroll under the header as plain text, so it needs a ground there
      ref.current?.classList.toggle("solid", (document.getElementById("faq")?.getBoundingClientRect().top ?? 999) < 20 || over(document.getElementById("boss")));
    };
    f();
    addEventListener("scroll", f, { passive: true });
    return () => removeEventListener("scroll", f);
  }, []);
  const back = !landing && !here && !/^\/(admin|preview|rev)(\/|$)/.test(pathname);
  return (
    <>
      <header className={`top al-top${landing ? " home" : ""}`} ref={ref}>
        <Link className="brand" to="/" aria-label="Garuda home"><Logo /><span>GARUDA</span></Link>
        <nav className="al-nav" aria-label={landing ? "Sections" : "Main"}>
          {landing
            ? <><Link to="/challenges">Challenges</Link>{HOME.map(([to, l]) => <a key={to} href={to}>{l}</a>)}</>
            : SECTIONS.map((x) => <Link key={x.id} to={x.pages[0]![0]} className={x === here?.section ? "on" : ""} aria-current={x === here?.section ? "true" : undefined}>{x.label}</Link>)}
        </nav>
        <div className="top-r"><HeaderAccount /></div>
      </header>
      {!landing && here && here.section.pages.length > 1 && (
        <nav className="al-sub" aria-label={here.section.label} data-testid="section-nav">
          <div>{here.section.pages.map(([path, label]) => <Link key={path} to={path} className={path === here.path ? "on" : ""} aria-current={path === here.path ? "page" : undefined}>{label}</Link>)}</div>
        </nav>
      )}
      {back && (
        <button className="back" type="button" onClick={() => (key === "default" ? nav("/challenges") : nav(-1))} data-testid="back">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M15 5l-7 7 7 7" /></svg>
          Back
        </button>
      )}
    </>
  );
}

const PHONE: [string, string, IconName][] = [["/challenges", "Challenges", "flag"], ["/barracks", "Accounts", "knight"], ["/terminal", "Trade", "markets"], ["/payouts", "Payouts", "coin"], ["/leaderboard", "Community", "podium"]];
export function MobileNav() {
  const here = pageOf(useLocation().pathname)?.section.pages[0]![0];
  return (
    <nav className="mnav al-mnav" aria-label="Main">
      {PHONE.map(([to, label, icon]) => <Link key={to} to={to} className={to === here ? "on" : ""} aria-current={to === here ? "true" : undefined}><Icon name={icon} size={20} /><span>{label}</span></Link>)}
    </nav>
  );
}

export function Backdrop({ pathname }: { pathname: string }) {
  return usePhone() ? <div className="ph-sky" aria-hidden /> : <WideBackdrop pathname={pathname} />;
}
/** The dots live here, behind every page, so they fly from one page's picture to the next one's. */
function WideBackdrop({ pathname }: { pathname: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const { rules } = useSession();
  useEffect(() => field.attach(ref.current!), []);
  useEffect(() => field.base((W, H) => ({ a: { shape: "dust", x: W / 2, y: H / 2, h: H }, light: 0.5 })), []);
  useEffect(() => {
    if (rules) field.facts = { target: rules.common.profitTargetPct, floor: rules.common.maxDrawdownPct, split: rules.common.profitSplit };
  }, [rules]);
  const was = useRef(pathname);
  useEffect(() => {
    if (was.current === pathname) return;
    was.current = pathname;
    field.burst(innerWidth / 2, innerHeight / 2, 0.3);
  }, [pathname]);
  return <div ref={ref} className="al-back" hidden={/^\/terminal(\/|$)/.test(pathname)} />;
}
