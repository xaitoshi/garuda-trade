import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link } from "react-router-dom";
import { api, errorText, type PersonalKey, type ReferralDashboard } from "../lib/api";
import { shareLink } from "../lib/ref";
import { usd } from "../lib/format";
import type { ChallengeState } from "../lib/types";

const EMPTY: ReferralDashboard = {
  code: null,
  rateBps: 1000,
  standardRateBps: 1000,
  affiliate: false,
  application: null,
  stats: { clicks: 0, signups: 0, purchases: 0, earnedUsd: 0, pendingUsd: 0, paidUsd: 0 },
};

function pct(bps: number): string {
  const n = bps / 100;
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

export function AccountMenu({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [accounts, setAccounts] = useState<ChallengeState[] | null>(null);
  const [dash, setDash] = useState<ReferralDashboard | null>(null);
  const [codeDraft, setCodeDraft] = useState("");
  const [keys, setKeys] = useState<PersonalKey[] | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [keyName, setKeyName] = useState("Claude");
  const [handle, setHandle] = useState("");
  const [audience, setAudience] = useState("");
  const [links, setLinks] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    const h = document.querySelector("header.top")?.getBoundingClientRect().height ?? 64;
    document.documentElement.style.setProperty("--acct-top", `${Math.round(h)}px`);
    let live = true;
    setErr(null);
    void Promise.all([api.challenges(), api.referralDashboard(), api.personalKeys()])
      .then(([list, referral, keyList]) => {
        if (!live) return;
        setAccounts(list);
        setDash(referral);
        setKeys(keyList.keys);
      })
      .catch((e) => {
        if (live) setErr(errorText(e));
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

  const apply = () =>
    run("apply", async () => {
      const out = await api.applyAffiliate({ handle, audienceSize: audience, links, note: note.trim() || undefined });
      setDash((d) => (d ? { ...d, application: out.application } : d));
    });

  const createKey = () =>
    run("key", async () => {
      const made = await api.createPersonalKey(keyName.trim() || "Claude");
      setSecret(made.secret);
      const list = await api.personalKeys();
      setKeys(list.keys);
    });

  const revoke = (id: string) =>
    run("revoke", async () => {
      await api.revokePersonalKey(id);
      if (secret) setSecret(null);
      const list = await api.personalKeys();
      setKeys(list.keys);
    });

  const link = dash?.code ? shareLink(dash.code) : "";
  const app = dash?.application;
  const activeKeys = (keys ?? []).filter((k) => !k.revokedAt);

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

        <section className="acct-sec" data-testid="account-barracks">
          <h3>Barracks</h3>
          {accounts === null && <p className="mute">Loading accounts…</p>}
          {accounts && accounts.length === 0 && (
            <p className="mute">No challenge accounts yet. <Link to="/barracks" onClick={onClose}>Open Barracks</Link></p>
          )}
          {accounts && accounts.slice(0, 4).map((c) => (
            <Link key={c.id} className="acct-row" to={`/barracks/${c.id}`} onClick={onClose} data-testid="account-knight">
              <span>{c.knight || "Knight"} · {c.tier}</span>
              <span className="mute">{c.status}</span>
            </Link>
          ))}
          {accounts && accounts.length > 0 && (
            <Link className="acct-more" to="/barracks" onClick={onClose}>All accounts</Link>
          )}
        </section>

        <section className="acct-sec" data-testid="account-referral">
          <h3>Referral link</h3>
          <p className="mute">You earn {pct(dash?.rateBps ?? 1000)} of a referred trader's checkout. Standard rate is {pct(dash?.standardRateBps ?? 1000)}{dash?.affiliate ? " · affiliate rate" : ""}.</p>
          {dash?.code ? (
            <>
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

        <section className="acct-sec" data-testid="account-affiliate">
          <h3>Apply to be an affiliate</h3>
          {app?.status === "pending" && <p className="mute" data-testid="affiliate-pending">Application pending for @{app.handle}.</p>}
          {app?.status === "approved" && <p data-testid="affiliate-approved">You're an affiliate at {pct(dash?.rateBps ?? 0)}.</p>}
          {app?.status === "rejected" && <p className="mute">Last application was not approved{app.reviewNote ? `: ${app.reviewNote}` : ""}. You can send another.</p>}
          {app?.status !== "pending" && app?.status !== "approved" && (
            <form className="acct-form" data-testid="affiliate-form" onSubmit={(e) => { e.preventDefault(); void apply(); }}>
              <label>X handle<input value={handle} onChange={(e) => setHandle(e.target.value)} placeholder="yourhandle" required data-testid="affiliate-handle" /></label>
              <label>Audience size<input value={audience} onChange={(e) => setAudience(e.target.value)} placeholder="12000" required data-testid="affiliate-audience" /></label>
              <label>Links<textarea value={links} onChange={(e) => setLinks(e.target.value)} placeholder="https://x.com/you" required rows={2} data-testid="affiliate-links" /></label>
              <label>Note<textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="How you would share Garuda" rows={2} data-testid="affiliate-note" /></label>
              <button className="btn btn-ghost btn-sm" type="submit" disabled={busy === "apply"} data-testid="affiliate-submit">{busy === "apply" ? "Sending…" : "Submit application"}</button>
            </form>
          )}
        </section>

        <section className="acct-sec" data-testid="account-api-keys">
          <h3>Trading API for Claude</h3>
          <p className="mute">A personal key can read and trade your sandbox and your evaluation challenges. It cannot touch a funded account, a payout, or checkout. <Link to="/sandbox/docs" onClick={onClose}>API and Claude docs</Link></p>
          {secret && (
            <div className="acct-secret" data-testid="api-key-secret">
              <div className="lbl">Secret, shown once</div>
              <code>{secret}</code>
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => void copy(secret)}>Copy secret</button>
            </div>
          )}
          <label className="acct-field">Name
            <input value={keyName} onChange={(e) => setKeyName(e.target.value)} maxLength={40} data-testid="api-key-name" />
          </label>
          <button className="btn btn-fire btn-sm" type="button" disabled={busy === "key" || activeKeys.length >= 3} onClick={() => void createKey()} data-testid="api-key-create">
            {busy === "key" ? "Creating…" : "Create key"}
          </button>
          <ul className="acct-keys">
            {(keys ?? []).map((k) => (
              <li key={k.id} data-testid="api-key-row">
                <span>{k.name} <span className="mute">{k.revokedAt ? "revoked" : k.id}</span></span>
                {!k.revokedAt && <button className="btn btn-ghost btn-sm" type="button" onClick={() => void revoke(k.id)} data-testid={`api-key-revoke-${k.id}`}>Revoke</button>}
              </li>
            ))}
          </ul>
        </section>
        {err && <p className="dn" data-testid="account-error">{err}</p>}
      </div>
    </>,
    document.body,
  );
}
