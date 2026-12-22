import { useEffect, useState, type MouseEvent } from "react";
import { createPortal } from "react-dom";
import { ceremonyCopy, ceremonyShareText, money, xIntentUrl, type Ceremony } from "../lib/ceremony";
import { downloadCeremonyCard } from "../lib/ceremony-card";
import { CheckoutTransition } from "./CheckoutTransition";

/** Funded and level-up modal. The checkout halftone sweep covers the card, then the confirmation reveals. */
export function CeremonyOverlay({ ceremony, onClose, preview = false }: { ceremony: Ceremony; onClose: () => void; preview?: boolean }) {
  const copy = ceremonyCopy(ceremony);
  const share = ceremonyShareText(ceremony);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (!revealed) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [revealed, onClose]);

  const onBackdrop = (e: MouseEvent<HTMLDivElement>) => {
    if (revealed && e.target === e.currentTarget) onClose();
  };

  return createPortal(
    <div className="ceremony-back" role="presentation" onClick={onBackdrop} data-testid="ceremony-back">
      <CheckoutTransition
        className="ceremony-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ceremony-title"
        data-testid="ceremony"
        confirmed
        onReveal={() => setRevealed(true)}
      >
        {revealed ? (
          <div className="ceremony-reveal" data-testid="ceremony-reveal">
            {preview && <div className="ceremony-preview">Preview</div>}
            <div className="ceremony-badge" data-testid="ceremony-badge">{copy.eyebrow}</div>
            <h2 id="ceremony-title">{copy.to}</h2>
            <p className="ceremony-size">{money(ceremony.toSize)}</p>
            <p className="mute">The account is {money(ceremony.toSize)}. Daily loss and drawdown follow that size. The split stays 80%.</p>
            <div className="ceremony-actions">
              <a className="btn btn-ghost" href={xIntentUrl(share)} target="_blank" rel="noreferrer" data-testid="ceremony-share">
                Share on X
              </a>
              <button className="btn btn-ghost" type="button" onClick={() => void downloadCeremonyCard(ceremony)} data-testid="ceremony-download">
                Download card
              </button>
              <button className="btn btn-fire" type="button" onClick={onClose} data-testid="ceremony-close">
                Continue
              </button>
            </div>
          </div>
        ) : (
          <div className="ceremony-hold" aria-hidden data-testid="ceremony-hold" />
        )}
      </CheckoutTransition>
    </div>,
    document.body,
  );
}
