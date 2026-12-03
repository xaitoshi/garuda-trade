import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";

export function Stats() {
  const [row, setRow] = useState<Awaited<ReturnType<typeof api.stats>> | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.stats().then(setRow).catch((e) => setErr(e instanceof Error ? e.message : "Could not load"));
  }, []);
  const hours = row?.payouts.medianTimeToPayMs === null || row?.payouts.medianTimeToPayMs === undefined ? null : row.payouts.medianTimeToPayMs / 3_600_000;
  return (
    <main className="pg-stats" data-testid="stats">
      <div className="eyebrow">Stats</div>
      <h1 className="pt">What has actually happened.</h1>
      {err && <p className="dn">{err}</p>}
      {!row && !err && <p className="mute">Loading…</p>}
      {row && (
        <>
          <div className="admin-stats">
            <div className="panel" style={{ padding: 16 }}><b>{row.payouts.count}</b><span className="mute">Payouts paid</span></div>
            <div className="panel" style={{ padding: 16 }}><b>${row.payouts.totalUsd}</b><span className="mute">Paid out</span></div>
            <div className="panel" style={{ padding: 16 }}><b>{hours === null ? "—" : `${hours.toFixed(1)}h`}</b><span className="mute">Median time to pay</span></div>
            <div className="panel" style={{ padding: 16 }}><b>{row.fundedAccounts}</b><span className="mute">Funded accounts</span></div>
          </div>
          <p className="mute">{row.note} Funded routing is {row.fundedLiveRouting}.</p>
          {row.payouts.count === 0 && row.fundedAccounts === 0 && <p className="empty-note" data-testid="stats-empty">Nothing has been paid and no funded account is open.</p>}
          <p><Link to="/verify">Verify the rules</Link> · <Link to="/leaderboard">Leaderboard</Link></p>
        </>
      )}
    </main>
  );
}
