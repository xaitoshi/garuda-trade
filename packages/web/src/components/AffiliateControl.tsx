import { useState } from "react";
import { api, errorText } from "../lib/api";
import { bpsToPct, codeProblem, pctLabel, pctToBps, rateProblem, renameProblem, suggestedRatePct } from "../lib/adminWallets";

type Mode = "idle" | "make" | "edit" | "revoke" | "rename";

/**
 * Make a wallet an affiliate, change its rate, revoke it, or rename its referral code.
 * Used on the wallet directory rows and on the account page.
 * Make: sets the rate and creates a referral code if the wallet has none (the optional custom code is only offered then).
 * Rename: replaces a code that already exists. The old code stops working.
 */
export function AffiliateControl({ token, wallet, code, retiredCodes = [], rateBps, standardRateBps, onChanged, onError }: {
  token: string;
  wallet: string;
  code: string | null;
  retiredCodes?: string[];
  rateBps: number | null;
  standardRateBps: number;
  onChanged: () => void;
  onError: (m: string) => void;
}) {
  const [mode, setMode] = useState<Mode>("idle");
  const [rate, setRate] = useState("");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const tid = (s: string) => `${s}-${wallet}`;

  const open = (m: Mode) => {
    setNote(null);
    setCustom("");
    setRate(m === "edit" && rateBps !== null ? bpsToPct(rateBps) : m === "make" ? suggestedRatePct(standardRateBps) : "");
    setMode(m);
  };

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      setMode("idle");
      onChanged();
    } catch (e) {
      onError(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const problem = mode === "make" || mode === "edit" ? rateProblem(rate, standardRateBps) ?? (mode === "make" && !code ? codeProblem(custom) : undefined) : mode === "rename" ? renameProblem(custom, code) : undefined;
  const save = () => {
    const bps = pctToBps(rate);
    if (problem || bps === undefined) return setNote(problem ?? "Enter a rate");
    return run(() =>
      mode === "edit"
        ? api.admin(token, `/admin/affiliates/${encodeURIComponent(wallet)}/rate`, "POST", { rateBps: bps })
        : api.admin(token, `/admin/wallets/${encodeURIComponent(wallet)}/affiliate`, "POST", { rateBps: bps, ...(!code && custom.trim() ? { code: custom.trim() } : {}) }),
    );
  };
  const revoke = () => run(() => api.admin(token, `/admin/affiliates/${encodeURIComponent(wallet)}/revoke`, "POST", {}));
  const rename = () => {
    if (problem || !custom.trim()) return setNote(problem ?? "Enter a code");
    return run(() => api.admin(token, `/admin/wallets/${encodeURIComponent(wallet)}/referral-code`, "POST", { code: custom.trim() }));
  };

  return (
    <div className="aff-ctl" data-testid={tid("aff-ctl")} onClick={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
      {mode === "idle" && rateBps === null && (
        <button className="btn btn-fire btn-sm" type="button" data-testid={tid("aff-make")} onClick={() => open("make")}>Make affiliate</button>
      )}
      {mode === "idle" && rateBps !== null && (
        <>
          <b data-testid={tid("aff-rate")}>{pctLabel(rateBps)}</b>
          <button className="btn btn-ghost btn-sm" type="button" data-testid={tid("aff-edit")} onClick={() => open("edit")}>Edit</button>
          <button className="btn btn-ghost btn-sm" type="button" data-testid={tid("aff-revoke")} onClick={() => open("revoke")}>Revoke</button>
        </>
      )}
      {mode === "idle" && code && (
        <button className="btn btn-ghost btn-sm" type="button" data-testid={tid("aff-rename")} onClick={() => open("rename")}>Rename code</button>
      )}
      {(mode === "make" || mode === "edit") && (
        <div className="aff-form">
          <label>Rate %
            <input aria-label={`Affiliate rate percent for ${wallet}`} value={rate} inputMode="decimal" onChange={(e) => { setRate(e.target.value); setNote(null); }} data-testid={tid("aff-rate-input")} />
          </label>
          {mode === "make" && !code && (
            <label>Custom code (optional)
              <input aria-label={`Custom referral code for ${wallet}`} value={custom} placeholder="auto" maxLength={16} onChange={(e) => { setCustom(e.target.value); setNote(null); }} data-testid={tid("aff-code-input")} />
            </label>
          )}
          {mode === "make" && code && <span className="mute">Uses their code {code}</span>}
          <div className="aff-btns">
            <button className="btn btn-fire btn-sm" type="button" disabled={busy || !!problem} data-testid={tid("aff-save")} onClick={() => void save()}>{mode === "make" ? "Make affiliate" : "Save"}</button>
            <button className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => setMode("idle")}>Cancel</button>
          </div>
          {(note ?? problem) && rate.trim() !== "" && <span className="dn" data-testid={tid("aff-problem")}>{note ?? problem}</span>}
        </div>
      )}
      {mode === "rename" && code && (
        <div className="aff-form">
          <span className="mute">Current code {code}. The old code stops working and cannot be reused. Past referrals stay with this wallet.</span>
          {retiredCodes.length > 0 && <span className="mute" data-testid={tid("aff-retired")}>Retired: {retiredCodes.join(", ")}</span>}
          <label>New code
            <input aria-label={`New referral code for ${wallet}`} value={custom} placeholder="GARUDA" maxLength={16} onChange={(e) => { setCustom(e.target.value); setNote(null); }} data-testid={tid("aff-rename-input")} />
          </label>
          <div className="aff-btns">
            <button className="btn btn-fire btn-sm" type="button" disabled={busy || !!problem} data-testid={tid("aff-rename-save")} onClick={() => void rename()}>Rename</button>
            <button className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => setMode("idle")}>Cancel</button>
          </div>
          {(note ?? (custom.trim() ? problem : undefined)) && <span className="dn" data-testid={tid("aff-problem")}>{note ?? problem}</span>}
        </div>
      )}
      {mode === "revoke" && (
        <div className="aff-form">
          <span className="mute">Back to the standard {pctLabel(standardRateBps)}. The code stays.</span>
          <div className="aff-btns">
            <button className="btn btn-fire btn-sm" type="button" disabled={busy} data-testid={tid("aff-revoke-confirm")} onClick={() => void revoke()}>Confirm revoke</button>
            <button className="btn btn-ghost btn-sm" type="button" disabled={busy} onClick={() => setMode("idle")}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}
