import { useSession } from "../lib/session";
import { useEffect, useState } from "react";
import { dayLabel } from "../lib/format";

export interface ChatListItem {
  id: string;
  title: string;
  updatedAt: number;
  preview?: string;
}

interface Props {
  signedIn: boolean;
  onSignIn: () => void;
  items: ChatListItem[] | null;
  activeId: string | null;
  onNew: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
}

function SideChevron({ direction }: { direction: "left" | "right" }) {
  const d = direction === "left" ? "M10.25 4.25 6 8l4.25 3.75" : "M5.75 4.25 10 8l-4.25 3.75";
  return (
    <svg className="sand-hist-chev" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
      <path d={d} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function SandboxChatHistory({ signedIn, onSignIn, items, activeId, onNew, onOpen, onRename, onDelete }: Props) {
  const { restoring } = useSession();
  const [narrow, setNarrow] = useState(false);
  const [open, setOpen] = useState(true);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    const mq = window.matchMedia("(max-width: 820px)");
    const apply = () => {
      setNarrow(mq.matches);
      setOpen(!mq.matches);
    };
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  return (
    <>
      {narrow && !open && (
        <button className="sand-hist-open" type="button" data-testid="sandbox-history-toggle" onClick={() => setOpen(true)}>
          Chats
        </button>
      )}
      {narrow && open && <button className="sand-hist-back" type="button" aria-label="Close chats" onClick={() => setOpen(false)} />}
      <aside
        className={`sand-history${narrow ? " drawer" : ""}${open ? " open" : " shut"}`}
        data-testid="sandbox-history"
        aria-label="Backtest chats"
        {...(narrow && open ? { role: "dialog" as const, "aria-modal": true } : {})}
      >
        <header className="sand-hist-head">
          {open && <b>Chats</b>}
          <button
            className="sand-hist-collapse"
            type="button"
            aria-expanded={open}
            aria-label={open ? (narrow ? "Close chats" : "Collapse chats") : "Show chats"}
            data-testid="sandbox-history-collapse"
            onClick={() => setOpen((v) => !v)}
          >
            <SideChevron direction={open ? "left" : "right"} />
          </button>
        </header>
        {open && (
          <div className="sand-hist-list">
            <button className="btn btn-ghost btn-sm sand-new-chat" type="button" onClick={onNew} data-testid="new-chat">+ New chat</button>
            {restoring && <p className="mute sand-hist-empty">Loading…</p>}
            {!signedIn && !restoring && (
              <div className="sand-hist-empty">
                <p>Sign in to see your backtest chats.</p>
                <button className="btn btn-ghost btn-sm" type="button" onClick={onSignIn}>Sign in</button>
              </div>
            )}
            {signedIn && items === null && <p className="mute sand-hist-empty">Loading…</p>}
            {signedIn && items && items.length === 0 && <p className="mute sand-hist-empty">No chats yet.</p>}
            {signedIn && items?.map((item) => (
              <div key={item.id} className={`sand-hist-item${item.id === activeId ? " on" : ""}`} data-testid="sandbox-history-item">
                {editing === item.id ? (
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      onRename(item.id, draft);
                      setEditing(null);
                    }}
                  >
                    <input value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={80} aria-label="Chat title" />
                  </form>
                ) : (
                  <button
                    type="button"
                    className="sand-hist-open-item"
                    onClick={() => {
                      onOpen(item.id);
                      if (narrow) setOpen(false);
                    }}
                  >
                    <span className="sand-hist-name">{item.title}</span>
                    <span className="sand-hist-meta">
                      <span>{dayLabel(item.updatedAt)}</span>
                      {item.preview && <span>{item.preview}</span>}
                    </span>
                  </button>
                )}
                <div className="sand-hist-actions">
                  <button type="button" onClick={() => { setEditing(item.id); setDraft(item.title); }}>Rename</button>
                  <button type="button" onClick={() => onDelete(item.id)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </aside>
    </>
  );
}
