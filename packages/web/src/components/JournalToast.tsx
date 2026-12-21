import { useEffect, useRef, useState } from "react";
import { usdSigned } from "../lib/format";
import { SETUP_TAGS, journal, type JournalEntry } from "../lib/journal";

export function JournalToast({ entry, onClose, onSaved }: { entry: JournalEntry; onClose: () => void; onSaved?: (e: JournalEntry) => void }) {
  const [tags, setTags] = useState<string[]>(entry.setupTags);
  const [noteOpen, setNoteOpen] = useState(false);
  const [note, setNote] = useState(entry.note ?? "");
  const [held, setHeld] = useState(false);
  const saved = useRef(false);

  useEffect(() => {
    if (held || noteOpen) return;
    const t = window.setTimeout(onClose, 10_000);
    return () => window.clearTimeout(t);
  }, [held, noteOpen, onClose, entry.tradeRef]);

  const persist = async (nextTags: string[], nextNote: string) => {
    saved.current = true;
    const row = await journal.save(entry.tradeRef, {
      challengeId: entry.challengeId,
      setup_tags: nextTags,
      note: nextNote || null,
      thesis: entry.thesis,
    });
    onSaved?.(row);
  };

  const toggle = (tag: string) => {
    const next = tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
    setTags(next);
    void persist(next, note);
  };

  const side = entry.side === "long" ? "Long" : "Short";
  return (
    <div
      className={`jnl-toast${entry.realizedPnl >= 0 ? " win" : " loss"}`}
      data-testid="journal-toast"
      role="status"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
    >
      <div className="jnl-toast-hd">
        <b>
          {entry.symbol} {side} <span className={entry.realizedPnl >= 0 ? "up" : "dn"}>{usdSigned(entry.realizedPnl, 2)}</span>
        </b>
        <button type="button" className="jnl-toast-x" aria-label="Dismiss" onClick={onClose}>
          ×
        </button>
      </div>
      <div className="jnl-pills">
        {SETUP_TAGS.map((tag) => (
          <button key={tag} type="button" className={`jnl-pill${tags.includes(tag) ? " on" : ""}`} onClick={() => toggle(tag)} data-testid={`journal-tag-${tag}`}>
            {tag}
          </button>
        ))}
        <button type="button" className={`jnl-pill${noteOpen ? " on" : ""}`} onClick={() => setNoteOpen((v) => !v)} data-testid="journal-note-toggle">
          + Note
        </button>
      </div>
      {noteOpen && (
        <div className="jnl-toast-note">
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What happened?"
            maxLength={2000}
            data-testid="journal-note"
            onBlur={() => void persist(tags, note)}
          />
        </div>
      )}
    </div>
  );
}
