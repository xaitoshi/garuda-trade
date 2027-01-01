import { ListLoading } from "../components/Skeleton";
import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { usePoll } from "../lib/hooks";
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
  const poll = usePoll<LeaderboardRow[]>(async () => (await api.leaderboard()).rows, 60_000, "leaderboard", true, "leaderboard");
  const rows = poll.data ?? null;
  const err = rows === null && poll.error ? errorText(poll.error) : null;
  const [filter, setFilter] = useState<LeaderFilter>("all");
  const shown = useMemo(() => (rows ? filterLeaderboard(rows, filter) : []), [rows, filter]);
  return (
    <main className="pg-leaderboard" data-testid="leaderboard">
      <h1 className="pt">Leaderboard</h1>
      <p className="mute lb-lead">Every paid account, with live results. You can hide yours in Accounts. Wallets stay private.</p>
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
      {!rows && !err && <ListLoading n={8} />}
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
              {shown.map((r, i) => {
                const art = artLevel(r.tier);
                const avatar = art === "pixel" ? "pixel" : (`${art}` as "1" | "2" | "3" | "4");
                return (
                <tr key={r.id} data-testid="leaderboard-row" data-stage={r.stage} data-status={r.status}>
                  <td><span className="lb-n">{i + 1}</span><img className="lb-badge" src={knightBadgeSrc(avatar, r.status !== "breached")} alt="" width={36} height={36} /></td>
                  <td>
                    <Link to={`/a/${r.id}`}>{r.knight}</Link>
                    <div className="lb-sub">{publicTierLabel(r.tier, r.level)} · {usd(r.size)}{r.stage === "funded" ? " · funded" : ""}{r.status !== "active" ? ` · ${statusLabel(r.status).toLowerCase()}` : ""}</div>
                    {r.wallet ? <div className="mute lb-w">{r.wallet.slice(0, 4)}…{r.wallet.slice(-4)}</div> : null}
                  </td>
                  <td><span className={`lb-stage ${r.stage}`}>{stageLabel(r.stage)}</span></td>
                  <td>{publicTierLabel(r.tier, r.level)}</td>
                  <td>{usd(r.size)}</td>
                  <td>{usd(r.equity, 2)}</td>
                  <td className={r.pnlUsd > 0 ? "up" : r.pnlUsd < 0 ? "dn" : ""}>{usdSigned(r.pnlUsd, 2)}</td>
                  <td className={r.returnPct > 0 ? "up" : r.returnPct < 0 ? "dn" : ""}>{r.returnPct > 0 ? "+" : ""}{r.returnPct.toFixed(2)}%<small className="lb-sub">{usdSigned(r.pnlUsd, 2)}</small></td>
                  <td><span className={`lb-status ${r.status}`}>{statusLabel(r.status)}</span></td>
                  <td>{usd(r.payoutsUsd, 2)}</td>
                </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
