import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, errorText } from "../lib/api";
import { dateTime } from "../lib/adminAccounts";
import { DEFAULT_WALLET_FILTERS, walletsQuery, type WalletFilters, type WalletPage, type WalletSortKey } from "../lib/adminWallets";
import { AffiliateControl } from "./AffiliateControl";

const COLUMNS: { key: WalletSortKey | null; label: string }[] = [
  { key: null, label: "Wallet" },
  { key: "firstSeen", label: "First seen" },
  { key: "lastSeen", label: "Last seen" },
  { key: "sessions", label: "Sign-ins" },
  { key: "accounts", label: "Accounts" },
  { key: null, label: "Active challenges" },
  { key: null, label: "Referral code" },
  { key: "referred", label: "Referred" },
  { key: null, label: "Affiliate" },
];

export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  const copy = async (e: { stopPropagation: () => void }) => {
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
      setTimeout(() => setDone(false), 1500);
    } catch {
      /* clipboard blocked: the full address is on screen to select by hand */
    }
  };
  return (
    <button className="btn btn-ghost btn-sm" type="button" aria-label={`${label} ${text}`} data-testid={`copy-${text}`} onClick={(e) => void copy(e)} onKeyDown={(e) => e.stopPropagation()}>
      {done ? "Copied" : label}
    </button>
  );
}

/** Every wallet that has connected to Garuda, searchable, with a one-click Make affiliate on each row. Admin only. */
export function AdminWallets({ token }: { token: string; onError?: (m: string) => void }) {
  const nav = useNavigate();
  // Errors show under this table: the page-level line sits at the very bottom of /admin, out of sight.
  const [fail, setFail] = useState<string | null>(null);
  const onError = setFail;
  const [f, setF] = useState<WalletFilters>(DEFAULT_WALLET_FILTERS);
  const [typed, setTyped] = useState("");
  const [data, setData] = useState<WalletPage | null>(null);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const t = setTimeout(() => setF((c) => (c.q === typed ? c : { ...c, q: typed, page: 1 })), 250);
    return () => clearTimeout(t);
  }, [typed]);

  useEffect(() => {
    let live = true;
    api
      .admin(token, `/admin/wallets?${walletsQuery(f)}`)
      .then((out) => {
        if (!live) return;
        setFail(null);
        setData(out as unknown as WalletPage);
      })
      .catch((e) => live && onError(errorText(e)));
    return () => {
      live = false;
    };
  }, [token, f, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<WalletFilters>) => setF((c) => ({ ...c, page: 1, ...patch }));
  const sortBy = (key: WalletSortKey) => set({ sort: key, dir: f.sort === key && f.dir === "desc" ? "asc" : "desc" });
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <section data-testid="admin-wallets">
      <h2>Wallets</h2>
      <p className="mute">Every wallet that has connected to Garuda, newest sign-in first. Search a wallet or a referral code, then make it an affiliate. Click a row to open its newest account.</p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0", alignItems: "flex-end" }}>
        <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12, flex: "1 1 280px" }}>Search
          <input aria-label="Search wallets" type="search" value={typed} placeholder="Part of a wallet address or a referral code" onChange={(e) => setTyped(e.target.value)} data-testid="wallet-search" style={{ padding: 8 }} />
        </label>
        <label className="mute" style={{ display: "grid", gap: 4, fontSize: 12 }}>Show
          <select aria-label="Affiliate filter" value={f.affiliate} data-testid="wallet-affiliate-filter" style={{ padding: 8 }} onChange={(e) => set({ affiliate: e.target.value as WalletFilters["affiliate"] })}>
            <option value="">All wallets</option>
            <option value="yes">Affiliates only</option>
            <option value="no">Not affiliates</option>
          </select>
        </label>
        <span className="mute" data-testid="wallet-total">{data ? `${data.total} wallet${data.total === 1 ? "" : "s"}` : "Loading..."}</span>
      </div>
      <div style={{ overflowX: "auto" }}>
        <table className="verify-table admin-accounts admin-wallets" data-testid="wallet-table">
          <thead>
            <tr>
              {COLUMNS.map((c) => (
                <th key={c.label} aria-sort={c.key && f.sort === c.key ? (f.dir === "asc" ? "ascending" : "descending") : undefined}>
                  {c.key ? (
                    <button type="button" className="sort-btn" data-testid={`wallet-sort-${c.key}`} onClick={() => sortBy(c.key!)}>
                      {c.label}{f.sort === c.key ? (f.dir === "asc" ? " ▲" : " ▼") : ""}
                    </button>
                  ) : c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {(data?.wallets ?? []).map((w) => {
              const open = () => w.accountIds[0] && nav(`/admin/accounts/${w.accountIds[0]}`);
              return (
                <tr key={w.wallet} className={w.accountIds.length ? "row-link" : undefined} data-testid={`wallet-row-${w.wallet}`} onClick={open}>
                  <td>
                    <span className="mono wallet-full" data-testid={`wallet-addr-${w.wallet}`}>{w.wallet}</span>{" "}
                    <CopyButton text={w.wallet} />
                  </td>
                  <td>{dateTime(w.firstSeen)}</td>
                  <td>{dateTime(w.lastSeen)}</td>
                  <td>{w.sessions}</td>
                  <td>{w.accounts}{w.accountIds.length > 0 && <span className="mute"> · view</span>}</td>
                  <td>{w.activeChallenges}</td>
                  <td>
                    {w.code ? <span className="mono">{w.code}</span> : <span className="mute">—</span>}
                    {(w.retiredCodes ?? []).length > 0 && <div className="mute" data-testid={`wallet-retired-${w.wallet}`}>Retired {(w.retiredCodes ?? []).join(", ")}</div>}
                  </td>
                  <td>{w.referred}</td>
                  <td className="aff-cell">
                    <AffiliateControl token={token} wallet={w.wallet} code={w.code} retiredCodes={w.retiredCodes ?? []} rateBps={w.rateBps} standardRateBps={data?.standardRateBps ?? 1000} onChanged={() => setReload((n) => n + 1)} onError={onError} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {fail && <p className="dn" data-testid="wallet-err">{fail}</p>}
      {data && data.wallets.length === 0 && <p className="empty-note" data-testid="wallet-empty">No wallets match.</p>}
      <div style={{ display: "flex", gap: 8, alignItems: "center", margin: "8px 0 16px" }}>
        <button className="btn btn-ghost btn-sm" type="button" disabled={f.page <= 1} data-testid="wallet-prev" onClick={() => setF((c) => ({ ...c, page: c.page - 1 }))}>Prev</button>
        <span className="mute">Page {f.page} of {pages}</span>
        <button className="btn btn-ghost btn-sm" type="button" disabled={f.page >= pages} data-testid="wallet-next" onClick={() => setF((c) => ({ ...c, page: c.page + 1 }))}>Next</button>
      </div>
    </section>
  );
}
