import { useEffect, useState } from "react";
import { errorText } from "../lib/api";
import { usdSigned } from "../lib/format";
import { SETUP_TAGS, flagLabel, journal, type JournalEntry } from "../lib/journal";

export function JournalPanel({ challengeId, refreshKey }: { challengeId: string; refreshKey?: number }) {
  const [rows, setRows] = useState<JournalEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);

  const load = () =>
    journal
      .list({ challengeId })
      .then((r) => {
        setRows(r.entries);
        setErr(null);
      })
      .catch((e) => {
        setErr(errorText(e));
        setRows([]);
      });

  useEffect(() => {
    void load();
  }, [challengeId, refreshKey]);

  if (rows === null) return <div className="mute" style={{ padding: "16px 18px" }}>Loading journal…</div>;
  return (
    <div className="jnl-panel" data-testid="journal-panel">
      {err && <div className="dn note" style={{ padding: "8px 18px" }}>{err}</div>}
      {rows.length === 0 && <div className="mute" style={{ padding: "16px 18px" }}>No closed trades yet. Close a position to tag it here.</div>}
      {rows.map((e) => (
        <JournalRow key={e.tradeRef} entry={e} open={open === e.tradeRef} onToggle={() => setOpen(open === e.tradeRef ? null : e.tradeRef)} onSaved={(next) => setRows((cur) => (cur ?? []).map((x) => (x.tradeRef === next.tradeRef ? { ...x, ...next } : x)))} />
      ))}
    </div>
  );
}

function JournalRow({ entry, open, onToggle, onSaved }: { entry: JournalEntry; open: boolean; onToggle: () => void; onSaved: (e: JournalEntry) => void }) {
  const [tags, setTags] = useState(entry.setupTags);
  const [thesis, setThesis] = useState(entry.thesis ?? "");
  const [note, setNote] = useState(entry.note ?? "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setTags(entry.setupTags);
    setThesis(entry.thesis ?? "");
    setNote(entry.note ?? "");
  }, [entry]);

  const save = async (nextTags = tags) => {
    setBusy(true);
    try {
      const saved = await journal.save(entry.tradeRef, { challengeId: entry.challengeId, setup_tags: nextTags, thesis: thesis || null, note: note || null });
      onSaved(saved);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`jnl-row${open ? " open" : ""}`} data-testid="journal-row">
      <button type="button" className="jnl-row-main" onClick={onToggle}>
        <span className="jnl-sym">
          <b>{entry.symbol}</b> <span className={entry.side === "long" ? "up" : "dn"}>{entry.side === "long" ? "Long" : "Short"}</span>
        </span>
        <span className={entry.realizedPnl >= 0 ? "up" : "dn"}>{usdSigned(entry.realizedPnl, 2)}</span>
        <span className="jnl-pills">
          {entry.autoFlags.map((f) => (
            <i key={f} className="jnl-flag">{flagLabel(f)}</i>
          ))}
          {entry.setupTags.map((t) => (
            <i key={t} className="jnl-pill on">{t}</i>
          ))}
        </span>
        <span className="jnl-preview mute">{entry.thesis || entry.note || "Add a tag or note"}</span>
      </button>
      {open && (
        <div className="jnl-edit">
          <div className="jnl-pills">
            {SETUP_TAGS.map((tag) => (
              <button
                key={tag}
                type="button"
                className={`jnl-pill${tags.includes(tag) ? " on" : ""}`}
                onClick={() => {
                  const next = tags.includes(tag) ? tags.filter((t) => t !== tag) : [...tags, tag];
                  setTags(next);
                  void save(next);
                }}
              >
                {tag}
              </button>
            ))}
          </div>
          <input value={thesis} onChange={(e) => setThesis(e.target.value)} placeholder="Thesis" maxLength={280} />
          <textarea value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note" maxLength={2000} rows={2} />
          <button type="button" className="chip" disabled={busy} onClick={() => void save()} data-testid="journal-save">
            {busy ? "Saving…" : "Save"}
          </button>
        </div>
      )}
    </div>
  );
}
