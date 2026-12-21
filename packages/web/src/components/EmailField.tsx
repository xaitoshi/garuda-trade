import { useEffect, useState, type FormEvent } from "react";
import { api, errorText } from "../lib/api";
import { EMAIL_EVENT, notifyEmailChanged } from "../lib/walletEmail";

export function EmailField({ id = "account-email" }: { id?: string }) {
  const [email, setEmail] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const load = () => {
    api.accountEmail().then((r) => {
      setSaved(r.email);
      setEmail(r.email ?? "");
    }).catch((e) => setErr(errorText(e)));
  };

  useEffect(() => {
    load();
    const onChange = () => load();
    window.addEventListener(EMAIL_EVENT, onChange);
    return () => window.removeEventListener(EMAIL_EVENT, onChange);
  }, []);

  const save = async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true);
    setErr(null);
    setOk(null);
    try {
      const next = email.trim() === "" ? null : email;
      const r = await api.saveAccountEmail(next);
      setSaved(r.email);
      setEmail(r.email ?? "");
      setOk(r.email ? "Email saved." : "Email cleared.");
      notifyEmailChanged();
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="email-field" data-testid="email-field" onSubmit={(e) => void save(e)}>
      <label htmlFor={id}>Email</label>
      <input
        id={id}
        type="email"
        autoComplete="email"
        placeholder="you@email.com"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        data-testid="email-field-input"
      />
      <div className="email-field-actions">
        <button className="btn btn-fire btn-sm" type="submit" disabled={busy} data-testid="email-field-save">
          {busy ? "Saving…" : "Save"}
        </button>
        {saved && (
          <button
            className="btn btn-ghost btn-sm"
            type="button"
            disabled={busy}
            data-testid="email-field-clear"
            onClick={() => {
              setEmail("");
              void (async () => {
                setBusy(true);
                setErr(null);
                setOk(null);
                try {
                  const r = await api.saveAccountEmail(null);
                  setSaved(r.email);
                  setEmail("");
                  setOk("Email cleared.");
                  notifyEmailChanged();
                } catch (ex) {
                  setErr(errorText(ex));
                } finally {
                  setBusy(false);
                }
              })();
            }}
          >
            Clear
          </button>
        )}
      </div>
      {err && <p className="email-field-err" data-testid="email-field-err">{err}</p>}
      {ok && <p className="mute" data-testid="email-field-ok">{ok}</p>}
    </form>
  );
}
