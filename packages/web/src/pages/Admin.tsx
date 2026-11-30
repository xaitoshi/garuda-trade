import { useState } from "react";
import { api, errorText } from "../lib/api";
import { API_URL } from "../lib/config";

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

type CodeRow = { code: string; status: string; uses: number; maxUses: number; label?: string; expiresAt?: number };
type Overview = {
  accountsByTier?: Record<string, number>;
  codes?: { issued: number; unused: number; claimed: number; expired: number; revoked: number };
  payouts?: { count: number; totalUsd: number };
  fundedLive?: { mode: string; halted: boolean; reason?: string; markets?: string[] };
};

export function Admin() {
  const [token, setToken] = useState(() => sessionStorage.getItem(TOKEN_KEY) ?? "");
  const [overview, setOverview] = useState<Overview | null>(null);
  const [codes, setCodes] = useState<CodeRow[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [count, setCount] = useState(1);
  const [maxUses, setMaxUses] = useState(1);

  const load = async (bearer = token) => {
    setErr(null);
    try {
      const ov = await api.admin(bearer, "/admin/overview");
      const list = await api.admin(bearer, "/admin/claim-codes");
      sessionStorage.setItem(TOKEN_KEY, bearer);
      setOverview(ov as Overview);
      setCodes(((list.codes as CodeRow[]) ?? []));
    } catch (e) {
      setOverview(null);
      setErr(errorText(e));
    }
  };

  const generate = async () => {
    setErr(null);
    try {
      await api.admin(token, "/admin/claim-codes", "POST", { count, maxUses, label: label || undefined });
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
          <div className="admin-stats">
            {Object.entries(overview.accountsByTier ?? {}).map(([tier, n]) => (
              <div key={tier} className="panel" style={{ padding: 12 }}><b>{n}</b><span className="mute">{tier}</span></div>
            ))}
          </div>
          <p>Codes issued {overview.codes?.issued ?? 0}, claimed {overview.codes?.claimed ?? 0}, unused {overview.codes?.unused ?? 0}.</p>
          <p>Payouts paid {overview.payouts?.count ?? 0} · ${overview.payouts?.totalUsd ?? 0}.</p>
          <p data-testid="admin-routing">Funded live routing: {overview.fundedLive?.mode}{overview.fundedLive?.halted ? " (halted)" : ""}{overview.fundedLive?.reason ? ` — ${overview.fundedLive.reason}` : ""}.</p>
          <div style={{ display: "flex", gap: 8, margin: "8px 0 16px" }}>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void halt("/admin/funded-live/halt")}>Halt new exposure</button>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void halt("/admin/funded-live/resume")}>Resume</button>
          </div>
          <h2>Squire codes</h2>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
            <input aria-label="How many" type="number" min={1} max={50} value={count} onChange={(e) => setCount(Number(e.target.value))} style={{ width: 80, padding: 8 }} />
            <input aria-label="Max uses" type="number" min={1} max={1000} value={maxUses} onChange={(e) => setMaxUses(Number(e.target.value))} style={{ width: 80, padding: 8 }} />
            <input aria-label="Label" value={label} placeholder="Label" onChange={(e) => setLabel(e.target.value)} style={{ padding: 8 }} />
            <button className="btn btn-fire btn-sm" type="button" onClick={() => void generate()} data-testid="admin-generate">Generate</button>
            <button className="btn btn-ghost btn-sm" type="button" onClick={() => void downloadCsv(token)}>CSV</button>
          </div>
          {err && <p className="dn">{err}</p>}
          <table className="verify-table">
            <thead><tr><th>Code</th><th>Status</th><th>Uses</th><th>Label</th><th></th></tr></thead>
            <tbody>
              {codes.map((c) => (
                <tr key={c.code}>
                  <td><a href={`/claim?code=${c.code}`}>{c.code}</a></td>
                  <td>{c.status}</td>
                  <td>{c.uses}/{c.maxUses}</td>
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
