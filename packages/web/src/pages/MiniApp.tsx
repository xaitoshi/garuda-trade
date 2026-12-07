import { useEffect, useState } from "react";
import { Link, Outlet } from "react-router-dom";
import { Logo } from "../components/Art";
import { api } from "../lib/api";
import { FARCASTER_WALLET_ENABLED, MINIAPP_TRADING } from "../lib/farcasterFlag";
import { Challenges } from "./Challenges";

const OWNER_FID = 1490687;

function useReady() {
  useEffect(() => {
    let live = true;
    void import("@farcaster/miniapp-sdk")
      .then(({ sdk }) => {
        if (!live) return;
        void sdk.actions.ready();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
}

export function MiniLayout() {
  useReady();
  return (
    <div className="mini-app" data-testid="mini-app">
      <nav className="mini-nav">
        <Link className="brand" to="/m"><Logo h={28} /><span>Garuda</span></Link>
        <Link to="/m/leaderboard">Board</Link>
        {MINIAPP_TRADING && <Link to="/m/desk">Desk</Link>}
      </nav>
      <Outlet />
    </div>
  );
}

function useMini<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api.mini<T>(path).then((d) => { if (live) setData(d); }).catch((e) => { if (live) setErr(e instanceof Error ? e.message : "Could not load"); });
    return () => { live = false; };
  }, [path]);
  return { data, err };
}

const usd = (n: number) => `${n < 0 ? "-" : n > 0 ? "+" : ""}$${Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const rText = (r: number | null) => (r === null ? "—" : `${r > 0 ? "+" : ""}${r.toFixed(2)}R`);

export function MiniHome() {
  const { data, err } = useMini<{ title: string; lede: string; links: { to: string; label: string }[]; owner: { username: string; fid: number } }>("/m");
  return (
    <main data-testid="mini-home">
      <p className="kicker">Mini app</p>
      <h1>{data?.title ?? "Garuda"}</h1>
      <p className="lede">{err ?? data?.lede ?? "Loading…"}</p>
      <div className="actions">
        {(data?.links ?? []).map((l) => <Link key={l.to} className={l.to.endsWith("start") ? "btn btn-fire" : "btn btn-ghost"} to={l.to}>{l.label}</Link>)}
        <button className="btn btn-ghost" type="button" data-fid={data?.owner.fid ?? OWNER_FID} onClick={() => {
          void import("@farcaster/miniapp-sdk").then(({ sdk }) => sdk.actions.viewProfile({ fid: data?.owner.fid ?? OWNER_FID })).catch(() => undefined);
        }}>@{data?.owner.username ?? "xaitoshi"}</button>
      </div>
    </main>
  );
}

export function MiniLeaderboard() {
  const { data, err } = useMini<{ note: string; rows: { accountId: string; knight: string; tier: string; sumR: number; trades: number }[] }>("/m/leaderboard");
  return (
    <main data-testid="mini-leaderboard">
      <p className="kicker">Leaderboard</p>
      <h1>This week by R</h1>
      <p className="note">{err ?? data?.note ?? "Loading…"}</p>
      {data && data.rows.length === 0 && <p className="empty">No closed trades with a known R this week.</p>}
      {data && data.rows.length > 0 && (
        <ul className="board">
          {data.rows.map((r) => (
            <li key={r.accountId} className="rowline">
              <Link to={`/m/challenge/${r.accountId}`}><b>{r.knight}</b><div className="note">{r.tier} · {r.trades}</div></Link>
              <b>{rText(r.sumR)}</b>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}

type Trade = { pair: string; side: string; r: number | null; pnlUsd: number; accountSize: number; stageLabel: string; knight: string; proof: { kind: string; note?: string; explorerUrl?: string } } | null;

export function MiniTrade({ id }: { id: string }) {
  const { data, err } = useMini<{ trade: Trade }>(`/m/trade/${id}`);
  const t = data?.trade;
  return (
    <main data-testid="mini-trade">
      {!data && <p className="note">{err ?? "Loading…"}</p>}
      {data && !t && <><p className="kicker">Trade</p><h1>No public trade</h1><p className="empty">This fill is not on a listed account, or it does not close a position.</p></>}
      {t && (
        <>
          <p className="kicker">{t.knight} · {t.stageLabel}</p>
          <h1>{t.pair} {t.side}</h1>
          <div className="panel">
            <div className="stat">{rText(t.r)}</div>
            <div className="rowline"><span>P&L</span><b>{usd(t.pnlUsd)}</b></div>
            <div className="rowline"><span>Account</span><b>{usd(t.accountSize).replace("+", "")}</b></div>
            <div className="rowline"><span>Status</span><b>{t.stageLabel}</b></div>
            <div className="rowline"><span>Proof</span><b>{t.proof.kind === "venue" && t.proof.explorerUrl ? <a href={t.proof.explorerUrl}>Venue fill</a> : "Simulated"}</b></div>
            {t.proof.kind !== "venue" && <p className="note">{t.proof.note}</p>}
            {t.r === null && <p className="note">R is unpublished. This fill has no stored stop.</p>}
          </div>
        </>
      )}
    </main>
  );
}

type Trader = { handle: string; fid: number | null; winRate: number | null; wins: number; closedTrades: number; avgR: number | null; payoutsUsd: number | null; payoutsNote?: string; fundedAccounts: number; openOnGaruda: string | null } | null;

export function MiniTrader({ handle }: { handle: string }) {
  const { data, err } = useMini<{ trader: Trader }>(`/m/trader/${handle}`);
  const t = data?.trader;
  return (
    <main data-testid="mini-trader">
      {!data && <p className="note">{err ?? "Loading…"}</p>}
      {data && !t && <><p className="kicker">Trader</p><h1>No public trader</h1><p className="empty">No account has claimed this handle, or nothing of theirs is listed.</p></>}
      {t && (
        <>
          <p className="kicker">Trader</p>
          <h1>@{t.handle}</h1>
          <div className="panel">
            <div className="rowline"><span>Win rate</span><b>{t.closedTrades === 0 || t.winRate === null ? "—" : `${(t.winRate * 100).toFixed(1)}%`}</b></div>
            <div className="rowline"><span>Closed trades</span><b>{t.wins} of {t.closedTrades}</b></div>
            <div className="rowline"><span>Avg R</span><b>{rText(t.avgR)}</b></div>
            <div className="rowline"><span>Payouts</span><b>{t.payoutsUsd === null ? "—" : usd(t.payoutsUsd).replace("+", "")}</b></div>
            <div className="rowline"><span>Funded accounts</span><b>{t.fundedAccounts}</b></div>
            {t.payoutsNote && <p className="note">{t.payoutsNote}</p>}
          </div>
          <div className="actions">
            {t.fid ? <button className="btn btn-fire" type="button" onClick={() => { void import("@farcaster/miniapp-sdk").then(({ sdk }) => sdk.actions.viewProfile({ fid: t.fid! })).catch(() => undefined); }}>Follow</button> : null}
            {t.openOnGaruda ? <a className="btn btn-ghost" href={t.openOnGaruda}>Open on Garuda</a> : null}
          </div>
        </>
      )}
    </main>
  );
}

type Payout = { amountUsd: number; status: string; explorerUrl?: string; knight?: string } | null;

export function MiniPayout({ id }: { id: string }) {
  const { data, err } = useMini<{ payout: Payout }>(`/m/payout/${id}`);
  const p = data?.payout;
  return (
    <main data-testid="mini-payout">
      {!data && <p className="note">{err ?? "Loading…"}</p>}
      {data && !p && <><p className="kicker">Payout</p><h1>No public payout</h1><p className="empty">This id is not in the payout ledger.</p></>}
      {p && (
        <>
          <p className="kicker">Payout{p.knight ? ` · ${p.knight}` : ""}</p>
          <h1>{usd(p.amountUsd).replace("+", "")}</h1>
          <div className="panel">
            <div className="rowline"><span>Status</span><b>{p.status}</b></div>
            <div className="rowline"><span>Proof</span><b>{p.explorerUrl ? <a href={p.explorerUrl}>Transaction</a> : "No transaction yet"}</b></div>
          </div>
        </>
      )}
    </main>
  );
}

type Eval = { closedProfit: number; targetProfit: number; flat: boolean; tradingDays: number; minTradingDays: number; bestDayShare: number | null; eligible: boolean };
type Funded = { label: string; profitSinceLevel: number; profitTarget: number; payoutsSinceLevel: number; payoutsNeeded: number; atCap: boolean; nextLabel?: string };
type Progress = { knight: string; tier: string; stageLabel: string; accountSize: number; evaluation?: Eval; funded?: Funded } | null;

export function MiniProgress({ id }: { id: string }) {
  const { data, err } = useMini<{ progress: Progress }>(`/m/challenge/${id}`);
  const c = data?.progress;
  return (
    <main data-testid="mini-progress">
      {!data && <p className="note">{err ?? "Loading…"}</p>}
      {data && !c && <><p className="kicker">Progress</p><h1>No public account</h1><p className="empty">This account is not listed.</p></>}
      {c?.evaluation && (
        <>
          <p className="kicker">{c.knight} · Challenge</p>
          <h1>{c.tier}</h1>
          <div className="panel">
            <div className="rowline"><span>Closed profit</span><b>{usd(c.evaluation.closedProfit)} / {usd(c.evaluation.targetProfit).replace("+", "")}</b></div>
            <div className="rowline"><span>Flat</span><b>{c.evaluation.flat ? "Yes" : "No"}</b></div>
            <div className="rowline"><span>Trading days</span><b>{c.evaluation.tradingDays} / {c.evaluation.minTradingDays}</b></div>
            <div className="rowline"><span>Best day</span><b>{c.evaluation.bestDayShare === null ? "—" : `${(c.evaluation.bestDayShare * 100).toFixed(1)}%`}</b></div>
            <div className="rowline"><span>Eligible</span><b>{c.evaluation.eligible ? "Yes" : "Not yet"}</b></div>
          </div>
        </>
      )}
      {c?.funded && (
        <>
          <p className="kicker">{c.knight} · Funded</p>
          <h1>{c.funded.label}</h1>
          <div className="panel">
            <div className="rowline"><span>Account</span><b>{usd(c.accountSize).replace("+", "")}</b></div>
            <div className="rowline"><span>Profit since level</span><b>{usd(c.funded.profitSinceLevel)} / {usd(c.funded.profitTarget).replace("+", "")}</b></div>
            <div className="rowline"><span>Payouts since level</span><b>{c.funded.payoutsSinceLevel} / {c.funded.payoutsNeeded}</b></div>
            <div className="rowline"><span>Next</span><b>{c.funded.atCap ? "At cap" : c.funded.nextLabel ?? "—"}</b></div>
          </div>
        </>
      )}
    </main>
  );
}

export function MiniShare() {
  const [line, setLine] = useState("");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const bits = [q.get("castFid") ? `FID ${q.get("castFid")}` : "", q.get("castHash") ?? ""].filter(Boolean);
    if (bits.length) setLine(bits.join(" · "));
    void import("@farcaster/miniapp-sdk").then(async ({ sdk }) => {
      try {
        const ctx = await sdk.context;
        const loc = ctx.location;
        if (loc?.type === "cast_share") {
          const author = loc.cast.author;
          const who = author.username ? `@${author.username}` : `FID ${author.fid}`;
          setLine([who, loc.cast.hash].filter(Boolean).join(" · "));
        }
      } catch { /* not inside a Farcaster client */ }
    }).catch(() => undefined);
  }, []);
  return (
    <main data-testid="mini-share">
      <p className="kicker">Share</p>
      <h1>Shared to Garuda</h1>
      {line ? <p className="lede" data-testid="shared-cast">{line}</p> : null}
      <div className="actions"><Link className="btn btn-fire" to="/m">Home</Link></div>
    </main>
  );
}

export function MiniStart() {
  return (
    <main data-testid="mini-start">
      <p className="kicker">Challenge</p>
      <h1>Start a challenge</h1>
      <p className="mini-wallet-note">{FARCASTER_WALLET_ENABLED ? "Paying with the Farcaster Solana wallet." : "Farcaster wallet checkout is off. This uses the same USDC checkout as the site. Set VITE_FARCASTER_WALLET=1 to pay with the Farcaster wallet."}</p>
      <Challenges surface="mini" />
    </main>
  );
}
