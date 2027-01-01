import { memo, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../../lib/api";
import { publicTierLabel } from "../../lib/ceremony";
import { usd, usdSigned } from "../../lib/format";
import { usePoll } from "../../lib/hooks";
import { filterLeaderboard, stageLabel, statusLabel, type LeaderboardRow, type LeaderFilter } from "../../lib/leaderboard";
import { useSession } from "../../lib/session";
import { Payouts as PayoutsPage } from "../../pages/Payouts";
import { ListLoading } from "../../components/Skeleton";
import { Figure, Stage, shapeOfTier } from "./kit";

/** The page as it works today, beside the share written in dots. */
export function Payouts() {
  const { signedIn, restoring } = useSession();
  return <div className={`al-pay ${signedIn || restoring ? "" : "guest"}`}><Stage className="al-pay-art" shape="split" turn={-0.18} label="80%"><p>of every profit goes to you</p></Stage><PayoutsPage /></div>;
}

const FILTERS: { id: LeaderFilter; label: string }[] = [{ id: "all", label: "All" }, { id: "funded", label: "Funded" }, { id: "evaluation", label: "Evaluation" }];

/** Rows are added as the page is read, and a row is drawn again only when it changes. */
const STEP = 40;
const Row = memo(function Row({ r, i, on, share, onNear }: { r: LeaderboardRow; i: number; on: boolean; share: number; onNear: (id: string) => void }) {
  return (
    <tr data-testid="leaderboard-row" data-stage={r.stage} data-status={r.status} className={on ? "on" : ""} onPointerEnter={() => onNear(r.id)} onFocus={() => onNear(r.id)}>
      <td>{i + 1}</td>
      <td><Link to={`/a/${r.id}`}>{r.knight}</Link><small>{publicTierLabel(r.tier, r.level)} · {usd(r.size)}{r.wallet ? ` · ${r.wallet.slice(0, 4)}…${r.wallet.slice(-4)}` : ""}</small></td>
      <td className="w">{stageLabel(r.stage)}<small className={r.status === "breached" ? "dn" : ""}>{statusLabel(r.status)}</small></td>
      <td className="w">{usd(r.equity, 2)}<small>{usdSigned(r.pnlUsd, 2)}</small></td>
      <td><b className={r.returnPct > 0 ? "up" : r.returnPct < 0 ? "dn" : ""}>{r.returnPct > 0 ? "+" : ""}{r.returnPct.toFixed(2)}%</b><span className={`al-line ${r.returnPct < 0 ? "neg" : "pos"}`} style={{ ["--v" as string]: Math.max(0, Math.min(14, Math.ceil(share * 14 - 0.001))) }} aria-hidden /></td>
      <td className="w">{usd(r.payoutsUsd, 2)}</td>
    </tr>
  );
}, (a, b) => a.i === b.i && a.on === b.on && a.share === b.share && a.onNear === b.onNear && (a.r === b.r || JSON.stringify(a.r) === JSON.stringify(b.r)));

export function Leaderboard() {
  const poll = usePoll<LeaderboardRow[]>(async () => (await api.leaderboard()).rows, 60_000, "leaderboard", true, "leaderboard");
  const rows = poll.data ?? null;
  const err = rows === null && poll.error ? errorText(poll.error) : null;
  const [filter, setFilter] = useState<LeaderFilter>("all");
  const [near, setNear] = useState<string | null>(null);
  const shown = useMemo(() => (rows ? filterLeaderboard(rows, filter) : []), [rows, filter]);
  const at = Math.max(0, shown.findIndex((r) => r.id === near)), top = shown[at];
  const most = Math.max(0.01, ...shown.map((r) => Math.abs(r.returnPct)));
  const [count, setCount] = useState(STEP), end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!end.current) return;
    const io = new IntersectionObserver((es) => { if (es.some((e) => e.isIntersecting)) setCount((n) => n + STEP); }, { rootMargin: "900px" });
    io.observe(end.current);
    return () => io.disconnect();
  }, [count, shown.length]);
  return (
    <main className="pg-leaderboard al-lb" data-testid="leaderboard">
      <aside>
        <Stage shape={top ? shapeOfTier(top.tier) : "mark"} light={top?.status === "breached" ? 0.5 : 1} hpK={top?.status === "breached" ? 0.55 : 1} />
        {top && <div className="al-lb-who"><span>Number {at + 1}</span><b>{top.knight}</b><Figure className={top.returnPct < 0 ? "dn" : "up"} value={`${top.returnPct > 0 ? "+" : ""}${top.returnPct.toFixed(2)}%`} /></div>}
      </aside>
      <div className="al-lb-main">
        <h1 className="pt">Leaderboard</h1>
        <p className="mute lb-lead">Every paid account, with live results. You can hide yours in Accounts. Wallets stay private.</p>
        <div className="al-words" role="group" aria-label="Leaderboard stage">
          {FILTERS.map((f) => <button key={f.id} type="button" className={filter === f.id ? "on" : ""} aria-pressed={filter === f.id} data-testid={`leaderboard-filter-${f.id}`} onClick={() => { setFilter(f.id); setCount(STEP); }}>{f.label}</button>)}
        </div>
        {err && <p className="dn">{err}</p>}
        {!rows && !err && <ListLoading n={8} />}
        {rows && shown.length === 0 && <p className="empty-note" data-testid="leaderboard-empty">{filter === "all" ? "No public accounts yet." : `No ${filter} accounts on the board.`}</p>}
        {shown.length > 0 && (
          <table className="al-table" data-testid="leaderboard-table">
            <thead><tr><th>#</th><th>Knight</th><th className="w">Stage</th><th className="w">Now</th><th>Result</th><th className="w">Payouts</th></tr></thead>
            <tbody>
              {shown.slice(0, count).map((r, i) => <Row key={r.id} r={r} i={i} on={i === at} share={Math.abs(r.returnPct) / most} onNear={setNear} />)}
            </tbody>
          </table>
        )}
        {shown.length > count && <div ref={end} style={{ height: 1 }} aria-hidden />}
      </div>
    </main>
  );
}
