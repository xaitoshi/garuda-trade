import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { KnightImg } from "../components/Art";
import { artLevel, publicTierLabel } from "../lib/ceremony";

type Row = { id: string; knight: string; tier: string; level: number | null; size: number; returnPct: number; payoutsUsd: number; wallet?: string };

export function Leaderboard() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.leaderboard().then((r) => setRows(r.rows)).catch((e) => setErr(e instanceof Error ? e.message : "Could not load"));
  }, []);
  return (
    <main className="pg-leaderboard" data-testid="leaderboard">
      <div className="eyebrow">Leaderboard</div>
      <h1 className="pt">Funded knights who opted in.</h1>
      <p className="mute">A knight is listed only when its trader turns the public profile on. There is no sample data.</p>
      {err && <p className="dn">{err}</p>}
      {rows && rows.length === 0 && <p className="empty-note" data-testid="leaderboard-empty">No public funded accounts yet.</p>}
      {rows && rows.length > 0 && (
        <table className="verify-table">
          <thead><tr><th></th><th>Knight</th><th>Tier</th><th>Return</th><th>Paid</th></tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id}>
                <td><KnightImg level={artLevel(r.tier)} size={36} alt="" /></td>
                <td><Link to={`/a/${r.id}`}>{r.knight}</Link>{r.wallet ? <div className="mute">{r.wallet.slice(0, 4)}…{r.wallet.slice(-4)}</div> : null}</td>
                <td>{publicTierLabel(r.tier, r.level)}</td>
                <td>{r.returnPct.toFixed(2)}%</td>
                <td>${r.payoutsUsd}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </main>
  );
}
