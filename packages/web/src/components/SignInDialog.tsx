import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { connectMenuModel, currentPageTarget, currentUserAgent, refreshInjectedWallets } from "../lib/injectedWallets";
import { usePrivyState, type PrivyLoginMethod } from "../lib/privyState";
import { useSession } from "../lib/session";

const GOOGLE = (
  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden><path fill="#4285F4" d="M23 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.2a5.3 5.3 0 0 1-2.3 3.5v2.9h3.7c2.2-2 3.4-5 3.4-8.6Z" /><path fill="#34A853" d="M12 23.5c3.1 0 5.7-1 7.6-2.8l-3.7-2.9c-1 .7-2.3 1.1-3.9 1.1-3 0-5.5-2-6.4-4.7H1.8v3A11.5 11.5 0 0 0 12 23.5Z" /><path fill="#FBBC05" d="M5.6 14.2a6.9 6.9 0 0 1 0-4.4v-3H1.8a11.5 11.5 0 0 0 0 10.4l3.8-3Z" /><path fill="#EA4335" d="M12 5.1c1.7 0 3.2.6 4.4 1.7l3.3-3.3A11.5 11.5 0 0 0 1.8 6.8l3.8 3C6.5 7.1 9 5.1 12 5.1Z" /></svg>
);
const DISCORD = (
  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden><path fill="#7983f5" d="M20.3 4.6A19 19 0 0 0 15.6 3l-.6 1.2a17.6 17.6 0 0 0-6 0L8.400 3a19 19 0 0 0-4.7 1.600C.7 9 0 13.300.3 17.500A19 19 0 0 0 6.100 20.500l1.200-2c-.7-.2-1.300-.6-1.900-.9l.5-.4a13.600 13.600 0 0 0 12.200 0l.5.4c-.6.3-1.200.7-1.900.9l1.200 2a19 19 0 0 0 5.800-3c.5-4.900-.8-9.100-3.400-12.900ZM8.300 15c-1.100 0-2.100-1.100-2.100-2.400s.9-2.400 2.100-2.400 2.100 1.100 2.100 2.400S9.500 15 8.300 15Zm7.400 0c-1.100 0-2.100-1.100-2.100-2.400s.9-2.400 2.100-2.400 2.100 1.100 2.100 2.400-.9 2.400-2.100 2.400Z" /></svg>
);
const MAIL = (
  <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden><rect x="3" y="5" width="18" height="14" rx="2.500" /><path d="m4 7 8 6 8-6" /></svg>
);

/** The one place to sign in: a wallet you already have first, then Google, Discord or email, which get a wallet made for them. */
export function SignInDialog() {
  const { signInOpen, closeSignIn, signInWith, signedIn, connected, privyEnabled } = useSession();
  const { wallets, select, connecting } = useWallet();
  const { ready } = usePrivyState();
  const [opening, setOpening] = useState<PrivyLoginMethod | null>(null);
  const go = (method: PrivyLoginMethod) => {
    setOpening(method);
    void signInWith(method).finally(() => setOpening(null));
  };

  useEffect(() => {
    if (!signInOpen) return;
    refreshInjectedWallets();
    const key = (e: KeyboardEvent) => e.key === "Escape" && closeSignIn();
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [signInOpen, closeSignIn]);
  useEffect(() => {
    if (signInOpen && (signedIn || connected)) closeSignIn();
  }, [signInOpen, signedIn, connected, closeSignIn]);

  if (!signInOpen) return null;
  const page = currentPageTarget();
  const menu = connectMenuModel({ wallets, userAgent: currentUserAgent(), pageUrl: page.pageUrl, origin: page.origin });
  const social = (method: PrivyLoginMethod, label: string, icon: React.ReactNode) => (
    <button className="si-opt" type="button" disabled={!ready || opening !== null} onClick={() => go(method)} data-testid={`signin-${method}`}>
      {icon}<span>{opening === method ? `Opening ${label}…` : label}</span>
    </button>
  );
  return createPortal(
    <div className="si-back" role="presentation" onClick={(e) => e.target === e.currentTarget && closeSignIn()}>
      <div className="si" role="dialog" aria-modal="true" aria-labelledby="si-title" data-testid="signin-dialog">
        <button className="si-x" type="button" aria-label="Close" onClick={closeSignIn}>×</button>
        <h2 id="si-title">Sign in to Garuda</h2>
        <section>
          <h3>With your wallet</h3>
          {menu.wallets.map((w) => (
            <button key={w.adapter.name} className="si-opt" type="button" disabled={connecting} onClick={() => select(w.adapter.name)} data-testid={`wallet-${w.adapter.name}`}>
              <img src={w.adapter.icon} width={20} height={20} alt="" /><span>{w.adapter.name}</span>
            </button>
          ))}
          {/* Same-tab links: a new tab would stop iOS from handing the link to the wallet app. */}
          {menu.mobile && [menu.mobile.phantom, menu.mobile.solflare].map((l) => <a key={l.label} className="si-opt" href={l.href}><span>{l.label}</span></a>)}
          {menu.emptyPrompt && <p data-testid="no-wallet">No Solana wallet in this browser.{privyEnabled ? " Use one of the options below." : " Install Phantom or Solflare."}</p>}
        </section>
        {privyEnabled && (
          <section>
            <h3>Without a wallet</h3>
            {social("google", "Google", GOOGLE)}
            {social("discord", "Discord", DISCORD)}
            {social("email", "Email", MAIL)}
            <p>We create a Solana wallet for you. No identity checks.</p>
            <button className="si-more" type="button" disabled={!ready || opening !== null} onClick={() => go("all")}>More options</button>
          </section>
        )}
      </div>
    </div>,
    document.body,
  );
}
