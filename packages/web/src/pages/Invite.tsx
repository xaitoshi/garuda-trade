import { useEffect, useState } from "react";
import { api, errorText, type ReferralDashboard } from "../lib/api";
import { usd } from "../lib/format";
import { shareLink } from "../lib/ref";
import { Gate } from "../components/Gate";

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

export function Invite() {
  return <Gate title="Invite friends" note="Sign in to get your link."><InviteBody /></Gate>;
}

function InviteBody() {
  const [dash, setDash] = useState<ReferralDashboard | null>(null);
  const [codeDraft, setCodeDraft] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    let live = true;
    api.referralDashboard().then((r) => live && setDash(r)).catch((e) => live && setErr(errorText(e)));
    return () => {
      live = false;
    };
  }, []);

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

  const link = dash?.code ? shareLink(dash.code) : "";

  return (
    <main className="pg-narrow" data-testid="invite">
      <h1 className="pt">Invite friends</h1>
      <section className="panel set" data-testid="account-referral">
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
        {err && <p className="dn" data-testid="account-error">{err}</p>}
      </section>
    </main>
  );
}
