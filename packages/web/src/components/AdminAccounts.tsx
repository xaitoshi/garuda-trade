import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { pctSigned, usd } from "../lib/format";
import { DEFAULT_FILTERS, accountsQuery, dateTime, loadFilters, saveFilters, statusClass, used, viaText, type AccountFilters, type AccountPage, type SortKey } from "../lib/adminAccounts";

const COLUMNS: { key: SortKey | null; label: string }[] = [
  { key: null, label: "Account" },
  { key: "tier", label: "Tier" },
  { key: "status", label: "Status" },
  { key: null, label: "Opened" },
  { key: "startBalance", label: "Start" },
  { key: "equity", label: "Equity" },
  { key: "pnlPct", label: "PnL" },
  { key: "dailyUsedPct", label: "Daily used" },
  { key: "drawdownUsedPct", label: "Max DD used" },
  { key: "targetProgressPct", label: "Target" },
  { key: "openPositions", label: "Positions" },
  { key: "createdAt", label: "Created" },
  { key: "lastTradeAt", label: "Last trade" },
];

const select = { padding: 8 } as const;

/** Every account the desk can see, with its status and rule use. A whole row opens that account's detail page. */
export function AdminAccounts({ token, onError }: { token: string; onError: (m: string) => void }) {
  const nav = useNavigate();
  const [f, setF] = useState<AccountFilters>(loadFilters);
  const [data, setData] = useState<AccountPage | null>(null);

  useEffect(() => {
    saveFilters(f);
    let live = true;
    api
      .admin(token, `/admin/accounts?${accountsQuery(f)}`)
      .then((out) => live && setData(out as unknown as AccountPage))
      .catch((e) => live && onError(errorText(e)));
    return () => {
      live = false;
    };
  }, [token, f]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<AccountFilters>) => setF((c) => ({ ...c, page: 1, ...patch }));
  const sortBy = (key: SortKey) => set({ sort: key, dir: f.sort === key && f.dir === "desc" ? "asc" : "desc", page: 1 });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const open = (id: string) => nav(`/admin/accounts/${id}`);

  return (
    <section data-testid="admin-accounts">
      <h2>Accounts</h2>
      <p className="mute">Click a row to see its positions and rule use. Default view: paid accounts that are running or funded.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0", alignItems: "flex-end" }}>
        <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>View
          <select aria-label="View" value={f.scope} style={select} data-testid="acct-scope" onChange={(e) => set({ scope: e.target.value as "live" | "all", stage: "", status: "", tier: "" })}>
            <option value="live">Live (default)</option>
            <option value="all">Everything incl. demo</option>
          </select>
        </label>
        <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Stage
          <select aria-label="Stage" value={f.stage} style={select} data-testid="acct-stage" onChange={(e) => set({ stage: e.target.value })}>
            <option value="">Any</option>
            <option value="evaluation">Evaluation</option>
            <option value="funded">Funded</option>
          </select>
        </label>
        <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Status
          <select aria-label="Status" value={f.status} style={select} data-testid="acct-status" onChange={(e) => set({ status: e.target.value })}>
            <option value="">Any</option>
            <option value="active">Active</option>
            <option value="passed">Passed</option>
            <option value="wounded">Failed</option>
          </select>
        </label>
        <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Tier
          <select aria-label="Tier" value={f.tier} style={select} data-testid="acct-tier" onChange={(e) => set({ tier: e.target.value })}>
            <option value="">Any</option>
            {[["demo", "Demo"], ["pixel_knight", "Pixel Knight"], ["squire", "Squire"], ["knight", "Knight"], ["paladin", "Paladin"], ["ascended", "Ascended"]].map(([t, label]) => <option key={t} value={t}>{label}</option>)}
          </select>
        </label>
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => setF(DEFAULT_FILTERS)}>Reset</button>
        <span className="mute" data-testid="acct-total">{data ? `${data.total} account${data.total === 1 ? "" : "s"}` : "Loading..."}</span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="verify-table admin-accounts" data-testid="acct-table">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.label} aria-sort={c.key && f.sort === c.key ? (f.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.key ? (
                    <button type="button" className="sort-btn" data-testid={`acct-sort-${c.key}`} onClick={() => sortBy(c.key!)}>
                      {c.label}{f.sort === c.key ? (f.dir === "asc" ? " ▲" : " ▼") : ""}
                    </button>
                  ) : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(data?.accounts ?? []).map((a) => (
              <tr key={a.id} className="row-link" tabIndex={0} role="link" aria-label={`Open account ${a.id.slice(0, 8)}`} data-testid={`acct-row-${a.id}`} onClick={() => open(a.id)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(a.id); } }}>
                <td><span className="mono">{a.id.slice(0, 8)}</span><div className="mute">{a.wallet ?? "no wallet"}</div></td>
                <td>{a.tier}</td>
                <td><span className={`st ${statusClass(a.statusLabel)}`}>{a.statusLabel}</span></td>
                <td>{viaText(a)}</td>
                <td>{usd(a.startBalance)}</td>
                <td>{usd(a.equity)}</td>
                <td className={a.pnlPct < 0 ? "dn" : ""}>{pctSigned(a.pnlPct, 2)}</td>
                <td>{used(a.dailyUsedPct, a.dailyLimitUsd)}</td>
                <td>{used(a.drawdownUsedPct, a.drawdownLimitUsd)}</td>
                <td>{a.targetProgressPct === null ? "—" : `${(a.targetProgressPct * 100).toFixed(0)}%`}</td>
                <td>{a.openPositions}</td>
                <td>{dateTime(a.createdAt)}</td>
                <td>{dateTime(a.lastTradeAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data && data.accounts.length === 0 && <p className="empty-note" data-testid="acct-empty">No accounts match.</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "8px 0 16px" }}>
        <button className="btn btn-ghost btn-sm" type="button" disabled={f.page <= 1} data-testid="acct-prev" onClick={() => setF((c) => ({ ...c, page: c.page - 1 }))}>Prev</button>
        <span className="mute">Page {f.page} of {pages}</span>
        <button className="btn btn-ghost btn-sm" type="button" disabled={f.page >= pages} data-testid="acct-next" onClick={() => setF((c) => ({ ...c, page: c.page + 1 }))}>Next</button>
      </div>
    </section>
  );
}
