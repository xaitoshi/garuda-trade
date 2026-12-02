import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { api, ApiError, errorText, type ParsedSpec, type RunCard, type SandboxAccount, type SandboxBacktest } from "../lib/api";
import { SandboxChat } from "../components/SandboxChat";
import { SandboxHeroField } from "../components/SandboxHeroField";
import { statItems } from "../lib/sandboxChat";
import { useSession } from "../lib/session";

const TIERS = [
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

/** Must match apiKeyMessage in packages/api/src/trading/keys.ts. */
function keyMessage(p: { wallet: string; name: string; mode: string; scopes: string[]; accountId: string; timestamp: number; caps: string }): string {
  return ["Garuda API key", `wallet: ${p.wallet}`, `name: ${p.name}`, `mode: ${p.mode}`, `scopes: ${[...p.scopes].sort().join(",")}`, `account: ${p.accountId}`, `caps: ${p.caps}`, `timestamp: ${p.timestamp}`].join("\n");
}

export function Sandbox() {
  const { signedIn, wallet, signIn } = useSession();
  const { signMessage } = useWallet();
  const [markets, setMarkets] = useState<string[]>(["EURUSD", "GBPUSD", "USDJPY", "BTC", "ETH", "SOL"]);
  const [symbol, setSymbol] = useState("EURUSD");
  const [tf, setTf] = useState<(typeof TFS)[number]>("1h");
  const [from, setFrom] = useState(() => new Date(dayStart(14)).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date().toISOString().slice(0, 10));
  const [tier, setTier] = useState<(typeof TIERS)[number][0]>("squire");
  const [view, setView] = useState<"chat" | "form">("form");
  const [viewTouched, setViewTouched] = useState(false);
  const [mode, setMode] = useState<"ma_cross" | "breakout" | "rsi" | "json">("ma_cross");
  const [side, setSide] = useState<(typeof SIDES)[number]>("long");
  const [stopPct, setStopPct] = useState("");
  const [tpPct, setTpPct] = useState("");
  const [rsiPeriod, setRsiPeriod] = useState(14);
  const [rsiBelow, setRsiBelow] = useState(30);
  const [rsiAbove, setRsiAbove] = useState(70);
  const [, setRun] = useState<RunCard | null>(null);
  const [fast, setFast] = useState(10);
  const [slow, setSlow] = useState(30);
  const [lookback, setLookback] = useState(20);
  const [json, setJson] = useState("[\n  \n]");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<SandboxBacktest | null>(null);
  const [paper, setPaper] = useState<SandboxAccount | null>(null);
  const [secret, setSecret] = useState<string | null>(null);
  const [keys, setKeys] = useState<{ id: string; name: string; mode: string; revokedAt?: number }[]>([]);

  useEffect(() => {
    api.v1Markets().then((r) => {
      const syms = r.markets.map((m) => m.symbol);
      if (syms.length) setMarkets(syms);
    }).catch(() => undefined);
  }, []);

  const curve = useMemo(() => result?.equityCurve ?? [], [result]);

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
      setResult(out.result);
      setRun(null);
    } catch (e) {
      setErr(errorText(e));
      if (e instanceof ApiError && e.status === 401) setErr("Sign in to run a backtest on this server.");
    } finally {
      setBusy(false);
    }
  };

  const onChatResult = useCallback((r: SandboxBacktest, card: RunCard | null) => {
    setResult(r);
    setRun(card);
  }, []);

  const onChatAvailability = useCallback((enabled: boolean) => {
    setViewTouched((touched) => {
      if (!touched) setView(enabled ? "chat" : "form");
      return touched;
    });
  }, []);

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
    setViewTouched(true);
    setView("form");
  }, []);

  const openPaper = async (reset = false) => {
    setErr(null);
    try {
      const out = await api.v1Paper(tier, reset);
      setPaper(out.account);
    } catch (e) {
      setErr(errorText(e));
    }
  };

  const mintKey = async (keyMode: "sandbox" | "connected") => {
    if (!wallet || !signMessage) {
      setErr("Connect a wallet that can sign, then try again.");
      return;
    }
    setErr(null);
    setSecret(null);
    try {
      const accountId = keyMode === "sandbox" ? "sandbox" : (await api.challenges())[0]?.id;
      if (!accountId) {
        setErr(keyMode === "sandbox" ? "Open a sandbox account first." : "You have no challenge to bind.");
        return;
      }
      const timestamp = Date.now();
      const scopes = ["read", "trade"];
      const caps = "none";
      const message = keyMessage({ wallet, name: keyMode === "sandbox" ? "Sandbox" : "Challenge", mode: keyMode, scopes, accountId, timestamp, caps });
      const sig = await signMessage(new TextEncoder().encode(message));
      const made = await api.v1CreateKey({ wallet, name: keyMode === "sandbox" ? "Sandbox" : "Challenge", mode: keyMode, scopes, accountId, timestamp, signature: bs58.encode(sig), caps: undefined });
      setSecret(made.secret);
      const list = await api.v1Keys();
      setKeys(list.keys);
    } catch (e) {
      setErr(errorText(e));
    }
  };

  return (
    <main className="pg-sandbox has-hero" data-testid="sandbox">
      <section className="sand-hero">
        <SandboxHeroField className="sand-hero-grid" />
        <div className="sand-hero-copy">
          <div className="eyebrow">Sandbox</div>
          <h1 className="pt"><span>Backtest a strategy.</span><br /><span>Then trade it.</span></h1>
          <div className="sand-hero-powered">
            <span className="sand-hero-powered-label">Powered by</span>
            <a href="https://www.coingecko.com" target="_blank" rel="noopener" aria-label="CoinGecko">
              <img
                className="sand-hero-logo sand-hero-logo-cg"
                src="/brand/coingecko-wordmark-white.svg"
                width={1000}
                height={203}
                alt="CoinGecko"
                decoding="async"
              />
            </a>
            <a href="https://www.phoenix.trade" target="_blank" rel="noopener" aria-label="Phoenix">
              <img
                className="sand-hero-logo sand-hero-logo-px"
                src="/brand/phoenix-mark-orange.svg"
                width={48}
                height={52}
                alt="Phoenix"
                decoding="async"
              />
            </a>
          </div>
        </div>
      </section>
      <div className="sand-body">
      <p className="mute">Same Garuda rules as a challenge. Nothing here touches a paid account, a funded account, or Phoenix orders. <Link to="/sandbox/docs">API and Claude docs</Link></p>
      <div className="sand-grid">
        <section className="panel sand-form">
          <div className="chips view-switch" role="tablist" aria-label="Strategy input">
            <button type="button" role="tab" aria-selected={view === "chat"} className={view === "chat" ? "on" : ""} onClick={() => { setViewTouched(true); setView("chat"); }} data-testid="view-chat">Chat</button>
            <button type="button" role="tab" aria-selected={view === "form"} className={view === "form" ? "on" : ""} onClick={() => { setViewTouched(true); setView("form"); }} data-testid="view-form">Form</button>
          </div>
          <div hidden={view !== "chat"}>
            <SandboxChat signedIn={signedIn} onSignIn={() => void signIn()} onResult={onChatResult} onEditInForm={editInForm} onAvailability={onChatAvailability} />
          </div>
          <div className="sand-fields" hidden={view !== "form"}>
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
              <input type="file" accept="application/json" onChange={async (e) => {
                const file = e.target.files?.[0];
                if (file) setJson(await file.text());
              }} />
            </label>
          )}
          <button className="btn btn-fire" type="button" disabled={busy} onClick={() => void run()} data-testid="sandbox-run">{busy ? "Running" : "Run backtest"}</button>
          {!signedIn && <button className="btn btn-ghost" type="button" onClick={() => void signIn()}>Sign in</button>}
          {err && <p className="dn" data-testid="sandbox-error">{err}</p>}
          </div>
        </section>
        <section>
          {!result && <div className="panel" style={{ padding: 18 }}><p className="mute">Pick a market and run. The verdict uses the live rulebook: 10% closed, flat, 3 UTC days, best day ≤ 50%, 3% daily loss, 6% static drawdown.</p></div>}
          {result && (
            <div data-testid="backtest-result">
              <div className="panel" style={{ marginBottom: 16 }}>
                <div className="ph"><b>{result.passed ? "Would have passed" : "Would not have passed"}</b><span>{result.status}</span></div>
                <EquityCurve points={curve} />
                {result.stats && (
                  <dl className="spec-rows stat-rows stat-grid" data-testid="backtest-stats">
                    {statItems(result.stats).map((s) => (
                      <div key={s.label}><dt>{s.label}</dt><dd className={s.tone}>{s.value}</dd></div>
                    ))}
                  </dl>
                )}
                <p className="caveat" style={{ padding: "0 16px 14px" }} data-testid="fill-caveat">{result.fillModel.caveat}</p>
                {result.attribution && <p style={{ padding: "0 16px 14px" }} data-testid="cg-attribution">{result.attribution}</p>}
                {result.candleNote && <p className="mute" style={{ padding: "0 16px 14px" }}>{result.candleNote}</p>}
              </div>
              <div className="panel verdict">
                <p>{result.summary}</p>
                {result.rules.map((r) => (
                  <div className="rule" key={r.id} data-testid={`rule-${r.id}`}>
                    <b className={r.passed ? "up" : "dn"}>{r.passed ? "Passed" : "Failed"}</b>
                    <div>
                      <div>{r.label}{r.at ? ` · ${new Date(r.at).toISOString().slice(0, 16).replace("T", " ")} UTC` : ""}</div>
                      <div className="mute">{r.detail}</div>
                    </div>
                  </div>
                ))}
              </div>
              <div className="panel" style={{ marginTop: 16 }}>
                <div className="ph"><b>Trades</b><span>{result.trades.length}</span></div>
                <table className="tbl">
                  <thead><tr><th>Time</th><th>Side</th><th>Size</th><th>Price</th><th>PnL</th><th>Why</th></tr></thead>
                  <tbody>
                    {result.trades.slice(0, 40).map((t, i) => (
                      <tr key={i}>
                        <td>{new Date(t.ts).toISOString().slice(0, 16).replace("T", " ")}</td>
                        <td>{t.side}</td>
                        <td>{t.size.toFixed(4)}</td>
                        <td>{t.price.toFixed(4)}</td>
                        <td className={t.realizedPnl >= 0 ? "up" : "dn"}>{t.realizedPnl.toFixed(2)}</td>
                        <td>{t.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </section>
      </div>
      <section className="panel" style={{ padding: 16 }}>
        <h2 className="pt" style={{ fontSize: 22 }}>Paper account</h2>
        <p className="mute">One paper account per wallet. It marks on the live Phoenix book and uses the same risk engine. It cannot pass you into a funded account.</p>
        <div className="cta-row" style={{ marginTop: 12 }}>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void openPaper(false)}>Open {tier}</button>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void openPaper(true)}>Reset</button>
        </div>
        {paper && <p data-testid="paper-account">{paper.id} · {paper.status} · equity {paper.equity.toFixed(2)} · {paper.positions.length} positions</p>}
      </section>
      <section className="panel" style={{ padding: 16 }}>
        <h2 className="pt" style={{ fontSize: 22 }}>API keys</h2>
        <p className="mute">The secret is shown once. A sandbox key cannot touch a challenge. A connected key trades one challenge you own. Funded accounts are refused.</p>
        <div className="cta-row" style={{ marginTop: 12 }}>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void mintKey("sandbox")}>Sandbox key</button>
          <button className="btn btn-ghost btn-sm" type="button" onClick={() => void mintKey("connected")}>Challenge key</button>
        </div>
        {secret && <p data-testid="api-secret">Secret, shown once: <code>{secret}</code></p>}
        {keys.filter((k) => !k.revokedAt).map((k) => (
          <p key={k.id}>{k.name} · {k.mode} · {k.id} <button type="button" onClick={() => void api.v1RevokeKey(k.id).then(() => api.v1Keys().then((r) => setKeys(r.keys)))}>Revoke</button></p>
        ))}
      </section>
      </div>
    </main>
  );
}

function EquityCurve({ points }: { points: { time: number; equity: number }[] }) {
  if (points.length < 2) return <p className="mute" style={{ padding: 16 }}>Not enough points for a curve.</p>;
  const w = 720;
  const h = 220;
  const pad = 16;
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
      <path d={d} fill="none" stroke="#ff5f01" strokeWidth="2" />
    </svg>
  );
}
