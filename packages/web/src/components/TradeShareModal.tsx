import { useEffect, useRef, useState } from "react";
import { xIntentUrl } from "../lib/ceremony";
import {
  copyTradeSharePng,
  downloadTradeSharePng,
  renderTradeShareCard,
  tradeSharePngBlob,
  tradeShareView,
  type TradeShareInput,
} from "../lib/tradeShareCard";

export function TradeShareModal({ trade, onClose }: { trade: TradeShareInput; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [showUsd, setShowUsd] = useState(true);
  const [preview, setPreview] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const view = tradeShareView(trade, showUsd);

  // Match the other terminal dialogs: show on mount, and do not close() in cleanup.
  // StrictMode remounts would fire the dialog close event and immediately dismiss the modal.
  useEffect(() => void ref.current?.showModal(), []);

  useEffect(() => {
    let gone = false;
    setPreview(null);
    void renderTradeShareCard(trade, showUsd).then((canvas) => {
      if (!gone) setPreview(canvas.toDataURL("image/png"));
    });
    return () => {
      gone = true;
    };
  }, [trade, showUsd]);

  async function download() {
    setBusy(true);
    setNote(null);
    try {
      const blob = await tradeSharePngBlob(trade, showUsd);
      downloadTradeSharePng(blob, view.filename);
    } catch {
      setNote("Could not download the PNG.");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    setBusy(true);
    setNote(null);
    try {
      const blob = await tradeSharePngBlob(trade, showUsd);
      const result = await copyTradeSharePng(blob);
      if (result === "copied") {
        setCopied(true);
        setTimeout(() => setCopied(false), 1600);
      } else {
        downloadTradeSharePng(blob, view.filename);
        setNote("Clipboard image copy is not supported here. The PNG was downloaded instead.");
      }
    } catch {
      setNote("Could not copy the image.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={ref}
      className="mkt-modal share-modal"
      aria-label="Trade share card"
      data-testid="trade-share-modal"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
    >
      <header className="mkt-head">
        <h2>Share trade</h2>
        <button type="button" className="mkt-x" aria-label="Close" onClick={() => ref.current?.close()}>
          <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
            <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
        </button>
      </header>
      <div className="share-body">
        <div className="share-preview">
          {preview ? <img src={preview} alt={`${view.market} ${view.sideLabel} share card`} width={1080} height={1080} /> : <div className="share-wait">Rendering card…</div>}
        </div>
        <div className="share-controls">
          <label className="share-usd">
            <input type="checkbox" checked={showUsd} onChange={(e) => setShowUsd(e.target.checked)} data-testid="trade-share-usd" />
            Show USD
          </label>
          <div className="share-actions">
            <button type="button" className="btn btn-fire" onClick={() => void download()} disabled={busy || !preview} data-testid="trade-share-download">
              Download PNG
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => void copy()} disabled={busy || !preview} data-testid="trade-share-copy">
              {copied ? "Copied!" : "Copy image"}
            </button>
            <a className="btn btn-ghost" href={xIntentUrl(view.tweetText)} target="_blank" rel="noreferrer" data-testid="trade-share-x">
              Share on X
            </a>
          </div>
          {note && <p className="share-note">{note}</p>}
        </div>
      </div>
    </dialog>
  );
}
