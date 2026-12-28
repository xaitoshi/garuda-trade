import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { tierDisplayName } from "../lib/knight";
import { usd } from "../lib/format";
import { Icon, type IconName } from "./Icon";
import { useSession } from "../lib/session";
import { useUsdcBalance } from "../lib/wallet";
import type { ChallengeState } from "../lib/types";

/** The one section the phone bar has no room for. Hidden on wide screens, where the top nav has it. */
const PHONE_LINKS = [["/sandbox", "agent", "AI agents"]] as const;

/** A short menu. Sections of the site are in the nav, this has only what is about you. */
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
  const item = (to: string, icon: IconName, label: string, note?: string) => (
    <Link key={to} className="acct-item" to={to} onClick={onClose}><Icon name={icon} /><span>{label}</span>{note && <small>{note}</small>}</Link>
  );
  const current = accounts.filter((c) => c.status === "active").slice(0, 2);

  return createPortal(
    <>
      <button className="acct-back" type="button" aria-label="Close account menu" data-testid="account-backdrop" onClick={onClose} />
      <div className="acct-pop" role="dialog" aria-label="Account" data-testid="account-menu">
        {current.map((c) => (
          <Link key={c.id} className="acct-item" to={`/terminal/${c.id}`} onClick={onClose} data-testid="account-knight">
            <Icon name="knight" /><span>{c.knight || "Knight"}</span><small>{tierDisplayName(c.tier)}{c.stage === "funded" ? " · funded" : ""}</small>
          </Link>
        ))}
        <Link className="btn btn-fire acct-capital" to="/challenges" onClick={onClose} data-testid="get-capital">{accounts.length ? "New challenge" : "Start a challenge"}</Link>
        <nav aria-label="Account">
          {item("/wallet", "wallet", "Wallet", balance.usd === undefined ? undefined : `${usd(balance.usd, 2)} USDC`)}
          {item("/invite", "gift", "Invite friends")}
          {item("/settings", "settings", "Settings")}
        </nav>
        <nav className="acct-phone" aria-label="More pages">{PHONE_LINKS.map(([to, icon, label]) => item(to, icon, label))}</nav>
        <button className="acct-item acct-out" type="button" onClick={() => { onClose(); void signOut(); }} data-testid="disconnect"><Icon name="exit" /><span>Sign out</span></button>
      </div>
    </>,
    document.body,
  );
}
