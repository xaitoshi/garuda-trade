import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { api, errorText, type ChatMessageView, type ParsedSpec, type SandboxBacktest as BacktestResult } from "../lib/api";
import { SandboxChat, hydrateLocal } from "../components/SandboxChat";
import { SandboxChatHistory, type ChatListItem } from "../components/SandboxChatHistory";
import { SandboxHeroField } from "../components/SandboxHeroField";
import { deleteLocalChat, loadLocalChats, renameLocalChat } from "../lib/backtestChats";
import { useSession } from "../lib/session";

const TIERS = [
  ["pixel_knight", "Pixel Knight $1K"],
  ["squire", "Squire $5K"],
  ["knight", "Knight $10K"],
  ["paladin", "Paladin $15K"],
  ["ascended", "Ascended $25K"],
] as const;

const TFS = ["5m", "15m", "1h", "4h", "1d"] as const;
const SIDES = ["long", "short", "both"] as const;

function dayStart(daysAgo: number): number {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - daysAgo);
  d.setUTCHours(0, 0, 0, 0);
  return d.getTime();
}

export function SandboxBacktest() {
  const { signedIn, restoring, signIn, wallet } = useSession();
  const [markets, setMarkets] = useState<string[]>(["EURUSD", "GBPUSD", "USDJPY", "BTC", "ETH", "SOL"]);
  const [symbol, setSymbol] = useState("EURUSD");
  const [tf, setTf] = useState<(typeof TFS)[number]>("1h");
  const [from, setFrom] = useState(() => new Date(dayStart(14)).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [tier, setTier] = useState<(typeof TIERS)[number][0]>("squire");
  const [view, setView] = useState<"chat" | "form">("chat");
  const [mode, setMode] = useState<"ma_cross" | "breakout" | "rsi" | "json">("ma_cross");
  const [side, setSide] = useState<(typeof SIDES)[number]>("long");
  const [stopPct, setStopPct] = useState("");
  const [tpPct, setTpPct] = useState("");
  const [rsiPeriod, setRsiPeriod] = useState(14);
  const [rsiBelow, setRsiBelow] = useState(30);
  const [rsiAbove, setRsiAbove] = useState(70);
  const [fast, setFast] = useState(10);
  const [slow, setSlow] = useState(30);
  const [lookback, setLookback] = useState(20);
  const [json, setJson] = useState("[\n  \n]");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [workspace, setWorkspace] = useState(false);
  const [chats, setChats] = useState<ChatListItem[] | null>(null);
  const [activeId, setActiveId] = useState<string | undefined>();
  const [seedMessages, setSeedMessages] = useState<ChatMessageView[]>([]);
  const [seedSpec, setSeedSpec] = useState<ParsedSpec | null>(null);

  useEffect(() => {
    document.body.classList.add("sand-page");
    return () => document.body.classList.remove("sand-page");
  }, []);

  useEffect(() => {
    api.v1Markets().then((r) => {
      const syms = r.markets.map((m) => m.symbol);
      if (syms.length) setMarkets(syms);
    }).catch(() => undefined);
  }, []);

  const refreshChats = useCallback(async () => {
    const local = loadLocalChats(wallet).map((c) => ({ id: c.id, title: c.title, updatedAt: c.updatedAt, createdAt: c.createdAt, preview: c.messages.filter((m) => m.role === "assistant").at(-1)?.content.slice(0, 80) }));
    if (!signedIn) {
      setChats(null);
      return;
    }
    try {
      const remote = await api.v1ChatThreads();
      if (remote.enabled && remote.threads.length) {
        const byId = new Map<string, ChatListItem>(remote.threads.map((t) => [t.id, t]));
        for (const item of local) if (!byId.has(item.id)) byId.set(item.id, item);
        setChats([...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt));
        return;
      }
    } catch {
      /* local list is enough */
    }
    setChats(local);
  }, [signedIn, wallet]);

  useEffect(() => {
    void refreshChats();
  }, [refreshChats]);

  const startNew = () => {
    setWorkspace(false);
    setActiveId(undefined);
    setSeedMessages([]);
    setSeedSpec(null);
    setView("chat");
  };

  const openChat = async (id: string) => {
    setErr(null);
    try {
      if (!id.startsWith("local_")) {
        const remote = await api.v1ChatThreadById(id);
        setActiveId(remote.thread.threadId);
        setSeedMessages(remote.thread.messages);
        setSeedSpec(remote.thread.spec);
        setWorkspace(true);
        return;
      }
    } catch {
      /* fall through to local */
    }
    const local = hydrateLocal(wallet, id);
    if (!local) return;
    setActiveId(local.id);
    setSeedMessages(local.messages);
    setSeedSpec(local.spec);
    setWorkspace(true);
  };

  const onRan = (thread: { id: string; title: string; messages: ChatMessageView[]; spec: ParsedSpec | null; result: BacktestResult | null }) => {
    setActiveId(thread.id);
    setSeedMessages(thread.messages);
    setSeedSpec(thread.spec);
    setWorkspace(true);
    void refreshChats();
  };

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const fromMs = Date.parse(`${from}T00:00:00.000Z`);
      const toMs = Date.parse(`${to}T23:59:59.000Z`);
      const body: Record<string, unknown> = { symbol, timeframe: tf, from: fromMs, to: toMs, tier };
      if (mode === "json") body.orders = JSON.parse(json);
      else {
        const base: Record<string, unknown> = mode === "ma_cross" ? { name: "ma_cross", fast, slow } : mode === "rsi" ? { name: "rsi", period: rsiPeriod, entryBelow: rsiBelow, entryAbove: rsiAbove } : { name: "breakout", lookback };
        if (side !== "long") base.side = side;
        if (Number(stopPct) > 0) base.stopLossPct = Number(stopPct);
        if (Number(tpPct) > 0) base.takeProfitPct = Number(tpPct);
        body.template = base;
      }
      const out = await api.v1Backtest(body);
      const prompt = `${symbol} ${tf} ${mode}`;
      const messages: ChatMessageView[] = [
        { id: "form_u", role: "user", content: `Run ${prompt} on the form.`, createdAt: Date.now() },
        { id: "form_a", role: "assistant", content: out.result.summary, createdAt: Date.now() },
      ];
      onRan({ id: out.id, title: prompt, messages, spec: null, result: out.result });
    } catch (e) {
      setErr(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  const editInForm = useCallback((spec: ParsedSpec, range?: { from: number; to: number }) => {
    setSymbol(spec.symbol);
    if ((TFS as readonly string[]).includes(spec.timeframe)) setTf(spec.timeframe as (typeof TFS)[number]);
    if (TIERS.some(([id]) => id === spec.tier)) setTier(spec.tier as (typeof TIERS)[number][0]);
    const f = range?.from ?? spec.from;
    const t = range?.to ?? spec.to;
    if (f) setFrom(new Date(f).toISOString().slice(0, 10));
    if (t) setTo(new Date(t).toISOString().slice(0, 10));
    const tpl = spec.template;
    setMode(tpl.name);
    if (tpl.fast) setFast(tpl.fast);
    if (tpl.slow) setSlow(tpl.slow);
    if (tpl.lookback) setLookback(tpl.lookback);
    if (tpl.period) setRsiPeriod(tpl.period);
    if (tpl.entryBelow) setRsiBelow(tpl.entryBelow);
    if (tpl.entryAbove) setRsiAbove(tpl.entryAbove);
    setSide(tpl.side ?? "long");
    setStopPct(tpl.stopLossPct ? String(tpl.stopLossPct) : "");
    setTpPct(tpl.takeProfitPct ? String(tpl.takeProfitPct) : "");
    setView("form");
  }, []);

  const centered = !workspace && view === "chat";

  return (
    <main className={`pg-sandbox has-hero${centered ? " is-empty" : ""}${workspace ? " is-workspace" : ""}`} data-testid="sandbox-backtest">
      {createPortal(
        <>
          <SandboxHeroField className="sand-field" listenOnWindow />
          <div className="sand-veil" aria-hidden="true" />
        </>,
        document.body,
      )}
      <div className="sand-shell">
        <SandboxChatHistory
          signedIn={signedIn}
          onSignIn={() => void signIn()}
          items={chats}
          activeId={activeId ?? null}
          onNew={startNew}
          onOpen={(id) => void openChat(id)}
          onRename={(id, title) => {
            renameLocalChat(wallet, id, title);
            if (!id.startsWith("local_")) void api.v1RenameChat(id, title).catch(() => undefined);
            void refreshChats();
          }}
          onDelete={(id) => {
            deleteLocalChat(wallet, id);
            if (!id.startsWith("local_")) void api.v1DeleteChat(id).catch(() => undefined);
            if (activeId === id) startNew();
            void refreshChats();
          }}
        />
        <div className="sand-stage">
          {!workspace && (
            <div className="sand-center">
              <div className="eyebrow">Sandbox</div>
              <h1 className="pt sand-headline"><span>Backtest a strategy.</span><br /><span>Then trade it.</span></h1>
              <div className="sand-hero-powered">
                <span className="sand-hero-powered-label">Powered by</span>
                <a href="https://www.coingecko.com" target="_blank" rel="noopener" aria-label="CoinGecko">
                  <img className="sand-hero-logo sand-hero-logo-cg" src="/brand/coingecko-mark.svg" width={1000} height={1011} alt="CoinGecko" decoding="async" />
                </a>
                <a href="https://www.phoenix.trade" target="_blank" rel="noopener" aria-label="Phoenix">
                  <img className="sand-hero-logo sand-hero-logo-px" src="/brand/phoenix-mark-orange.svg" width={48} height={52} alt="Phoenix" decoding="async" />
                </a>
              </div>
            </div>
          )}
          {view === "chat" && (
            <SandboxChat
              signedIn={signedIn}
              wallet={wallet}
              workspace={workspace}
              threadId={activeId}
              seedMessages={seedMessages}
              seedSpec={seedSpec}
              onSignIn={() => void signIn()}
              onNeedForm={() => setView("form")}
              onEditInForm={editInForm}
              onThread={(active) => { if (active) setWorkspace(true); }}
              onRan={onRan}
            />
          )}
          {!workspace && (
            <div className="sand-mode" role="tablist" aria-label="Strategy input">
              <button type="button" role="tab" aria-selected={view === "chat"} className={view === "chat" ? "on" : ""} onClick={() => setView("chat")} data-testid="view-chat">Chat</button>
              <button type="button" role="tab" aria-selected={view === "form"} className={view === "form" ? "on" : ""} onClick={() => setView("form")} data-testid="view-form">Form</button>
            </div>
          )}
          {view === "form" && (
            <div className="panel sand-form sand-fields">
              <label>Market
                <select value={symbol} onChange={(e) => setSymbol(e.target.value)} data-testid="sandbox-market">
                  {markets.map((m) => <option key={m}>{m}</option>)}
                </select>
              </label>
              <label>Timeframe
                <select value={tf} onChange={(e) => setTf(e.target.value as (typeof TFS)[number])}>
                  {TFS.map((t) => <option key={t}>{t}</option>)}
                </select>
              </label>
              <label>From <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="sandbox-from" /></label>
              <label>To <input type="date" value={to} onChange={(e) => setTo(e.target.value)} data-testid="sandbox-to" /></label>
              <div>
                <div className="lbl">Tier</div>
                <div className="chips">
                  {TIERS.map(([id, label]) => (
                    <button key={id} type="button" className={tier === id ? "on" : ""} onClick={() => setTier(id)}>{label}</button>
                  ))}
                </div>
              </div>
              <div>
                <div className="lbl">Strategy</div>
                <div className="chips">
                  <button type="button" className={mode === "ma_cross" ? "on" : ""} onClick={() => setMode("ma_cross")}>MA cross</button>
                  <button type="button" className={mode === "breakout" ? "on" : ""} onClick={() => setMode("breakout")}>Breakout</button>
                  <button type="button" className={mode === "rsi" ? "on" : ""} onClick={() => setMode("rsi")}>RSI</button>
                  <button type="button" className={mode === "json" ? "on" : ""} onClick={() => setMode("json")}>JSON orders</button>
                </div>
              </div>
              {mode === "ma_cross" && (
                <div className="chips">
                  <label>Fast <input type="number" value={fast} min={2} onChange={(e) => setFast(Number(e.target.value))} /></label>
                  <label>Slow <input type="number" value={slow} min={3} onChange={(e) => setSlow(Number(e.target.value))} /></label>
                </div>
              )}
              {mode === "rsi" && (
                <div className="chips">
                  <label>Period <input type="number" value={rsiPeriod} min={2} onChange={(e) => setRsiPeriod(Number(e.target.value))} /></label>
                  <label>Long below <input type="number" value={rsiBelow} min={1} max={99} onChange={(e) => setRsiBelow(Number(e.target.value))} /></label>
                  <label>Short above <input type="number" value={rsiAbove} min={1} max={99} onChange={(e) => setRsiAbove(Number(e.target.value))} /></label>
                </div>
              )}
              {mode !== "json" && (
                <div className="chips">
                  <label>Side
                    <select value={side} onChange={(e) => setSide(e.target.value as (typeof SIDES)[number])} data-testid="sandbox-side">
                      {SIDES.map((x) => <option key={x}>{x}</option>)}
                    </select>
                  </label>
                  <label>Stop % <input type="number" value={stopPct} min={0} step="0.1" placeholder="none" onChange={(e) => setStopPct(e.target.value)} data-testid="sandbox-stop" /></label>
                  <label>Take profit % <input type="number" value={tpPct} min={0} step="0.1" placeholder="none" onChange={(e) => setTpPct(e.target.value)} data-testid="sandbox-tp" /></label>
                </div>
              )}
              {mode === "breakout" && <label>Lookback <input type="number" value={lookback} min={2} onChange={(e) => setLookback(Number(e.target.value))} /></label>}
              {mode === "json" && (
                <label>Orders
                  <textarea data-testid="sandbox-json" value={json} onChange={(e) => setJson(e.target.value)} spellCheck={false} />
                </label>
              )}
              <button className="btn btn-fire" type="button" disabled={busy} onClick={() => void run()} data-testid="sandbox-run">{busy ? "Running" : "Run backtest"}</button>
              {!signedIn && !restoring && <button className="btn btn-ghost" type="button" onClick={() => void signIn()}>Sign in</button>}
            </div>
          )}
          {err && <p className="dn" data-testid="sandbox-error">{err}</p>}
        </div>
      </div>
    </main>
  );
}
