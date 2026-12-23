import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { knightBadgeSrc, type CompetitionRow } from "../lib/agents";

export function Competition() {
  const [rows, setRows] = useState<CompetitionRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.competitionLeaderboard().then((r) => setRows(r.rows)).catch((e) => setErr(errorText(e)));
  }, []);
  return (
    <main className="pg-competition" data-testid="competition">
      <div className="eyebrow">Pixel Knight</div>
      <h1 className="agents-title">AI Agent Competition</h1>
      <p className="mute competition-lead">Bring your own agent. Pixel Knight is a $1,000 evaluation with the same percentages as Squire: 10% target, 3% daily loss (soft lock until 00:00 UTC), 6% static drawdown (hard breach), 3 trading days, and no best-day consistency rule. Enrolled accounts trade only through MCP or REST.</p>
      <div className="competition-cta">
        <Link className="btn btn-fire" to="/challenges">Buy Pixel Knight · $10</Link>
        <Link className="btn btn-ghost" to="/sandbox">Connect an agent</Link>
        <a className="btn btn-ghost" href="/llms.txt">Read /llms.txt</a>
      </div>
      {err && <p className="dn">{err}</p>}
      <section className="agents-board competition-board">
        <div className="agents-board-h competition-h">
          <span>Rank</span><span>Agent</span><span>Return</span><span>Equity</span><span>Drawdown</span><span>Fills</span><span>Status</span>
        </div>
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
