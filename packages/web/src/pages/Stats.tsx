import { ListLoading } from "../components/Skeleton";
import { TreasuryMultisig } from "../components/TreasuryMultisig";
import { api, errorText } from "../lib/api";
import { usePoll } from "../lib/hooks";

export function Stats() {
  const poll = usePoll<Awaited<ReturnType<typeof api.stats>>>(async () => api.stats(), 60_000, "stats", true, "stats");
  const row = poll.data ?? null;
  const err = row === null && poll.error ? errorText(poll.error) : null;
  const hours = row?.payouts.medianTimeToPayMs === null || row?.payouts.medianTimeToPayMs === undefined ? null : row.payouts.medianTimeToPayMs / 3_600_000;
  return (
    <main className="pg-stats" data-testid="stats">
      <h1 className="pt">Stats</h1>
      {err && <p className="dn">{err}</p>}
      {!row && !err && <ListLoading n={4} />}
      {row && (
        <>
          <div className="admin-stats">
            <div className="panel" style={{ padding: 16 }}><b>{row.payouts.count}</b><span className="mute">Payouts paid</span></div>
            <div className="panel" style={{ padding: 16 }}><b>${row.payouts.totalUsd}</b><span className="mute">Paid out</span></div>
            <div className="panel" style={{ padding: 16 }}><b>{hours === null ? "—" : `${hours.toFixed(1)}h`}</b><span className="mute">Median time to pay</span></div>
            <div className="panel" style={{ padding: 16 }}><b>{row.fundedAccounts}</b><span className="mute">Funded accounts</span></div>
          </div>
          {row.payouts.count === 0 && row.fundedAccounts === 0 && <p className="empty-note" data-testid="stats-empty">Nothing has been paid and no funded account is open.</p>}
        </>
      )}
      <TreasuryMultisig />
    </main>
  );
}
