import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, type ChatMessageView, type ParsedSpec, type RunCard, type SandboxBacktest } from "../lib/api";
import { ChatComposer } from "./ChatComposer";
import {
  CHAT_EXAMPLES,
  CHAT_SOON,
  PLACEHOLDER_MS,
  applySuggestion,
  chatErrorText,
  ghostSuffix,
  matchSuggestions,
  nextExampleIndex,
  placeholderPaused,
  specRows,
  statItems,
} from "../lib/sandboxChat";

interface Props {
  signedIn: boolean;
  onSignIn: () => void;
  /** A run finished (or a saved one was restored). The page shows it in the results pane. */
  onResult: (result: SandboxBacktest, run: RunCard | null) => void;
  /** Copy a parsed strategy into the form. */
  onEditInForm: (spec: ParsedSpec, range?: { from: number; to: number }) => void;
  /** Tells the page whether chat is available, so it can pick the default view. */
  onAvailability: (enabled: boolean) => void;
}

export function SandboxChat({ signedIn, onSignIn, onResult, onEditInForm, onAvailability }: Props) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [soon, setSoon] = useState(CHAT_SOON);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [threadId, setThreadId] = useState<string | undefined>();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const end = useRef<HTMLDivElement>(null);
  const suggestions = useMemo(() => matchSuggestions(text), [text]);
  const suggestOpen = suggestions.length > 0 && dismissed !== text;
  const activeIndex = suggestions.length === 0 ? 0 : Math.min(active, suggestions.length - 1);
  const { example, motionKey } = useRotatingExample(placeholderPaused(text, focused) || enabled !== true);

  useEffect(() => {
    let live = true;
    api.v1ChatStatus()
      .then((s) => {
        if (!live) return;
        setEnabled(s.enabled);
        if (s.message) setSoon(s.message);
        onAvailability(s.enabled);
      })
      .catch(() => {
        if (!live) return;
        setEnabled(false);
        onAvailability(false);
      });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!enabled || !signedIn) return;
    let live = true;
    api.v1ChatThread()
      .then((r) => {
        if (!live || !r.thread) return;
        setThreadId(r.thread.threadId);
        setMessages(r.thread.messages);
        if (r.thread.result) onResult(r.thread.result, r.thread.run);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, signedIn]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "nearest" });
  }, [messages, busy]);

  const send = useCallback(
    async (raw: string) => {
      const message = raw.trim();
      if (!message || busy) return;
      setErr(null);
      setBusy(true);
      setText("");
      setMessages((m) => [...m, { id: `local_${m.length}`, role: "user", content: message, createdAt: Date.now() }]);
      try {
        const out = await api.v1Chat(message, threadId);
        setThreadId(out.threadId);
        setMessages((m) => [...m, { id: `reply_${m.length}`, role: "assistant", content: out.reply, run: out.run ?? undefined, createdAt: Date.now() }]);
        if (out.result) onResult(out.result, out.run);
      } catch (e) {
        setErr(chatErrorText(e));
      } finally {
        setBusy(false);
      }
    },
    [busy, threadId, onResult],
  );

  const newChat = () => {
    setThreadId(undefined);
    setMessages([]);
    setErr(null);
  };

  if (enabled === null) return <div className="chat-panel"><p className="mute">Checking chat</p></div>;
  if (!enabled) {
    return (
      <div className="chat-panel" data-testid="chat-soon">
        <b>{soon}</b>
        <p className="mute">The form below still runs every backtest. Chat will take a plain sentence like "buy BTC when RSI &lt; 30, 2% stop, 4% take profit, last 90 days" and run it for you.</p>
      </div>
    );
  }

  return (
    <div className="chat-panel" data-testid="sandbox-chat">
      <div className="chat-thread" aria-live="polite">
        {messages.length === 0 && (
          <div className="chat-empty">
            <p className="mute">Describe a strategy. This runs a sandbox backtest on candles. It never places an order.</p>
            {!signedIn && (
              <p className="chat-rotating">
                <span key={motionKey} className="chat-ph-text" data-testid="chat-placeholder">{example}</span>
              </p>
            )}
          </div>
        )}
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
        <div ref={end} />
      </div>
      {err && <p className="dn" data-testid="chat-error">{err}</p>}
      {!signedIn ? (
        <button className="btn btn-fire" type="button" onClick={onSignIn}>Sign in to chat</button>
      ) : (
        <ChatComposer
          text={text}
          busy={busy}
          example={example}
          motionKey={motionKey}
          suggestions={suggestions}
          activeIndex={activeIndex}
          open={suggestOpen}
          ghost={ghostSuffix(text, suggestOpen ? suggestions[activeIndex] : undefined)}
          showNewChat={messages.length > 0}
          onText={(value) => {
            setText(value);
            setDismissed(null);
            setActive(0);
          }}
          onSubmit={() => void send(text)}
          onAcceptExample={() => {
            setText(example);
            setDismissed(null);
            setActive(0);
          }}
          onPick={(index) => {
            const picked = suggestions[index];
            if (!picked) return;
            setText(applySuggestion(text, picked));
            setDismissed(null);
            setActive(0);
          }}
          onHighlight={setActive}
          onDismiss={() => setDismissed(text)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onNewChat={newChat}
        />
      )}
    </div>
  );
}

function useRotatingExample(paused: boolean) {
  const [index, setIndex] = useState(0);
  const [motionKey, setMotionKey] = useState(0);
  useEffect(() => {
    if (paused) return;
    const id = window.setInterval(() => {
      setIndex((i) => nextExampleIndex(i));
      setMotionKey((k) => k + 1);
    }, PLACEHOLDER_MS);
    return () => window.clearInterval(id);
  }, [paused]);
  return { example: CHAT_EXAMPLES[index] ?? CHAT_EXAMPLES[0], motionKey };
}
