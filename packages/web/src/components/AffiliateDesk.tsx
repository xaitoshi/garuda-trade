import { useEffect, useState } from "react";
import { api, errorText, type AffiliateApplication } from "../lib/api";
import { shortAddr, usd } from "../lib/format";

type Rate = { wallet: string; rateBps: number; updatedAt: number };
type Commission = {
  id: string;
  orderId: string;
  referrerWallet: string;
  referredWallet: string;
  code: string;
  orderKind: string;
  amountUsd: number;
  rateBps: number;
  commissionUsd: number;
  status: string;
  paidTx?: string;
  createdAt: number;
};

function pct(bps: number): string {
  const n = bps / 100;
  return Number.isInteger(n) ? `${n}%` : `${n.toFixed(1)}%`;
}

export function AffiliateDesk({ token, onError }: { token: string; onError: (m: string) => void }) {
  const [standard, setStandard] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [apps, setApps] = useState<AffiliateApplication[]>([]);
  const [rates, setRates] = useState<Rate[]>([]);
  const [rows, setRows] = useState<Commission[]>([]);
  const [rateDraft, setRateDraft] = useState<Record<string, string>>({});
  const [sig, setSig] = useState<Record<string, string>>({});
  const [edit, setEdit] = useState<Record<string, string>>({});

  const load = async () => {
    const out = await api.admin(token, "/admin/referrals");
    const bps = Number(out.standardRateBps);
    setStandard(bps);
    setDraft((d) => d || String(bps / 100));
    setApps((out.applications as AffiliateApplication[]) ?? []);
    setRates((out.rates as Rate[]) ?? []);
    setRows((out.commissions as Commission[]) ?? []);
  };

  useEffect(() => {
    void load().catch((e) => onError(errorText(e)));
  }, [token]); // eslint-disable-line react-hooks/exhaustive-deps

  const saveDefault = async () => {
    try {
      const defaultRateBps = Math.round(Number(draft) * 100);
      await api.admin(token, "/admin/referrals/settings", "POST", { defaultRateBps });
      await load();
    } catch (e) {
      onError(errorText(e));
    }
  };

  const approve = async (id: string) => {
    try {
      const rateBps = Math.round(Number(rateDraft[id] || ((standard ?? 1000) / 100 + 5)) * 100);
      await api.admin(token, `/admin/affiliates/${id}/approve`, "POST", { rateBps });
      await load();
    } catch (e) {
      onError(errorText(e));
    }
  };

  const reject = async (id: string) => {
    try {
      await api.admin(token, `/admin/affiliates/${id}/reject`, "POST", {});
      await load();
    } catch (e) {
      onError(errorText(e));
    }
  };

  const saveRate = async (wallet: string) => {
    try {
      const rateBps = Math.round(Number(edit[wallet]) * 100);
      await api.admin(token, `/admin/affiliates/${encodeURIComponent(wallet)}/rate`, "POST", { rateBps });
      await load();
    } catch (e) {
      onError(errorText(e));
    }
  };

  const markPaid = async (id: string) => {
    try {
      await api.admin(token, `/admin/commissions/${id}/paid`, "POST", { signature: (sig[id] ?? "").trim() });
      await load();
    } catch (e) {
      onError(errorText(e));
    }
  };

  return (
    <section data-testid="admin-affiliates">
      <h2>Affiliates</h2>
      <p className="mute">Standard referrals use the default rate. An approved affiliate uses a higher custom rate. Marking a commission paid only records a signature. Nothing is sent from here.</p>
      <div className="acct-actions" data-testid="admin-default-rate" style={{ margin: "8px 0 16px" }}>
        <label>Standard rate %
          <input aria-label="Standard rate percent" value={draft} onChange={(e) => setDraft(e.target.value)} style={{ width: 88, marginLeft: 8, padding: 8 }} data-testid="admin-rate-input" />
        </label>
        <button className="btn btn-ghost btn-sm" type="button" onClick={() => void saveDefault()} data-testid="admin-rate-save">Save standard rate</button>
        {standard !== null && <span className="mute">Now {pct(standard)}</span>}
      </div>

      <h3>Applications</h3>
      {apps.length === 0 && <p className="empty-note" data-testid="affiliate-apps-empty">No applications yet.</p>}
      <div data-testid="affiliate-apps">
        {apps.map((a) => (
          <div key={a.id} className="panel acct-admin-card" data-testid={`affiliate-app-${a.id}`}>
            <div><b>@{a.handle}</b> <span className="mute">{a.status}</span></div>
            <div className="mute">{shortAddr(a.wallet)} · audience {a.audienceSize}</div>
            <div>{a.links}</div>
            {a.note && <div className="mute">{a.note}</div>}
            {a.status !== "rejected" && (
              <label>Rate %
                <input aria-label={`Rate for ${a.handle}`} value={rateDraft[a.id] ?? ""} placeholder={String(((standard ?? 1000) / 100) + 5)} onChange={(e) => setRateDraft({ ...rateDraft, [a.id]: e.target.value })} data-testid={`affiliate-rate-${a.id}`} />
              </label>
            )}
            {a.status === "pending" && (
              <div className="acct-actions">
                <button className="btn btn-fire btn-sm" type="button" data-testid={`affiliate-approve-${a.id}`} onClick={() => void approve(a.id)}>Approve</button>
                <button className="btn btn-ghost btn-sm" type="button" data-testid={`affiliate-reject-${a.id}`} onClick={() => void reject(a.id)}>Reject</button>
              </div>
            )}
          </div>
        ))}
      </div>

      <h3>Affiliate rates</h3>
      {rates.length === 0 && <p className="mute">No custom rates yet. Approving an application sets one.</p>}
      <div data-testid="affiliate-rates">
        {rates.map((r) => (
          <div key={r.wallet} className="panel acct-admin-card">
            <div className="mono">{shortAddr(r.wallet)} · {pct(r.rateBps)}</div>
            <div className="acct-actions">
              <input aria-label={`Edit rate for ${r.wallet}`} value={edit[r.wallet] ?? ""} placeholder={String(r.rateBps / 100)} onChange={(e) => setEdit({ ...edit, [r.wallet]: e.target.value })} />
              <button className="btn btn-ghost btn-sm" type="button" onClick={() => void saveRate(r.wallet)}>Save</button>
            </div>
          </div>
        ))}
      </div>

      <h3>Commission ledger</h3>
      {rows.length === 0 && <p className="empty-note" data-testid="commission-empty">No commissions yet.</p>}
      <div data-testid="admin-commissions">
        {rows.map((r) => (
          <div key={r.id} className="panel acct-admin-card" data-testid={`commission-${r.id}`}>
            <div><b>{usd(r.commissionUsd, 2)}</b> <span className="mute">at {pct(r.rateBps)} of {usd(r.amountUsd, 2)} · {r.status}</span></div>
            <div className="mute">{r.orderKind} {r.orderId.slice(0, 10)} · {shortAddr(r.referrerWallet)} referred {shortAddr(r.referredWallet)}</div>
            {r.status === "paid" ? <div className="mono">{r.paidTx}</div> : (
              <div className="acct-actions">
                <input aria-label={`Payout signature for ${r.id}`} value={sig[r.id] ?? ""} placeholder="tx signature" onChange={(e) => setSig({ ...sig, [r.id]: e.target.value })} data-testid={`commission-sig-${r.id}`} />
                <button className="btn btn-ghost btn-sm" type="button" disabled={(sig[r.id] ?? "").trim().length < 32} onClick={() => void markPaid(r.id)} data-testid={`commission-paid-${r.id}`}>Mark paid</button>
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
