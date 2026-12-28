import { FARCASTER_WALLET_ENABLED, MINIAPP_TRADING, usesFarcasterWallet } from "../lib/farcasterFlag";
import { journeyStep } from "../lib/journey";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Link, NavLink, useLocation } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { useSession } from "../lib/session";
import { connectMenuModel, currentPageTarget, currentUserAgent, refreshInjectedWallets } from "../lib/injectedWallets";
import { MobileWalletLinks } from "./MobileWalletLinks";
import { usePrivyState } from "../lib/privyState";
import { shortAddr } from "../lib/format";
import { Logo } from "./Art";
import { AccountMenu } from "./AccountMenu";
import { PointsChip } from "./PointsChip";

const TABS = [
  ["/terminal", "Terminal"],
  ["/sandbox", "Sandbox"],
  ["/barracks", "Barracks"],
  ["/leaderboard", "Leaderboard"],
  ["/social", "Social"],
  ["/payouts", "Payouts"],
  ["/competition", "Competition"],
] as const;

const CHALLENGE_LINKS = [
  ["/challenges/rules", "Rules"],
  ["/challenges/markets", "Markets"],
  ["/challenges/faq", "FAQ"],
] as const;

function ChallengesMenu() {
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const closeTimer = useRef(0);
  const on = pathname.startsWith("/challenges");

  const place = () => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setCoords({ top: Math.round(r.bottom + 6), left: Math.round(r.left) });
  };

  const armOpen = () => {
    window.clearTimeout(closeTimer.current);
    setOpen(true);
  };
  const armClose = () => {
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen(false), 160);
  };

  useEffect(() => {
    if (!open) {
      setCoords(null);
      return;
    }
    place();
    const onWin = () => place();
    window.addEventListener("resize", onWin);
    window.addEventListener("scroll", onWin, true);
    return () => {
      window.removeEventListener("resize", onWin);
      window.removeEventListener("scroll", onWin, true);
    };
  }, [open]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  const menu = open && coords
    ? createPortal(
        <div
          className="nav-drop-menu"
          role="menu"
          data-testid="challenges-dropdown"
          ref={menuRef}
          style={{ top: coords.top, left: coords.left }}
          onMouseEnter={armOpen}
          onMouseLeave={armClose}
        >
          {CHALLENGE_LINKS.map(([to, label]) => (
            <NavLink key={to} to={to} role="menuitem" className={({ isActive }) => (isActive ? "on" : "")} onClick={() => setOpen(false)}>
              {label}
            </NavLink>
          ))}
        </div>,
        document.body,
      )
    : null;

  return (
    <div className={`nav-drop${on ? " on" : ""}${open ? " open" : ""}`} ref={ref} onMouseEnter={armOpen} onMouseLeave={armClose}>
      <div className="nav-drop-trigger">
        <NavLink to="/challenges" className={({ isActive }) => (isActive && pathname === "/challenges" ? "on" : "")} onClick={() => setOpen(false)}>
          Challenges
        </NavLink>
        <button
          type="button"
          className="nav-drop-btn"
          aria-label="Challenge pages"
          aria-expanded={open}
          aria-haspopup="menu"
          data-testid="challenges-menu"
          onClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            // Hover already opens the menu on desktop. A click in that same gesture
            // must not toggle it closed (Playwright and fine pointers hover before click).
            const hoverDevice = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
            if (hoverDevice) armOpen();
            else setOpen((v) => !v);
          }}
        >
          <span className="nav-drop-chev" />
        </button>
      </div>
      {menu}
    </div>
  );
}

/** Logo-only header. /early now uses a centered logo link instead. */
export function BareTopBar() {
  return (
    <header className="top top-bare" data-testid="top-bare">
      <Link className="brand" to="/" aria-label="Garuda home">
        <Logo />
        <span>GARUDA</span>
      </Link>
    </header>
  );
}

export function TopBar({ landing }: { landing: boolean }) {
  return (
    <header className="top">
      <Link className="brand" to="/">
        <Logo />
        <span>GARUDA</span>
      </Link>
      {landing ? (
        <nav className="tabs landing-tabs" aria-label="Sections">
          <a href="#how">How it works</a>
          <ChallengesMenu />
          <a href="#knights">Knights</a>
          <a href="#faq">FAQ</a>
          <Link to="/competition">Competition</Link>
        </nav>
      ) : (
        <nav className="tabs" aria-label="Main">
          <NavLink to="/terminal" className={({ isActive }) => (isActive ? "on" : "")}>Terminal</NavLink>
          <ChallengesMenu />
          {TABS.filter(([to]) => to !== "/terminal").map(([to, label]) => (
            <NavLink key={to} to={to} className={({ isActive }) => (isActive ? "on" : "")}>
              {label}
            </NavLink>
          ))}
        </nav>
      )}
      <div className="top-r">
        <HeaderAccount />
      </div>
    </header>
  );
}

/** One header control. Signed in, it is the wallet pill and it opens Account. Signed out, it is Sign in (Privy) or Connect wallet. */
function HeaderAccount() {
  const { signedIn, wallet, via, privyEnabled } = useSession();
  const privy = usePrivyState();
  const [open, setOpen] = useState(false);
  if (!signedIn) return <WalletButton label={privyEnabled ? "Sign in" : "Connect wallet"} />;
  const embedded = via === "privy" && privy.wallets.some((w) => w.address === wallet && w.embedded);
  const label = embedded && privy.email ? privy.email : shortAddr(wallet ?? "");
  return (
    <>
      <PointsChip />
      <button className="wallet" type="button" aria-haspopup="dialog" aria-expanded={open} data-testid="account-button" onClick={() => setOpen((v) => !v)}>
        <i className="chain" />
        <span className="wallet-id" data-testid="wallet-pill">{label}</span>
      </button>
      <AccountMenu open={open} onClose={() => setOpen(false)} />
    </>
  );
}

export function WalletButton({ label, ghost }: { label?: string; ghost?: boolean } = {}) {
  const { connecting, wallets, select, disconnect } = useWallet();
  const { wallet: address, connected, browserWallet, signedIn, signingIn, signIn, signOut, error, walletLabel, via, privyEnabled, privyLogin } = useSession();
  const privy = usePrivyState();
  const [open, setOpen] = useState(false);
  /** Pressed before the Privy SDK finished loading: open its window as soon as it can. */
  const [waiting, setWaiting] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!waiting || !privy.ready) return;
    setWaiting(false);
    privyLogin();
  }, [waiting, privy.ready]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);
  useEffect(() => {
    if (connected) setOpen(false);
  }, [connected]);

  if (connected && address) {
    return (
      <div className="wallet-wrap" ref={ref}>
        <button className="wallet" onClick={() => setOpen((o) => !o)} aria-haspopup="menu" aria-expanded={open} data-testid="wallet-pill">
          <i className="chain" style={signedIn ? undefined : { background: "var(--gold)", boxShadow: "0 0 8px var(--gold)" }} />
          {shortAddr(address)}
        </button>
        {open && (
          <div className="menu" role="menu">
            <div className="lbl">{walletLabel ?? "Wallet"}</div>
            {via === "privy" && <div className="mute mono" style={{ fontSize: 11, wordBreak: "break-all" }}>{address}</div>}
            {!signedIn && browserWallet && (
              <button className="btn btn-fire btn-sm" onClick={() => void signIn()} disabled={signingIn}>
                {signingIn ? "Waiting for signature..." : "Sign in"}
              </button>
            )}
            {!signedIn && !browserWallet && privyEnabled && signingIn && <div className="mute" style={{ fontSize: 13 }}>Signing you in...</div>}
            {error && <div className="dn" style={{ fontSize: 12 }}>{error}</div>}
            <button className="btn btn-ghost btn-sm" onClick={() => void signOut()}>
              Sign out
            </button>
            {browserWallet && via !== "privy" && (
              <button className="btn btn-ghost btn-sm" onClick={() => void disconnect()}>
                Disconnect
              </button>
            )}
          </div>
        )}
      </div>
    );
  }

  const page = currentPageTarget();
  const menu = connectMenuModel({ wallets, userAgent: currentUserAgent(), pageUrl: page.pageUrl, origin: page.origin });
  // With Privy the button opens its window at once: email, Google, Discord and every wallet are in there. The menu stays for
  // the ghost "wallet signature" button, for Farcaster (its own wallet), and when Privy is off.
  const direct = privyEnabled && !ghost && !usesFarcasterWallet(window.location.pathname, { wallet: FARCASTER_WALLET_ENABLED, trading: MINIAPP_TRADING });
  const onSignIn = () => {
    journeyStep("signin_open");
    if (privy.ready) privyLogin();
    else setWaiting(true);
  };
  return (
    <div className="wallet-wrap" ref={ref}>
      <button className={`btn ${ghost ? "btn-ghost" : "btn-fire"} btn-sm`} onClick={() => { refreshInjectedWallets(); if (direct) return onSignIn(); if (!open) journeyStep("signin_open"); setOpen((o) => !o); }} disabled={connecting || waiting || (direct && signingIn)} data-testid="connect">
        {connecting ? "Connecting..." : waiting ? "Opening..." : direct && signingIn ? "Signing in..." : (label ?? (privyEnabled ? "Sign in" : "Connect wallet"))}
      </button>
      {direct && error && !signingIn && <div className="menu dn" role="alert" style={{ fontSize: 13, maxWidth: 260 }}>{error}</div>}
      {open && (
        <div className="menu" role="menu">
          <div className="lbl">Choose a wallet</div>
          {menu.emptyPrompt && (
            <div className="mute" style={{ fontSize: 13, maxWidth: 220 }} data-testid="no-wallet">
              {menu.emptyPrompt}
            </div>
          )}
          {menu.mobile && <MobileWalletLinks links={menu.mobile} />}
          {menu.wallets.map((w) => (
            <button key={w.adapter.name} className="wopt" onClick={() => select(w.adapter.name)} data-testid={`wallet-${w.adapter.name}`}>
              <img src={w.adapter.icon} width={22} height={22} alt="" />
              {w.adapter.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
