import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { tierDisplayName } from "../lib/knight";
import { usd } from "../lib/format";
import { useSession } from "../lib/session";
import { useUsdcBalance } from "../lib/wallet";
import type { ChallengeState } from "../lib/types";

/** Pages the phone's bottom bar has no room for. Hidden on wide screens, where the top nav has them. */
const PHONE_LINKS = [["/social", "Social"], ["/sandbox", "Sandbox"], ["/competition", "Competition"]] as const;

/** A short menu. On phones it leaves out what the bottom bar already has. Everything with controls lives on its own page: /settings, /invite, /barracks, /payouts. */
export function AccountMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { signOut, wallet } = useSession();
  const balance = useUsdcBalance(open ? wallet : null);
  const [accounts, setAccounts] = useState<ChallengeState[]>([]);

  useEffect(() => {
    if (!open) return;
    // Hang the menu on the button that opened it, and hold the page still so the two cannot drift apart.
    const root = document.documentElement;
    const btn = document.querySelector('[data-testid="account-button"]')?.getBoundingClientRect();
    root.style.setProperty("--acct-top", `${Math.round(btn?.bottom ?? 56)}px`);
    root.style.setProperty("--acct-right", `${Math.max(12, Math.round(root.clientWidth - (btn?.right ?? root.clientWidth - 12)))}px`);
    const overflow = root.style.overflow;
    root.style.overflow = "hidden";
    let live = true;
    api.challenges().then((r) => live && setAccounts(r)).catch(() => undefined);
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => {
      live = false;
      root.style.overflow = overflow;
      window.removeEventListener("keydown", key);
    };
  }, [open, onClose]);

  if (!open) return null;
  const item = (to: string, label: string, note?: string) => (
    <Link key={to} className="acct-item" to={to} onClick={onClose}><span>{label}</span>{note && <small>{note}</small>}</Link>
  );
  const current = accounts.filter((c) => c.status === "active").slice(0, 2);

  return createPortal(
    <>
      <button className="acct-back" type="button" aria-label="Close account menu" data-testid="account-backdrop" onClick={onClose} />
      <div className="acct-pop" role="dialog" aria-label="Account" data-testid="account-menu">
        {current.map((c) => (
          <Link key={c.id} className="acct-item" to={`/terminal/${c.id}`} onClick={onClose} data-testid="account-knight">
            <span>{c.knight || "Knight"}</span><small>{tierDisplayName(c.tier)}{c.stage === "funded" ? " · funded" : ""}</small>
          </Link>
        ))}
        <Link className="btn btn-fire acct-capital" to="/challenges" onClick={onClose} data-testid="get-capital">{accounts.length ? "New challenge" : "Start a challenge"}</Link>
        <nav aria-label="Account">
          <div className="acct-wide">
            {item("/barracks", "My accounts", accounts.length ? String(accounts.length) : undefined)}
            {item("/payouts", "Payouts")}
          </div>
          {item("/wallet", "Wallet", balance.usd === undefined ? undefined : `${usd(balance.usd, 2)} USDC`)}
          {item("/invite", "Invite friends")}
          {item("/settings", "Settings")}
        </nav>
        <nav className="acct-phone" aria-label="More pages">{PHONE_LINKS.map(([to, label]) => item(to, label))}</nav>
        <button className="acct-item acct-out" type="button" onClick={() => { onClose(); void signOut(); }} data-testid="disconnect">Sign out</button>
      </div>
    </>,
    document.body,
  );
}
