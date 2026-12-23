import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { connectMenuModel, currentPageTarget, currentUserAgent, refreshInjectedWallets } from "../lib/injectedWallets";
import { MobileWalletLinks } from "./MobileWalletLinks";
import bs58 from "bs58";
import { api, ApiError, errorText, type ReferralDashboard, type SandboxAccount } from "../lib/api";
import { shareLink } from "../lib/ref";
import { shortAddr, usd } from "../lib/format";
import { useSession } from "../lib/session";
import { tierDisplayName } from "../lib/knight";
import type { ChallengeState } from "../lib/types";
import { ChartStyleToggle } from "./ChartStyleToggle";
import { EmailField } from "./EmailField";

const PAPER_TIERS = [
  ["pixel_knight", "Pixel Knight"],
  ["squire", "Squire"],
  ["knight", "Knight"],
  ["paladin", "Paladin"],
  ["ascended", "Ascended"],
] as const;

/** Must match apiKeyMessage in packages/api/src/trading/keys.ts. */
function keyMessage(p: { wallet: string; name: string; mode: string; scopes: string[]; accountId: string; timestamp: number; caps: string }): string {
  return ["Garuda API key", `wallet: ${p.wallet}`, `name: ${p.name}`, `mode: ${p.mode}`, `scopes: ${[...p.scopes].sort().join(",")}`, `account: ${p.accountId}`, `caps: ${p.caps}`, `timestamp: ${p.timestamp}`].join("\n");
}

interface ListedKey {
  id: string;
  name: string;
  mode: string;
  revokedAt?: number;
}

const EMPTY: ReferralDashboard = {
  code: null,
  rateBps: 1000,
  standardRateBps: 1000,
  affiliate: false,
  stats: { clicks: 0, signups: 0, purchases: 0, earnedUsd: 0, pendingUsd: 0, paidUsd: 0 },
};

function pct(bps: number): string {
  const n = bps / 100;
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

export function AccountMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { wallet: sessionWallet, signOut, privyEnabled, privyLogin } = useSession();
  const { signMessage, wallets, select, wallet: adapterWallet } = useWallet();
  const [accounts, setAccounts] = useState<ChallengeState[] | null>(null);
  const [dash, setDash] = useState<ReferralDashboard | null>(null);
  const [codeDraft, setCodeDraft] = useState("");
  const [keys, setKeys] = useState<ListedKey[] | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("Claude");
  const [paper, setPaper] = useState<SandboxAccount | null | undefined>(undefined);
  const [tier, setTier] = useState<(typeof PAPER_TIERS)[number][0]>("knight");
  const [challengeId, setChallengeId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [addrCopied, setAddrCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    refreshInjectedWallets();
    const h = document.querySelector("header.top")?.getBoundingClientRect().height ?? 64;
    document.documentElement.style.setProperty("--acct-top", `${Math.round(h)}px`);
    let live = true;
    setErr(null);
    void Promise.allSettled([api.challenges(), api.referralDashboard(), api.v1Keys(), api.v1Account()]).then((results) => {
      if (!live) return;
      const [accountsR, referralR, keysR, paperR] = results;
      if (accountsR.status === "fulfilled") {
        setAccounts(accountsR.value);
        const evals = accountsR.value.filter((c) => c.stage === "evaluation");
        setChallengeId((cur) => (cur && evals.some((c) => c.id === cur) ? cur : evals[0]?.id ?? ""));
      }
      if (referralR.status === "fulfilled") setDash(referralR.value);
      if (keysR.status === "fulfilled") setKeys(keysR.value.keys);
      if (paperR.status === "fulfilled") setPaper(paperR.value.account);
      else setPaper(null);
      const failed = [accountsR, referralR, keysR].find((r) => r.status === "rejected");
      if (failed?.status === "rejected" && !(failed.reason instanceof ApiError && failed.reason.status === 404)) setErr(errorText(failed.reason));
    });
    return () => {
      live = false;
    };
  }, [open]);

  if (!open) return null;

  const run = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(null);
    }
  };

  const claim = () =>
    run("code", async () => {
      const row = await api.claimReferralCode(codeDraft.trim() || undefined);
      setDash((d) => ({ ...(d ?? EMPTY), code: row.code }));
      setCodeDraft("");
      const fresh = await api.referralDashboard();
      setDash(fresh);
    });

  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setErr("Copy was blocked by the browser. Select the link and copy it.");
    }
  };

  const refreshKeys = async () => {
    const list = await api.v1Keys();
    setKeys(list.keys);
  };

  const createKey = () =>
    run("key", async () => {
      const made = await api.createPersonalKey(keyName.trim() || "Claude");
      setSecret(made.secret);
      await refreshKeys();
    });

  const revoke = (id: string) =>
    run("revoke", async () => {
      await api.v1RevokeKey(id);
      if (secret) setSecret(null);
      await refreshKeys();
    });

  const openPaper = (reset: boolean) =>
    run(reset ? "reset" : "paper", async () => {
      const out = await api.v1Paper(tier, reset);
      setPaper(out.account);
    });

  const mintKey = (keyMode: "sandbox" | "connected") =>
    run(keyMode, async () => {
      if (!sessionWallet || !signMessage) throw new Error("Connect a wallet that can sign, then try again.");
      const evals = (accounts ?? []).filter((c) => c.stage === "evaluation");
      const accountId = keyMode === "sandbox" ? "sandbox" : (challengeId || evals[0]?.id);
      if (!accountId) throw new Error(keyMode === "sandbox" ? "Open a sandbox account first." : "You have no evaluation challenge to bind.");
      const timestamp = Date.now();
      const scopes = ["read", "trade"];
      const name = keyMode === "sandbox" ? "Sandbox" : "Challenge";
      const message = keyMessage({ wallet: sessionWallet, name, mode: keyMode, scopes, accountId, timestamp, caps: "none" });
      const sig = await signMessage(new TextEncoder().encode(message));
      const made = await api.v1CreateKey({ wallet: sessionWallet, name, mode: keyMode, scopes, accountId, timestamp, signature: bs58.encode(sig), caps: undefined });
      setSecret(made.secret);
      await refreshKeys();
      if (keyMode === "sandbox") {
        const acct = await api.v1Account().catch(() => null);
        if (acct) setPaper(acct.account);
      }
    });

  const link = dash?.code ? shareLink(dash.code) : "";
  const activePersonal = (keys ?? []).filter((k) => !k.revokedAt && k.mode === "personal");
  const page = currentPageTarget();
  const menu = connectMenuModel({ wallets, userAgent: currentUserAgent(), pageUrl: page.pageUrl, origin: page.origin });
  const otherWallets = menu.wallets.filter((w) => w.adapter.name !== adapterWallet?.adapter.name);
  const canSwitch = otherWallets.length > 0 || privyEnabled || menu.mobile != null;

  const copyAddress = async () => {
    if (!sessionWallet) return;
    try {
      await navigator.clipboard.writeText(sessionWallet);
      setAddrCopied(true);
      window.setTimeout(() => setAddrCopied(false), 1600);
    } catch {
      setErr("Copy was blocked by the browser. Select the address and copy it.");
    }
  };

  const disconnect = () => {
    onClose();
    void signOut();
  };

  return createPortal(
    <>
      <button className="acct-back" type="button" aria-label="Close account menu" data-testid="account-backdrop" onClick={onClose} />
      <div className="acct-pop" role="dialog" aria-label="Account" data-testid="account-menu">
        <div className="acct-head">
          <b>Account</b>
          <button className="btn btn-ghost btn-sm" type="button" onClick={onClose} data-testid="account-close">Close</button>
        </div>

        <Link className="btn btn-fire acct-capital" to="/challenges" onClick={onClose} data-testid="get-capital">
          Get capital
          <small>Squire $5k · Knight $10k · Paladin $15k · Ascended $25k</small>
        </Link>

        <section className="acct-sec" data-testid="account-email">
          <h3>Email</h3>
          <p className="mute">Payout alerts, breach warnings, and early-bird drops. Only you can see this address.</p>
          <EmailField id="menu-email" />
        </section>

        <section className="acct-sec" data-testid="account-chart-style">
          <h3>Chart style</h3>
          <p className="mute">Default is the candlestick chart. Dotted is the LED pane. ASCII is the monochrome density chart.</p>
          <ChartStyleToggle />
        </section>

        <section className="acct-sec" data-testid="account-barracks">
          <h3>Barracks</h3>
          {accounts === null && <p className="mute">Loading accounts…</p>}
          {accounts && accounts.length === 0 && (
            <p className="mute">No challenge accounts yet. <Link to="/barracks" onClick={onClose}>Open Barracks</Link></p>
          )}
          {accounts && accounts.slice(0, 4).map((c) => (
            <Link key={c.id} className="acct-row" to={`/barracks/${c.id}`} onClick={onClose} data-testid="account-knight">
              <span>{c.knight || "Knight"} · {tierDisplayName(c.tier)}</span>
              <span className="mute">{c.status}</span>
            </Link>
          ))}
          {accounts && accounts.length > 0 && (
            <Link className="acct-more" to="/barracks" onClick={onClose}>All accounts</Link>
          )}
          <div className="acct-paper" data-testid="account-paper">
            <div className="lbl">Paper account</div>
            <p className="mute">One paper account per wallet. It marks on the live Phoenix book and uses the same risk engine. It cannot pass you into a funded account.</p>
            {paper === undefined && <p className="mute">Loading…</p>}
            {paper === null && <p className="mute">No paper account yet.</p>}
            {paper && <p data-testid="paper-account">{paper.id} · {paper.status} · equity {paper.equity.toFixed(2)} · {paper.positions.length} positions</p>}
            <div className="acct-tiers">
              {PAPER_TIERS.map(([id, label]) => (
                <button key={id} type="button" className={tier === id ? "on" : ""} onClick={() => setTier(id)}>{label}</button>
              ))}
            </div>
            <div className="acct-actions">
              <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "paper"} onClick={() => void openPaper(false)} data-testid="paper-open">{busy === "paper" ? "Opening…" : `Open ${tier}`}</button>
              <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "reset"} onClick={() => void openPaper(true)} data-testid="paper-reset">{busy === "reset" ? "Resetting…" : "Reset"}</button>
            </div>
          </div>
        </section>

        <section className="acct-sec" data-testid="account-referral">
          <h3>Referral link</h3>
          <p className="mute">You earn {pct(dash?.rateBps ?? 1000)} of a referred trader's checkout. Standard rate is {pct(dash?.standardRateBps ?? 1000)}{dash?.affiliate ? " · affiliate rate" : ""}.</p>
          {dash?.code ? (
            <>
              <p data-testid="referral-code">Your code <b>{dash.code}</b></p>
              <code className="acct-link" data-testid="referral-link">{link}</code>
              <div className="acct-actions">
                <button className="btn btn-ghost btn-sm" type="button" data-testid="referral-copy" onClick={() => void copy(link)}>{copied ? "Copied" : "Copy"}</button>
              </div>
              <div className="acct-stats" data-testid="referral-stats">
                <div><b>{dash.stats.clicks}</b><span>Clicks</span></div>
                <div><b>{dash.stats.signups}</b><span>Signups</span></div>
                <div><b>{dash.stats.purchases}</b><span>Purchases</span></div>
                <div><b>{usd(dash.stats.earnedUsd, 2)}</b><span>Earned</span></div>
              </div>
            </>
          ) : (
            <>
              <label className="acct-field">Code <span className="mute">(optional)</span>
                <input value={codeDraft} onChange={(e) => setCodeDraft(e.target.value)} placeholder="GARUDA" maxLength={16} data-testid="referral-code-input" />
              </label>
              <button className="btn btn-fire btn-sm" type="button" disabled={busy === "code"} onClick={() => void claim()} data-testid="referral-claim">
                {busy === "code" ? "Claiming…" : "Create referral link"}
              </button>
            </>
          )}
        </section>

        <section className="acct-sec" data-testid="account-api-keys">
          <h3>Trading API for Claude</h3>
          <p className="mute">A personal key can read and trade your sandbox and your evaluation challenges. It cannot touch a funded account, a payout, or checkout. <Link to="/sandbox/docs" onClick={onClose}>API and Claude docs</Link></p>
          {secret && (
            <div className="acct-secret" data-testid="api-key-secret">
              <div className="lbl">Secret, shown once</div>
              <code data-testid="api-secret">{secret}</code>
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => void copy(secret)}>Copy secret</button>
            </div>
          )}
          <label className="acct-field">Name
            <input value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={40} data-testid="api-key-name" />
          </label>
          <button className="btn btn-fire btn-sm" type="button" disabled={busy === "key" || activePersonal.length >= 3} onClick={() => void createKey()} data-testid="api-key-create">
            {busy === "key" ? "Creating…" : "Create key"}
          </button>
          <p className="mute">A sandbox key cannot touch a challenge. A connected key trades one challenge you own. Both need a wallet signature. Funded accounts are refused.</p>
          {(accounts ?? []).some((c) => c.stage === "evaluation") && (
            <label className="acct-field">Challenge
              <select value={challengeId} onChange={(e) => setChallengeId(e.target.value)} data-testid="challenge-key-account">
                {(accounts ?? []).filter((c) => c.stage === "evaluation").map((c) => (
                  <option key={c.id} value={c.id}>{c.knight || "Knight"} · {tierDisplayName(c.tier)}</option>
                ))}
              </select>
            </label>
          )}
          <div className="acct-actions">
            <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "sandbox"} onClick={() => void mintKey("sandbox")} data-testid="sandbox-key">{busy === "sandbox" ? "Signing…" : "Sandbox key"}</button>
            <button className="btn btn-ghost btn-sm" type="button" disabled={busy === "connected"} onClick={() => void mintKey("connected")} data-testid="challenge-key">{busy === "connected" ? "Signing…" : "Challenge key"}</button>
          </div>
          <ul className="acct-keys">
            {(keys ?? []).map((k) => (
              <li key={k.id} data-testid="api-key-row">
                <span>{k.name} <span className="mute">{k.revokedAt ? "revoked" : `${k.mode} · ${k.id}`}</span></span>
                {!k.revokedAt && <button className="btn btn-ghost btn-sm" type="button" onClick={() => void revoke(k.id)} data-testid={`api-key-revoke-${k.id}`}>Revoke</button>}
              </li>
            ))}
          </ul>
        </section>
        <section className="acct-sec acct-wallet" data-testid="account-wallet">
          <h3>Wallet</h3>
          {sessionWallet && <code className="acct-link" data-testid="wallet-address">{shortAddr(sessionWallet)}</code>}
          <div className="acct-actions">
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void copyAddress()} data-testid="copy-address">{addrCopied ? "Copied" : "Copy address"}</button>
          </div>
          {canSwitch && (
            <div className="acct-switch" data-testid="switch-wallet">
              {(otherWallets.length > 0 || privyEnabled) && <div className="lbl">Switch wallet</div>}
              {otherWallets.map((w) => (
                <button key={w.adapter.name} className="wopt" type="button" onClick={() => { select(w.adapter.name); onClose(); }}>
                  <img src={w.adapter.icon} width={22} height={22} alt="" />
                  {w.adapter.name}
                </button>
              ))}
              {menu.mobile && <MobileWalletLinks links={menu.mobile} />}
              {privyEnabled && (
                <button className="btn btn-ghost btn-sm" type="button" onClick={() => { onClose(); privyLogin(); }}>Email or another wallet</button>
              )}
            </div>
          )}
        </section>
        {err && <p className="dn" data-testid="account-error">{err}</p>}
        <button className="btn btn-ghost acct-disconnect" type="button" onClick={disconnect} data-testid="disconnect">Disconnect</button>
      </div>
    </>,
    document.body,
  );
}
