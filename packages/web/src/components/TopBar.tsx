import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { useSession } from "../lib/session";
import { usePrivyState } from "../lib/privyState";
import { shortAddr } from "../lib/format";
import { SECTIONS, pageOf } from "../lib/nav";
import { Logo } from "./Art";
import { AccountMenu } from "./AccountMenu";
import { PointsChip } from "./PointsChip";
import { Sk } from "./Skeleton";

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
  const here = pageOf(useLocation().pathname)?.section;
  return (
    <header className="top">
      <Link className="brand" to="/">
        <Logo />
        <span>GARUDA</span>
      </Link>
      {landing ? (
        <nav className="tabs landing-tabs" aria-label="Sections">
          <a href="#how">How it works</a>
          <Link to="/challenges">Challenges</Link>
          <a href="#knights">Knights</a>
          <a href="#faq">FAQ</a>
        </nav>
      ) : (
        <nav className="tabs" aria-label="Main">
          {SECTIONS.map((x) => (
            <Link key={x.id} to={x.pages[0]![0]} className={x === here ? "on" : ""} aria-current={x === here ? "true" : undefined}>{x.label}</Link>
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
export function HeaderAccount() {
  const { signedIn, restoring, wallet, via } = useSession();
  const privy = usePrivyState();
  const [open, setOpen] = useState(false);
  if (restoring) return <Sk w={112} h={40} r={999} />;
  if (!signedIn) return <WalletButton />;
  const embedded = via === "privy" && privy.wallets.some((w) => w.address === wallet && w.embedded);
  // Someone who came with Google or email knows their name, not a wallet we made for them.
  const label = embedded ? privy.email?.split("@")[0]!.slice(0, 14) || "Account" : shortAddr(wallet ?? "");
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

export function WalletButton({ label }: { label?: string } = {}) {
  const { connecting, disconnect } = useWallet();
  const { wallet: address, connected, browserWallet, signedIn, signingIn, signIn, signOut, error, walletLabel, via, privyEnabled, openSignIn } = useSession();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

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

  return (
    <button className="btn btn-fire btn-sm" type="button" onClick={openSignIn} disabled={connecting || signingIn} data-testid="connect">
      {connecting ? "Connecting..." : signingIn ? "Signing in..." : label ?? "Sign in"}
    </button>
  );
}
