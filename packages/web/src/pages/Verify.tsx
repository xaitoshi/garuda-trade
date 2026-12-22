import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { API_URL } from "../lib/config";
import { api } from "../lib/api";
import { tradingFeesVerifyLine, type FeeRates } from "../lib/tradingFees";

type VerifyDoc = {
  entity?: { name?: string; site?: string; venue?: string };
  version?: string;
  source?: string;
  payoutEconomics?: { statement?: string };
  changelog?: { date: string; version: string; changes: string[] }[];
  payouts?: { id: string; amountUsd: number; status: string; createdAt: number; paidAt?: number; explorerUrl?: string }[];
  payoutStats?: { count: number; totalUsd: number; medianTimeToPayMs: number | null };
  reserve?: { address: string | null; balanceUsd: number | null; reason?: string; explorerUrl?: string | null };
  execution?: { evaluations: string; funded: string; fundedLiveRouting: string; subaccounts?: string };
  apiTrading?: string;
  fees?: FeeRates;
  rules?: { common?: { dailyLossPct: number; maxDrawdownPct: number; profitTargetPct: number; profitSplit: number }; fundedLiveMarkets?: string[]; fees?: FeeRates };
};

export function Verify() {
  const [doc, setDoc] = useState<VerifyDoc | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.transparency().then((d) => setDoc(d as VerifyDoc)).catch((e) => setErr(e instanceof Error ? e.message : "Could not load"));
  }, []);
  return (
    <main className="pg-verify" data-testid="verify">
      <div className="eyebrow">Verify</div>
      <h1 className="pt">The rules, the ledger, the reserve.</h1>
      <p className="mute">This page reads the same constants the engine uses. Empty means there is nothing yet.</p>
      {err && <p className="dn">{err}</p>}
      {!doc && !err && <p className="mute">Loading…</p>}
      {doc && (
        <div className="verify-grid">
          <section className="panel" style={{ padding: 18 }}>
            <h2>{doc.entity?.name}</h2>
            <p className="mute">{doc.entity?.venue}. Version {doc.version}.</p>
            <p><a href={doc.source} target="_blank" rel="noreferrer">Rule source</a></p>
            <ul>
              <li>Profit target {pct(doc.rules?.common?.profitTargetPct)}</li>
              <li>Daily loss {pct(doc.rules?.common?.dailyLossPct)} — soft daily lock: flatten and pause until 00:00 UTC. The account stays alive.</li>
              <li>Max drawdown {pct(doc.rules?.common?.maxDrawdownPct)} static — hard breach. The account is wounded.</li>
              <li>Split {pct(doc.rules?.common?.profitSplit)}</li>
              <li data-testid="verify-trading-fees">{tradingFeesVerifyLine(doc.rules?.fees ?? doc.fees)}</li>
              <li>Funded live markets {(doc.rules?.fundedLiveMarkets ?? []).join(", ") || "none"}</li>
            </ul>
            <p>{doc.payoutEconomics?.statement}</p>
            <p className="mute">Evaluations are {doc.execution?.evaluations}. Funded execution is {doc.execution?.funded} ({doc.execution?.fundedLiveRouting}).</p>
            {doc.execution?.subaccounts && <p data-testid="verify-subaccounts">{doc.execution.subaccounts}</p>}
            {doc.apiTrading && <p data-testid="verify-api">{doc.apiTrading}</p>}
            <h3>Changelog</h3>
            {(doc.changelog ?? []).map((c) => (
              <div key={c.version + c.date}>
                <b>{c.date} · {c.version}</b>
                <ul>{c.changes.map((line) => <li key={line}>{line}</li>)}</ul>
              </div>
            ))}
          </section>
          <section className="panel" style={{ padding: 18 }}>
            <h2>Reserve</h2>
            {!doc.reserve?.address && <p className="empty-note" data-testid="reserve-empty">No reserve address is published.</p>}
            {doc.reserve?.address && (
              <p>
                <a href={doc.reserve.explorerUrl ?? undefined}>{doc.reserve.address}</a>
                <br />
                {doc.reserve.balanceUsd === null ? `Balance ${doc.reserve.reason ?? "unavailable"}.` : `${doc.reserve.balanceUsd} USDC`}
              </p>
            )}
            <h2>Payouts</h2>
            <p>{doc.payoutStats?.count ?? 0} paid · ${doc.payoutStats?.totalUsd ?? 0}</p>
            <p><a href={`${API_URL}/verify/payouts.csv`}>Download CSV</a> · <Link to="/stats">Stats</Link></p>
            {(doc.payouts ?? []).length === 0 && <p className="empty-note">No payouts yet.</p>}
            {(doc.payouts ?? []).length > 0 && (
              <table className="verify-table">
                <thead><tr><th>When</th><th>USD</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {doc.payouts!.map((p) => (
                    <tr key={p.id}>
                      <td>{new Date(p.paidAt ?? p.createdAt).toISOString().slice(0, 10)}</td>
                      <td>{p.amountUsd}</td>
                      <td>{p.status}</td>
                      <td>{p.explorerUrl ? <a href={p.explorerUrl}>tx</a> : ""}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

function pct(n: number | undefined): string {
  return n === undefined ? "—" : `${Math.round(n * 100)}%`;
}
