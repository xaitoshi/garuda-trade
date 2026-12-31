import { useEffect, useMemo, useRef, useState } from "react";
import {
  ACCOUNT_SIZE,
  CALM_MARKETS,
  MAJOR_LEVERAGE_CAP,
  defaultPlan,
  formatCalmPrice,
  formatCalmSize,
  formatCalmUsd,
  ladderLevels,
  planFromDrag,
  sizeFromRisk,
  snapPrice,
  type CalmMarket,
  type CalmPlan,
} from "../lib/calmTrade";
import { CalmLadder } from "./calm/CalmLadder";
import { CalmPayoff } from "./calm/CalmPayoff";
import { CalmRules } from "./calm/CalmRules";

type Theme = "dark" | "light";
type DragKind = "build" | "stop" | "target" | null;

function useSmooth(value: number, ms = 420): number {
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  useEffect(() => {
    const from = shownRef.current;
    const start = performance.now();
    let raf = 0;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / ms);
      const eased = 1 - (1 - t) ** 3;
      const next = from + (value - from) * eased;
      shownRef.current = next;
      setShown(next);
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return shown;
}

export function Calm() {
  const [market, setMarket] = useState<CalmMarket>("BTC");
  const spec = CALM_MARKETS[market];
  const [theme, setTheme] = useState<Theme>("dark");
  const [calmMode, setCalmMode] = useState(false);
  const [closed, setClosed] = useState(false);
  const [details, setDetails] = useState(false);
  const [riskPct, setRiskPct] = useState(0.01);
  const [plan, setPlan] = useState<CalmPlan>(() => defaultPlan("BTC"));
  const [hover, setHover] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [mark, setMark] = useState(spec.mark);
  const [phase, setPhase] = useState(0);
  const drag = useRef<DragKind>(null);
  const entryAt = useRef(plan.entry);

  useEffect(() => {
    setMark(spec.mark);
    setPlan(defaultPlan(market));
    setClosed(false);
  }, [market, spec.mark]);

  useEffect(() => {
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = (now - start) / 1000;
      setPhase(t * 0.35);
      setMark(spec.mark + Math.sin(t * 0.22) * spec.tick * 1.6 + Math.sin(t * 0.07) * spec.tick * 0.8);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [spec.mark, spec.tick]);

  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 2600);
    return () => window.clearTimeout(id);
  }, [toast]);

  const levels = useMemo(() => ladderLevels(spec.mark, spec.tick, 31), [spec.mark, spec.tick]);
  const sized = useMemo(
    () => sizeFromRisk({ equity: ACCOUNT_SIZE, riskPct, entry: plan.entry, stop: plan.stop, target: plan.target, leverageCap: MAJOR_LEVERAGE_CAP }),
    [riskPct, plan],
  );

  const mockEntry = snapPrice(spec.mark - spec.tick * 6, spec.tick);
  const livePnl = (mark - mockEntry) * (market === "BTC" ? 0.08 : market === "ETH" ? 1.2 : 18);
  const shownPnl = useSmooth(livePnl);
  const shownMark = useSmooth(mark, 500);
  const shownRisk = useSmooth(sized.riskUsd);
  const shownReward = useSmooth(sized.rewardUsd);
  const equity = ACCOUNT_SIZE + (calmMode && !closed ? 0 : livePnl);

  const priceOf = (index: number) => levels[index] ?? plan.entry;

  const onPointerDown = (index: number) => {
    const price = priceOf(index);
    if (price === plan.stop) {
      drag.current = "stop";
      return;
    }
    if (price === plan.target) {
      drag.current = "target";
      return;
    }
    drag.current = "build";
    entryAt.current = price;
    setPlan(planFromDrag(price, price + spec.tick, spec.tick));
  };

  const onPointerMove = (index: number) => {
    if (!drag.current) return;
    const price = priceOf(index);
    if (drag.current === "build") {
      setPlan(planFromDrag(entryAt.current, price, spec.tick));
      return;
    }
    if (drag.current === "stop") {
      setPlan((prev) => {
        if (prev.side === "long" && price >= prev.entry) return prev;
        if (prev.side === "short" && price <= prev.entry) return prev;
        return { ...prev, stop: price };
      });
      return;
    }
    setPlan((prev) => {
      if (prev.side === "long" && price <= prev.entry) return prev;
      if (prev.side === "short" && price >= prev.entry) return prev;
      return { ...prev, target: price };
    });
  };

  const onPointerUp = () => {
    drag.current = null;
  };

  const pill = `Risk ${formatCalmUsd(shownRisk, 0)} to make ${formatCalmUsd(shownReward, 0)}`;
  const hidePnl = calmMode && !closed;

  return (
    <main className={`pg-calm calm-${theme}`} data-testid="calm-page" data-theme={theme}>
      <header className="calm-top">
        <div>
          <p className="calm-kicker">Calm demo · mock Squire</p>
          <h1 className="calm-title">{market}-PERP</h1>
        </div>
        <div className="calm-mark" data-testid="calm-mark">
          <b>{formatCalmPrice(shownMark, spec.digits)}</b>
          <span>Mark</span>
        </div>
        <div className="calm-tools">
          <div className="calm-seg" role="tablist" aria-label="Market">
            {(["BTC", "ETH", "SOL"] as const).map((m) => (
              <button key={m} type="button" role="tab" aria-selected={market === m} className={market === m ? "on" : ""} onClick={() => setMarket(m)} data-testid={`calm-mkt-${m}`}>
                {m}
              </button>
            ))}
          </div>
          <button type="button" className={`calm-toggle${calmMode ? " on" : ""}`} aria-pressed={calmMode} onClick={() => { setCalmMode((v) => !v); setClosed(false); }} data-testid="calm-mode">
            Calm mode
          </button>
          <button type="button" className="calm-toggle" onClick={() => setTheme((t) => (t === "dark" ? "light" : "dark"))} data-testid="calm-theme">
            {theme === "dark" ? "Light" : "Dark"}
          </button>
        </div>
      </header>

      <section className="calm-stage">
        <div className="calm-card calm-book">
          <div className="calm-card-hd">
            <span>Price ladder</span>
            <span className="calm-quiet">Size shows on the row under the pointer</span>
          </div>
          <CalmLadder
            levels={levels}
            mark={mark}
            phase={phase}
            digits={spec.digits}
            hover={hover}
            plan={plan}
            onHover={setHover}
            onLeave={() => { if (!drag.current) setHover(null); }}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
          />
          <div className="calm-pill" data-testid="calm-pill">{pill} · {sized.rMultiple.toFixed(1)}R</div>
          <CalmPayoff plan={plan} size={sized.size} leverage={sized.leverage} digits={spec.digits} />
        </div>

        <aside className="calm-card calm-ticket">
          <div className="calm-card-hd">
            <span>Trade</span>
            <span className="calm-quiet">{plan.side === "long" ? "Long" : "Short"}</span>
          </div>
          <label className="calm-risk">
            <span>Risk {Math.round(riskPct * 1000) / 10}% of account</span>
            <input
              type="range"
              min={0.25}
              max={2}
              step={0.25}
              value={riskPct * 100}
              onChange={(e) => setRiskPct(Number(e.target.value) / 100)}
              data-testid="calm-risk"
              aria-label="Risk percent of account"
            />
          </label>
          <dl className="calm-keys">
            <div><dt>Entry</dt><dd data-testid="calm-entry">{formatCalmPrice(plan.entry, spec.digits)}</dd></div>
            <div><dt>Stop</dt><dd data-testid="calm-stop">{formatCalmPrice(plan.stop, spec.digits)}</dd></div>
            <div><dt>Target</dt><dd data-testid="calm-target">{formatCalmPrice(plan.target, spec.digits)}</dd></div>
            <div><dt>Size</dt><dd data-testid="calm-size">{formatCalmSize(sized.size, market)}</dd></div>
            <div><dt>Risk</dt><dd>{formatCalmUsd(sized.riskUsd, 0)}</dd></div>
          </dl>
          <p className="calm-implied" data-testid="calm-leverage">
            Implied {sized.leverage.toFixed(1)}× · cap {MAJOR_LEVERAGE_CAP}×
            {sized.capped ? " · size cut to the cap" : ""}
          </p>
          <div className="calm-pnl" data-testid="calm-pnl">
            <span>Open PnL</span>
            {hidePnl ? (
              <b className="calm-hidden">Hidden until close</b>
            ) : (
              <b className={shownPnl >= 0 ? "calm-up" : "calm-dn"}>{shownPnl >= 0 ? "+" : ""}{formatCalmUsd(shownPnl, 2)}</b>
            )}
            {calmMode && !closed && (
              <button type="button" className="calm-linkish" onClick={() => setClosed(true)} data-testid="calm-close">Close demo position</button>
            )}
          </div>
          <button type="button" className="calm-place" onClick={() => setToast("This is a demo. No order was sent.")} data-testid="calm-place">
            Place (demo)
          </button>
          <button type="button" className="calm-more" onClick={() => setDetails((v) => !v)} aria-expanded={details} data-testid="calm-details">
            {details ? "Hide details" : "Funding, open interest, fees"}
          </button>
          {details && (
            <dl className="calm-extra" data-testid="calm-extra">
              <div><dt>Funding</dt><dd>0.0012% · next in 3h</dd></div>
              <div><dt>Open interest</dt><dd>{market === "BTC" ? "$1.84B" : market === "ETH" ? "$920M" : "$410M"}</dd></div>
              <div><dt>Fees</dt><dd>Taker 0.035% · maker 0.005%</dd></div>
            </dl>
          )}
        </aside>
      </section>

      <CalmRules equity={equity} />

      <footer className="calm-foot" data-testid="calm-foot">
        <span>Entry {formatCalmPrice(plan.entry, spec.digits)}</span>
        <span>Stop {formatCalmPrice(plan.stop, spec.digits)}</span>
        <span>Target {formatCalmPrice(plan.target, spec.digits)}</span>
        <span>Risk {formatCalmUsd(sized.riskUsd, 0)}</span>
        <span>{sized.rMultiple.toFixed(1)}R</span>
      </footer>

      {toast && <div className="calm-toast" role="status" data-testid="calm-toast">{toast}</div>}
    </main>
  );
}
