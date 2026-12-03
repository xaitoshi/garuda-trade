import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { Gate } from "../components/Gate";
import { CeremonyOverlay } from "../components/Ceremony";
import type { Ceremony } from "../lib/ceremony";

export function Claim() {
  return (
    <Gate note="Sign in to redeem a Squire code.">
      <ClaimForm />
    </Gate>
  );
}

function ClaimForm() {
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get("code") ?? "");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [ceremony, setCeremony] = useState<Ceremony | null>(null);
  const [accountId, setAccountId] = useState<string | null>(null);
  const redeem = async () => {
    setBusy(true);
    setErr(null);
    try {
      const out = await api.redeemCode(code.trim());
      setAccountId(out.state.id);
      const first = out.state.ceremonies?.find((c) => !c.seenAt) ?? out.state.ceremonies?.[0];
      if (first) setCeremony(first as Ceremony);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="pg-claim" data-testid="claim">
      <div className="eyebrow">Claim</div>
      <h1 className="pt">A Squire code.</h1>
      <p className="mute">This opens a $5,000 Squire challenge, the same account a paid Squire purchase creates. It is not a funded account. The fee is waived.</p>
      <input value={code} onChange={(e) => setCode(e.target.value)} aria-label="Claim code" data-testid="claim-code" style={{ margin: "12px 0", padding: 12, width: "min(360px, 100%)" }} />
      <div>
        <button className="btn btn-fire" type="button" disabled={busy || code.trim().length < 4} onClick={() => void redeem()} data-testid="claim-redeem">Redeem</button>
      </div>
      {err && <p className="dn">{err}</p>}
      {accountId && !ceremony && <p><Link to={`/terminal/${accountId}`}>Open the account</Link></p>}
      {ceremony && accountId && (
        <CeremonyOverlay
          ceremony={ceremony}
          onClose={() => {
            void api.markCeremony(accountId, ceremony.id).catch(() => undefined);
            setCeremony(null);
          }}
        />
      )}
    </main>
  );
}
