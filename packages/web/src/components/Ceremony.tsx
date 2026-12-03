import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { KnightImg } from "./Art";
import { artLevel, ceremonyCopy, ceremonyShareText, money, xIntentUrl, type Ceremony } from "../lib/ceremony";
import { downloadCeremonyCard } from "../lib/ceremony-card";

/** Full-screen knight ceremony. Share opens an X intent. Download draws a PNG. Nothing is posted. */
export function CeremonyOverlay({ ceremony, onClose, preview = false }: { ceremony: Ceremony; onClose: () => void; preview?: boolean }) {
  const copy = ceremonyCopy(ceremony);
  const share = ceremonyShareText(ceremony);
  const [on, setOn] = useState(false);
  useEffect(() => {
    const id = requestAnimationFrame(() => setOn(true));
    return () => cancelAnimationFrame(id);
  }, []);
  return createPortal(
    <div className={`ceremony ${on ? "on" : ""}`} role="dialog" aria-label={copy.eyebrow} data-testid="ceremony">
      <div className="ceremony-bg" />
      <div className="ceremony-card">
        {preview && <div className="ceremony-preview">Preview</div>}
        <div className="eyebrow">{copy.eyebrow}</div>
        <div className="ceremony-knights">
          <figure>
            {ceremony.fromTier === "none" ? <div className="ceremony-empty" aria-hidden /> : <KnightImg level={artLevel(ceremony.fromTier)} state="active" size={180} alt="" />}
            <figcaption>{copy.from}</figcaption>
          </figure>
          <div className="ceremony-fire" aria-hidden />
          <figure className="to">
            <KnightImg level={artLevel(ceremony.toTier)} state="victory" size={220} alt="" />
            <figcaption>{copy.to}</figcaption>
          </figure>
        </div>
        <h2>{copy.to}</h2>
        <p className="ceremony-size">{money(ceremony.toSize)}</p>
        <p className="mute">The account is {money(ceremony.toSize)}. The daily loss and the drawdown follow that size. The split stays 80%.</p>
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
    </div>,
    document.body,
  );
}
