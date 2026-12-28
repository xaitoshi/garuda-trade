import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../lib/api";
import { artLevel, publicTierLabel } from "../lib/ceremony";
import { knightBadgeSrc } from "../lib/agents";
import { usd, usdSigned } from "../lib/format";
import { filterLeaderboard, stageLabel, statusLabel, type LeaderboardRow, type LeaderFilter } from "../lib/leaderboard";

const FILTERS: { id: LeaderFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "funded", label: "Funded" },
  { id: "evaluation", label: "Evaluation" },
];

export function Leaderboard() {
  const [rows, setRows] = useState<LeaderboardRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [filter, setFilter] = useState<LeaderFilter>("all");
  useEffect(() => {
    api.leaderboard().then((r) => setRows(r.rows)).catch((e) => setErr(e instanceof Error ? e.message : "Could not load"));
  }, []);
  const shown = useMemo(() => (rows ? filterLeaderboard(rows, filter) : []), [rows, filter]);
  return (
    <main className="pg-leaderboard" data-testid="leaderboard">
      <div className="eyebrow">Leaderboard</div>
      <h1 className="pt">Evaluation and funded knights.</h1>
      <p className="mute lb-lead">Every paid account appears here by default, with live equity and return. Hide yours from Barracks if you want it off the board. Wallets stay private unless you turn that on.</p>
      <div className="filters" style={{ margin: "18px 0 16px" }}>
        <div className="seg2" role="tablist" aria-label="Leaderboard stage">
          {FILTERS.map((f) => (
            <button key={f.id} type="button" className={filter === f.id ? "on" : ""} aria-pressed={filter === f.id} data-testid={`leaderboard-filter-${f.id}`} onClick={() => setFilter(f.id)}>
              {f.label}
            </button>
          ))}
        </div>
      </div>
      {err && <p className="dn">{err}</p>}
      {rows && shown.length === 0 && <p className="empty-note" data-testid="leaderboard-empty">{filter === "all" ? "No public accounts yet." : `No ${filter} accounts on the board.`}</p>}
      {shown.length > 0 && (
        <div className="lb-wrap">
          <table className="verify-table lb" data-testid="leaderboard-table">
            <thead>
              <tr>
                <th></th>
                <th>Knight</th>
                <th>Stage</th>
                <th>Tier</th>
                <th>Size</th>
                <th>Equity</th>
                <th>PnL</th>
                <th>Return</th>
                <th>Status</th>
                <th>Payouts</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const art = artLevel(r.tier);
                const avatar = art === "pixel" ? "pixel" : (`${art}` as "1" | "2" | "3" | "4");
                return (
                <tr key={r.id} data-testid="leaderboard-row" data-stage={r.stage} data-status={r.status}>
                  <td><img className="lb-badge" src={knightBadgeSrc(avatar, r.status !== "breached")} alt="" width={36} height={36} /></td>
                  <td>
                    <Link to={`/a/${r.id}`}>{r.knight}</Link>
                    {r.wallet ? <div className="mute">{r.wallet.slice(0, 4)}…{r.wallet.slice(-4)}</div> : null}
                  </td>
                  <td><span className={`lb-stage ${r.stage}`}>{stageLabel(r.stage)}</span></td>
                  <td>{publicTierLabel(r.tier, r.level)}</td>
                  <td>{usd(r.size)}</td>
                  <td>{usd(r.equity, 2)}</td>
                  <td className={r.pnlUsd >= 0 ? "up" : "dn"}>{usdSigned(r.pnlUsd, 2)}</td>
                  <td className={r.returnPct >= 0 ? "up" : "dn"}>{r.returnPct.toFixed(2)}%</td>
                  <td><span className={`lb-status ${r.status}`}>{statusLabel(r.status)}</span></td>
                  <td>{usd(r.payoutsUsd, 2)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="page-links"><Link to="/stats">Stats</Link><Link to="/calledit">Called It</Link></p>
    </main>
  );
}
