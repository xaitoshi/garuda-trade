import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { api, type ChatMessageView, type ParsedSpec, type RunCard, type SandboxBacktest } from "../lib/api";
import { CHAT_EXAMPLES, PLACEHOLDER_MS, chatErrorText, exampleAt, ghostSuffix, specRows, statItems, suggestExamples } from "../lib/sandboxChat";
import { backtestBodyFromPrompt, titleFromPrompt } from "../lib/strategyParse";
import { loadLocalChats, upsertLocalChat, type LocalChat } from "../lib/backtestChats";
import type { TemplateSpec } from "../lib/api";

interface Props {
  signedIn: boolean;
  wallet: string | null;
  workspace: boolean;
  threadId?: string;
  seedMessages?: ChatMessageView[];
  seedSpec?: ParsedSpec | null;
  onSignIn: () => void;
  onNeedForm: () => void;
  onEditInForm: (spec: ParsedSpec, range?: { from: number; to: number }) => void;
  onThread: (active: boolean) => void;
  onRan: (thread: { id: string; title: string; messages: ChatMessageView[]; spec: ParsedSpec | null; result: SandboxBacktest | null }) => void;
}

export function SandboxChat({ signedIn, wallet, workspace, threadId, seedMessages, seedSpec, onSignIn, onNeedForm, onEditInForm, onThread, onRan }: Props) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>(seedMessages ?? []);
  const [activeId, setActiveId] = useState<string | undefined>(threadId);
  const [spec, setSpec] = useState<ParsedSpec | null>(seedSpec ?? null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ph, setPh] = useState(0);
  const [reduced, setReduced] = useState(false);
  const [hi, setHi] = useState(-1);
  const [dismissed, setDismissed] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setMessages(seedMessages ?? []);
    setActiveId(threadId);
    setSpec(seedSpec ?? null);
  }, [threadId, seedMessages, seedSpec]);

  useEffect(() => {
    let live = true;
    api.v1ChatStatus()
      .then((s) => {
        if (live) setEnabled(s.enabled);
      })
      .catch(() => {
        if (live) setEnabled(false);
      });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    onThread(workspace || messages.length > 0);
  }, [workspace, messages.length, onThread]);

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

  useEffect(() => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight });
  }, [messages.length, busy]);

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

  const persistLocal = (id: string, nextMessages: ChatMessageView[], nextSpec: ParsedSpec | null, result: SandboxBacktest | null, title: string) => {
    const now = Date.now();
    const chat: LocalChat = { id, title, updatedAt: now, createdAt: now, messages: nextMessages, spec: nextSpec, result };
    upsertLocalChat(wallet, chat);
    onRan({ id, title, messages: nextMessages, spec: nextSpec, result });
  };

  const send = useCallback(
    async (raw: string) => {
      const message = raw.trim();
      if (!message || busy) return;
      if (!signedIn) {
        onSignIn();
        return;
      }
      setErr(null);
      setDismissed(true);
      setBusy(true);
      setText("");
      requestAnimationFrame(fit);
      const pending: ChatMessageView[] = [...messages, { id: `local_${messages.length}`, role: "user", content: message, createdAt: Date.now() }];
      setMessages(pending);
      const title = titleFromPrompt(pending.find((m) => m.role === "user")?.content ?? message);
      try {
        if (enabled) {
          const out = await api.v1Chat(message, activeId);
          const next = [...pending, { id: `reply_${pending.length}`, role: "assistant" as const, content: out.reply, run: out.run ?? undefined, createdAt: Date.now() }];
          setActiveId(out.threadId);
          setMessages(next);
          if (out.spec) setSpec(out.spec);
          persistLocal(out.threadId, next, out.spec, out.result, title);
        } else {
          const body = backtestBodyFromPrompt(message, spec);
          const out = await api.v1Backtest(body);
          const parsed: ParsedSpec = { symbol: String(body.symbol), timeframe: String(body.timeframe), tier: String(body.tier), lastDays: spec?.lastDays ?? 30, template: body.template as unknown as TemplateSpec };
          const run: RunCard = {
            backtestId: out.id,
            spec: parsed,
            range: { from: Number(body.from), to: Number(body.to) },
            stats: out.result.stats!,
            summary: out.result.summary,
            passed: out.result.passed,
            status: out.result.status,
            attribution: out.result.attribution,
            candleNote: out.result.candleNote,
          };
          const reply = `${out.result.summary} Results approximate Phoenix fills from candles.`;
          const next = [...pending, { id: `reply_${pending.length}`, role: "assistant" as const, content: reply, run, createdAt: Date.now() }];
          const id = activeId ?? `local_${Date.now().toString(36)}`;
          setActiveId(id);
          setMessages(next);
          setSpec(parsed);
          persistLocal(id, next, parsed, out.result, title);
        }
      } catch (e) {
        const msg = chatErrorText(e);
        setErr(msg);
        if (msg.includes("coming soon")) onNeedForm();
      } finally {
        setBusy(false);
      }
    },
    [busy, messages, activeId, spec, enabled, signedIn, onSignIn, onNeedForm, wallet],
  );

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

  const composer = (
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
            placeholder={workspace ? "Follow up on this strategy…" : placeholder}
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
              <button type="button" role="option" aria-selected={i === hi} className={i === hi ? "on" : ""} onMouseDown={(e) => e.preventDefault()} onClick={() => accept(ex)}>
                {ex}
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="composer-foot">
        {!signedIn && <button className="composer-link" type="button" onClick={onSignIn}>Sign in to backtest</button>}
      </div>
    </form>
  );

  return (
    <div className={`chat-panel${workspace ? " is-workspace" : ""}`} data-testid="sandbox-chat">
      {!workspace && composer}
      {!workspace && (
        <div className="chat-examples">
          {CHAT_EXAMPLES.map((ex) => (
            <button key={ex} type="button" onClick={() => void send(ex)}>{ex}</button>
          ))}
        </div>
      )}
      {err && <p className="dn chat-status" data-testid="chat-error">{err}</p>}
      {workspace && (
        <>
          <div className="chat-thread" aria-live="polite" ref={scroller} data-testid="chat-thread">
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
                    <ResultBits backtestId={m.run.backtestId} />
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => onEditInForm(m.run!.spec, m.run!.range)}>Edit in form</button>
                  </div>
                )}
              </div>
            ))}
            {busy && <p className="mute chat-status" data-testid="chat-busy">Parsing, fetching candles, running the backtest</p>}
          </div>
          <div className="chat-dock">{composer}</div>
        </>
      )}
    </div>
  );
}

function ResultBits({ backtestId }: { backtestId: string }) {
  const [result, setResult] = useState<SandboxBacktest | null>(null);
  useEffect(() => {
    let live = true;
    api.v1BacktestById(backtestId).then((r) => {
      if (live) setResult(r.result);
    }).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [backtestId]);
  if (!result) return null;
  return (
    <div className="chat-result" data-testid="backtest-result">
      <EquityCurve points={result.equityCurve} />
      <p className="caveat">{result.fillModel.caveat}</p>
      {result.attribution && <p data-testid="cg-attribution">{result.attribution}</p>}
      <p>{result.passed ? "Would have passed" : "Would not have passed"} · {result.status}</p>
      <table className="tbl">
        <thead><tr><th>Time</th><th>Side</th><th>PnL</th></tr></thead>
        <tbody>
          {result.trades.slice(0, 8).map((t, i) => (
            <tr key={i}>
              <td>{new Date(t.ts).toISOString().slice(0, 16).replace("T", " ")}</td>
              <td>{t.side}</td>
              <td className={t.realizedPnl >= 0 ? "up" : "dn"}>{t.realizedPnl.toFixed(2)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EquityCurve({ points }: { points: { time: number; equity: number }[] }) {
  if (points.length < 2) return null;
  const w = 640;
  const h = 140;
  const pad = 10;
  const ys = points.map((p) => p.equity);
  const min = Math.min(...ys);
  const max = Math.max(...ys);
  const span = max - min || 1;
  const d = points.map((p, i) => {
    const x = pad + (i / (points.length - 1)) * (w - pad * 2);
    const y = h - pad - ((p.equity - min) / span) * (h - pad * 2);
    return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(" ");
  return (
    <svg className="curve" viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Equity curve" data-testid="equity-curve">
      <path d={d} fill="none" stroke="#3ddc97" strokeWidth="2" />
    </svg>
  );
}

export function hydrateLocal(wallet: string | null, id: string): LocalChat | undefined {
  return loadLocalChats(wallet).find((c) => c.id === id);
}
