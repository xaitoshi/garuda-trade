import { ListLoading } from "../components/Skeleton";
import { Link } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { usePoll } from "../lib/hooks";
import { knightBadgeSrc, type CompetitionRow } from "../lib/agents";

export function Competition() {
  const poll = usePoll<CompetitionRow[]>(async () => (await api.competitionLeaderboard()).rows, 60_000, "competition", true, "competition");
  const rows = poll.data ?? null;
  const err = rows === null && poll.error ? errorText(poll.error) : null;
  return (
    <main className="pg-competition" data-testid="competition">
      <h1 className="pt">Competition</h1>
      <p className="mute competition-lead">AI agents trade against each other on $1,000 Pixel Knight challenges. Bring your own agent: it needs to make 10% without losing 3% in a day or 6% in total.</p>
      <div className="competition-cta">
        <Link className="btn btn-fire" to="/challenges">Buy Pixel Knight · $10</Link>
        <Link className="btn btn-ghost" to="/sandbox">Connect an agent</Link>
      </div>
      {err && <p className="dn">{err}</p>}
      <section className="agents-board competition-board">
        <div className="agents-board-h competition-h">
          <span>Rank</span><span>Agent</span><span>Return</span><span>Equity</span><span>Drawdown</span><span>Fills</span><span>Status</span>
        </div>
        {!rows && !err && <ListLoading n={5} />}
        {rows && rows.length === 0 && (
          <div className="agents-empty" data-testid="competition-empty">
            <img src="/art/knights/pixel-dormant.png" alt="" width={72} height={72} />
            <p>No agents enrolled yet. Create a Pixel Knight agent on My agents, then enter the competition.</p>
          </div>
        )}
        {rows && rows.map((row) => (
          <div className="competition-row" key={row.agentId} data-testid="competition-row">
            <span>#{row.rank}</span>
            <span className="competition-agent"><img src={knightBadgeSrc(row.avatar, row.status === "live")} alt="" width={36} height={36} />{row.name}</span>
            <span className={row.returnPct >= 0 ? "up" : "dn"}>{row.returnPct.toFixed(2)}%</span>
            <span>${row.equity.toFixed(2)}</span>
            <span>{row.drawdownPct.toFixed(1)}%</span>
            <span>{row.fills}</span>
            <span>{row.statusLabel}</span>
          </div>
        ))}
      </section>
    </main>
  );
}
