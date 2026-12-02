import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { api, ApiError, errorText, type SandboxAccount, type SandboxBacktest } from "../lib/api";
import { useSession } from "../lib/session";

const TIERS = [
  ["squire", "Squire $5K"],
  ["knight", "Knight $10K"],
  ["paladin", "Paladin $15K"],
  ["ascended", "Ascended $25K"],
] as const;

const TFS = ["5m", "15m", "1h", "4h", "1d"] as const;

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
  const [mode, setMode] = useState<"ma_cross" | "breakout" | "json">("ma_cross");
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
      else if (mode === "ma_cross") body.template = { name: "ma_cross", fast, slow };
      else body.template = { name: "breakout", lookback };
      const out = await api.v1Backtest(body);
      setResult(out.result);
    } catch (e) {
      setErr(errorText(e));
      if (e instanceof ApiError && e.status === 401) setErr("Sign in to run a backtest on this server.");
    } finally {
      setBusy(false);
    }
  };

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
    <main className="pg-sandbox" data-testid="sandbox">
      <div className="eyebrow">Sandbox</div>
      <h1 className="pt">Backtest a strategy. Then paper-trade it.</h1>
      <p className="mute">Same Garuda rules as a challenge. Nothing here touches a paid account, a funded account, or Phoenix orders. <Link to="/sandbox/docs">API and Claude docs</Link></p>
      <div className="sand-grid">
        <section className="panel sand-form">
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
              <button type="button" className={mode === "json" ? "on" : ""} onClick={() => setMode("json")}>JSON orders</button>
            </div>
          </div>
          {mode === "ma_cross" && (
            <div className="chips">
              <label>Fast <input type="number" value={fast} min={2} onChange={(e) => setFast(Number(e.target.value))} /></label>
              <label>Slow <input type="number" value={slow} min={3} onChange={(e) => setSlow(Number(e.target.value))} /></label>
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
        </section>
        <section>
          {!result && <div className="panel" style={{ padding: 18 }}><p className="mute">Pick a market and run. The verdict uses the live rulebook: 10% closed, flat, 3 UTC days, best day ≤ 50%, 3% daily loss, 6% static drawdown.</p></div>}
          {result && (
            <div data-testid="backtest-result">
              <div className="panel" style={{ marginBottom: 16 }}>
                <div className="ph"><b>{result.passed ? "Would have passed" : "Would not have passed"}</b><span>{result.status}</span></div>
                <EquityCurve points={curve} />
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
