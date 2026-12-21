import { useEffect, useState, type FormEvent } from "react";
import { api, errorText } from "../lib/api";
import { useSession } from "../lib/session";
import { notifyEmailChanged, shouldPromptForEmail } from "../lib/walletEmail";

/** Post-wallet-sign-in email capture. No verification: a well-formed address is saved immediately. */
export function EmailPrompt() {
  const { signedIn, wallet } = useSession();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!signedIn || !wallet) {
      setOpen(false);
      return;
    }
    let live = true;
    api.accountEmail().then((r) => {
      if (live) setOpen(shouldPromptForEmail(r));
    }).catch(() => {
      if (live) setOpen(false);
    });
    return () => {
      live = false;
    };
  }, [signedIn, wallet]);

  if (!open) return null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      await api.saveAccountEmail(email);
      notifyEmailChanged();
      setOpen(false);
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  const skip = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.dismissAccountEmailPrompt();
      notifyEmailChanged();
      setOpen(false);
    } catch (ex) {
      setErr(errorText(ex));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="email-prompt-back" role="presentation">
      <div className="email-prompt" role="dialog" aria-labelledby="email-prompt-title" aria-modal="true" data-testid="email-prompt">
        <h2 id="email-prompt-title">Add your email</h2>
        <p>Get payout alerts, breach warnings, and early-bird drops.</p>
        <form onSubmit={(e) => void save(e)}>
          <label htmlFor="email-prompt-input">Email</label>
          <input
            id="email-prompt-input"
            type="email"
            autoComplete="email"
            placeholder="you@email.com"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            data-testid="email-prompt-input"
            autoFocus
          />
          {err && <p className="email-prompt-err" data-testid="email-prompt-err">{err}</p>}
          <div className="email-prompt-actions">
            <button className="btn btn-fire" type="submit" disabled={busy || !email.trim()} data-testid="email-prompt-save">
              {busy ? "Saving…" : "Save"}
            </button>
            <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => void skip()} data-testid="email-prompt-skip">
              Skip for now
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
