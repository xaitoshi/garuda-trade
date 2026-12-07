import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api, type ChatMessageView, type ParsedSpec, type RunCard, type SandboxBacktest } from "../lib/api";
import { CHAT_SOON, PLACEHOLDER_MS, chatErrorText, exampleAt, ghostSuffix, specRows, statItems, suggestExamples } from "../lib/sandboxChat";

interface Props {
  signedIn: boolean;
  onSignIn: () => void;
  /** A run finished (or a saved one was restored). The page shows it under the thread. */
  onResult: (result: SandboxBacktest, run: RunCard | null) => void;
  /** Copy a parsed strategy into the form. */
  onEditInForm: (spec: ParsedSpec, range?: { from: number; to: number }) => void;
  /** Chat is off, so the page opens the form. */
  onNeedForm: () => void;
  /** True once the thread has a message, so the page stops centering the composer. */
  onThread: (active: boolean) => void;
  /** A backtest was saved. The sidebar reloads. */
  onRan: () => void;
}

export function SandboxChat({ signedIn, onSignIn, onResult, onEditInForm, onNeedForm, onThread, onRan }: Props) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [soon, setSoon] = useState(CHAT_SOON);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [threadId, setThreadId] = useState<string | undefined>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ph, setPh] = useState(0);
  const [reduced, setReduced] = useState(false);
  const [hi, setHi] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const onResultRef = useRef(onResult);
  const onRanRef = useRef(onRan);
  onResultRef.current = onResult;
  onRanRef.current = onRan;

  useEffect(() => {
    let live = true;
    api.v1ChatStatus()
      .then((s) => {
        if (!live) return;
        setEnabled(s.enabled);
        if (s.message) setSoon(s.message);
      })
      .catch(() => {
        if (!live) return;
        setEnabled(false);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (!enabled || !signedIn) return;
    let live = true;
    api.v1ChatThread()
      .then((r) => {
        if (!live || !r.thread) return;
        setThreadId(r.thread.threadId);
        setMessages(r.thread.messages);
        if (r.thread.result) onResultRef.current(r.thread.result, r.thread.run);
        if (r.thread.messages.length) onRanRef.current();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [enabled, signedIn]);

  useEffect(() => {
    onThread(messages.length > 0);
  }, [messages.length, onThread]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setReduced(mq.matches);
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (text || reduced) return;
    const id = window.setInterval(() => setPh((n) => n + 1), PLACEHOLDER_MS);
    return () => window.clearInterval(id);
  }, [text, reduced]);

  useEffect(() => {
    setHi(-1);
    setDismissed(false);
  }, [text]);

  const fit = () => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  };

  const suggestions = suggestExamples(text);
  const ghost = ghostSuffix(text);
  const showList = !dismissed && suggestions.length > 0;

  const accept = (value: string) => {
    setText(value);
    setHi(-1);
    setDismissed(true);
    requestAnimationFrame(fit);
  };

  const send = useCallback(
    async (raw: string) => {
      const message = raw.trim();
      if (!message || busy) return;
      if (!signedIn) {
        onSignIn();
        return;
      }
      if (enabled === false) {
        setErr(soon);
        onNeedForm();
        return;
      }
      setErr(null);
      setDismissed(true);
      setBusy(true);
      setText("");
      requestAnimationFrame(fit);
      setMessages((m) => [...m, { id: `local_${m.length}`, role: "user", content: message, createdAt: Date.now() }]);
      try {
        const out = await api.v1Chat(message, threadId);
        setThreadId(out.threadId);
        setMessages((m) => [...m, { id: `reply_${m.length}`, role: "assistant", content: out.reply, run: out.run ?? undefined, createdAt: Date.now() }]);
        if (out.result) {
          onResult(out.result, out.run);
          onRan();
        }
      } catch (e) {
        const msg = chatErrorText(e);
        setErr(msg);
        if (msg === CHAT_SOON || msg === soon) onNeedForm();
      } finally {
        setBusy(false);
      }
    },
    [busy, threadId, onResult, onRan, signedIn, onSignIn, enabled, soon, onNeedForm],
  );

  const newChat = () => {
    setThreadId(undefined);
    setMessages([]);
    setErr(null);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Escape") {
      setDismissed(true);
      setHi(-1);
      return;
    }
    if (e.key === "ArrowDown" && showList) {
      e.preventDefault();
      setHi((i) => Math.min(suggestions.length - 1, i + 1));
      return;
    }
    if (e.key === "ArrowUp" && showList) {
      e.preventDefault();
      setHi((i) => Math.max(-1, i - 1));
      return;
    }
    if (e.key === "Tab" && (ghost || showList)) {
      const pick = hi >= 0 ? suggestions[hi] : suggestions.find((s) => s.toLowerCase().startsWith(text.toLowerCase()));
      if (pick) {
        e.preventDefault();
        accept(pick);
      }
      return;
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (showList && hi >= 0 && suggestions[hi]) {
        e.preventDefault();
        accept(suggestions[hi]);
        return;
      }
      e.preventDefault();
      void send(text);
    }
  };

  const placeholder = reduced ? exampleAt(0) : exampleAt(ph);

  return (
    <div className="chat-panel" data-testid="sandbox-chat">
      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <div className="composer-bar">
          <div className="composer-field">
            {ghost && text && (
              <div className="composer-mirror" aria-hidden="true">
                <span>{text}</span>
                <span className="composer-ghost-text">{ghost}</span>
              </div>
            )}
            <textarea
              ref={field}
              value={text}
              rows={1}
              maxLength={1000}
              placeholder={placeholder}
              className={ghost && text ? "has-ghost" : ""}
              aria-label="Strategy"
              aria-autocomplete="list"
              aria-expanded={showList}
              onChange={(e) => {
                setText(e.target.value);
                requestAnimationFrame(fit);
              }}
              onKeyDown={onKeyDown}
              data-testid="chat-input"
            />
          </div>
          <button className="composer-send" type="submit" disabled={busy || !text.trim()} aria-label="Send" data-testid="chat-send">
            <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M12 19V5M12 5l-6 6M12 5l6 6" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
        {showList && (
          <ul className="composer-suggest" role="listbox" data-testid="chat-suggest">
            {suggestions.map((ex, i) => (
              <li key={ex}>
                <button
                  type="button"
                  role="option"
                  aria-selected={i === hi}
                  className={i === hi ? "on" : ""}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => accept(ex)}
                >
                  {ex}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="composer-foot">
          {!signedIn && <button className="composer-link" type="button" onClick={onSignIn}>Sign in to backtest</button>}
          {messages.length > 0 && <button className="composer-link" type="button" onClick={newChat}>New chat</button>}
        </div>
      </form>
      {err && <p className="dn chat-status" data-testid={err === soon || err === CHAT_SOON ? "chat-soon" : "chat-error"}>{err}</p>}
      {messages.length > 0 && (
        <div className="chat-thread" aria-live="polite">
          {messages.map((m) => (
            <div key={m.id} className={`chat-msg ${m.role}`}>
              <p className="chat-text">{m.content}</p>
              {m.run && (
                <div className="chat-run" data-testid="chat-run">
                  <div className="lbl">What ran</div>
                  <dl className="spec-rows" data-testid="parsed-spec">
                    {specRows(m.run.spec, m.run.range).map(([k, v]) => (
                      <div key={k}><dt>{k}</dt><dd>{v}</dd></div>
                    ))}
                  </dl>
                  <dl className="spec-rows stat-rows">
                    {statItems(m.run.stats).map((s) => (
                      <div key={s.label}><dt>{s.label}</dt><dd className={s.tone}>{s.value}</dd></div>
                    ))}
                  </dl>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => onEditInForm(m.run!.spec, m.run!.range)}>Edit in form</button>
                </div>
              )}
            </div>
          ))}
          {busy && <p className="mute chat-status" data-testid="chat-busy">Parsing, fetching candles, running the backtest</p>}
        </div>
      )}
    </div>
  );
}
