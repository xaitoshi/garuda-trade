import { useEffect, useState } from "react";
import { api, ApiError, type BacktestListItem } from "../lib/api";
import { dayLabel, usdSigned } from "../lib/format";

interface Props {
  signedIn: boolean;
  onSignIn: () => void;
  revision: number;
  activeId: string | null;
  onOpen: (item: BacktestListItem) => void;
}

export function SandboxHistory({ signedIn, onSignIn, revision, activeId, onOpen }: Props) {
  const [items, setItems] = useState<BacktestListItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [narrow, setNarrow] = useState(false);
  const [open, setOpen] = useState(true);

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

  useEffect(() => {
    if (!signedIn) {
      setItems([]);
      setErr(null);
      return;
    }
    let live = true;
    api.v1Backtests()
      .then((r) => {
        if (live) setItems(r.backtests);
      })
      .catch((e) => {
        if (!live) return;
        setItems([]);
        setErr(e instanceof ApiError && e.status === 401 ? null : "Could not load backtests.");
      });
    return () => {
      live = false;
    };
  }, [signedIn, revision]);

  return (
    <>
      {narrow && !open && (
        <button className="sand-hist-open" type="button" data-testid="sandbox-history-toggle" onClick={() => setOpen(true)}>
          Backtests
        </button>
      )}
      {narrow && open && <button className="sand-hist-back" type="button" aria-label="Close backtests" onClick={() => setOpen(false)} />}
      <aside
        className={`sand-history${narrow ? " drawer" : ""}${open ? " open" : " shut"}`}
        data-testid="sandbox-history"
        aria-label="Backtests"
        {...(narrow && open ? { role: "dialog" as const, "aria-modal": true } : {})}
      >
        <header className="sand-hist-head">
          {open && <b>Backtests</b>}
          <button
            className="sand-hist-collapse"
            type="button"
            aria-label={open ? (narrow ? "Close backtests" : "Collapse backtests") : "Show backtests"}
            data-testid="sandbox-history-collapse"
            onClick={() => setOpen((v) => !v)}
          >
            {open ? "‹" : "›"}
          </button>
        </header>
        {open && (
          <div className="sand-hist-list">
            {!signedIn && (
              <div className="sand-hist-empty">
                <p>Sign in to see your backtests.</p>
                <button className="btn btn-ghost btn-sm" type="button" onClick={onSignIn}>Sign in</button>
              </div>
            )}
            {signedIn && items === null && <p className="mute sand-hist-empty">Loading…</p>}
            {signedIn && err && <p className="dn sand-hist-empty">{err}</p>}
            {signedIn && items && items.length === 0 && !err && <p className="mute sand-hist-empty">No backtests yet.</p>}
            {signedIn && items?.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`sand-hist-item${item.id === activeId ? " on" : ""}`}
                data-testid="sandbox-history-item"
                onClick={() => {
                  onOpen(item);
                  if (narrow) setOpen(false);
                }}
              >
                <span className="sand-hist-name">{item.name}</span>
                <span className="sand-hist-meta">
                  <span>{dayLabel(item.createdAt)}</span>
                  <span className={item.pnl > 0 ? "up" : item.pnl < 0 ? "dn" : ""}>{usdSigned(item.pnl, 2)}</span>
                  <span>{item.passed ? "Passed" : item.status || "Ran"}</span>
                </span>
              </button>
            ))}
          </div>
        )}
      </aside>
    </>
  );
}
