import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import { api, errorText } from "../lib/api";
import { useSession } from "../lib/session";
import { notifyEmailChanged, shouldPromptForEmail } from "../lib/walletEmail";
import { Check } from "./Art";
import { CheckoutTransition } from "./CheckoutTransition";

/** Post-wallet-sign-in email capture. No verification: a well-formed address is saved immediately. */
export function EmailPrompt() {
  const { signedIn, wallet } = useSession();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [savedEmail, setSavedEmail] = useState("");
  const [cardHeight, setCardHeight] = useState<number | undefined>();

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

  const close = () => setOpen(false);

  useEffect(() => {
    if (!open || !revealed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, revealed]);

  if (!open) return null;

  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.saveAccountEmail(email);
      const host = document.querySelector<HTMLElement>("[data-testid='email-prompt']");
      if (host) setCardHeight(Math.round(host.getBoundingClientRect().height));
      setSavedEmail(r.email ?? email.trim());
      notifyEmailChanged();
      setSaved(true);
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

  const onBackdrop = (e: MouseEvent<HTMLDivElement>) => {
    if (revealed && e.target === e.currentTarget) close();
  };

  return (
    <div className="email-prompt-back" role="presentation" onClick={onBackdrop}>
      <CheckoutTransition
        className="email-prompt"
        role="dialog"
        aria-labelledby="email-prompt-title"
        aria-modal="true"
        data-testid="email-prompt"
        confirmed={saved}
        onReveal={() => setRevealed(true)}
        style={cardHeight ? { height: cardHeight } : undefined}
      >
        {revealed ? (
          <div className="email-prompt-saved" data-testid="email-prompt-saved">
            <div className="pay-ok">
              <span className="pay-tick" aria-hidden><Check /></span>
              <div>
                <h2 id="email-prompt-title">Email saved</h2>
                <p className="mute mono" data-testid="email-prompt-saved-address">{savedEmail}</p>
              </div>
            </div>
            <button className="btn btn-fire" type="button" onClick={close} data-testid="email-prompt-done">
              Done
            </button>
          </div>
        ) : (
          <>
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
                <button className="btn btn-fire" type="submit" disabled={busy || !email.trim() || saved} data-testid="email-prompt-save">
                  {busy ? "Saving…" : "Save"}
                </button>
                <button className="btn btn-ghost" type="button" disabled={busy || saved} onClick={() => void skip()} data-testid="email-prompt-skip">
                  Skip for now
                </button>
              </div>
            </form>
          </>
        )}
      </CheckoutTransition>
    </div>
  );
}
