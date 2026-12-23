import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { num, pct, pctSigned, px, usd, usdSigned } from "../lib/format";
import { AffiliateControl } from "../components/AffiliateControl";
import { CopyButton } from "../components/AdminWallets";
import type { WalletPage, WalletRow } from "../lib/adminWallets";
import { ADMIN_TOKEN_KEY, dateTime, statusClass, used, viaText, type AccountRow } from "../lib/adminAccounts";

type Position = { symbol: string; side: "long" | "short"; size: number; entryPrice: number; markPrice: number; notional: number; unrealizedPnl: number; leverage: number; leverageCap?: number };
type Trade = { id: string; ts: number; symbol: string; side: string; size: number; price: number; fee: number; realizedPnl: number; closedSize: number; forced: boolean };
type Detail = {
  account: AccountRow;
  knight: string;
  reviveOf?: string;
  revivedBy?: string;
  lastActivityAt: number;
  risk: {
    dailyUsedPct: number; dailyLossLimit: number; dailyFloor: number; dailyRemaining: number;
    drawdownUsedPct: number; drawdownFloor: number; drawdownRemaining: number;
    breachFloor: number; bufferRemaining: number; targetEquity: number | null; targetProgressPct: number | null; breachedAt?: number;
  };
  money: { startingBalance: number; balance: number; equity: number; realizedPnl: number; unrealizedPnl: number; feesPaid: number; fundingPaid: number; grossNotional: number; effectiveLeverage: number };
  positions: Position[];
  openOrders: { id: string; symbol: string; side: string; type: string; size: number; remaining: number; limitPrice?: number; reduceOnly: boolean }[];
  recentFills: Trade[];
  closedTrades: Trade[];
};

function Stat({ label, value, tid }: { label: string; value: string; tid?: string }) {
  return <div className="panel" style={{ padding: 12 }} data-testid={tid}><b style={{ display: "block", fontSize: 20 }}>{value}</b><span className="mute">{label}</span></div>;
}

/** One account: status, rule use, open positions and recent trades. Read-only. Opens from a row on /admin. */
export function AdminAccount() {
  const { id = "" } = useParams();
  const token = sessionStorage.getItem(ADMIN_TOKEN_KEY) ?? "";
  const [d, setD] = useState<Detail | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [owner, setOwner] = useState<{ row: WalletRow | null; standardRateBps: number } | null>(null);
  const [reload, setReload] = useState(0);
  // The account page only carries a shortened wallet, so the owner's full address and affiliate state come from the wallet directory.
  const hasAccount = !!d;
  const ownerWallet = owner?.row?.wallet;

  useEffect(() => {
    if (!token || !hasAccount) return;
    let live = true;
    api
      .admin(token, `/admin/wallets?${new URLSearchParams({ account: id })}`)
      .then((out) => {
        const page = out as unknown as WalletPage;
        if (live) setOwner({ row: page.wallets[0] ?? null, standardRateBps: page.standardRateBps });
      })
      .catch((e) => live && setErr(errorText(e)));
    return () => {
      live = false;
    };
  }, [token, id, hasAccount, reload]);

  useEffect(() => {
    if (!token) return;
    let live = true;
    setD(null);
    api.admin(token, `/admin/accounts/${encodeURIComponent(id)}`).then((out) => live && setD(out as unknown as Detail)).catch((e) => live && setErr(errorText(e)));
    return () => {
      live = false;
    };
  }, [id, token]);

  const a = d?.account;
  return (
    <main className="pg-admin" data-testid="admin-account">
      <Link to="/admin" className="mute" data-testid="admin-account-back">← Back to accounts</Link>
      <div className="eyebrow" style={{ marginTop: 12 }}>Admin · Account</div>
      <h1 className="pt">{a ? `${a.id.slice(0, 8)} · ${a.tier}` : id.slice(0, 8)}</h1>
      {!token && <p className="dn" data-testid="admin-account-notoken">Enter the admin token on the Desk first, then open the account from the table.</p>}
      {err && <p className="dn" data-testid="admin-account-err">{err}</p>}
      {token && !d && !err && <p className="mute">Loading...</p>}
      {d && a && (
        <>
          <p>
            <span className={`st ${statusClass(a.statusLabel)}`} data-testid="admin-account-status">{a.statusLabel}</span>{" "}
            <span className="mute">{a.stage} · {a.status} · lifecycle {a.lifecycle} · {viaText(a)} · {a.wallet ?? "no wallet"} · created {dateTime(a.createdAt)} · last trade {dateTime(a.lastTradeAt)}</span>
          </p>
          <div className="admin-stats">
            <Stat label="equity" value={usd(d.money.equity, 2)} tid="detail-equity" />
            <Stat label="PnL" value={pctSigned(a.pnlPct, 2)} />
            <Stat label="open positions" value={String(d.positions.length)} tid="detail-positions-count" />
            <Stat label="balance" value={usd(d.money.balance, 2)} />
          </div>
          {ownerWallet && owner?.row && (
            <>
              <h2>Affiliate</h2>
              <div className="panel acct-admin-card" data-testid="detail-affiliate">
                <div><span className="mono wallet-full">{ownerWallet}</span> <CopyButton text={ownerWallet} /></div>
                <div className="mute">Referral code: {owner.row?.code ?? "none yet"}{(owner.row?.retiredCodes ?? []).length > 0 ? ` · retired ${(owner.row?.retiredCodes ?? []).join(", ")}` : ""} · referred signups {owner.row?.referred ?? 0}</div>
                <AffiliateControl token={token} wallet={ownerWallet} code={owner.row?.code ?? null} retiredCodes={owner.row?.retiredCodes ?? []} rateBps={owner.row?.rateBps ?? null} standardRateBps={owner.standardRateBps} onChanged={() => setReload((n) => n + 1)} onError={setErr} />
              </div>
            </>
          )}
          <h2>Rules</h2>
          <table className="verify-table" data-testid="detail-rules">
            <tbody>
              <tr><td>Daily loss</td><td>{used(d.risk.dailyUsedPct, d.risk.dailyLossLimit)}</td><td className="mute">floor {usd(d.risk.dailyFloor, 2)} · {usd(d.risk.dailyRemaining, 2)} left</td></tr>
              <tr><td>Max drawdown</td><td>{used(d.risk.drawdownUsedPct, a.drawdownLimitUsd)}</td><td className="mute">floor {usd(d.risk.drawdownFloor, 2)} · {usd(d.risk.drawdownRemaining, 2)} left</td></tr>
              <tr><td>Breach line</td><td>{usd(d.risk.breachFloor, 2)}</td><td className="mute">No liquidation price in the simulation: the account closes when equity hits this line. {usd(d.risk.bufferRemaining, 2)} of room.</td></tr>
              <tr><td>Profit target</td><td>{d.risk.targetProgressPct === null ? "Funded: none" : pct(d.risk.targetProgressPct, 0)}</td><td className="mute">{d.risk.targetEquity === null ? "" : `closed balance target ${usd(d.risk.targetEquity, 2)}`}</td></tr>
              <tr><td>Realized / unrealized</td><td>{usdSigned(d.money.realizedPnl, 2)} / {usdSigned(d.money.unrealizedPnl, 2)}</td><td className="mute">fees {usd(d.money.feesPaid, 2)} · funding {usd(d.money.fundingPaid, 2)} · leverage {num(d.money.effectiveLeverage, 2)}x</td></tr>
            </tbody>
          </table>
          <h2>Open positions</h2>
          {d.positions.length === 0 && <p className="empty-note" data-testid="detail-flat">Flat. No open positions.</p>}
          {d.positions.length > 0 && (
            <table className="verify-table" data-testid="detail-positions">
              <thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Mark</th><th>Unrealized PnL</th><th>Notional</th><th>Leverage</th><th>Cap</th></tr></thead>
              <tbody>
                {d.positions.map((p) => (
                  <tr key={p.symbol}>
                    <td>{p.symbol}</td><td>{p.side}</td><td>{num(p.size, 4)}</td><td>{px(p.entryPrice)}</td><td>{px(p.markPrice)}</td>
                    <td className={p.unrealizedPnl < 0 ? "dn" : ""}>{usdSigned(p.unrealizedPnl, 2)}</td>
                    <td>{usd(p.notional, 2)}</td><td>{num(p.leverage, 2)}x</td><td>{p.leverageCap ? `${p.leverageCap}x` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {d.openOrders.length > 0 && (
            <>
              <h3>Resting orders</h3>
              <table className="verify-table" data-testid="detail-orders">
                <thead><tr><th>Market</th><th>Side</th><th>Type</th><th>Remaining</th><th>Limit</th><th>Reduce only</th></tr></thead>
                <tbody>{d.openOrders.map((o) => <tr key={o.id}><td>{o.symbol}</td><td>{o.side}</td><td>{o.type}</td><td>{num(o.remaining, 4)}</td><td>{o.limitPrice ? px(o.limitPrice) : "—"}</td><td>{o.reduceOnly ? "yes" : "no"}</td></tr>)}</tbody>
              </table>
            </>
          )}
          <h2>Recent closed trades</h2>
          {d.closedTrades.length === 0 && <p className="empty-note" data-testid="detail-no-closed">No closed trades yet.</p>}
          {d.closedTrades.length > 0 && <TradeTable rows={d.closedTrades} tid="detail-closed" />}
          <h2>Recent fills</h2>
          {d.recentFills.length === 0 && <p className="empty-note">No fills yet.</p>}
          {d.recentFills.length > 0 && <TradeTable rows={d.recentFills} tid="detail-fills" />}
          <p style={{ marginTop: 16 }}><Link to="/admin" className="mute">← Back to accounts</Link></p>
        </>
      )}
    </main>
  );
}

function TradeTable({ rows, tid }: { rows: Trade[]; tid: string }) {
  return (
    <table className="verify-table" data-testid={tid}>
      <thead><tr><th>Time</th><th>Market</th><th>Side</th><th>Size</th><th>Price</th><th>Realized PnL</th><th>Fee</th></tr></thead>
      <tbody>
        {rows.map((t) => (
          <tr key={t.id}>
            <td>{dateTime(t.ts)}</td><td>{t.symbol}{t.forced ? " (forced)" : ""}</td><td>{t.side}</td><td>{num(t.size, 4)}</td><td>{px(t.price)}</td>
            <td className={t.realizedPnl < 0 ? "dn" : ""}>{t.closedSize > 0 ? usdSigned(t.realizedPnl, 2) : "—"}</td><td>{usd(t.fee, 2)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
