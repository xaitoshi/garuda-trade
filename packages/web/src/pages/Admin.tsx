import { useEffect, useState } from "react";
import { api, errorText } from "../lib/api";
import { canActivateFunded, fundedDeskError, fundedReasonText, showFundButton, showHaltControls, showPauseButton, showUnpauseButton } from "../lib/fundedDesk";
import { AffiliateDesk } from "../components/AffiliateDesk";
import { AdminAccounts } from "../components/AdminAccounts";
import { AdminShareStats } from "../components/AdminShareStats";
import { AdminWallets } from "../components/AdminWallets";
import { AdminFunnelBoard } from "../components/AdminFunnelBoard";
import { AdminTraffic } from "../components/AdminTraffic";
import { API_URL } from "../lib/config";
import { pct, usd } from "../lib/format";

const TOKEN_KEY = "garuda.admin.token";

async function downloadCsv(token: string) {
  const res = await fetch(`${API_URL}/admin/claim-codes.csv`, { headers: { authorization: `Bearer ${token}` } });
  const text = await res.text();
  const url = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = "garuda-claim-codes.csv";
  a.click();
  URL.revokeObjectURL(url);
}

type CodeKind = "free_squire" | "usd_off" | "pct_off";
type CodeRow = { code: string; status: string; uses: number; maxUses: number; label?: string; expiresAt?: number; kind?: CodeKind; value?: number };

const KIND_LABEL: Record<CodeKind, string> = { free_squire: "Free Squire", usd_off: "$ off", pct_off: "% off" };

/** "Free Squire", "$20 off" or "15% off". Rows from an older server have no kind: free Squire. */
export function codeKindText(c: Pick<CodeRow, "kind" | "value">): string {
  if (c.kind === "usd_off") return "$" + c.value + " off";
  if (c.kind === "pct_off") return c.value + "% off";
  return KIND_LABEL.free_squire;
}
type GradClaim = {
  challengeId: string;
  tier: string;
  knight: string;
  accountSize: number;
  wallet?: string;
  claimedAt: number;
  passedAt?: number;
  closedProfitPct: number;
  realizedPnl?: number;
  tradingDays: number;
  tradeCount?: number;
  daysInReview?: number;
  bestDayShare: number | null;
  drawdownUsedPct: number;
  claim: { status: string; reason?: string; fundedId?: string };
};
type FundedAccount = {
  challengeId: string;
  subaccountIndex: number;
  status: string;
  onchain?: boolean;
  accountSizeUsd: number;
  collateralUsd: number;
  depositAddress?: string;
  activatedAt?: number;
  halted: boolean;
  drift: boolean;
  driftDetail?: string;
  error?: string;
  lastReconcileAt?: number;
  positions: { symbol: string; size: number; price: number }[];
};
type ReviewSettings = { minReviewHours: number; reviewTargetText: string; claimsPaused: boolean };
type Overview = {
  accountsByTier?: Record<string, number>;
  challenges?: {
    active: number;
    activeByTier?: Record<string, number>;
    passed: number;
    failed: number;
    fundedActive: number;
    demoActive: number;
  };
  codes?: { issued: number; unused: number; claimed: number; expired: number; revoked: number };
  payouts?: { count: number; totalUsd: number };
  fundedLive?: {
    mode: string;
    halted: boolean;
    reason?: string;
    markets?: string[];
    dryRun?: boolean;
    fundingEnabled?: boolean;
    mainnet?: boolean;
    killSwitch?: boolean;
    accountMode?: "main" | "subaccount";
    marketConflicts?: { symbol: string; challengeIds: string[] }[];
    cluster?: string;
    caps?: { maxOrderNotionalUsd: number; maxAccountNotionalUsd: number; maxGlobalNotionalUsd: number; maxLeverage: number };
    accounts?: FundedAccount[];
  };
};

export function FundedDesk({ token, live, onDone, onError }: { token: string; live: Overview["fundedLive"]; onDone: () => void; onError: (m: string) => void }) {
  const accounts = live?.accounts ?? [];
  const caps = live?.caps;
  const accountMode = live?.accountMode;
  const [note, setNote] = useState<string | null>(null);
  const fail = (msg: string) => {
    setNote(msg);
    onError(msg);
  };
  const act = async (path: string) => {
    setNote(null);
    onError("");
    try {
      const out = await api.admin(token, path, "POST", {});
      onDone();
      const fund = out.fund as { ok?: boolean; reason?: string } | undefined;
      if (fund && fund.ok === false) fail(fundedReasonText(fund.reason ?? "funding_manual"));
    } catch (e) {
      fail(fundedDeskError(e));
    }
  };
  const activate = (challengeId: string) => {
    if (!window.confirm("Activate this funded account? Trading turns on. The app does not move USDC.")) return;
    void act(`/admin/funded-live/accounts/${challengeId}/activate`);
  };
  return (
    <section data-testid="funded-desk" style={{ paddingBottom: 24 }}>
      <p className="mute">
        Cluster {live?.cluster ?? "—"}. Dry run {live?.dryRun === false ? "off" : "on"}. Funding {live?.fundingEnabled ? "on" : "off"}. Mainnet {live?.mainnet ? "allowed" : "off"}. Kill switch {live?.killSwitch ? "on" : "off"}.
        {caps ? ` Caps: ${usd(caps.maxOrderNotionalUsd)} per order, ${usd(caps.maxAccountNotionalUsd)} per account, ${usd(caps.maxGlobalNotionalUsd)} total, ${caps.maxLeverage}x.` : ""}
      </p>
      <p className="mute">{live?.accountMode === "subaccount"
        ? "Each row is one Phoenix isolated subaccount. Send the required USDC to the deposit address yourself. A confirmed deposit does not turn trading on. Activate does. Pause blocks new orders and still allows a reduce-only close."
        : "Funded trades go to the firm Phoenix cross account (portfolio 0, subaccount 0). No subaccount registration, sync, or collateral transfer. Activate turns trading on after approval. Two funded accounts cannot hold the same market at once. Reconcile compares Garuda positions with Phoenix and does not send."}</p>
      {(live?.marketConflicts ?? []).length > 0 && (
        <p className="dn" data-testid="funded-market-conflict">
          Same market held by more than one funded account: {(live?.marketConflicts ?? []).map((c) => `${c.symbol} (${c.challengeIds.map((id) => id.slice(0, 8)).join(", ")})`).join("; ")}. New orders on that market are refused.
        </p>
      )}
      {accounts.length === 0 && <p className="empty-note" data-testid="funded-empty">No funded accounts yet. Approving a graduation creates one.</p>}
      {note && <p className="dn" data-testid="funded-note">{note}</p>}
      {accounts.length > 0 && (
        <div data-testid="funded-accounts">
          {accounts.map((a) => (
            <div key={a.challengeId} data-testid={`funded-${a.challengeId}`} className="panel" style={{ padding: 12, margin: "8px 0", display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))", gap: 8 }}>
              <div><span className="mute">Account</span><div>{a.challengeId.slice(0, 8)}</div></div>
              <div><span className="mute">{live?.accountMode === "subaccount" ? "Subaccount" : "Phoenix account"}</span><div>{live?.accountMode === "subaccount" ? `${a.subaccountIndex}${a.onchain ? "" : " · not on chain"}` : "cross · subaccount 0"}</div></div>
              <div><span className="mute">Status</span><div data-testid={`funded-status-${a.challengeId}`}>{a.status}{a.halted ? " · halted" : ""}{a.error ? ` · ${a.error}` : ""}</div></div>
              <div><span className="mute">Required</span><div>{usd(a.accountSizeUsd)}</div></div>
              <div><span className="mute">Collateral</span><div>{usd(a.collateralUsd)}</div></div>
              <div><span className="mute">{live?.accountMode === "subaccount" ? "Deposit address" : "Shared account"}</span><div className="mono" style={{ wordBreak: "break-all" }}>{live?.accountMode === "subaccount" ? (a.depositAddress ?? "—") : (a.depositAddress ?? "firm cross account")}</div></div>
              <div><span className="mute">Positions</span><div>{a.positions.length === 0 ? "flat" : a.positions.map((p) => `${p.symbol} ${p.size > 0 ? "+" : ""}${p.size}`).join(", ")}</div></div>
              <div><span className="mute">Reconcile</span><div>{when(a.lastReconcileAt)}</div></div>
              <div><span className="mute">Drift</span><div data-testid={`funded-drift-${a.challengeId}`}>{a.drift ? a.driftDetail ?? "drift" : "—"}</div></div>
              <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "end" }}>
                {canActivateFunded(a.status, accountMode) && <button className="btn btn-fire btn-sm" type="button" data-testid={`funded-activate-${a.challengeId}`} onClick={() => activate(a.challengeId)}>Activate</button>}
                {showFundButton(accountMode) && <button className="btn btn-ghost btn-sm" type="button" data-testid={`funded-fund-${a.challengeId}`} onClick={() => void act(`/admin/funded-live/accounts/${a.challengeId}/fund`)}>Fund</button>}
                {a.error?.startsWith("market_occupied:") && <span className="dn" data-testid={`funded-occupied-${a.challengeId}`}>{a.error}</span>}
                {showPauseButton(a.status) && <button className="btn btn-ghost btn-sm" type="button" data-testid={`funded-pause-${a.challengeId}`} onClick={() => void act(`/admin/funded-live/accounts/${a.challengeId}/pause`)}>Deactivate / pause</button>}
                {showUnpauseButton(a.status) && <button className="btn btn-fire btn-sm" type="button" data-testid={`funded-unpause-${a.challengeId}`} onClick={() => void act(`/admin/funded-live/accounts/${a.challengeId}/unpause`)}>Resume trading</button>}
                {showHaltControls(a.status) && (a.halted
                  ? <button className="btn btn-ghost btn-sm" type="button" data-testid={`funded-resume-${a.challengeId}`} onClick={() => void act(`/admin/funded-live/accounts/${a.challengeId}/resume`)}>Resume</button>
                  : <button className="btn btn-ghost btn-sm" type="button" data-testid={`funded-halt-${a.challengeId}`} onClick={() => void act(`/admin/funded-live/accounts/${a.challengeId}/halt`)}>Halt</button>)}
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function countdown(ms: number): string {
  if (ms <= 0) return "now";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h >= 48) return `${Math.ceil(h / 24)} days`;
  if (h > 0) return `${h}h ${m}m`;
  return `${Math.max(1, m)}m`;
}

export function when(ts?: number): string {
  if (!ts) return "—";
  return new Date(ts).toISOString().replace("T", " ").slice(0, 16) + " UTC";
}

type RefundDue = { id: string; wallet: string; amountUsd: number; quantity?: number; paidBaseUnits?: string; signature?: string; failure?: string; createdAt: number };

/** Mainnet Squire orders that took money but delivered nothing (paid after sell-out). Refund by hand, then record it here. */
function RefundDesk({ token, onError }: { token: string; onError: (m: string) => void }) {
  const [rows, setRows] = useState<RefundDue[] | null>(null);
  const [sig, setSig] = useState<Record<string, string>>({});
  const load = async () => {
    try {
      const out = await api.admin(token, "/admin/orders/refund-due");
      setRows((out.orders as RefundDue[]) ?? []);
    } catch (e) {
      // 404: no checkout on this server.
      setRows([]);
      const m = errorText(e);
      if (!/not configured|404/i.test(m)) onError(m);
    }
  };
  useEffect(() => {
    void load();
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps
  const mark = async (id: string) => {
    try {
      await api.admin(token, `/admin/orders/${id}/refunded`, "POST", { signature: (sig[id] ?? "").trim() });
      await load();
    } catch (e) {
      onError(errorText(e));
    }
  };
  if (!rows) return <p className="mute">Loading...</p>;
  if (rows.length === 0) return <p className="mute" data-testid="refund-due-empty">No refunds owed.</p>;
  return (
    <table className="admin-table" data-testid="refund-due">
      <thead><tr><th>Order</th><th>Wallet</th><th>Accounts</th><th>Paid</th><th>Payment tx</th><th>Why</th><th>Refund tx</th><th /></tr></thead>
      <tbody>
        {rows.map((o) => (
          <tr key={o.id}>
            <td className="mono">{o.id}</td>
            <td className="mono">{o.wallet}</td>
            <td>{o.quantity ?? 1}</td>
            <td>{o.paidBaseUnits ? (Number(o.paidBaseUnits) / 1e6).toFixed(2) : o.amountUsd} USDC</td>
            <td className="mono">{o.signature ? <a href={`https://solscan.io/tx/${o.signature}`} target="_blank" rel="noreferrer">{o.signature.slice(0, 10)}…</a> : "—"}</td>
            <td>{o.failure ?? ""}</td>
            <td><input value={sig[o.id] ?? ""} onChange={(e) => setSig({ ...sig, [o.id]: e.target.value })} placeholder="refund signature" /></td>
            <td><button className="btn btn-ghost btn-sm" type="button" disabled={(sig[o.id] ?? "").trim().length < 32} onClick={() => void mark(o.id)}>Mark refunded</button></td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) ?? "");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [codes, setCodes] = useState<CodeRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [count, setCount] = useState(1);
  const [maxUses, setMaxUses] = useState(1);
  const [kind, setKind] = useState<CodeKind>("free_squire");
  const [value, setValue] = useState(20);
  const [expires, setExpires] = useState("");
  const [claims, setClaims] = useState<GradClaim[]>([]);
  const [review, setReview] = useState<ReviewSettings>({ minReviewHours: 24, reviewTargetText: "1–3 business days", claimsPaused: false });
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [airWallet, setAirWallet] = useState("");
  const [airAmt, setAirAmt] = useState(100);
  const [airMsg, setAirMsg] = useState<string | null>(null);

  const load = async (bearer = token) => {
    setErr(null);
    try {
      const [ov, list, queue, settings] = await Promise.all([
        api.admin(bearer, "/admin/overview"),
        api.admin(bearer, "/admin/claim-codes").catch(() => ({ codes: [] })),
        api.admin(bearer, "/admin/claims"),
        api.admin(bearer, "/admin/review-settings"),
      ]);
      sessionStorage.setItem(TOKEN_KEY, bearer);
      setOverview(ov as Overview);
      setCodes(((list.codes as CodeRow[]) ?? []));
      setClaims(((queue.claims as GradClaim[]) ?? []));
      setReview(settings as unknown as ReviewSettings);
    } catch (e) {
      setOverview(null);
      setErr(errorText(e));
    }
  };

  // Coming back from an account page: the token is still in this tab, so reopen the desk without asking again.
  useEffect(() => {
    if (token) void load();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const generate = async () => {
    setErr(null);
    try {
      const expiresAt = expires ? new Date(expires + "T23:59:59").getTime() : undefined;
      await api.admin(token, "/admin/claim-codes", "POST", { count, maxUses, label: label || undefined, kind, ...(kind === "free_squire" ? {} : { value }), ...(expiresAt ? { expiresAt } : {}) });
      await load();
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const revoke = async (code: string) => {
    await api.admin(token, `/admin/claim-codes/${code}/revoke`, "POST", {});
    await load();
  };

  const halt = async (path: string) => {
    await api.admin(token, path, "POST", {});
    await load();
  };

  const decide = async (id: string, decision: "approve" | "reject") => {
    setErr(null);
    try {
      if (decision === "approve") await api.admin(token, `/admin/claims/${id}/approve`, "POST", {});
      else {
        const reason = (reasons[id] ?? "").trim();
        if (!reason) {
          setErr("A rejection needs a reason.");
          return;
        }
        await api.admin(token, `/admin/claims/${id}/reject`, "POST", { reason });
      }
      await load();
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const airdrop = async () => {
    setAirMsg(null);
    setErr(null);
    try {
      const out = await api.admin(token, "/admin/devnet-usdc/airdrop", "POST", { wallet: airWallet.trim(), amountUsd: airAmt });
      setAirMsg(`Sent ${out.amountUsd} test USDC on devnet to ${String(out.wallet).slice(0, 4)}…${String(out.wallet).slice(-4)}.`);
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const saveReview = async (patch: Partial<ReviewSettings>) => {
    setErr(null);
    try {
      const next = await api.admin(token, "/admin/review-settings", "POST", patch);
      setReview(next as unknown as ReviewSettings);
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const pending = claims.filter((c) => c.claim.status === "under_review");
  const history = claims.filter((c) => c.claim.status === "approved" || c.claim.status === "rejected").slice(-12).reverse();

  return (
    <main className="pg-admin" data-testid="admin">
      <div className="eyebrow">Admin</div>
      <h1 className="pt">Desk</h1>
      <p className="mute">Not linked from the public nav. The token stays in this tab. Claimer wallets are already shortened by the API.</p>
      {!overview && (
        <div className="admin-gate panel" style={{ padding: 18 }}>
          <label>Admin token<input value={token} onChange={(e) => setToken(e.target.value)} type="password" autoComplete="off" data-testid="admin-token" style={{ display: "block", width: "100%", marginTop: 8, padding: 10 }} /></label>
          <button className="btn btn-fire" type="button" style={{ marginTop: 12 }} onClick={() => void load()} data-testid="admin-enter">Enter</button>
          {err && <p className="dn">{err}</p>}
        </div>
      )}
      {overview && (
        <>
          <AdminShareStats token={token} />
          <AdminFunnelBoard token={token} />
          <AdminTraffic token={token} />
          <div className="admin-stats">
            {overview.challenges && (
              <div className="panel" style={{ padding: 12 }} data-testid="admin-active-challenges"><b>{overview.challenges.active}</b><span className="mute">active challenges</span></div>
            )}
            {Object.entries(overview.accountsByTier ?? {}).map(([tier, n]) => (
              <div key={tier} className="panel" style={{ padding: 12 }}><b>{n}</b><span className="mute">{tier}</span></div>
            ))}
          </div>
          {overview.challenges && (
            <p className="mute" data-testid="admin-challenge-breakdown">
              Active challenges by tier: {Object.entries(overview.challenges.activeByTier ?? {}).map(([t, n]) => `${t} ${n}`).join(", ") || "—"}.
              {` Passed ${overview.challenges.passed} · Failed ${overview.challenges.failed} · Funded active ${overview.challenges.fundedActive} · Demo active ${overview.challenges.demoActive}.`}
            </p>
          )}
          <p>Codes issued {overview.codes?.issued ?? 0}, claimed {overview.codes?.claimed ?? 0}, unused {overview.codes?.unused ?? 0}.</p>
          <p>Payouts paid {overview.payouts?.count ?? 0} · ${overview.payouts?.totalUsd ?? 0}.</p>
          <p data-testid="admin-routing">Funded live routing: {overview.fundedLive?.mode}{overview.fundedLive?.halted ? " (halted)" : ""}{overview.fundedLive?.reason ? ` — ${overview.fundedLive.reason}` : ""}.</p>
          <AdminAccounts token={token} onError={setErr} />
          <AdminWallets token={token} onError={setErr} />
          <AffiliateDesk token={token} onError={setErr} />
          <div style={{ display: "flex", gap: 8, margin: "8px 0 16px", flexWrap: "wrap" }}>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void halt("/admin/funded-live/halt")}>Halt new exposure</button>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void halt("/admin/funded-live/resume")}>Resume</button>
            <button className="btn btn-ghost btn-sm" type="button" data-testid="funded-flatten" onClick={() => void halt("/admin/funded-live/flatten")}>Flatten funded positions</button>
          </div>
          <h2>Funded accounts</h2>
          <FundedDesk token={token} live={overview.fundedLive} onDone={() => void load()} onError={setErr} />
          <h2>Squire refunds owed</h2>
          <p className="mute">Real USDC paid after Squire sold out. Nothing is refunded automatically: send it back from the receiver wallet, then paste the refund signature here.</p>
          <RefundDesk token={token} onError={setErr} />
          <h2 data-testid="approvals">Claims / Approvals</h2>
          <p className="mute">Approval is always manual. Traders are told the review takes {review.reviewTargetText}. A deposit does not turn trading on.</p>
          <div className="panel" data-testid="review-settings" style={{ padding: 12, margin: "8px 0 16px", display: "grid", gap: 8 }}>
            <label>Minimum hours before approval
              <input type="number" min={0} max={720} value={review.minReviewHours} data-testid="review-hours" onChange={(e) => setReview({ ...review, minReviewHours: Number(e.target.value) })} style={{ display: "block", width: 120, marginTop: 4, padding: 6 }} />
            </label>
            <label>Review target shown to traders
              <input value={review.reviewTargetText} data-testid="review-text" onChange={(e) => setReview({ ...review, reviewTargetText: e.target.value })} style={{ display: "block", width: "100%", maxWidth: 360, marginTop: 4, padding: 6 }} />
            </label>
            <label style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input type="checkbox" checked={review.claimsPaused} data-testid="review-pause" onChange={(e) => void saveReview({ ...review, claimsPaused: e.target.checked })} />
              Pause new claims
            </label>
            <button className="btn btn-ghost btn-sm" type="button" data-testid="review-save" onClick={() => void saveReview(review)}>Save review settings</button>
          </div>
          {pending.length === 0 && <p className="empty-note" data-testid="grad-empty">No claims waiting.</p>}
          {pending.length > 0 && (
            <table className="verify-table" data-testid="grad-queue">
              <thead>
                <tr><th>Trader</th><th>Tier</th><th>Size</th><th>PnL</th><th>Max DD</th><th>Best day</th><th>Days</th><th>Trades</th><th>In review</th><th>Passed</th><th></th></tr>
              </thead>
              <tbody>
                {pending.map((c) => {
                  const left = c.claimedAt + review.minReviewHours * 3_600_000 - Date.now();
                  const locked = left > 0;
                  const account = (overview?.fundedLive?.accounts ?? []).find((a) => a.challengeId === c.claim.fundedId);
                  return (
                    <tr key={c.challengeId} data-testid={`grad-${c.challengeId}`}>
                      <td>{c.wallet ?? "—"}<div className="mute">{c.knight}</div></td>
                      <td>{c.tier}</td>
                      <td>{usd(c.accountSize)}</td>
                      <td>{pct(c.closedProfitPct, 1)}</td>
                      <td>{pct(c.drawdownUsedPct, 0)}</td>
                      <td>{c.tier === "pixel_knight" ? "None" : c.bestDayShare === null ? "—" : pct(c.bestDayShare, 0)}</td>
                      <td>{c.tradingDays}</td>
                      <td>{c.tradeCount ?? "—"}</td>
                      <td>{(c.daysInReview ?? 0).toFixed(1)}</td>
                      <td>{when(c.passedAt)}<div><a href={`/terminal/${c.challengeId}`}>Trade history</a></div></td>
                      <td>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                          <button className="btn btn-fire btn-sm" type="button" disabled={locked} data-testid={`grad-approve-${c.challengeId}`} onClick={() => void decide(c.challengeId, "approve")}>Approve</button>
                          {locked && <span className="mute" data-testid={`grad-wait-${c.challengeId}`}>Available in {countdown(left)}</span>}
                          <input aria-label={`Reject reason for ${c.knight}`} placeholder="Reason" value={reasons[c.challengeId] ?? ""} onChange={(e) => setReasons((m) => ({ ...m, [c.challengeId]: e.target.value }))} style={{ width: 140, padding: 6 }} />
                          <button className="btn btn-ghost btn-sm" type="button" data-testid={`grad-reject-${c.challengeId}`} onClick={() => void decide(c.challengeId, "reject")}>Reject</button>
                        </div>
                        {account && <div className="mute" style={{ marginTop: 6 }}>{account.status} · {usd(account.collateralUsd)} / {usd(account.accountSizeUsd)}{account.depositAddress ? ` · ${account.depositAddress}` : ""}</div>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <h3>Recent decisions</h3>
          {history.length === 0 && <p className="empty-note">No approvals or rejections yet.</p>}
          {history.length > 0 && (
            <table className="verify-table" data-testid="grad-history">
              <thead><tr><th>Trader</th><th>Tier</th><th>Size</th><th>Decision</th><th>Subaccount</th><th>Reason</th></tr></thead>
              <tbody>
                {history.map((c) => {
                  const account = (overview?.fundedLive?.accounts ?? []).find((a) => a.challengeId === c.claim.fundedId);
                  return (
                    <tr key={c.challengeId}>
                      <td>{c.wallet ?? "—"}</td>
                      <td>{c.tier}</td>
                      <td>{usd(c.accountSize)}</td>
                      <td>{c.claim.status}</td>
                      <td>{account ? `${account.status} · ${usd(account.collateralUsd)} / ${usd(account.accountSizeUsd)}${account.depositAddress ? ` · ${account.depositAddress.slice(0, 4)}…${account.depositAddress.slice(-4)}` : ""}` : "—"}</td>
                      <td>{c.claim.reason ?? ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          <h2>Devnet test USDC</h2>
          <p className="mute">Mints test USDC from this server's devnet mint authority. It fails if the mint is Circle's. Capped at $10,000 per call. Not real money.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0 16px" }}>
            <input aria-label="Airdrop wallet" value={airWallet} placeholder="Wallet" onChange={(e) => setAirWallet(e.target.value)} style={{ padding: 8, minWidth: 280 }} data-testid="airdrop-wallet" />
            <input aria-label="Airdrop amount" type="number" min={1} max={10000} value={airAmt} onChange={(e) => setAirAmt(Number(e.target.value))} style={{ width: 100, padding: 8 }} />
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void airdrop()} data-testid="airdrop-send">Airdrop test USDC</button>
          </div>
          {airMsg && <p data-testid="airdrop-ok">{airMsg}</p>}

          <h2>Codes</h2>
          <p className="mute">Free Squire codes open a $5,000 Squire. Discount codes take dollars or a percent off one checkout order on any paid tier.</p>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0", alignItems: "flex-end" }}>
            <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Type
              <select aria-label="Code type" value={kind} onChange={(e) => setKind(e.target.value as CodeKind)} style={{ padding: 8 }} data-testid="admin-kind">
                <option value="free_squire">Free Squire</option>
                <option value="usd_off">$ off</option>
                <option value="pct_off">% off</option>
              </select>
            </label>
            {kind !== "free_squire" && (
              <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>{kind === "usd_off" ? "Dollars off" : "Percent off"}
                <input aria-label="Discount value" type="number" min={kind === "usd_off" ? 0.01 : 1} max={kind === "usd_off" ? 10000 : 99} step={kind === "usd_off" ? 0.01 : 1} value={value} onChange={(e) => setValue(Number(e.target.value))} style={{ width: 100, padding: 8 }} data-testid="admin-value" />
              </label>
            )}
            <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>How many
              <input aria-label="How many" type="number" min={1} max={50} value={count} onChange={(e) => setCount(Number(e.target.value))} style={{ width: 80, padding: 8 }} />
            </label>
            <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Max uses
              <input aria-label="Max uses" type="number" min={1} max={1000} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} style={{ width: 80, padding: 8 }} data-testid="admin-maxuses" />
            </label>
            <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Expires (optional)
              <input aria-label="Expires" type="date" value={expires} onChange={(e) => setExpires(e.target.value)} style={{ padding: 8 }} data-testid="admin-expires" />
            </label>
            <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Label
              <input aria-label="Label" value={label} placeholder="Label" onChange={(e) => setLabel(e.target.value)} style={{ padding: 8 }} data-testid="admin-label" />
            </label>
            <button className="btn btn-fire btn-sm" type="button" onClick={() => void generate()} data-testid="admin-generate">Generate</button>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void downloadCsv(token)}>CSV</button>
          </div>
          {err && <p className="dn">{err}</p>}
          <table className="verify-table">
            <thead><tr><th>Code</th><th>Type</th><th>Status</th><th>Uses</th><th>Expires</th><th>Label</th><th></th></tr></thead>
            <tbody>
              {codes.map((c) => (
                <tr key={c.code}>
                  <td>{c.kind && c.kind !== "free_squire" ? <span className="mono">{c.code}</span> : <a href={`/claim?code=${c.code}`}>{c.code}</a>}</td>
                  <td data-testid="code-kind">{codeKindText(c)}</td>
                  <td>{c.status}</td>
                  <td>{c.uses}/{c.maxUses}</td>
                  <td>{c.expiresAt ? new Date(c.expiresAt).toISOString().slice(0, 10) : ""}</td>
                  <td>{c.label ?? ""}</td>
                  <td>{c.status !== "revoked" && <button type="button" className="btn btn-ghost btn-sm" onClick={() => void revoke(c.code)}>Revoke</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {codes.length === 0 && <p className="empty-note">No codes yet.</p>}
        </>
      )}
    </main>
  );
}
