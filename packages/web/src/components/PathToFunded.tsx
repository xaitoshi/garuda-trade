import { useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { pct, usd } from "../lib/format";
import type { ChallengeState, PathToFunded } from "../lib/types";

type Req = { id: string; label: string; value: string; ok: boolean; hint: string };

/** Pass requirements, in the order the rulebook lists them. Pixel Knight omits the best-day gate. */
export function requirements(p: PathToFunded): Req[] {
  const share = p.bestDay.share;
  const reqs: Req[] = [
    {
      id: "target",
      label: "Profit target, closed trades",
      value: `${usd(Math.max(0, p.closedProfit))} / ${usd(p.targetProfit)}`,
      ok: p.targetMet,
      hint: "Only closed profit counts. Open profit does not pass.",
    },
    {
      id: "flat",
      label: "No open positions",
      value: p.flat ? "Flat" : `${p.openPositions} open`,
      ok: p.flat,
      hint: "Close everything to pass. Nothing is closed for you.",
    },
    {
      id: "days",
      label: "Trading days",
      value: `${Math.min(p.tradingDays, p.minTradingDays)} / ${p.minTradingDays}`,
      ok: p.daysMet,
      hint: "A UTC day counts when you open or close a position. Days do not need to be in a row.",
    },
  ];
  if (p.bestDay.maxShare < 1) {
    reqs.push({
      id: "bestday",
      label: "Best day rule",
      value: share === null ? "No profit yet" : `${pct(share, 0)} of ${pct(p.bestDay.maxShare, 0)} max`,
      ok: p.bestDay.ok,
      hint: `Your best day can be at most ${pct(p.bestDay.maxShare, 0)} of all profitable days. Losing days are ignored.`,
    });
  }
  return reqs;
}

/** Path to Funded progress on the terminal (evaluation accounts). */
export function PathToFundedPanel({ c }: { c: ChallengeState }) {
  const p = c.pathToFunded;
  if (!p || c.stage !== "evaluation") return null;
  const reqs = requirements(p);
  const met = reqs.filter((r) => r.ok).length;
  return (
    <div className="panel ptf" data-testid="path-to-funded">
      <div className="ph">
        <b>Path to funded</b>
        <span className={`st ${p.eligible ? "funded" : "active"}`} data-testid="ptf-status">
          {p.eligible ? (c.demo ? "Demo cleared" : "Eligible: claim funded account") : `${met} of ${reqs.length} met`}
        </span>
      </div>
      <div className="ptf-grid">
        {reqs.map((r) => (
          <div key={r.id} className={`ptf-req ${r.ok ? "ok" : ""}`} data-testid={`ptf-${r.id}`} title={r.hint}>
            <i aria-hidden>{r.ok ? "✓" : ""}</i>
            <div>
              <span>{r.label}</span>
              <b>{r.value}</b>
              <small>{r.hint}</small>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

const STEPS = [
  { id: "claim", label: "Claim" },
  { id: "under_review", label: "Risk review" },
  { id: "awaiting_funding", label: "Funding" },
  { id: "funded", label: "Funded" },
] as const;

/** Claim flow on a passed challenge: claim, risk review (about one business day), funded. */
export function ClaimFunded({ c, onState }: { c: ChallengeState; onState?: (s: ChallengeState) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const p = c.pathToFunded;
  if (!p) return null;
  const at = Math.max(0, STEPS.findIndex((s) => s.id === p.next));
  const rejected = p.next === "rejected";

  async function claim() {
    setBusy(true);
    setErr(null);
    try {
      const s = await api.claimFunded(c.id);
      onState?.(s);
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel claim" data-testid="claim-flow">
      <div className="ph">
        <b>Funded account</b>
        <span className={`st ${p.next === "funded" ? "funded" : rejected ? "wounded" : "active"}`}>{rejected ? "Not approved" : STEPS[at]!.label}</span>
      </div>
      <ol className="claim-steps">
        {STEPS.map((s, i) => (
          <li key={s.id} className={rejected ? "" : i < at || p.next === "funded" ? "done" : i === at ? "on" : ""}>
            <i>{i + 1}</i>
            <span>{s.label}</span>
          </li>
        ))}
      </ol>
      {p.next === "claim" && (
        <>
          <p className="mute note">You met every requirement. Claim the funded account. Garuda reviews the challenge ({p.reviewTarget ?? "1–3 business days"}). Approval does not start trading until the account is funded and activated.</p>
          <button className="btn btn-fire" style={{ width: "100%", padding: 18 }} onClick={() => void claim()} disabled={busy} data-testid="claim-funded">
            {busy ? "Claiming..." : "Eligible: claim funded account"}
          </button>
        </>
      )}
      {p.next === "under_review" && (
        <div data-testid="under-review">
          <b>Under review</b>
          <p className="mute note">Under review. This usually takes {p.reviewTarget ?? "1–3 business days"}. The review checks for hedging across accounts, collusion, feed or latency exploits, account sharing, and all-in gambling. No identity documents are required.</p>
        </div>
      )}
      {p.next === "awaiting_funding" && (
        <div data-testid="awaiting-funding">
          <b>Approved. Your funded account is being set up.</b>
          <p className="mute note">Trading opens after the account is funded and activated. You will see it here when it is ready.</p>
        </div>
      )}
      {p.next === "funded" && p.claim?.fundedId && (
        <Link className="btn btn-fire" style={{ width: "100%", padding: 18 }} to={`/terminal/${p.claim.fundedId}`} data-testid="open-funded">
          Open funded account
        </Link>
      )}
      {rejected && <p className="dn note" data-testid="claim-rejected">This claim was not approved{p.claim?.reason ? `: ${p.claim.reason}` : ""}. Contact support if you think this is a mistake.</p>}
      {err && <div className="dn note">{err}</div>}
    </div>
  );
}
