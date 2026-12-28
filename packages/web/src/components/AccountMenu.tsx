import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { tierDisplayName } from "../lib/knight";
import { usePrivyState } from "../lib/privyState";
import { shortAddr } from "../lib/format";
import { useSession } from "../lib/session";
import type { ChallengeState } from "../lib/types";

/** Pages the phone's bottom bar has no room for. Hidden on wide screens, where the top nav has them. */
const PHONE_LINKS = [["/social", "Social"], ["/sandbox", "Sandbox"], ["/competition", "Competition"]] as const;

/** A short menu. Everything with controls lives on its own page: /settings, /invite, /barracks, /payouts. */
export function AccountMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { wallet, signOut, via } = useSession();
  const privy = usePrivyState();
  const [accounts, setAccounts] = useState<ChallengeState[]>([]);
  const embedded = via === "privy" && privy.wallets.some((w) => w.address === wallet && w.embedded);
  const name = (embedded ? privy.email ?? "My account" : shortAddr(wallet ?? "")) || "Account";

  useEffect(() => {
    if (!open) return;
    const h = document.querySelector("header.top")?.getBoundingClientRect().height ?? 64;
    document.documentElement.style.setProperty("--acct-top", `${Math.round(h)}px`);
    let live = true;
    api.challenges().then((r) => live && setAccounts(r)).catch(() => undefined);
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", key);
    return () => {
      live = false;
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
        <div className="acct-head"><b data-testid="account-name">{name}</b></div>
        {current.map((c) => (
          <Link key={c.id} className="acct-item" to={`/terminal/${c.id}`} onClick={onClose} data-testid="account-knight">
            <span>{c.knight || "Knight"}</span><small>{tierDisplayName(c.tier)}{c.stage === "funded" ? " · funded" : ""}</small>
          </Link>
        ))}
        <Link className="btn btn-fire acct-capital" to="/challenges" onClick={onClose} data-testid="get-capital">{accounts.length ? "New challenge" : "Start a challenge"}</Link>
        <nav aria-label="Account">
          {item("/barracks", "My accounts", accounts.length ? String(accounts.length) : undefined)}
          {item("/payouts", "Payouts")}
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
