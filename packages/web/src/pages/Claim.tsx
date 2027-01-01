import { useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useConnection } from "@solana/wallet-adapter-react";
import { api, errorText } from "../lib/api";
import { isWalletAlreadyClaimed, WALLET_ALREADY_CLAIMED_TEXT } from "../lib/claimCode";
import { CLAIM_STEP_TEXT, claimWithKnight, type ClaimStep } from "../lib/claimMint";
import { useSession } from "../lib/session";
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
  const [step, setStep] = useState<ClaimStep | null>(null);
  const { paySigner } = useSession();
  const { connection } = useConnection();
  const redeem = async () => {
    setBusy(true);
    setErr(null);
    try {
      // The wallet signs the knight mint and pays the network fee; the code covers the $0 Squire (docs/prd/claim-knight-mint.md).
      const out = await claimWithKnight(code.trim(), undefined, undefined, { signer: paySigner, connection }, setStep);
      setAccountId(out.state.id);
      const first = out.state.ceremonies?.find((c) => !c.seenAt) ?? out.state.ceremonies?.[0];
      if (first) setCeremony(first as Ceremony);
    } catch (e) {
      setErr(isWalletAlreadyClaimed(e) ? WALLET_ALREADY_CLAIMED_TEXT : errorText(e));
    } finally {
      setBusy(false);
      setStep(null);
    }
  };
  return (
    <main className="pg-claim" data-testid="claim">
      <h1 className="pt">Claim a free Squire</h1>
      <p className="mute">Enter your code to open a $5,000 Squire challenge. You only pay the Solana network fee.</p>
      <input value={code} onChange={(e) => setCode(e.target.value)} className="claim-code" placeholder="Your code" aria-label="Claim code" autoCapitalize="characters" autoComplete="off" data-testid="claim-code" />
      <div>
        <button className="btn btn-fire" type="button" disabled={busy || code.trim().length < 4} onClick={() => void redeem()} data-testid="claim-redeem">{busy && step ? CLAIM_STEP_TEXT[step] : "Redeem"}</button>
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
