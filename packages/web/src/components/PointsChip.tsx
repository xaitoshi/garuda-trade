import { useEffect, useRef, useState } from "react";
import { DotStar } from "./DotStar";
import { useSession } from "../lib/session";
import { REASON_TEXT, formatPoints, pointsUsdText, usePoints } from "../lib/points";

/** Header points: the dotted star and the balance. Opens a small card with how to earn and the latest ledger rows. */
export function PointsChip() {
  const { signedIn, wallet } = useSession();
  const { view, burst } = usePoints(wallet, signedIn);
  const [open, setOpen] = useState(false);
  const [flash, setFlash] = useState<{ id: number; points: number; big: boolean } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!burst) return;
    setFlash(burst);
    const t = setTimeout(() => setFlash(null), burst.big ? 2400 : 1600);
    return () => clearTimeout(t);
  }, [burst]);
  useEffect(() => {
    if (!open) return;
    const off = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("mousedown", off);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", off); document.removeEventListener("keydown", esc); };
  }, [open]);
  if (!signedIn || !view) return null;
  return (
    <div className="pts-wrap" ref={ref}>
      <button type="button" className="pts-chip" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="points-chip" aria-label={formatPoints(view.balance) + " Garuda points"}>
        <DotStar size={22} cols={9} burst={burst} dim={view.balance <= 0} data-testid="points-star" />
        <b data-testid="points-balance">{formatPoints(view.balance)}</b>
        <span className="pts-unit">pts</span>
      </button>
      {flash && <span key={flash.id} className={"pts-flash" + (flash.big ? " big" : "")} data-testid="points-flash" role="status">+{formatPoints(flash.points)}{flash.big ? " bonus" : ""}</span>}
      {open && (
        <div className="pts-pop" role="dialog" aria-label="Garuda points" data-testid="points-pop">
          <div className="pts-hero">
            <DotStar size={64} cols={15} burst={burst} />
            <div>
              <div className="lbl">Garuda Points</div>
              <div className="pts-big">{formatPoints(view.balance)} <span>pts</span></div>
              <div className="mute" style={{ fontSize: 12 }}>Worth {pointsUsdText(view.balance)} off your next account{view.held > 0 ? " · " + formatPoints(view.held) + " on hold" : ""}</div>
            </div>
          </div>
          <ul className="pts-how">
            <li><i />10% back on every account you buy</li>
            <li><i />Bonus when you pass, and again when you get funded</li>
            <li><i />Use up to 50% of an order at checkout</li>
          </ul>
          {view.history.length > 0 && (
            <div className="pts-hist" data-testid="points-history">
              {view.history.slice(0, 6).map((h) => (
                <div key={h.id} className={"pts-row" + (h.status === "released" ? " off" : "")}>
                  <span>{REASON_TEXT[h.reason]}{h.status === "held" ? " (on hold)" : h.status === "released" ? " (returned)" : ""}</span>
                  <b className={h.points > 0 ? "up" : ""}>{h.points > 0 ? "+" : ""}{formatPoints(h.points)}</b>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
